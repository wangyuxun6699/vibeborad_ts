# In the ldcx.tech HTTPS server, replacing its former NanoPi operations locations.
location = /ops { return 308 /ops/$is_args$args; }
location = /api/v1/ops { return 404; }
location ^~ /ops/ {
    limit_except GET { deny all; }
    include /etc/letsencrypt/vibeboard-spark-origin/workbench-upstream.inc;
    proxy_pass https://150.158.146.192:6156;
}
location ^~ /api/v1/ops/ {
    include /etc/letsencrypt/vibeboard-spark-origin/workbench-upstream.inc;
    proxy_pass https://150.158.146.192:6156;
    client_max_body_size 16k;
    proxy_next_upstream off;
    proxy_hide_header Cache-Control;
    add_header Cache-Control "no-store" always;
}
