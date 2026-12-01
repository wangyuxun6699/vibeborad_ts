location = /Vibeboard { return 308 /Vibeboard/$is_args$args; }

location ^~ /Vibeboard/ {
    if ($host != ldcx.tech) { return 308 https://ldcx.tech$request_uri; }

    proxy_pass https://150.158.146.192:6156/;
    proxy_redirect ~^(/(?!/).*)$ /Vibeboard$1;
    proxy_ssl_verify on;
    proxy_ssl_verify_depth 2;
    proxy_ssl_server_name on;
    proxy_ssl_name spark-ota-origin.internal;
    proxy_ssl_trusted_certificate /etc/letsencrypt/vibeboard-spark-origin/ca.pem;
    proxy_ssl_certificate /etc/letsencrypt/vibeboard-spark-origin/client.pem;
    proxy_ssl_certificate_key /etc/letsencrypt/vibeboard-spark-origin/client.key;

    # The browser uses the main site while Spark validates its canonical origin.
    set $vibeboard_origin $http_origin;
    if ($http_origin = "https://ldcx.tech") { set $vibeboard_origin "https://vibeboard.ldcx.tech"; }
    proxy_set_header Origin $vibeboard_origin;
    proxy_set_header Host vibeboard.ldcx.tech;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header Cookie "";
    proxy_hide_header Set-Cookie;
    proxy_set_header Connection "";
    proxy_http_version 1.1;
    proxy_buffering off;
    proxy_connect_timeout 8s;
    proxy_read_timeout 930s;
    proxy_send_timeout 300s;
    client_max_body_size 32m;
}
