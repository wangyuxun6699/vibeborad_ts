"""Package a completed ESP32-S3 official example using ESP-IDF's flash manifest."""

import argparse
from hashlib import sha256
import json
from pathlib import Path, PurePosixPath
import re


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("build", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    build = args.build.resolve()
    flash = (build / "flasher_args.json").read_bytes()
    manifest = json.loads(flash)
    if manifest["extra_esptool_args"]["chip"] != "esp32s3":
        parser.error("Expected an ESP32-S3 build")
    images = [("flasher_args.json", flash)]
    for path in sorted(set(manifest["flash_files"].values())):
        if not re.fullmatch(r"(?:[\w.-]+/)*[\w.-]+\.bin", path) or ".." in PurePosixPath(path).parts:
            parser.error(f"Unexpected flash image path {path}")
        image = (build / path).resolve()
        if not image.is_relative_to(build) or not image.is_file() or not image.stat().st_size:
            parser.error(f"Missing flash image {path}")
        images.append((path, image.read_bytes()))
    integrity = {"boardId": "szpi_esp32s3", "toolchain": "ESP-IDF v5.4.4", "files": []}
    for name, data in images:
        target = args.destination / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        integrity["files"].append({"name": name, "size": len(data), "sha256": sha256(data).hexdigest()})
    (args.destination / "integrity.json").write_text(json.dumps(integrity, indent=2) + "\n", encoding="utf8")


if __name__ == "__main__":
    main()
