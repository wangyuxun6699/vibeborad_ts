"""Exercise Aura v1 requests, durable delivery receipts and real directory switches offline."""
import hashlib
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
import urllib.error
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'hardware/rv1126b/runtime'))
import platform_device as device
import update_app


class Transport:
    def __init__(self, job, token):
        self.job = job
        self.token = token
        self.reports = []
        self.drop_terminal = False

    def open(self, req, timeout):
        assert req.full_url.startswith('https://platform.example/api/v1/device/jobs/')
        assert req.method == 'POST' and req.get_header('Authorization') == 'Bearer ' + self.token
        assert 'Authorization' in req.unredirected_hdrs and timeout > 0
        payload = json.loads(req.data)
        if urlsplit(req.full_url).path.endswith('/claim'):
            return io.BytesIO(json.dumps({'job': self.job}).encode())
        assert req.full_url.endswith('/job-1/report')
        self.reports.append(payload)
        if payload['status'] in ('succeeded', 'failed', 'rolled_back'):
            if self.drop_terminal:
                self.drop_terminal = False
                raise urllib.error.URLError('temporary disconnect')
            self.job = None
        else:
            self.job['status'] = payload['status']
        return io.BytesIO(b'{"install":{}}')


class AgentTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.bootstrap = self.root / 'releases/bootstrap'
        self.bootstrap.mkdir(parents=True)
        (self.root / 'app').mkdir()
        self.active = self.root / 'app/static'
        self.active.symlink_to(self.bootstrap)
        self.receipt = self.root / 'receipt.json'
        self.package = self.root / 'arcade.json'
        self.package.write_text(json.dumps({'format': 'vibeboard.web-app.v1', 'manifest': {
            'id': 'arcade', 'version': '1.0.0', 'boardId': update_app.BOARD},
            'files': {'app.js': '', 'style.css': '', 'index.html': '<head></head>'}}))
        self.digest = hashlib.sha256(self.package.read_bytes()).hexdigest()
        self.job = {'installId': 'job-1', 'releaseId': 'rel-1', 'appId': 'arcade', 'status': 'claimed',
                    'boardId': update_app.BOARD, 'kind': 'runtime', 'version': '1.0.0',
                    'sha256': self.digest, 'artifactUrl': 'https://cdn.example/release'}
        self.token = 'test-only-device'
        self.net = Transport(self.job, self.token)
        self.api = device.PlatformAPI('https://platform.example/api/v1/', self.token, self.net)
        self.loaded = None
        self.downloads = 0
        self.kiosk_failure = False

    def status(self):
        path = self.active / 'manifest.json'
        manifest = json.loads(path.read_text()) if path.exists() else {}
        return {'board': {'id': update_app.BOARD}, 'build_id': manifest.get('id'),
                'version': manifest.get('version'), 'active_digest': manifest.get('sha256'),
                'kiosk_loaded_digest': self.loaded}

    def fetch(self, url, digest):
        self.assertEqual(url, self.job['artifactUrl'])
        self.downloads += 1
        return update_app.load_release(str(self.package), digest)

    def confirm(self, digest, status):
        if self.kiosk_failure:
            raise ValueError('kiosk did not load')
        self.assertEqual(status()['active_digest'], digest)
        self.loaded = digest

    def poll(self, fetch=None):
        def activate(root, manifest, files, digest, status):
            return update_app.install_verified(root, manifest, files, digest, status, self.confirm)

        def resume(root, digest, status):
            return update_app.resume_active(root, digest, status, self.confirm)

        device.poll_once(self.api, self.receipt, self.root, self.status, fetch or self.fetch, activate, resume)

    def test_success_http_flow_and_private_receipt(self):
        self.poll()
        reports = self.net.reports
        self.assertEqual([r['status'] for r in reports], ['downloading', 'starting', 'succeeded'])
        self.assertEqual(reports[-1], {'status': 'succeeded', 'version': '1.0.0', 'sha256': self.digest})
        self.assertNotIn(self.token, self.receipt.read_text())
        self.assertEqual(self.receipt.stat().st_mode & 0o077, 0)
        self.poll()
        self.assertFalse(self.receipt.exists())
        self.assertEqual(self.downloads, 1)
        self.assertEqual(self.api.base, device.PlatformAPI('https://platform.example', self.token).base)

    def test_resume_after_activation_without_downloading(self):
        # The process died after the durable symlink switch, before the kiosk or cloud acknowledged.
        manifest, files = update_app.load_release(str(self.package), self.digest)
        update_app.install_verified(self.root, manifest, files, self.digest, self.status, lambda *_: None)
        self.job['status'] = 'starting'
        self.poll()
        self.assertEqual(self.downloads, 0)
        self.assertEqual(self.net.reports[0]['status'], 'succeeded')
        self.assertEqual((self.root / 'app/previous').resolve(), self.bootstrap)

    def test_failed_kiosk_restores_and_replays_terminal_receipt(self):
        self.kiosk_failure = True
        self.net.drop_terminal = True
        with self.assertRaises(urllib.error.URLError):
            self.poll()
        self.assertEqual(self.active.resolve(), self.bootstrap)
        self.poll()
        self.assertEqual([r['status'] for r in self.net.reports[-2:]], ['rolled_back', 'rolled_back'])
        self.assertEqual(self.downloads, 1)

    def test_digest_and_catalog_identity_fail_before_activation(self):
        for field, value in [('version', '2.0.0'), ('sha256', 'd' * 64)]:
            with self.subTest(field=field):
                self.net.job = dict(self.job, **{field: value})
                self.receipt.unlink(missing_ok=True)
                self.poll()
                self.assertEqual(self.net.reports[-1]['status'], 'failed')
                self.assertEqual(self.active.resolve(), self.bootstrap)

    def test_network_failure_keeps_job_available(self):
        def offline(*args):
            raise urllib.error.URLError('offline')
        with self.assertRaises(urllib.error.URLError):
            self.poll(offline)
        self.assertEqual(self.job['status'], 'downloading')
        self.assertFalse(self.receipt.exists())
        self.poll()
        self.assertEqual([r['status'] for r in self.net.reports], ['downloading', 'starting', 'succeeded'])

    def test_native_and_insecure_or_local_artifacts_never_execute(self):
        for field, value in [('kind', 'native'), ('boardId', 'other'), ('artifactUrl', 'file:///local'),
                             ('artifactUrl', 'http://cdn.example/file')]:
            with self.subTest(value=value):
                self.net.job = dict(self.job, **{field: value})
                self.receipt.unlink(missing_ok=True)
                self.poll()
                self.assertEqual(self.net.reports[-1]['status'], 'failed')
        self.assertEqual(self.downloads, 0)
        self.assertEqual(self.active.resolve(), self.bootstrap)

    def test_configuration_permissions_and_redirects(self):
        config = self.root / 'config'
        config.write_text(json.dumps({'platformUrl': 'https://platform.example/api/v1/', 'deviceToken': self.token}))
        config.chmod(0o600)
        self.assertEqual(device.read_config(config), ('https://platform.example/api/v1', self.token))
        config.chmod(0o644)
        with self.assertRaises(ValueError):
            device.read_config(config)
        alias = self.root / 'symlink'
        alias.symlink_to(config)
        with self.assertRaises(OSError):
            device.read_config(alias)
        self.assertIsNone(device.NoRedirects().redirect_request(None, None, 307, '', {}, 'https://other.example'))


if __name__ == '__main__':
    unittest.main()
