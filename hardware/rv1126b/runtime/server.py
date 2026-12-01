#!/usr/bin/env python3
"""Luckfox Aura HAL. Loopback only; Python stdlib + ALSA, no shell commands from apps."""
import collections
import glob
import json
import math
import os
from pathlib import Path
import select
import socket
import struct
import subprocess
import threading
import time
import urllib.parse
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import wave

ROOT = Path(os.environ.get('VIBEBOARD_ROOT', '/userdata/vibeboard'))
STATIC = ROOT / 'app/static'
MEDIA = ROOT / 'audio'
MEDIA.mkdir(parents=True, exist_ok=True)
ALSA = 'plughw:0,0'


def command(args):
    try:
        return subprocess.check_output(args, text=True, stderr=subprocess.DEVNULL, timeout=2).strip()
    except (OSError, subprocess.SubprocessError):
        return ''


def read(path, default=''):
    try:
        return Path(path).read_text().strip()
    except OSError:
        return default


class Inputs:
    def __init__(self):
        self.lock = threading.Lock()
        self.events = collections.deque(maxlen=64)
        self.seq = 0
        self.device = None
        self.error = None
        threading.Thread(target=self.listen, daemon=True).start()

    def listen(self):
        # Resolve by device name, not an unstable event number. Never EVIOCGRAB.
        while True:
            try:
                names = glob.glob('/sys/class/input/event*/device/name')
                path = next(p for p in names if read(p) == 'adc-keys')
                self.device = '/dev/input/' + Path(path).parents[1].name
                with open(self.device, 'rb', buffering=0) as fd:
                    self.error = None
                    event = struct.Struct('@llHHi')
                    while True:
                        data = fd.read(event.size)
                        if len(data) != event.size:
                            raise OSError('input disconnected')
                        _, _, kind, code, value = event.unpack(data)
                        if kind == 1 and code == 102 and value == 1:
                            with self.lock:
                                self.seq += 1
                                self.events.append({'seq': self.seq, 'key': 'KEY1', 'code': code,
                                                    'source': 'adc-keys', 'at': time.time()})
            except (OSError, StopIteration) as exc:
                self.error = str(exc) or 'adc-keys unavailable'
                time.sleep(2)

    def status(self, after=0):
        with self.lock:
            return {'ok': self.error is None and self.device is not None, 'device': self.device,
                    'error': self.error, 'seq': self.seq, 'events': [e for e in self.events if e['seq'] > after],
                    'physical': {'KEY1': 'adc-keys KEY_HOME (102)'},
                    'virtual': ['KEY1', 'KEY2', 'KEY3'], 'touch': 'Goodix GT911 via Xorg/libinput'}


