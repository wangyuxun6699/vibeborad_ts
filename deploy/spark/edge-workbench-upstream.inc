proxy_ssl_verify on;
proxy_ssl_verify_depth 2;
proxy_ssl_server_name on;
proxy_ssl_name spark-ota-origin.internal;
proxy_ssl_trusted_certificate /etc/letsencrypt/vibeboard-spark-origin/ca.pem;
proxy_ssl_certificate /etc/letsencrypt/vibeboard-spark-origin/client.pem;
proxy_ssl_certificate_key /etc/letsencrypt/vibeboard-spark-origin/client.key;

proxy_set_header Host ldcx.tech;
proxy_set_header X-Real-IP $remote_addr;
proxy_set_header X-Forwarded-For $remote_addr;
proxy_set_header X-Forwarded-Proto https;
proxy_set_header Cookie "";
proxy_hide_header Set-Cookie;
proxy_set_header Connection "";
proxy_http_version 1.1;
proxy_buffering off;
proxy_connect_timeout 8s;
