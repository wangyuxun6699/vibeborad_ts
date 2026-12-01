#!/bin/sh
set -eu
if [ -f /etc/systemd/system/vibeboard-platform-device.service ]; then
  systemctl disable --now vibeboard-platform-device.service
fi
systemctl disable --now vibeboard-kiosk.service vibeboard-xorg.service vibeboard-api.service
if grep -qx enabled /userdata/vibeboard/setup/fitness-original-state; then systemctl enable chiform-fitness.service; fi
systemctl start chiform-fitness.service
