"""Verify the first-flash files as packaged and write the website's board catalog."""
import argparse
import hashlib
import json
from pathlib import Path


MODELS = (
    "szpi_esp32s3", "esp32", "esp32s2", "esp32s3", "esp32c2", "esp32c3", "esp32c6",
    "sf32lb52-lchspi-ulp", "sf32lb52-lcd_n16r8", "sf32lb52-nano_a128r16",
)


def verify(directory, model):
    manifest = json.loads((directory / "manifest.json").read_text(encoding="utf8"))
    if manifest["boardId"] != model or manifest["version"] != "1.0.0":
        raise ValueError("Unexpected first flash identity: " + model)
    files = manifest["files"]
    if len(files) < 2 or len({entry["name"] for entry in files}) != len(files):
        raise ValueError("Incomplete or duplicate flash entries: " + model)
    for entry in files:
        path = (directory / entry["name"]).resolve()
        if not path.is_relative_to(directory):
            raise ValueError("Invalid flash path: " + entry["name"])
        data = path.read_bytes()
        if not data or len(data) != entry["size"] or hashlib.sha256(data).hexdigest() != entry["sha256"]:
            raise ValueError("Corrupt flash image: " + str(path))
    board = {"id": model, "name": manifest["name"], "target": manifest["target"], "transport": manifest["transport"]}
    if manifest["transport"] == "wifi":
        board["flashSize"] = manifest["flashSettings"]["flashSize"]
    elif manifest["transport"] == "pan":
        board["baudRate"] = 1000000
        board["browserFlash"] = manifest["memory"] == "NOR"
        if not board["browserFlash"] and not (directory / "vendor-first-flash.zip").is_file():
            raise ValueError("Missing vendor first flash package: " + model)
    else:
        raise ValueError("Invalid transport: " + model)
    return board


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--available-only", action="store_true", help="Catalog only bundled models for a local checkout")
    args = parser.parse_args()
    root = args.directory.resolve()
    models = [m for m in MODELS if not args.available_only or (root / m / "manifest.json").is_file()]
    if not models:
        parser.error("No first-flash manifests found")
    catalog = {"boards": [verify(root / model, model) for model in models]}
    temp = root / "catalog.pending.json"
    temp.write_text(json.dumps(catalog, indent=2, ensure_ascii=False) + "\n", encoding="utf8")
    temp.chmod(0o644)
    temp.replace(root / "catalog.json")
    print(f"Verified {len(catalog['boards'])} first-flash packages")


if __name__ == "__main__":
    main()
