location = /Vibeboard { return 308 /Vibeboard/$is_args$args; }

# Board firmware uses an HTTPS origin. Browser management stays under /Vibeboard/.
location ~ "^/api/v1/project-packages/pkg-[0-9a-f]{64}/[0-9.]+\.bin$" {
    limit_except GET { deny all; }
    include /etc/letsencrypt/vibeboard-spark-origin/workbench-upstream.inc;
    proxy_pass https://150.158.146.192:6156;
}

location ~ "^/api/v1/fleet/board/(check|console|update/[0-9a-f-]{36})$" {
    limit_except POST { deny all; }
    include /etc/letsencrypt/vibeboard-spark-origin/workbench-upstream.inc;
    proxy_pass https://150.158.146.192:6156;
}

location ~ "^/api/v1/fleet/(artifacts/[0-9a-f-]{36}\.bin|pan/[0-9a-f-]{36}/(manifest|[0-9.]+\.bin))$" {
    limit_except GET { deny all; }
    include /etc/letsencrypt/vibeboard-spark-origin/workbench-upstream.inc;
    proxy_pass https://150.158.146.192:6156;
}

location ^~ /sifli-ota/v2/example/pan_ota/ {
    limit_except GET { deny all; }
    include /etc/letsencrypt/vibeboard-spark-origin/workbench-upstream.inc;
    proxy_pass https://150.158.146.192:6156;
}

location = /sifli-ota/register {
    limit_except POST { deny all; }
    include /etc/letsencrypt/vibeboard-spark-origin/workbench-upstream.inc;
    proxy_pass https://150.158.146.192:6156;
}

location ~ "^/sifli-ota/firmware/v[0-9]+\.[0-9]+/(main|v[0-9]+\.[0-9]+)\.bin$" {
    limit_except GET { deny all; }
    include /etc/letsencrypt/vibeboard-spark-origin/workbench-upstream.inc;
    proxy_pass https://150.158.146.192:6156;
}

location = /Vibeboard/api/v1/project-packages {
    if ($host != ldcx.tech) { return 308 https://ldcx.tech$request_uri; }
    client_max_body_size 128m;
    include /etc/letsencrypt/vibeboard-spark-origin/workbench-upstream.inc;
    proxy_read_timeout 120s;
    proxy_pass https://150.158.146.192:6156/api/v1/project-packages;
}

location ^~ /Vibeboard/ {
    if ($host != ldcx.tech) { return 308 https://ldcx.tech$request_uri; }

    proxy_pass https://150.158.146.192:6156/;
    proxy_redirect ~^(/(?!/).*)$ /Vibeboard$1;
    include /etc/letsencrypt/vibeboard-spark-origin/workbench-upstream.inc;
    proxy_read_timeout 930s;
    proxy_send_timeout 300s;
    client_max_body_size 32m;
}
