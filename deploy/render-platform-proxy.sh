#!/bin/sh
set -eu

# nginx resolves the literal upstream at startup and uses its hostname for TLS verification.
endpoint=${PLATFORM_PUBLIC_API_URL:-http://127.0.0.1:8080/api/v1/}
case "$endpoint" in
    *[!a-zA-Z0-9./:_-]*) echo "Invalid characters in PLATFORM_PUBLIC_API_URL" >&2; exit 1 ;;
esac
if ! printf '%s\n' "$endpoint" | grep -Eq '^(https://[A-Za-z0-9][A-Za-z0-9.-]*|http://(127\.0\.0\.1|localhost|host\.docker\.internal))(:[0-9]+)?/api/v1/?$'; then
    echo "Expected an HTTPS origin followed by /api/v1/ (HTTP allowed on loopback and Docker Desktop's host)." >&2
    exit 1
fi
suffix=/
if [ "${1:-}" = project-packages ]; then suffix=/project-packages; fi
printf 'proxy_pass %s%s;\n' "${endpoint%/}" "$suffix"
cat <<'NGINX'
proxy_http_version 1.1;
proxy_set_header Host $proxy_host;
proxy_ssl_server_name on;
proxy_ssl_verify on;
proxy_ssl_trusted_certificate /etc/ssl/certs/ca-certificates.crt;
proxy_read_timeout 30s;
NGINX
