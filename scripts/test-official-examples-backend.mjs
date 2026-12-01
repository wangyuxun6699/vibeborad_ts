import assert from 'node:assert/strict'
import { readFile, writeFile, mkdtemp, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { spawnSync } from 'node:child_process'

const tmp = await mkdtemp(join(tmpdir(), 'vibeboard-backend-examples-'))
const serverSource = new URL('../backend/compiler-service/server.py', import.meta.url)
const serverTarget = join(tmp, 'server.py')
await mkdir(dirname(serverTarget), { recursive: true })
await writeFile(serverTarget, await readFile(serverSource, 'utf8'))

const py = `
import json
import os
import pathlib
import tempfile
import sys
import types

flask = types.ModuleType("flask")
class Flask:
    def __init__(self, name): pass
    def route(self, *args, **kwargs):
        def deco(fn): return fn
        return deco
flask.Flask = Flask
flask.request = types.SimpleNamespace(get_json=lambda force=False: {})
flask.Response = lambda *args, **kwargs: None
flask.jsonify = lambda obj=None, **kwargs: obj if obj is not None else kwargs
flask.send_file = lambda *args, **kwargs: None
sys.modules["flask"] = flask

os.environ["EXAMPLES_DIR"] = r"${tmp}/examples"
os.environ["OTA_RECEIVER_DIR"] = r"${tmp}/ota_receiver"
os.environ["BLE_OTA_RECEIVER_DIR"] = r"${tmp}/ble_ota_receiver"
os.environ["DEFAULT_OTA_WIFI_SSID"] = "fixture-network"
os.environ["DEFAULT_OTA_WIFI_PASSWORD"] = "fixture-password"
import server

root = pathlib.Path(os.environ["EXAMPLES_DIR"])
(root / "01-boot_key" / "main").mkdir(parents=True)
(root / "01-boot_key" / "CMakeLists.txt").write_text("project(boot_key)")
(root / "01-boot_key" / "main" / "main.c").write_text("void app_main(void){}")
(root / "bad").mkdir()

examples = server.list_official_examples()
assert len(examples) == 1, examples
assert examples[0]["id"] == "01-boot_key", examples
assert examples[0]["fileCount"] == 2, examples

assert server.official_example_path("01-boot_key").name == "01-boot_key"
for bad in ["../01-boot_key", "01 boot", "/tmp/x", "bad"]:
    try:
        server.official_example_path(bad)
    except ValueError:
        pass
    else:
        raise AssertionError("expected ValueError for " + bad)

ota_root = pathlib.Path(os.environ["OTA_RECEIVER_DIR"])
(ota_root / "main").mkdir(parents=True)
(ota_root / "CMakeLists.txt").write_text("project(vibeboard_ota_receiver)")
(ota_root / "main" / "vibeboard_wifi_config.h").write_text("#pragma once")
(ota_root / "main" / "main.c").write_text("void app_main(void){}")
build_dir = pathlib.Path(tempfile.mkdtemp()) / "build"
server.create_ota_receiver_project(build_dir, "MyWiFi", "pa\\\"ss", "dev-01", "token-01", "https://example.com")
cfg = (build_dir / "main" / "vibeboard_wifi_config.h").read_text()
assert 'VIBEBOARD_WIFI_SSID "MyWiFi"' in cfg, cfg
assert 'VIBEBOARD_WIFI_PASSWORD "pa\\\\\\"ss"' in cfg, cfg
assert 'VIBEBOARD_DEVICE_ID "dev-01"' in cfg, cfg
assert 'VIBEBOARD_DEVICE_TOKEN "token-01"' in cfg, cfg
assert 'VIBEBOARD_SERVER_URL "https://example.com"' in cfg, cfg
default_build_dir = pathlib.Path(tempfile.mkdtemp()) / "build"
default_agent = server.create_ota_receiver_project(default_build_dir, "", None, "", "", "")
default_cfg = (default_build_dir / "main" / "vibeboard_wifi_config.h").read_text()
assert 'VIBEBOARD_WIFI_SSID "fixture-network"' in default_cfg, default_cfg
assert 'VIBEBOARD_WIFI_PASSWORD "fixture-password"' in default_cfg, default_cfg
assert default_agent["deviceId"] == "szpi-s3-ota-receiver", default_agent
assert default_agent["deviceToken"] == "vibeboard-ota-receiver", default_agent

ble_root = pathlib.Path(os.environ["BLE_OTA_RECEIVER_DIR"])
(ble_root / "main").mkdir(parents=True)
(ble_root / "CMakeLists.txt").write_text("project(vibeboard_ble_ota_receiver)")
(ble_root / "main" / "main.c").write_text("void app_main(void){}")
ble_build_dir = pathlib.Path(tempfile.mkdtemp()) / "ble-build"
cache_status, ble_info = server.prepare_cached_ble_ota_receiver(ble_build_dir)
assert cache_status == "cache-created", cache_status
assert (ble_build_dir / "CMakeLists.txt").exists()
assert ble_info["deviceName"] == "ESP32-Vibe-OTA", ble_info
assert ble_info["protocol"] == "vibeboard-ble-ota-v1", ble_info

partial_build_dir = pathlib.Path(tempfile.mkdtemp()) / "partial-build"
(partial_build_dir / "build").mkdir(parents=True)
(partial_build_dir / "CMakeLists.txt").write_text("project(vibeboard_ble_ota_receiver)")
(partial_build_dir / "build" / "ota_data_initial.bin").write_bytes(b"not-app")
assert server.find_app_binary(partial_build_dir) is None
(partial_build_dir / "build" / "vibeboard_ble_ota_receiver.bin").write_bytes(b"app")
assert server.find_app_binary(partial_build_dir).name == "vibeboard_ble_ota_receiver.bin"
assert server.flash_bundle(partial_build_dir)["flashError"]

flash_output = partial_build_dir / "build"
manifest = {
    "extra_esptool_args": {"chip": "esp32s3", "stub": True},
    "flash_settings": {"flash_mode": "dio", "flash_freq": "80m", "flash_size": "16MB"},
    "bootloader": {"offset": "0x0", "file": "bootloader.bin"},
    "partition-table": {"offset": "0xc000", "file": "partitions.bin"},
    "app": {"offset": "0x20000", "file": "custom-app.bin"},
    "flash_files": {
        "0x20000": "custom-app.bin", "0x0": "bootloader.bin",
        "0xc000": "partitions.bin", "0x310000": "storage.bin",
    },
}
for filename in manifest["flash_files"].values():
    (flash_output / filename).write_bytes(b"firmware segment")
manifest_path = flash_output / "flasher_args.json"
manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
bundle = server.flash_bundle(partial_build_dir)
assert [file["offset"] for file in bundle["flashFiles"]] == [0, 0xc000, 0x20000, 0x310000], bundle
assert bundle["flashSettings"] == {"flashMode": "dio", "flashFreq": "80m", "flashSize": "16MB"}
(flash_output / "storage.bin").unlink()
assert "missing flash file" in server.flash_bundle(partial_build_dir)["flashError"]
manifest["extra_esptool_args"]["chip"] = "esp32"
manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
assert "ESP32-S3" in server.flash_bundle(partial_build_dir)["flashError"]

print("official examples backend tests passed")
`

function runPython(command) {
  return spawnSync(command, ['-c', py], {
    cwd: tmp,
    encoding: 'utf8',
    env: { ...process.env, PYTHONPATH: tmp },
  })
}

let result = runPython('python3')
if (result.error?.code === 'ENOENT' || (result.status !== 0 && !result.stdout && !result.stderr)) {
  result = runPython('python')
}

assert.equal(result.status, 0, result.stderr || result.stdout)
assert.match(result.stdout, /official examples backend tests passed/)
console.log('official examples backend tests passed')
