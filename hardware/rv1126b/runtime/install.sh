#!/bin/sh
# Run via ADB after uploading this directory to /userdata/vibeboard/runtime.
set -eu
ROOT=/userdata/vibeboard
test "$(id -u)" = 0
grep -aq rv1126b /proc/device-tree/compatible || { echo "RV1126B device tree required" >&2; exit 1; }
for cmd in Xorg chromium python3 aplay arecord xauth curl; do command -v "$cmd" >/dev/null; done
install -d -m 755 "$ROOT/setup" "$ROOT/app" "$ROOT/releases" "$ROOT/backups" "$ROOT/releases/bootstrap"
install -d -m 700 -o aura -g aura "$ROOT/browser-profile"
if [ ! -f "$ROOT/setup/fitness-original-state" ]; then
  systemctl is-enabled chiform-fitness.service >"$ROOT/setup/fitness-original-state" || true
fi
if [ ! -e "$ROOT/app/static" ]; then
  printf '%s\n' '<html><meta charset="utf-8"><body style="background:#071426;color:white">VibeBoard RV1126B — 等待部署</body></html>' >"$ROOT/releases/bootstrap/index.html"
  ln -s "$ROOT/releases/bootstrap" "$ROOT/app/static"
fi
test -L "$ROOT/app/static"
cp "$ROOT/runtime/start-kiosk.sh" "$ROOT/app/start-kiosk.sh"
chmod 755 "$ROOT/app/start-kiosk.sh"
chown -R aura:aura "$ROOT/app" "$ROOT/releases" "$ROOT/backups"
cp "$ROOT/runtime/"*.service /etc/systemd/system/
install -d /etc/chromium/policies/managed
install -m 644 "$ROOT/runtime/chromium-policy.json" /etc/chromium/policies/managed/vibeboard.json
systemctl daemon-reload
systemctl disable --now chiform-fitness.service
systemctl enable vibeboard-api.service vibeboard-xorg.service vibeboard-kiosk.service
systemctl restart vibeboard-api.service vibeboard-xorg.service vibeboard-kiosk.service
if [ -f /etc/vibeboard/platform-device.json ]; then
  systemctl enable vibeboard-platform-device.service
  systemctl restart vibeboard-platform-device.service
fi
