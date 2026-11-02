#!/usr/bin/env python3
"""Local preview adapter. Only submit trusted source code; this is not a C sandbox."""
import base64
import os
import shutil
from flask import Flask, request, jsonify
from preview_core import LVGL_SOURCE_DIR, LVGL_PREVIEW_RUNNER_DIR, LVGL_PREVIEW_MODE, preview_peripherals
from render import render_request

app = Flask(__name__)
app.config['MAX_CONTENT_LENGTH'] = 2 * 1024 * 1024


@app.get('/preview/lvgl/status')
def status():
    checks = {
        'lvgl': (LVGL_SOURCE_DIR/'lvgl.h').exists(),
        'runner': (LVGL_PREVIEW_RUNNER_DIR/'runner.c').exists(),
        'compiler': shutil.which(os.environ.get('CC', 'gcc')) is not None,
    }
    return jsonify(mode=LVGL_PREVIEW_MODE, realPreviewReady=all(checks.values()),
                   checks=checks, sourceMode='portable-lvgl-application-source',
                   firmwareVerified=False)


@app.post('/preview/lvgl')
def preview():
    data = request.get_json()
    if not isinstance(data, dict):
        return jsonify(status='failure', summary='JSON object required'), 400
    try:
        png, result = render_request(data)
        return jsonify(**result, screenshotPng=base64.b64encode(png).decode(),
                       peripherals=preview_peripherals(data.get('selectedSkills', []), data.get('manifest') or {}))
    except ValueError as error:
        return jsonify(status='failure', category='preview-contract-missing', summary=str(error)), 400
    except Exception as error:
        return jsonify(status='failure', category='preview-render-failed', summary=str(error)), 500


if __name__ == '__main__':
    app.run(host='127.0.0.1', port=int(os.environ.get('LVGL_PREVIEW_PORT','8780')), debug=False)
