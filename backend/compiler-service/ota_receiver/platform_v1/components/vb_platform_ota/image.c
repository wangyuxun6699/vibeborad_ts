#include "internal.h"
#include <stdlib.h>
#include <string.h>
#include "esp_app_desc.h"
#include "esp_crt_bundle.h"
#include "esp_http_client.h"
#include "esp_ota_ops.h"
#include "mbedtls/sha256.h"

bool vb_image_matches(const esp_partition_t *partition, uint32_t length, const char *version, const char *digest)
{
    esp_app_desc_t desc;
    if (!partition || !length || length > partition->size || esp_ota_get_partition_description(partition, &desc) != ESP_OK ||
        strncmp(desc.project_name, VB_PROJECT_NAME, sizeof(desc.project_name)) || strncmp(desc.version, version, sizeof(desc.version))) return false;
    unsigned char *block = malloc(4096), bytes[32];
    if (!block) return false;
    mbedtls_sha256_context sha;
    mbedtls_sha256_init(&sha);
    bool ok = mbedtls_sha256_starts(&sha, 0) == 0;
    for (uint32_t offset = 0; ok && offset < length;) {
        size_t n = length - offset < 4096 ? length - offset : 4096;
        ok = esp_partition_read(partition, offset, block, n) == ESP_OK && mbedtls_sha256_update(&sha, block, n) == 0;
        offset += n;
    }
    ok = ok && mbedtls_sha256_finish(&sha, bytes) == 0;
    mbedtls_sha256_free(&sha);
    free(block);
    const char hex[] = "0123456789abcdef";
    for (int i = 0; ok && i < 32; i++) ok = digest[2*i] == hex[bytes[i] >> 4] && digest[2*i + 1] == hex[bytes[i] & 15];
    return ok;
}

const char *vb_download(const vb_release_t *release, const esp_partition_t *target, uint32_t *written)
{
    if (!target) return "no OTA slot";
    esp_http_client_config_t config = {
        .url = release->url, .transport_type = HTTP_TRANSPORT_OVER_SSL, .disable_auto_redirect = true,
        .crt_bundle_attach = esp_crt_bundle_attach, .timeout_ms = 15000,
    };
    // Artifact delivery has its own TLS connection and receives no device credential.
    esp_http_client_handle_t client = esp_http_client_init(&config);
    if (!client) return "download initialization failed";
    esp_ota_handle_t ota = 0;
    char *block = malloc(4096);
    const char *error = "incomplete download";
    if (!block || esp_http_client_open(client, 0) != ESP_OK) goto finish;
    int64_t length = esp_http_client_fetch_headers(client);
    if (esp_http_client_get_status_code(client) != 200 || length > target->size) goto finish;
    // A negative header result is a transport error. IDF returns zero for chunked bodies.
    if (length < 0 || (!length && !esp_http_client_is_chunked_response(client))) goto finish;
    if (esp_ota_begin(target, length ? (size_t)length : OTA_SIZE_UNKNOWN, &ota) != ESP_OK) goto finish;
    *written = 0;
    for (;;) {
        int count = esp_http_client_read(client, block, 4096);
        if (!count && esp_http_client_is_complete_data_received(client)) break;
        if (count <= 0 || (uint32_t)count > target->size - *written || esp_ota_write(ota, block, count) != ESP_OK) goto finish;
        *written += count;
    }
    if (!*written || (length && *written != length)) goto finish;
    esp_err_t result = esp_ota_end(ota);
    ota = 0;
    if (result != ESP_OK || !vb_image_matches(target, *written, release->version, release->sha256)) {
        error = "native image identity, version or digest mismatch";
        goto finish;
    }
    error = NULL;
finish:
    if (ota) esp_ota_abort(ota);
    free(block);
    esp_http_client_cleanup(client);
    return error;
}
