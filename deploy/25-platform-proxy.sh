#!/bin/sh
set -eu
mkdir -p /etc/nginx/snippets
/usr/local/bin/render-platform-proxy > /etc/nginx/snippets/vibeboard-platform-upstream.conf
