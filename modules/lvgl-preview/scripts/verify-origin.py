#!/usr/bin/env python3
"""Verify extracted files and function bodies against the recorded source hashes."""
import ast
import hashlib
import json
from pathlib import Path

root = Path(__file__).resolve().parents[1]
origin = json.loads((root / 'ORIGIN.json').read_text())
checked = 0
for item in origin['files']:
    path = root / item['target']
    if item['mode'] == 'function-body-unchanged':
        source = path.read_text()
        node = next(n for n in ast.parse(source).body if isinstance(n, ast.FunctionDef) and n.name == item['symbol'])
        content = ast.get_source_segment(source, node).encode()
    else:
        content = path.read_bytes()
    if hashlib.sha256(content).hexdigest() != item['sha256']:
        raise SystemExit(f'Changed extracted content: {item["target"]} {item.get("symbol", "")}')
    checked += 1
print(f'PASS: {checked} copied files / extracted functions match the origin manifest.')
