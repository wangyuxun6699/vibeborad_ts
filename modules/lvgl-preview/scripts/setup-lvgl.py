#!/usr/bin/env python3
"""Install the pinned public LVGL source archive; no chip SDK is required."""
import hashlib
import json
import urllib.request
import zipfile
from pathlib import Path

root = Path(__file__).resolve().parents[1]
metadata = json.loads((root / 'DEPENDENCIES.json').read_text())
vendor = root / '.vendor'
vendor.mkdir(exist_ok=True)
archive = vendor / 'lvgl-v8.3.11.zip'
if not archive.exists():
    partial = archive.with_suffix('.download')
    with urllib.request.urlopen(metadata['download_url'], timeout=120) as response:
        with partial.open('wb') as output:
            while chunk := response.read(1024 * 1024):
                output.write(chunk)
    partial.replace(archive)
actual = hashlib.sha256(archive.read_bytes()).hexdigest()
if actual != metadata['archiveSha256']:
    raise SystemExit(f'Archive checksum mismatch: {archive}. Remove that archive and retry.')
destination = (vendor / 'lvgl-8.3.11').resolve()
with zipfile.ZipFile(archive) as source:
    for entry in source.infolist():
        name = entry.filename
        if not (name.startswith('src/') or name in ('lvgl.h', 'lv_conf_template.h', 'LICENCE.txt', 'README.md', 'idf_component.yml')):
            continue
        if not (destination / name).resolve().is_relative_to(destination):
            raise SystemExit('Unsafe archive path')
        source.extract(entry, destination)
print(f'LVGL 8.3.11 source ready: {destination}')
