"""Exercise Aura install and failure recovery without a board or a network."""
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

repo = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('update_app', repo / 'hardware/rv1126b/runtime/update_app.py')
updater = importlib.util.module_from_spec(spec)
spec.loader.exec_module(updater)


class ReleaseTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.bootstrap = self.root / 'releases/bootstrap'
        self.bootstrap.mkdir(parents=True)
        (self.root / 'app').mkdir()
        self.active = self.root / 'app/static'
        self.active.symlink_to(self.bootstrap)
        self.package = self.root / 'package.json'
        self.files = {'index.html': '<html><head></head></html>', 'style.css': '', 'app.js': ''}
        self.digest = self.pack(updater.BOARD)

    def pack(self, board):
        self.package.write_text(json.dumps({'format': 'vibeboard.web-app.v1',
            'manifest': {'id': 'arcade', 'boardId': board, 'version': '1'}, 'files': self.files}))
        return hashlib.sha256(self.package.read_bytes()).hexdigest()

    def install(self, digest, confirm=lambda *args: None, state=None):
        return updater.install(self.root, str(self.package), digest, lambda: state or {}, confirm)

    def test_switch_and_repeat_preserve_rollback(self):
        self.assertTrue(self.install(self.digest)['kiosk_loaded'])
        self.assertIn(self.digest, (self.active / 'index.html').read_text())
        retry = self.install(self.digest, state={'active_digest': self.digest, 'kiosk_loaded_digest': self.digest})
        self.assertEqual(retry['delivery'], 'already_current')
        self.assertEqual((self.root / 'app/previous').resolve(), self.bootstrap)

    def test_reject_invalid_releases_before_switch(self):
        with self.assertRaises(ValueError):
            self.install('0' * 64)
        with self.assertRaises(ValueError):
            self.install(self.pack('szpi_esp32s3'))
        self.files['other'] = 'extra'
        with self.assertRaises(ValueError):
            self.install(self.pack(updater.BOARD))
        self.assertEqual(self.active.resolve(), self.bootstrap)

    def test_restore_previous_if_kiosk_does_not_confirm(self):
        def timeout(*args):
            raise ValueError('kiosk offline')
        with self.assertRaisesRegex(ValueError, 'kiosk offline'):
            self.install(self.digest, confirm=timeout)
        self.assertEqual(self.active.resolve(), self.bootstrap)


if __name__ == '__main__':
    unittest.main()
