"""Package ESP-IDF fleet receiver images and the native OTA artifact."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess


TARGETS = {
    "esp32": "ESP32",
    "esp32s2": "ESP32-S2",
    "esp32s3": "ESP32-S3",
    "esp32c2": "ESP32-C2",
    "esp32c3": "ESP32-C3",
    "esp32c6": "ESP32-C6",
    "szpi_esp32s3": "立创实战派 ESP32-S3",
}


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
    subprocess.run([
        "idf.py", "-B", str(build), f"-DIDF_TARGET={target}", f"-DSDKCONFIG={build}/sdkconfig",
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
    if b"VIBEBOARD_WIFI1 BEGIN" not in app:
        raise ValueError("No USB Wi-Fi scanner in release")
    output.mkdir(parents=True, exist_ok=True)
    files = []
    for address, name in flash["flash_files"].items():
        data = (build / name).read_bytes()
        offset = int(address, 0)
        if offset == 0x9000 or not data:
            raise ValueError("A receiver bundle must leave the private NVS slot empty")
        filename = f"{offset:06x}.bin"
        files.append({"name": filename, "offset": offset, "size": len(data),
                      "sha256": hashlib.sha256(data).hexdigest()})
        (output / filename).write_bytes(data)
    (output / "app-ota.bin").write_bytes(app)
    manifest = {"boardId": board, "name": TARGETS[board], "target": target, "transport": "wifi",
                "version": args.version, "wifiSetup": "usb-scan-v1", "flashSettings": {"flashMode": settings["flash_mode"],
                "flashFreq": settings["flash_freq"], "flashSize": settings["flash_size"].upper()},
                "files": sorted(files, key=lambda file: file["offset"])}
    (output / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf8")


if __name__ == "__main__":
    main()
