"""Generate the per-device NVS partition for first USB provisioning."""
import argparse
import csv
import getpass
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit


def generate(origin, ssid, wifi_pass, bearer, output):
    parts = urlsplit(origin)
    if (parts.scheme != "https" or not parts.hostname or parts.username or parts.password
            or parts.path or parts.query or parts.fragment or not origin.isascii() or len(origin) >= 256
            or any(ord(c) <= 32 or c == "\\" for c in origin)):
        raise ValueError("Supply an HTTPS origin without a path or credentials.")
    if not 1 <= len(ssid.encode()) <= 32 or not 8 <= len(wifi_pass.encode()) <= 64:
        raise ValueError("Check the SSID and WPA2 passphrase lengths.")
    if not 1 <= len(bearer) <= 512 or any(not 33 <= ord(c) <= 126 or c == "," for c in bearer):
        raise ValueError("Invalid device bearer.")
    if any(c in s for s in (ssid, wifi_pass) for c in "\r\n\0"):
        raise ValueError("Unsupported Wi-Fi configuration character.")
    generator = Path(os.environ["IDF_PATH"]) / "components/nvs_flash/nvs_partition_generator/nvs_partition_gen.py"
    with tempfile.TemporaryDirectory() as temp:
        private = Path(temp)
        config = private / "device.csv"
        with config.open("w", newline="", encoding="utf-8") as handle:
            rows = csv.writer(handle)
            rows.writerow(("key", "type", "encoding", "value"))
            rows.writerow(("vb_device", "namespace", "", ""))
            for key, value in (("origin", origin), ("ssid", ssid), ("wifi_pass", wifi_pass), ("bearer", bearer)):
                rows.writerow((key, "data", "string", value))
        built = private / "nvs.bin"
        result = subprocess.run([sys.executable, str(generator), "generate", str(config), str(built), "0x6000"],
                                cwd=private, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        if result.returncode or built.stat().st_size != 0x6000:
            raise RuntimeError("Private NVS generation failed. Check the active ESP-IDF Python environment.")
        payload = built.read_bytes()
        with os.fdopen(os.open(output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as handle:
            handle.write(payload)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--origin", required=True)
    parser.add_argument("--ssid", required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    generate(args.origin, args.ssid, getpass.getpass("Wi-Fi passphrase: "),
             getpass.getpass("Device bearer (hidden): "), args.out)
