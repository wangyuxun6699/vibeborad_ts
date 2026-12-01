#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include "app_ui.h"
#include "esp_crt_bundle.h"
#include "esp_heap_caps.h"
#include "esp_http_client.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_partition.h"
#include "esp_spiffs.h"
#include "esp_timer.h"
#include "mbedtls/sha256.h"

static const char *TAG = "vb_mp3_assets";
enum { SONG_BLOCK_SIZE = 4096 };

typedef struct {
    const char *name;
    const char *url;
    const char *sha256;
    size_t size;
} song_t;

static const song_t songs[] = {
#include "mp3_assets.inc"
};
enum { SONG_COUNT = sizeof(songs) / sizeof(songs[0]) };
static void *memory_songs[SONG_COUNT];

static const char *memory_song_name(int index)
{
    return songs[index].name + 3; // Skip the reserved vb_ prefix.
}

static FILE *memory_song_open(int index)
{
    return fmemopen(memory_songs[index], songs[index].size, "rb");
}

const mp3_playlist_t mp3_memory_playlist = {
    .count = SONG_COUNT, .name = memory_song_name, .open = memory_song_open,
};

static bool storage_is_blank(char *block)
{
    const esp_partition_t *storage = esp_partition_find_first(ESP_PARTITION_TYPE_DATA,
        ESP_PARTITION_SUBTYPE_DATA_SPIFFS, "storage");
    if (!storage) return false;
    for (size_t offset = 0; offset < storage->size; offset += SONG_BLOCK_SIZE) {
        size_t count = storage->size - offset < SONG_BLOCK_SIZE ? storage->size - offset : SONG_BLOCK_SIZE;
        if (esp_partition_read(storage, offset, block, count) != ESP_OK) return false;
        for (size_t i = 0; i < count; i++) if ((unsigned char)block[i] != 0xff) return false;
    }
    return true;
}

static bool matches_song(FILE *file, const song_t *song, char *block)
{
    if (!file) return false;
    size_t length = 0;
    unsigned char bytes[32];
    mbedtls_sha256_context sha;
    mbedtls_sha256_init(&sha);
    bool ok = mbedtls_sha256_starts(&sha, 0) == 0;
    size_t count;
    while (ok && (count = fread(block, 1, SONG_BLOCK_SIZE, file)) != 0) {
        length += count;
        ok = length <= song->size && mbedtls_sha256_update(&sha, (unsigned char *)block, count) == 0;
    }
    ok = ok && !ferror(file) && length == song->size && mbedtls_sha256_finish(&sha, bytes) == 0;
    fclose(file);
    mbedtls_sha256_free(&sha);
    const char hex[] = "0123456789abcdef";
    for (int i = 0; ok && i < 32; i++) {
        ok = song->sha256[2 * i] == hex[bytes[i] >> 4] && song->sha256[2 * i + 1] == hex[bytes[i] & 15];
    }
    return ok;
}

static bool transfer_song(const song_t *song, FILE *file, char *block)
{
    esp_http_client_config_t config = {
        .url = song->url, .transport_type = HTTP_TRANSPORT_OVER_SSL, .disable_auto_redirect = true,
        .crt_bundle_attach = esp_crt_bundle_attach, .timeout_ms = 10000,
        .buffer_size = SONG_BLOCK_SIZE, .buffer_size_tx = DEFAULT_HTTP_BUF_SIZE,
    };
    esp_http_client_handle_t client = esp_http_client_init(&config);
    if (!client) return false;
    bool ok = false;
    ESP_LOGI(TAG, "Downloading %s (%zu bytes)", song->name, song->size);
    if (esp_http_client_open(client, 0) != ESP_OK) {
        ESP_LOGW(TAG, "HTTPS connection failed for %s", song->name);
        goto done;
    }
    int64_t length = esp_http_client_fetch_headers(client);
    int status = esp_http_client_get_status_code(client);
    if (length != song->size || status != 200) {
        ESP_LOGW(TAG, "Unexpected HTTP status or length for %s (status %d)", song->name, status);
        goto done;
    }
    size_t written = 0;
    const int64_t deadline = esp_timer_get_time() + 30000000;
    while (written < song->size && esp_timer_get_time() < deadline) {
        int count = esp_http_client_read(client, block, SONG_BLOCK_SIZE);
        if (count <= 0 || (size_t)count > song->size - written || fwrite(block, 1, count, file) != count) break;
        written += count;
    }
    ok = written == song->size;
    if (!ok) ESP_LOGW(TAG, "Incomplete song %s (%zu/%zu bytes)", song->name, written, song->size);
done:
    esp_http_client_cleanup(client);
    return ok;
}

