#include <stdbool.h>
#include "app_ui.h"
#include "esp32_s3_szp.h"
#include "esp_log.h"
#include "esp_ota_ops.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

bool mount_mp3_storage(void);
bool prepare_mp3_assets(bool use_spiffs);
extern const mp3_playlist_t mp3_memory_playlist;

static const char *TAG = "vb_mp3";

static void run_player(void *arg)
{
    // Let the OTA agent validate the image and local hardware before touching the song cache.
    esp_ota_img_states_t state;
    const esp_partition_t *running = esp_ota_get_running_partition();
    while (esp_ota_get_state_partition(running, &state) == ESP_OK && state == ESP_OTA_IMG_PENDING_VERIFY)
        vTaskDelay(pdMS_TO_TICKS(100));

    lvgl_port_lock(0);
    lv_obj_t *notice = lv_label_create(lv_scr_act());
    lv_label_set_text_static(notice, "Preparing songs...");
    lv_obj_center(notice);
    lvgl_port_unlock();

    bool use_spiffs = mount_mp3_storage();
    if (!use_spiffs) ESP_LOGW(TAG, "Song storage unavailable; using PSRAM without formatting Flash");
    while (!prepare_mp3_assets(use_spiffs)) {
        ESP_LOGW(TAG, "Song setup incomplete; retrying in 10 seconds");
        lvgl_port_lock(0);
        lv_label_set_text_static(notice, "Preparing songs (retrying)...");
        lv_obj_center(notice);
        lvgl_port_unlock();
        vTaskDelay(pdMS_TO_TICKS(10000));
    }
    lvgl_port_lock(0);
    lv_obj_del(notice);
    lvgl_port_unlock();
    if (use_spiffs) mp3_player_init();
    else mp3_player_init_with_playlist(&mp3_memory_playlist);
    vTaskDelete(NULL);
}

bool vibe_application_start(void)
{
    if (bsp_i2c_init() != ESP_OK) return false;
    pca9557_init();
    bsp_lvgl_start();
    if (bsp_codec_init() != ESP_OK) return false;
    ESP_LOGI(TAG, "Display and codec initialized; song setup will follow OTA boot confirmation");
    return xTaskCreate(run_player, "vb_mp3", 12288, NULL, 2, NULL) == pdPASS;
}
