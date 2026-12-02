"""Package ESP-IDF fleet receiver images and the native OTA artifact."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys


TARGETS = {
    "esp32": "ESP32",
    "esp32s2": "ESP32-S2",
    "esp32s3": "ESP32-S3",
    "esp32c2": "ESP32-C2",
    "esp32c3": "ESP32-C3",
    "esp32c6": "ESP32-C6",
    "szpi_esp32s3": "立创实战派 ESP32-S3",
}


def published_szpi_boot(files, build):
    directory = Path(__file__).resolve().parents[2] / "public/firmware/fleet/szpi_esp32s3"
    manifest = json.loads((directory / "manifest.json").read_text(encoding="utf8"))
    preserved = {}
    for offset in (0, 0x8000):
        entry = next(entry for entry in manifest["files"] if entry["offset"] == offset)
        data = (directory / entry["name"]).read_bytes()
        if len(data) != entry["size"] or hashlib.sha256(data).hexdigest() != entry["sha256"]:
            raise ValueError("Published SZPI boot files did not match their manifest")
        if offset == 0x8000 and data != (build / files[offset]).read_bytes():
            raise ValueError("New firmware changed the published SZPI partition table")
        preserved[offset] = data
    return preserved


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("board", choices=TARGETS)
    parser.add_argument("--project", type=Path, required=True)
    parser.add_argument("--build", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--version", default="1.0.0")
    parser.add_argument("--ota-only", action="store_true", help="Export only app-ota.bin into a new output directory")
    args = parser.parse_args()
    if not re.fullmatch(r"(?:0|[1-9][0-9]{0,5})(?:\.(?:0|[1-9][0-9]{0,5})){2}", args.version):
        parser.error("Use a numeric version such as 1.0.0")
    board = args.board
    generic = board != "szpi_esp32s3"
    target = board if generic else "esp32s3"
    build = args.build.resolve()
    project = args.project.resolve()
    defaults = project / ("sdkconfig.generic" if generic else "sdkconfig.defaults")
    idf = [sys.executable, str(Path(os.environ["IDF_PATH"]) / "tools" / "idf.py")] if os.environ.get("IDF_PATH") else ["idf.py"]
    subprocess.run([
        *idf, "-B", str(build), f"-DIDF_TARGET={target}", f"-DSDKCONFIG={build.as_posix()}/sdkconfig",
        f"-DSDKCONFIG_DEFAULTS={defaults}", f"-DVIBEBOARD_GENERIC_RECEIVER={'ON' if generic else 'OFF'}",
        f"-DPROJECT_VER={args.version}", "build",
    ], cwd=project, check=True)
    flash = json.loads((build / "flasher_args.json").read_text())
    if flash["extra_esptool_args"]["chip"] != target:
        raise ValueError("Unexpected ESP-IDF flash target")
    settings = flash["flash_settings"]
    if settings["flash_size"].upper() != ("4MB" if generic else "16MB"):
        raise ValueError("Unexpected flash capacity")
    app = (build / "vb_native_v1.bin").read_bytes()
    if f"VIBEBOARD-FLEET/1/{board}|".encode() not in app or app[48:80].split(b"\0", 1)[0] != args.version.encode():
        raise ValueError("Wrong fleet board or firmware version")
    output = args.output.resolve()
    if args.ota_only:
        output.mkdir(parents=True)
        (output / "app-ota.bin").write_bytes(app)
        return
    for marker in (b"VIBEBOARD_WIFI1 BEGIN", b"VB_WIFI_PROBE ", b"VB_WIFI_TEST "):
        if marker not in app:
            raise ValueError("Missing USB Wi-Fi setup protocol in release")
    scan_uuid = bytes.fromhex("62cf76db70ee5e9bd447f5d0b0a7985e")
    if not generic and (b"ble_pin" not in app or b"Device-%02X%02X%02X" not in app
                        or scan_uuid not in app or len(app) > 0x200000):
        raise ValueError("Invalid factory BluFi provisioning image")
    flash_files = {int(address, 0): name for address, name in flash["flash_files"].items()}
    # The browser's application-only USB updater checks the published SZPI boot bytes.
    preserved = published_szpi_boot(flash_files, build) if not generic else {}
    output.mkdir(parents=True, exist_ok=True)
    files = []
    for offset, name in flash_files.items():
        data = preserved.get(offset) or (build / name).read_bytes()
        if offset == 0x9000 or not data:
            raise ValueError("A receiver bundle must leave the private NVS slot empty")
        filename = f"{offset:06x}.bin"
        if not generic and offset == 0x10000:
            filename = f"factory-blufi-v1/010000-{hashlib.sha256(data).hexdigest()[:12]}.bin"
            (output / filename).parent.mkdir(exist_ok=True)
        files.append({"name": filename, "offset": offset, "size": len(data),
                      "sha256": hashlib.sha256(data).hexdigest()})
        (output / filename).write_bytes(data)
    (output / "app-ota.bin").write_bytes(app)
    manifest = {"boardId": board, "name": TARGETS[board], "target": target, "transport": "wifi",
                "version": args.version, "wifiSetup": "usb-verify-v1" if generic else "factory-blufi-v1", "flashSettings": {"flashMode": settings["flash_mode"],
                "flashFreq": settings["flash_freq"], "flashSize": settings["flash_size"].upper()},
                "files": sorted(files, key=lambda file: file["offset"])}
    (output / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf8")


if __name__ == "__main__":
    main()
