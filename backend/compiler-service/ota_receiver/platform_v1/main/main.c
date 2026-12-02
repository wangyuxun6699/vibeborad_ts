#include <string.h>
#include <time.h>
#include "esp_event.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_netif_sntp.h"
#include "esp_wifi.h"
#include "nvs.h"
#include "nvs_flash.h"
#include "vb_platform_ota.h"
#include "wifi_setup.h"
#ifdef VB_FACTORY_BLUFI
#include "blufi_setup.h"
#endif

#ifndef VB_BOARD_ID
#define VB_BOARD_ID "szpi_esp32s3"
#endif

static bool local_ready;
static esp_netif_t *station;
static const char identity[] = "VIBEBOARD-FLEET/1/" VB_BOARD_ID "|";

#ifdef VB_HAS_APPLICATION
bool vibe_application_start(void);
#else
static bool vibe_application_start(void)
{
    return true;
}
#endif

static bool receiver_health(void)
{
    return local_ready;
}

static bool network_ready(void)
{
    esp_netif_ip_info_t ip;
    // A cold boot starts near the Unix epoch. A warm boot can retain a usable clock.
    const time_t january_2024 = 1704067200;
    return esp_netif_is_netif_up(station) && esp_netif_get_ip_info(station, &ip) == ESP_OK &&
           ip.ip.addr != 0 && time(NULL) >= january_2024;
}

static void start_network_clock(void *context, esp_event_base_t base, int32_t id, void *data)
{
    esp_err_t err = esp_netif_sntp_start();
    if (err != ESP_OK) ESP_LOGW("VibeBoard", "Could not start SNTP: %s", esp_err_to_name(err));
}

static void network_event(void *context, esp_event_base_t base, int32_t id, void *data)
{
    if (base == WIFI_EVENT && (id == WIFI_EVENT_STA_START || id == WIFI_EVENT_STA_DISCONNECTED))
        esp_wifi_connect();
}

static bool load_wifi(char ssid[33], char pass[65])
{
    nvs_handle_t settings;
    esp_err_t result = nvs_open("vb_device", NVS_READONLY, &settings);
    if (result == ESP_ERR_NVS_NOT_FOUND) return false;
    ESP_ERROR_CHECK(result);
    size_t ssid_len = 33, pass_len = 65;
    esp_err_t ssid_result = nvs_get_str(settings, "ssid", ssid, &ssid_len);
    esp_err_t pass_result = nvs_get_str(settings, "wifi_pass", pass, &pass_len);
    nvs_close(settings);
    if (ssid_result == ESP_ERR_NVS_NOT_FOUND || pass_result == ESP_ERR_NVS_NOT_FOUND) return false;
    ESP_ERROR_CHECK(ssid_result);
    ESP_ERROR_CHECK(pass_result);
    return ssid[0] != '\0';
}

void app_main(void)
{
    // Preserve the provisioned identity and any pending receipt on initialization errors.
    ESP_ERROR_CHECK(nvs_flash_init());
    char ssid[33] = {0}, pass[65] = {0};
    bool configured = load_wifi(ssid, pass);
    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    station = esp_netif_create_default_wifi_sta();
    ESP_ERROR_CHECK(station ? ESP_OK : ESP_ERR_NO_MEM);
    wifi_init_config_t init = WIFI_INIT_CONFIG_DEFAULT();
    ESP_ERROR_CHECK(esp_wifi_init(&init));
    ESP_ERROR_CHECK(esp_wifi_set_storage(WIFI_STORAGE_RAM));
    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
    if (!configured) {
#ifdef VB_FACTORY_BLUFI
        if (vb_start_blufi_setup()) return;
#endif
        ESP_ERROR_CHECK(esp_wifi_start());
        vb_wifi_setup_scan(VB_BOARD_ID);
        return;
    }
    vb_platform_ota_console_init();
    wifi_config_t wifi = {0};
    memcpy(wifi.sta.ssid, ssid, strlen(ssid));
    memcpy(wifi.sta.password, pass, strlen(pass));
    wifi.sta.threshold.authmode = WIFI_AUTH_WPA2_PSK;
#if CONFIG_ESP_WIFI_ENABLE_WPA3_SAE
    wifi.sta.sae_pwe_h2e = WPA3_SAE_PWE_BOTH;
#endif
    ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_STA, &wifi));
    ESP_ERROR_CHECK(esp_event_handler_register(WIFI_EVENT, ESP_EVENT_ANY_ID, network_event, NULL));
    esp_sntp_config_t clock = ESP_NETIF_SNTP_DEFAULT_CONFIG("pool.ntp.org");
    clock.start = false;
    ESP_ERROR_CHECK(esp_netif_sntp_init(&clock));
    ESP_ERROR_CHECK(esp_event_handler_register(IP_EVENT, IP_EVENT_STA_GOT_IP, start_network_clock, NULL));
    ESP_ERROR_CHECK(esp_wifi_start());
    local_ready = vibe_application_start();
    ESP_LOGI("VibeBoard", "%s", identity);
    ESP_ERROR_CHECK(vb_platform_ota_start(VB_BOARD_ID, receiver_health, network_ready));
}
