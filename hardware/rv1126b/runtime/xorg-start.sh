#!/bin/sh
set -eu
install -d -m 750 -o root -g aura /run/vibeboard
AUTH=/run/vibeboard/Xauthority
touch "$AUTH"
chmod 600 "$AUTH"
xauth -f "$AUTH" add :0 . "$(python3 -c 'import secrets; print(secrets.token_hex(16))')"
chown aura:aura "$AUTH"
exec /usr/bin/Xorg :0 vt7 -nolisten tcp -noreset -nocursor -auth "$AUTH" \
  -logfile /userdata/vibeboard/setup/Xorg-vibeboard.log
