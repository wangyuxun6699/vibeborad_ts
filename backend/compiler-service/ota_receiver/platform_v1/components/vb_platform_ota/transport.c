#include "internal.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "esp_crt_bundle.h"
#include "esp_http_client.h"

typedef struct {
    char bytes[4096];
    size_t used;
    bool overflow;
} response_t;

static esp_err_t collect(esp_http_client_event_t *event)
{
    response_t *response = event->user_data;
    if (response && event->event_id == HTTP_EVENT_ON_DATA) {
        if (event->data_len < 0 || (size_t)event->data_len >= sizeof(response->bytes) - response->used) {
            response->overflow = true;
            return ESP_FAIL;
        }
        memcpy(response->bytes + response->used, event->data, event->data_len);
        response->used += event->data_len;
    }
    return ESP_OK;
}

int vb_api_post(const vb_credentials_t *credentials, const char *path, const char *body, cJSON **reply)
{
    char url[512], auth[sizeof(credentials->bearer) + 8];
    int n = snprintf(url, sizeof(url), "%s%s", credentials->origin, path);
    if (n < 0 || n >= sizeof(url)) return 0;
    snprintf(auth, sizeof(auth), "Bearer %s", credentials->bearer);
    response_t *response = reply ? calloc(1, sizeof(*response)) : NULL;
    if (reply && !response) return 0;
    esp_http_client_config_t config = {
        .url = url, .method = HTTP_METHOD_POST, .transport_type = HTTP_TRANSPORT_OVER_SSL,
        .disable_auto_redirect = true, .crt_bundle_attach = esp_crt_bundle_attach,
        .timeout_ms = 12000, .buffer_size_tx = 1024, .event_handler = collect, .user_data = response,
    };
    esp_http_client_handle_t client = esp_http_client_init(&config);
    int status = 0;
    if (client && esp_http_client_set_header(client, "Authorization", auth) == ESP_OK &&
        esp_http_client_set_header(client, "Content-Type", "application/json") == ESP_OK &&
        esp_http_client_set_post_field(client, body, strlen(body)) == ESP_OK &&
        esp_http_client_perform(client) == ESP_OK) {
        status = esp_http_client_get_status_code(client);
        if (reply && status == 200) {
            *reply = response->overflow ? NULL : cJSON_ParseWithLength(response->bytes, response->used + 1);
            if (!*reply) status = 0;
        }
    }
    if (client) esp_http_client_cleanup(client);
    memset(auth, 0, sizeof(auth));
    free(response);
    return status;
}