static bool download_song(size_t index, const char *path, bool use_spiffs, char *block)
{
    const song_t *song = &songs[index];
    const char *temporary = "/spiffs/vb_mp3.partial";
    // A writable memory FILE can add a terminator, so reserve one extra byte.
    void *memory = use_spiffs ? NULL : heap_caps_malloc(song->size + 1, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    FILE *file = use_spiffs ? fopen(temporary, "wb") :
        memory ? fmemopen(memory, song->size + 1, "wb") : NULL;
    bool ok = false;
    if (file) {
        ok = transfer_song(song, file, block);
        if (fclose(file) != 0) ok = false;
    }
    if (ok) {
        FILE *readback = use_spiffs ? fopen(temporary, "rb") : fmemopen(memory, song->size, "rb");
        ok = matches_song(readback, song, block);
    }
    if (use_spiffs) {
        if (ok) {
            remove(path);
            ok = rename(temporary, path) == 0;
        }
        if (!ok) remove(temporary);
    } else if (ok) {
        memory_songs[index] = memory;
    } else {
        free(memory);
    }
    if (ok) ESP_LOGI(TAG, "Verified %s", song->name);
    else ESP_LOGW(TAG, "Could not verify or store %s in %s", song->name, use_spiffs ? "SPIFFS" : "PSRAM");
    return ok;
}

bool mount_mp3_storage(void)
{
    esp_vfs_spiffs_conf_t config = {
        .base_path = "/spiffs", .partition_label = "storage", .max_files = 6,
        .format_if_mount_failed = false,
    };
    esp_err_t result = esp_vfs_spiffs_register(&config);
    if (result != ESP_OK) {
        char *block = malloc(SONG_BLOCK_SIZE);
        bool blank = block && storage_is_blank(block);
        free(block);
        if (blank) {
            ESP_LOGI(TAG, "Initializing empty song storage");
            config.format_if_mount_failed = true;
            result = esp_vfs_spiffs_register(&config);
        }
    }
    if (result != ESP_OK) ESP_LOGE(TAG, "Could not mount song storage: %s", esp_err_to_name(result));
    return result == ESP_OK;
}

static bool network_ready(void)
{
    esp_netif_t *station = esp_netif_get_handle_from_ifkey("WIFI_STA_DEF");
    esp_netif_ip_info_t ip;
    return station && esp_netif_is_netif_up(station) && esp_netif_get_ip_info(station, &ip) == ESP_OK &&
           ip.ip.addr != 0 && time(NULL) >= 1704067200;
}

bool prepare_mp3_assets(bool use_spiffs)
{
    char *block = malloc(SONG_BLOCK_SIZE);
    if (!block) return false;
    bool ok = true;
    for (size_t i = 0; ok && i < SONG_COUNT; i++) {
        char path[64];
        snprintf(path, sizeof(path), "/spiffs/%s", songs[i].name);
        if (use_spiffs ? matches_song(fopen(path, "rb"), &songs[i], block) : memory_songs[i] != NULL) continue;
        if (!network_ready()) {
            ESP_LOGW(TAG, "Waiting for Wi-Fi and a valid clock before downloading %s", songs[i].name);
            ok = false;
            break;
        }
        ok = download_song(i, path, use_spiffs, block);
    }
    free(block);
    return ok;
}
