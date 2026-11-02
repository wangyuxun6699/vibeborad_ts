#!/usr/bin/env python3
"""Render a local, trusted LVGL C source request without any chip SDK or agent."""
import argparse
import hashlib
import json
from pathlib import Path
from preview_core import (
    normalize_viewport, validate_lvgl_preview_contract,
    render_lvgl_preview_with_fallback,
)


def render_request(data):
    files = data.get('projectFiles', {})
    if not isinstance(files, dict):
        raise ValueError('projectFiles must be an object')
    diagnostics = validate_lvgl_preview_contract(files)
    if diagnostics:
        raise ValueError(json.dumps(diagnostics, ensure_ascii=False))
    viewport = normalize_viewport(data.get('viewport'))
    png, renderer, diagnostics = render_lvgl_preview_with_fallback(
        files, data.get('selectedSkills', []), data.get('manifest') or {},
        viewport, data.get('interactions', []),
    )
    return png, {
        'status': 'success', 'renderer': renderer, 'viewport': viewport,
        'diagnostics': diagnostics, 'sha256': hashlib.sha256(png).hexdigest(),
        'sourceMode': 'portable-lvgl-application-source' if renderer == 'real-lvgl-8.3-headless' else 'semantic-intent',
        'interactionModel': 'fresh-process-last-tap',
        'firmwareVerified': False,
    }


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('request', type=Path)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    png, result = render_request(json.loads(args.request.read_text()))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_bytes(png)
    args.output.with_suffix('.json').write_text(json.dumps(result, ensure_ascii=False, indent=2)+'\n')
    print(json.dumps({'output':str(args.output), **result}, ensure_ascii=False))
