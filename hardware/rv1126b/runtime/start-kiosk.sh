#!/bin/sh
set -eu
export DISPLAY=:0 XAUTHORITY=/run/vibeboard/Xauthority TZ=Asia/Shanghai
for i in 1 2 3 4 5 6 7 8 9 10; do
    if xdpyinfo >/dev/null 2>&1 && curl -fsS http://127.0.0.1:8765/api/status >/dev/null; then break; fi
    sleep 1
done
xdpyinfo >/dev/null
openbox &
WM_PID=$!
trap 'kill "$WM_PID" 2>/dev/null || true' EXIT INT TERM
xset s off
xset -dpms || true
chromium --ozone-platform=x11 --disable-gpu --no-first-run --no-default-browser-check \
  --disable-background-networking --disable-component-update --disable-features=Translate \
  --lang=zh-CN --password-store=basic --user-data-dir=/userdata/vibeboard/browser-profile \
  --window-size=640,480 --window-position=0,0 --force-device-scale-factor=1 \
  --kiosk http://127.0.0.1:8765/__kiosk
