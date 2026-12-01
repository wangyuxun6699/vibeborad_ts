#include "internal.h"
#include <inttypes.h>
#include <stdlib.h>
#include <string.h>
#include "esp_app_desc.h"
#include "esp_crt_bundle.h"
#include "esp_http_client.h"
#include "esp_log.h"
#include "esp_ota_ops.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "mbedtls/sha256.h"

static const char *TAG = "vb_ota_image";
enum { OTA_BLOCK_SIZE = 8192, OTA_SMALL_BLOCK_SIZE = 4096 };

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
    *written = 0;
    if (!target) return "no OTA slot";
    int block_size = OTA_BLOCK_SIZE;
    char *block = malloc(block_size);
    if (!block) {
        block_size = OTA_SMALL_BLOCK_SIZE;
        block = malloc(block_size);
    }
    if (!block) return "insufficient memory for OTA";
    esp_http_client_config_t config = {
        .url = release->url, .transport_type = HTTP_TRANSPORT_OVER_SSL, .disable_auto_redirect = true,
        .crt_bundle_attach = esp_crt_bundle_attach, .timeout_ms = 15000,
        .buffer_size = OTA_SMALL_BLOCK_SIZE, .buffer_size_tx = DEFAULT_HTTP_BUF_SIZE,
    };
    // Artifact delivery has its own TLS connection and receives no device credential.
    esp_http_client_handle_t client = esp_http_client_init(&config);
    if (!client) {
        free(block);
        return "download initialization failed";
    }
    wifi_ps_type_t power_save;
    bool restore_ps = esp_wifi_get_ps(&power_save) == ESP_OK && power_save != WIFI_PS_NONE &&
                      esp_wifi_set_ps(WIFI_PS_NONE) == ESP_OK;
    esp_ota_handle_t ota = 0;
    int64_t started = esp_timer_get_time(), connected = started, erased = started;
    int64_t reading = 0, writing = 0, verifying = 0, verify_start = 0;
    const char *error = "OTA HTTPS connection failed";
    if (esp_http_client_open(client, 0) != ESP_OK) goto finish;
    int64_t length = esp_http_client_fetch_headers(client);
    connected = esp_timer_get_time();
    error = "invalid OTA HTTP response";
    if (esp_http_client_get_status_code(client) != 200 || length > target->size) goto finish;
    // A negative header result is a transport error. IDF returns zero for chunked bodies.
    if (length < 0 || (!length && !esp_http_client_is_chunked_response(client))) goto finish;
    error = "OTA slot erase failed";
    // A known size lets IDF erase just the image region in larger blocks.
    if (esp_ota_begin(target, length ? (size_t)length : OTA_WITH_SEQUENTIAL_WRITES, &ota) != ESP_OK) goto finish;
    erased = esp_timer_get_time();
    ESP_LOGI(TAG, "OTA %s: headers in %" PRId64 " ms, Flash prepared in %" PRId64 " ms, HTTP length %" PRId64,
             release->version, (connected - started) / 1000, (erased - connected) / 1000, length);
    int64_t next_progress = erased + 3000000;
    for (;;) {
        int64_t read_start = esp_timer_get_time();
        int count = esp_http_client_read(client, block, block_size);
        int64_t write_start = esp_timer_get_time();
        reading += write_start - read_start;
        if (!count && esp_http_client_is_complete_data_received(client)) break;
        error = "incomplete OTA download";
        if (count <= 0 || (uint32_t)count > target->size - *written ||
            (length && count > length - *written)) goto finish;
        error = "OTA Flash write failed";
        if (esp_ota_write(ota, block, count) != ESP_OK) goto finish;
        *written += count;
        int64_t now = esp_timer_get_time();
        writing += now - write_start;
        if (now >= next_progress) {
            ESP_LOGI(TAG, "OTA %s: %" PRIu32 " bytes written", release->version, *written);
            next_progress = now + 3000000;
        }
    }
    error = "incomplete OTA download";
    if (!*written || (length && *written != length)) goto finish;
    // Release the TLS buffers before reading the written image back from Flash.
    esp_http_client_cleanup(client);
    client = NULL;
    free(block);
    block = NULL;
    verify_start = esp_timer_get_time();
    esp_err_t result = esp_ota_end(ota);
    ota = 0;
    error = result == ESP_OK && vb_image_matches(target, *written, release->version, release->sha256)
        ? NULL : "native image identity, version or digest mismatch";
    verifying = esp_timer_get_time() - verify_start;
finish:
    if (ota) esp_ota_abort(ota);
    free(block);
    if (client) esp_http_client_cleanup(client);
    if (restore_ps) esp_wifi_set_ps(power_save);
    ESP_LOGI(TAG, "OTA %s: %" PRIu32 " bytes, read %" PRId64 " ms, write %" PRId64
             " ms, verify %" PRId64 " ms, total %" PRId64 " ms (%s)", release->version, *written,
             reading / 1000, writing / 1000, verifying / 1000, (esp_timer_get_time() - started) / 1000,
             error ? error : "verified");
    return error;
}