class Audio:
    def __init__(self):
        self.lock = threading.Lock()
        self.proc = None
        self.mode = 'idle'
        self.last = None
        self.log = MEDIA / 'last.log'
        self.recording = MEDIA / 'recording.wav'
        self.tone = MEDIA / 'tone.wav'
        with wave.open(str(self.tone), 'wb') as w:
            w.setparams((2, 2, 48000, 0, 'NONE', 'not compressed'))
            # Short 4% full-scale test tone; no mixer changes.
            w.writeframes(b''.join(struct.pack('<hh', *(2 * [int(1300 * math.sin(2 * math.pi * 440 * i / 48000))])) for i in range(12000)))

    def update(self):
        if self.proc and self.proc.poll() is not None:
            self.last = {'operation': self.mode, 'exit_code': self.proc.returncode,
                         'error': read(self.log)[-1000:] if self.proc.returncode else None}
            if self.mode == 'record' and self.proc.returncode == 0:
                try:
                    with wave.open(str(self.recording), 'rb') as w:
                        frames = w.readframes(w.getnframes())
                        values = struct.unpack('<' + 'h' * (len(frames) // 2), frames)
                        self.last.update(duration=w.getnframes() / w.getframerate(),
                                         sample_rate=w.getframerate(), channels=w.getnchannels(),
                                         peak=max(map(abs, values), default=0),
                                         rms=round(math.sqrt(sum(v*v for v in values) / max(1, len(values))), 2))
                except (wave.Error, OSError) as exc:
                    self.last['error'] = str(exc)
            self.proc = None
            self.mode = 'idle'

    def status(self):
        with self.lock:
            self.update()
            return {'ok': True, 'mode': self.mode, 'device': ALSA,
                    'playback_available': Path('/dev/snd/pcmC0D0p').exists(),
                    'capture_available': Path('/dev/snd/pcmC0D0c').exists(),
                    'recording_available': self.recording.exists(), 'last': self.last}

    def action(self, action, body):
        with self.lock:
            self.update()
            if action == 'stop':
                if self.proc:
                    self.proc.terminate()
                    try:
                        self.proc.wait(timeout=2)
                    except subprocess.TimeoutExpired:
                        self.proc.kill()
                        self.proc.wait()
                    self.update()
                return {'ok': True, 'mode': 'idle'}
            if self.proc:
                raise ValueError('audio busy; stop the current operation first')
            if action == 'record':
                duration = body.get('duration', 3)
                if isinstance(duration, bool) or not isinstance(duration, (int, float)) or not math.isfinite(duration) or not 1 <= duration <= 15:
                    raise ValueError('duration must be 1..15 seconds')
                args = ['arecord', '-q', '-D', ALSA, '-f', 'S16_LE', '-r', '16000', '-c', '2', '-d', str(int(duration)), str(self.recording)]
            elif action == 'play':
                # Fixed sources only. Generated code cannot read arbitrary files or fetch URLs.
                source = body.get('source', 'recording' if self.recording.exists() else 'tone')
                if source not in ('tone', 'recording'):
                    raise ValueError('source must be tone or recording')
                filename = self.tone if source == 'tone' else self.recording
                if not filename.exists():
                    raise ValueError('no completed recording')
                args = ['aplay', '-q', '-D', ALSA, str(filename)]
            else:
                raise ValueError('unknown audio operation')
            with self.log.open('w') as out:
                self.proc = subprocess.Popen(args, stdout=out, stderr=out)
            self.mode = action
            # Surface immediate driver failures rather than claiming playback succeeded.
            time.sleep(0.08)
            self.update()
            return {'ok': not (self.last and self.mode == 'idle' and self.last.get('exit_code')),
                    'mode': self.mode, 'last': self.last}


inputs = Inputs()
audio = Audio()
kiosk_loaded_revision = None
network_cache = {'at': 0, 'value': {}}


def current_release():
    try:
        stamp = STATIC.lstat().st_ctime_ns
        manifest = json.loads((STATIC / 'manifest.json').read_text())
        return {'id': manifest.get('id'), 'version': manifest.get('version'),
                'sha256': manifest.get('sha256'), 'revision': str(stamp)}
    except (OSError, ValueError):
        return {}


def status():
    release = current_release()
    mem = {k: int(v.split()[0]) for k, v in (line.split(':', 1) for line in read('/proc/meminfo').splitlines())}
    if time.monotonic() - network_cache['at'] > 10:
        try:
            addresses = json.loads(command(['ip', '-j', '-4', 'addr', 'show', 'wlan0']) or '[]')
            ips = [a['local'] for n in addresses for a in n.get('addr_info', [])]
        except (ValueError, KeyError):
            ips = []
        network_cache.update(at=time.monotonic(), value={'interface': 'wlan0', 'ipv4': ips})
    return {'ok': True, 'connected': True, 'mode': 'executed_on_board', 'hostname': socket.gethostname(),
            'board': {'id': 'rv1126b-aura', 'chip': 'RV1126B', 'model': 'Luckfox Aura'},
            'build_id': release.get('id'), 'version': release.get('version'),
            'active_digest': release.get('sha256'),
            'kiosk_loaded_digest': release.get('sha256') if release.get('revision') == kiosk_loaded_revision else None,
            'cpu_temp_c': float(read('/sys/class/thermal/thermal_zone0/temp', '0')) / 1000,
            'loadavg': list(os.getloadavg()), 'memory': {'total_kb': mem.get('MemTotal'), 'available_kb': mem.get('MemAvailable')},
            'network': network_cache['value'], 'uptime_s': float(read('/proc/uptime', '0 0').split()[0]),
            'services': {'api': 'active'},
            'display': {'physical': [640, 480], 'viewport': [480, 360], 'offset': [80, 60], 'touch': True},
            'input': inputs.status(), 'audio': audio.status(),
            'capabilities': {'status': True, 'display': True, 'touch': True, 'adc_key': True,
                             'audio': True, 'gpio_write': False, 'camera_api': False, 'npu_api': False}}


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(STATIC), **kwargs)

    def log_request(self, code="-", size="-"):
        if str(code).startswith(("4", "5")):
            super().log_request(code, size)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        super().end_headers()

    def json(self, value, code=200):
        data = json.dumps(value, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        url = urllib.parse.urlsplit(self.path)
        if url.path == '/api/kiosk/release':
            return self.json(current_release())
        if url.path == '/api/status':
            return self.json(status())
        if url.path == '/api/audio/status':
            return self.json(audio.status())
        if url.path == '/api/input/status':
            try:
                after = max(0, int(urllib.parse.parse_qs(url.query).get('after', ['0'])[0]))
            except ValueError:
                return self.json({'ok': False, 'error': 'invalid sequence'}, 400)
            return self.json(inputs.status(after))
        if url.path.startswith('/api/'):
            return self.json({'ok': False, 'error': 'unsupported hardware API'}, 404)
        if url.path == '/__kiosk':
            data = (Path(__file__).parent / 'kiosk.html').read_bytes()
            self.send_response(200)
            self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            return self.wfile.write(data)
        # Prevent serving deployment source, hidden files, directories, or symlinks escaping static.
        requested = Path(self.translate_path(self.path))
        try:
            requested.resolve().relative_to(STATIC.resolve())
        except ValueError:
            return self.send_error(403)
        if any(p.startswith('.') for p in Path(urllib.parse.unquote(url.path)).parts) or requested.suffix == '.py':
            return self.send_error(403)
        if requested.is_dir() and not (requested / 'index.html').exists():
            return self.send_error(403)
        super().do_GET()

    def do_POST(self):
        try:
            # Browser requests may only originate from this loopback service.
            origin = self.headers.get('Origin')
            if origin and origin not in ('http://127.0.0.1:8765', 'http://localhost:8765'):
                return self.json({'ok': False, 'error': 'origin denied'}, 403)
            size = int(self.headers.get('Content-Length', '0'))
            if not 0 <= size <= 4096:
                raise ValueError('invalid body size')
            if not self.headers.get('Content-Type', '').startswith('application/json'):
                raise ValueError('application/json required')
            body = json.loads(self.rfile.read(size) or b'{}')
            if not isinstance(body, dict):
                raise ValueError('JSON object required')
            path = urllib.parse.urlsplit(self.path).path
            if path == '/api/kiosk/loaded':
                global kiosk_loaded_revision
                digest = body.get('sha256')
                active = current_release()
                if not isinstance(digest, str) or len(digest) != 64 or digest != active.get('sha256') or body.get('revision') != active.get('revision'):
                    return self.json({'ok': False, 'error': 'release changed'}, 409)
                kiosk_loaded_revision = active['revision']
                return self.json({'ok': True})
            if path not in ('/api/audio/play', '/api/audio/record', '/api/audio/stop'):
                return self.json({'ok': False, 'error': 'unsupported hardware API'}, 404)
            self.json(audio.action(path.rsplit('/', 1)[1], body))
        except (ValueError, OSError) as exc:
            self.json({'ok': False, 'error': str(exc)}, 400)


if __name__ == '__main__':
    ThreadingHTTPServer(('127.0.0.1', 8765), Handler).serve_forever()
