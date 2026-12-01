#!/usr/bin/env python3
"""Install an explicitly selected static Aura application release."""
import argparse
from contextlib import contextmanager
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import tempfile
import time
import urllib.request
from urllib.parse import urlsplit

ROOT = Path('/userdata/vibeboard')
BOARD = 'rv1126b-aura'
LIMIT = 4 * 1024 * 1024


class KioskRolledBack(ValueError):
    """The previous release was selected after the new kiosk failed to load."""


def sync_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def durable_text(path, content):
    with path.open('w', encoding='utf8') as stream:
        stream.write(content)
        stream.flush()
        os.fsync(stream.fileno())


class HTTPSOnly(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if urlsplit(newurl).scheme != 'https':
            raise ValueError('update redirects require HTTPS')
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def load_release(source, digest):
    if not re.fullmatch('[0-9a-f]{64}', digest):
        raise ValueError('expected SHA-256 from the trusted catalog')
    scheme = urlsplit(source).scheme
    if scheme and scheme != 'https':
        raise ValueError('use an HTTPS release URL or a local package file')
    stream = (urllib.request.build_opener(HTTPSOnly()).open(source, timeout=20)
              if scheme else open(source, 'rb'))
    with stream:
        raw = stream.read(LIMIT + 1)
    if len(raw) > LIMIT or hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError('release size or SHA-256 mismatch')
    bundle = json.loads(raw)
    manifest, files = bundle['manifest'], bundle['files']
    if bundle['format'] != 'vibeboard.web-app.v1' or manifest['boardId'] != BOARD:
        raise ValueError('incompatible application package')
    if not all(isinstance(manifest.get(k), str) and manifest[k] for k in ('id', 'version')):
        raise ValueError('application id and version required')
    if not isinstance(files, dict) or set(files) != {'app.js', 'index.html', 'style.css'} or not all(isinstance(v, str) for v in files.values()):
        raise ValueError('invalid static application files')
    if '<head>' not in files['index.html']:
        raise ValueError('index.html must contain a head element')
    return manifest, files


def board_status():
    with urllib.request.urlopen('http://127.0.0.1:8765/api/status', timeout=3) as res:
        state = json.load(res)
    if state.get('board', {}).get('id') != BOARD or 'kiosk_loaded_digest' not in state:
        raise ValueError('install the Aura runtime with application-update support first')
    return state


def release_target(root, link):
    if not link.is_symlink():
        raise ValueError(f'expected managed release link: {link}')
    target = link.resolve(strict=True)
    if target.parent != (root / 'releases').resolve() or not target.is_dir():
        raise ValueError('invalid release directory')
    return target


def switch(link, target):
    with tempfile.TemporaryDirectory(dir=link.parent) as tmp:
        new = Path(tmp) / 'link'
        new.symlink_to(target)
        os.replace(new, link)
        sync_directory(link.parent)


@contextmanager
def update_lock(root):
    with (root / 'app/.update.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def wait_for_kiosk(digest, status):
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        try:
            state = status()
            if state.get('active_digest') == digest and state.get('kiosk_loaded_digest') == digest:
                return state
        except (OSError, ValueError):
            pass
        time.sleep(.5)
    raise ValueError('kiosk did not confirm the selected release')


def install(root, source, digest, status=board_status, confirm=wait_for_kiosk):
    manifest, files = load_release(source, digest)
    return install_verified(root, manifest, files, digest, status, confirm)


def confirm_active(root, digest, state, status, confirm):
    if state.get('active_digest') != digest:
        return False
    if state.get('kiosk_loaded_digest') != digest:
        try:
            confirm(digest, status)
        except Exception as exc:
            switch(root / 'app/static', release_target(root, root / 'app/previous'))
            raise KioskRolledBack(str(exc)) from exc
    return True


def resume_active(root, digest, status=board_status, confirm=wait_for_kiosk):
    with update_lock(root):
        return confirm_active(root, digest, status(), status, confirm)


def install_verified(root, manifest, files, digest, status=board_status, confirm=wait_for_kiosk):
    with update_lock(root):
        state = status()
        active = root / 'app/static'
        old = release_target(root, active)
        if confirm_active(root, digest, state, status, confirm):
            return {'delivery': 'already_current', 'kiosk_loaded': True, 'sha256': digest}
        with tempfile.TemporaryDirectory(dir=root / 'releases') as stage:
            staged = Path(stage) / 'release'
            staged.mkdir()
            for name, content in files.items():
                if name == 'index.html':
                    content = content.replace('<head>', f'<head><meta name="vibeboard-release" content="{digest}">', 1)
                durable_text(staged / name, content)
            durable_text(staged / 'manifest.json', json.dumps(dict(manifest, sha256=digest)))
            sync_directory(staged)
            target = root / 'releases' / ('app-' + Path(stage).name)
            staged.rename(target)
            sync_directory(target.parent)
        switch(root / 'app/previous', old)
        switch(active, target)
        try:
            confirm(digest, status)
        except Exception as exc:
            switch(active, old)
            shutil.rmtree(target)
            raise KioskRolledBack(str(exc)) from exc
        return {'delivery': 'installed', 'kiosk_loaded': True, 'sha256': digest,
                'app': manifest['id'], 'version': manifest['version']}


def rollback(root):
    with update_lock(root):
        board_status()
        previous = release_target(root, root / 'app/previous')
        switch(root / 'app/static', previous)
        return {'delivery': 'previous_release_selected', 'target': previous.name}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    update = commands.add_parser('install')
    update.add_argument('source')
    update.add_argument('--sha256', required=True)
    commands.add_parser('rollback')
    commands.add_parser('status')
    args = parser.parse_args()
    if args.command != 'status':
        if os.geteuid() == 0:
            parser.error('run application updates as the unprivileged aura user')
        if b'rv1126b' not in Path('/proc/device-tree/compatible').read_bytes().lower():
            parser.error('RV1126B device tree required')
    if args.command == 'install':
        result = install(ROOT, args.source, args.sha256)
    elif args.command == 'rollback':
        result = rollback(ROOT)
    else:
        result = board_status()
    print(json.dumps(result, ensure_ascii=False))


if __name__ == '__main__':
    main()
