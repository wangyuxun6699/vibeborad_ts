#!/bin/sh
set -eu
systemctl disable --now vibeboard-kiosk.service vibeboard-xorg.service vibeboard-api.service
if grep -qx enabled /userdata/vibeboard/setup/fitness-original-state; then systemctl enable chiform-fitness.service; fi
systemctl start chiform-fitness.service
