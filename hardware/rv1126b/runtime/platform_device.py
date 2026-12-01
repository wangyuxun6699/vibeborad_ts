#!/usr/bin/env python3
"""Receive platform v1 jobs for the Aura static application runtime."""
import http.client
import json
import os
from pathlib import Path
import re
import stat
import sys
import tempfile
import time
import urllib.error
import urllib.request
from urllib.parse import urlsplit

import update_app

CONFIG = Path('/etc/vibeboard/platform-device.json')
RECEIPT = Path('/var/lib/vibeboard-platform-device/receipt.json')
ID = re.compile(r'[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}')


def https_url(value):
    if not isinstance(value, str) or any(c.isspace() for c in value):
        raise ValueError('Expected HTTPS URL')
    parts = urlsplit(value)
    if parts.scheme != 'https' or not parts.hostname or parts.username is not None or parts.password is not None or parts.fragment:
        raise ValueError('Expected HTTPS URL without embedded credentials')
    return parts


def read_config(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, encoding='utf8') as file:
        info = os.fstat(file.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_mode & 0o077 or info.st_uid != os.getuid() or info.st_size > 8192:
            raise ValueError('Device configuration must be an owner-only file owned by the service account')
        config = json.load(file)
    base, token = config['platformUrl'], config['deviceToken']
    if https_url(base).query or not isinstance(token, str) or not re.fullmatch(r'[!-~]{1,512}', token) or ',' in token:
        raise ValueError('Invalid platform URL or device credential')
    return base.rstrip('/'), token


class NoRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class PlatformAPI:
    def __init__(self, base, token, opener=None):
        base = base.rstrip('/')
        self.base = base if urlsplit(base).path.endswith('/api/v1') else base + '/api/v1'
        self.token = token
        self.opener = opener or urllib.request.build_opener(NoRedirects())

    def post(self, path, payload):
        req = urllib.request.Request(self.base + '/device/jobs/' + path,
                                     data=json.dumps(payload).encode(), method='POST',
                                     headers={'Content-Type': 'application/json'})
        req.add_unredirected_header('Authorization', 'Bearer ' + self.token)
        with self.opener.open(req, timeout=15) as response:
            raw = response.read(16385)
        if len(raw) > 16384:
            raise ValueError('Invalid platform response')
        return json.loads(raw)

    def claim(self):
        return self.post('claim', {})['job']

    def report(self, install_id, payload):
        if not ID.fullmatch(install_id):
            raise ValueError('Invalid installation ID')
        self.post(install_id + '/report', payload)


def save_receipt(path, value):
    with tempfile.NamedTemporaryFile(mode='w', encoding='utf8', dir=path.parent, delete=False) as output:
        temp = Path(output.name)
        try:
            json.dump(value, output)
            output.flush()
            os.fsync(output.fileno())
        except BaseException:
            temp.unlink(missing_ok=True)
            raise
    try:
        os.replace(temp, path)
        update_app.sync_directory(path.parent)
    finally:
        temp.unlink(missing_ok=True)


def valid_job(job):
    return (job.get('boardId') == update_app.BOARD and job.get('kind') == 'runtime'
            and isinstance(job.get('appId'), str) and ID.fullmatch(job['appId'])
            and isinstance(job.get('version'), str) and re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,127}', job['version'])
            and isinstance(job.get('sha256'), str) and re.fullmatch(r'[0-9a-f]{64}', job['sha256']))


def confirmed(job, state):
    return (state.get('board', {}).get('id') == update_app.BOARD and state.get('build_id') == job['appId']
            and state.get('version') == job['version'] and state.get('active_digest') == job['sha256']
            and state.get('kiosk_loaded_digest') == job['sha256'])


def poll_once(api, receipt=RECEIPT, root=update_app.ROOT, status=update_app.board_status,
              load=update_app.load_release, activate=update_app.install_verified, resume=update_app.resume_active):
    # Claim also resumes a job whose last HTTP response or local process was lost.
    job = api.claim()
    if job is None:
        receipt.unlink(missing_ok=True)
        return
    install_id = job['installId']
    if not isinstance(install_id, str) or not ID.fullmatch(install_id):
        raise ValueError('Invalid installation ID')
    identity = [install_id, job.get('releaseId'), job.get('sha256')]
    try:
        prior = json.loads(receipt.read_text(encoding='utf8'))
    except FileNotFoundError:
        prior = None
    if prior and prior['identity'] == identity:
        api.report(install_id, prior['report'])
        return

    def finish(report):
        save_receipt(receipt, {'identity': identity, 'report': report})
        api.report(install_id, report)

    try:
        https_url(job.get('artifactUrl'))
        if not valid_job(job):
            raise ValueError('Incompatible package')
    except ValueError:
        return finish({'status': 'failed', 'error': 'Unsupported Aura runtime release or artifact URL.'})
    if job['status'] not in ('claimed', 'downloading', 'starting'):
        raise ValueError('Unexpected platform job status')
    state = status()
    already_active = confirmed(job, state)
    if not already_active and state.get('active_digest') == job['sha256']:
        if (state.get('build_id'), state.get('version')) != (job['appId'], job['version']):
            return finish({'status': 'failed', 'error': 'Installed package differs from the requested app or version.'})
        try:
            already_active = resume(root, job['sha256'], status)
        except update_app.KioskRolledBack:
            return finish({'status': 'rolled_back', 'error': 'Kiosk startup failed; previous release selected.'})
    if not already_active:
        if job['status'] == 'claimed':
            api.report(install_id, {'status': 'downloading'})
        try:
            manifest, files = load(job['artifactUrl'], job['sha256'])
            if (manifest.get('id'), manifest.get('version')) != (job['appId'], job['version']):
                raise ValueError('Package manifest does not match the requested app and version')
        except urllib.error.HTTPError as exc:
            if exc.code >= 500 or exc.code in (408, 425, 429):
                raise
            return finish({'status': 'failed', 'error': 'Artifact server rejected download.'})
        except (ValueError, KeyError, TypeError):
            return finish({'status': 'failed', 'error': 'Package identity, digest or format validation failed.'})
        if job['status'] != 'starting':
            api.report(install_id, {'status': 'starting'})
        try:
            activate(root, manifest, files, job['sha256'], status)
        except update_app.KioskRolledBack:
            return finish({'status': 'rolled_back', 'error': 'Kiosk startup failed; previous release selected.'})
        except ValueError:
            return finish({'status': 'failed', 'error': 'Device could not activate the selected release.'})
    state = status()
    if not confirmed(job, state):
        # Local activation may be complete while the kiosk is still coming up after a reboot.
        return
    finish({'status': 'succeeded', 'version': state['version'], 'sha256': state['kiosk_loaded_digest']})


def main():
    if not CONFIG.exists():
        return
    if os.geteuid() == 0 or b'rv1126b' not in Path('/proc/device-tree/compatible').read_bytes().lower():
        raise SystemExit('An unprivileged Aura runtime on RV1126B is required')
    api = PlatformAPI(*read_config(CONFIG))
    delay = 5
    while True:
        try:
            poll_once(api)
            delay = 5
        except (OSError, ValueError, KeyError, TypeError, http.client.HTTPException) as exc:
            # Never write bearer credentials, signed artifact URLs or response bodies to the journal.
            print('Platform device poll deferred (' + type(exc).__name__ + ')', file=sys.stderr, flush=True)
            delay = min(60, delay * 2)
        time.sleep(delay)


if __name__ == '__main__':
    main()
