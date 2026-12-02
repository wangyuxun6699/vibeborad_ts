// EspLink's BluFi STA provisioning protocol, with the fleet identity supplied over USB.
#include "blufi_setup.h"
#include "wifi_setup.h"
#include <ctype.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "esp_blufi.h"
#include "esp_event.h"
#include "esp_log.h"
#include "esp_mac.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/event_groups.h"
#include "freertos/queue.h"
#include "host/ble_hs.h"
#include "host/ble_sm.h"
#include "nimble/nimble_port.h"
#include "nimble/nimble_port_freertos.h"
#include "nvs.h"
#include "services/gap/ble_svc_gap.h"

static char device_name[16];
static int64_t deadline;
static uint16_t peer = BLE_HS_CONN_HANDLE_NONE;
static wifi_config_t candidate;
static bool got_ssid, got_password;
static atomic_bool joining;
static atomic_uint session;
static EventGroupHandle_t events;
static QueueHandle_t requests;

typedef enum { SCAN, JOIN } request_type_t;
typedef struct {
    request_type_t type;
    unsigned session;
    wifi_config_t wifi;
} setup_request_t;

// Authenticated GATT scan result: status byte followed by [SSID byte count, SSID bytes].
// Fits a single GATT long read, including 12 maximum-length SSIDs.
enum { SCAN_IDLE, SCAN_RUNNING, SCAN_READY, SCAN_FAILED };
typedef struct { uint8_t data[1 + 12 * 33]; size_t len; } scan_result_t;
static scan_result_t scan_result = { .len = 1 };
static portMUX_TYPE scan_lock = portMUX_INITIALIZER_UNLOCKED;

static int scan_networks(uint16_t conn, uint16_t attr, struct ble_gatt_access_ctxt *ctx, void *arg)
{
    if (esp_timer_get_time() >= deadline) return BLE_ATT_ERR_UNLIKELY;
    if (ctx->op == BLE_GATT_ACCESS_OP_READ_CHR) {
        scan_result_t snapshot;
        portENTER_CRITICAL(&scan_lock);
        snapshot = scan_result;
        portEXIT_CRITICAL(&scan_lock);
        return os_mbuf_append(ctx->om, snapshot.data, snapshot.len) ? BLE_ATT_ERR_INSUFFICIENT_RES : 0;
    }
    uint8_t command;
    if (OS_MBUF_PKTLEN(ctx->om) != 1 || os_mbuf_copydata(ctx->om, 0, 1, &command) || command != 1)
        return BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
    if (atomic_load(&joining)) return BLE_ATT_ERR_UNLIKELY;
    portENTER_CRITICAL(&scan_lock);
    bool in_progress = scan_result.data[0] == SCAN_RUNNING;
    scan_result.len = 1;
    scan_result.data[0] = SCAN_RUNNING;
    portEXIT_CRITICAL(&scan_lock);
    if (!in_progress) {
        setup_request_t request = { .type = SCAN };
        if (xQueueSend(requests, &request, 0) != pdTRUE) {
            portENTER_CRITICAL(&scan_lock);
            scan_result.data[0] = SCAN_FAILED;
            portEXIT_CRITICAL(&scan_lock);
            return BLE_ATT_ERR_INSUFFICIENT_RES;
        }
    }
    return 0;
}

static void collect_networks(void)
{
    scan_result_t result = { .data = {SCAN_FAILED}, .len = 1 };
    uint16_t count;
    if (esp_wifi_scan_start(NULL, true) == ESP_OK && esp_wifi_scan_get_ap_num(&count) == ESP_OK) {
        result.data[0] = SCAN_READY;
        unsigned added = 0;
        for (unsigned i = 0; i < count && added < 12; ++i) {
            wifi_ap_record_t ap;
            if (esp_wifi_scan_get_ap_record(&ap) != ESP_OK) break;
            size_t len = strnlen((char *)ap.ssid, 32);
            if (!len || !vb_wifi_auth_supported(ap.authmode)) continue;
            size_t offset = 1;
            while (offset < result.len && (result.data[offset] != len || memcmp(result.data + offset + 1, ap.ssid, len)))
                offset += 1 + result.data[offset];
            if (offset < result.len) continue;
            result.data[result.len++] = len;
            memcpy(result.data + result.len, ap.ssid, len);
            result.len += len;
            added++;
        }
    }
    esp_wifi_clear_ap_list();
    portENTER_CRITICAL(&scan_lock);
    scan_result = result;
    portEXIT_CRITICAL(&scan_lock);
}

// The browser reads this authenticated characteristic before writing either credential.
// The standard BluFi service and frames can then be used over the paired link.
#define SETUP_UUID(first) BLE_UUID128_DECLARE(first, 0xcf, 0x76, 0xdb, 0x70, 0xee, 0x5e, 0x9b, \
                                             0xd4, 0x47, 0xf5, 0xd0, 0xb0, 0xa7, 0x98, 0x5e)
static int read_identity(uint16_t conn, uint16_t attr, struct ble_gatt_access_ctxt *ctx, void *arg)
{
    return os_mbuf_append(ctx->om, device_name, strlen(device_name)) ? BLE_ATT_ERR_INSUFFICIENT_RES : 0;
}
static const struct ble_gatt_svc_def identity_services[] = {
    { .type = BLE_GATT_SVC_TYPE_PRIMARY, .uuid = SETUP_UUID(0x60),
      .characteristics = (struct ble_gatt_chr_def[]) {
          { .uuid = SETUP_UUID(0x61), .access_cb = read_identity,
            .flags = BLE_GATT_CHR_F_READ | BLE_GATT_CHR_F_READ_ENC | BLE_GATT_CHR_F_READ_AUTHEN },
          { .uuid = SETUP_UUID(0x62), .access_cb = scan_networks,
            .flags = BLE_GATT_CHR_F_READ | BLE_GATT_CHR_F_READ_ENC | BLE_GATT_CHR_F_READ_AUTHEN |
                     BLE_GATT_CHR_F_WRITE | BLE_GATT_CHR_F_WRITE_ENC | BLE_GATT_CHR_F_WRITE_AUTHEN },
          {0} } },
    {0}
};

static void clear_candidate(void)
{
    explicit_bzero(&candidate, sizeof(candidate));
    got_ssid = got_password = false;
}

static void report(bool success)
{
    esp_blufi_send_wifi_conn_report(WIFI_MODE_STA,
        success ? ESP_BLUFI_STA_CONN_SUCCESS : ESP_BLUFI_STA_CONN_FAIL, 0, NULL);
}

static void blufi_event(esp_blufi_cb_event_t event, esp_blufi_cb_param_t *p)
{
    if (event == ESP_BLUFI_EVENT_BLE_DISCONNECT) {
        peer = BLE_HS_CONN_HANDLE_NONE;
        atomic_fetch_add(&session, 1);
        clear_candidate();
    }
    if (esp_timer_get_time() >= deadline) return;
    switch (event) {
    case ESP_BLUFI_EVENT_INIT_FINISH:
    case ESP_BLUFI_EVENT_BLE_DISCONNECT:
        esp_blufi_adv_start_with_name(device_name);
        return;
    case ESP_BLUFI_EVENT_BLE_CONNECT:
        peer = p->connect.conn_id;
        return;
    default:
        break;
    }
    struct ble_gap_conn_desc conn;
    if (atomic_load(&joining) || ble_gap_conn_find(peer, &conn) ||
        !conn.sec_state.encrypted || !conn.sec_state.authenticated) return;
    switch (event) {
    case ESP_BLUFI_EVENT_RECV_STA_SSID: {
        size_t n = p->sta_ssid.ssid_len;
        got_ssid = n > 0 && n <= sizeof(candidate.sta.ssid) && !memchr(p->sta_ssid.ssid, 0, n);
        memset(candidate.sta.ssid, 0, sizeof(candidate.sta.ssid));
        if (got_ssid) memcpy(candidate.sta.ssid, p->sta_ssid.ssid, n);
        break;
    }
    case ESP_BLUFI_EVENT_RECV_STA_PASSWD: {
        size_t n = p->sta_passwd.passwd_len;
        const uint8_t *password = p->sta_passwd.passwd;
        got_password = n >= 8 && n <= sizeof(candidate.sta.password) && !memchr(password, 0, n);
        if (got_password && n == 64) {
            for (size_t i = 0; i < n; ++i) if (!isxdigit(password[i])) got_password = false;
        }
        explicit_bzero(candidate.sta.password, sizeof(candidate.sta.password));
        if (got_password) memcpy(candidate.sta.password, password, n);
        break;
    }
    case ESP_BLUFI_EVENT_REQ_CONNECT_TO_AP:
        if (got_ssid && got_password) {
            candidate.sta.threshold.authmode = WIFI_AUTH_WPA2_PSK;
#if CONFIG_ESP_WIFI_ENABLE_WPA3_SAE
            candidate.sta.sae_pwe_h2e = WPA3_SAE_PWE_BOTH;
#endif
            atomic_store(&joining, true);
            setup_request_t request = { .type = JOIN, .session = atomic_load(&session), .wifi = candidate };
            if (xQueueSend(requests, &request, 0) != pdTRUE) {
                atomic_store(&joining, false);
                report(false);
            }
            explicit_bzero(&request, sizeof(request));
        } else report(false);
        clear_candidate();
        break;
    default:
        break;
    }
}

static void station_event(void *ctx, esp_event_base_t base, int32_t id, void *data)
{
    xEventGroupSetBits(events, base == IP_EVENT ? BIT0 : BIT1);
}

static bool save_network(const wifi_config_t *wifi)
{
    nvs_handle_t nvs;
    if (nvs_open("vb_device", NVS_READWRITE, &nvs) != ESP_OK) return false;
    char ssid[33] = {0}, password[65] = {0};
    memcpy(ssid, wifi->sta.ssid, 32);
    memcpy(password, wifi->sta.password, 64);
    esp_err_t result = nvs_set_str(nvs, "wifi_pass", password);
    if (result == ESP_OK) result = nvs_set_str(nvs, "ssid", ssid);
    if (result == ESP_OK) result = nvs_commit(nvs);
    nvs_close(nvs);
    explicit_bzero(password, sizeof(password));
    return result == ESP_OK;
}

static void host_task(void *arg)
{
    nimble_port_run();
    nimble_port_freertos_deinit();
}

static void on_sync(void)
{
    ESP_ERROR_CHECK(esp_blufi_profile_init());
}

bool vb_start_blufi_setup(void)
{
    nvs_handle_t nvs;
    char pin[7] = {0};
    size_t len = sizeof(pin);
    if (nvs_open("vb_device", NVS_READONLY, &nvs) != ESP_OK) return false;
    esp_err_t err = nvs_get_str(nvs, "ble_pin", pin, &len);
    nvs_close(nvs);
    if (err != ESP_OK || len != sizeof(pin) || strspn(pin, "0123456789") != 6) return false;
    uint8_t mac[6];
    ESP_ERROR_CHECK(esp_efuse_mac_get_default(mac));
    snprintf(device_name, sizeof(device_name), "Device-%02X%02X%02X", mac[3], mac[4], mac[5]);
    events = xEventGroupCreate();
    requests = xQueueCreate(2, sizeof(setup_request_t));
    ESP_ERROR_CHECK(events && requests ? ESP_OK : ESP_ERR_NO_MEM);
    ESP_ERROR_CHECK(esp_event_handler_register(IP_EVENT, IP_EVENT_STA_GOT_IP, station_event, NULL));
    ESP_ERROR_CHECK(esp_event_handler_register(WIFI_EVENT, WIFI_EVENT_STA_DISCONNECTED, station_event, NULL));
    ESP_ERROR_CHECK(esp_wifi_start());
    deadline = esp_timer_get_time() + 600LL * 1000000;
    static esp_blufi_callbacks_t callbacks = { .event_cb = blufi_event };
    ESP_ERROR_CHECK(esp_blufi_register_callbacks(&callbacks));
    ESP_ERROR_CHECK(nimble_port_init());
    ble_hs_cfg.sync_cb = on_sync;
    ble_hs_cfg.gatts_register_cb = esp_blufi_gatt_svr_register_cb;
    ble_hs_cfg.sm_io_cap = BLE_HS_IO_DISPLAY_ONLY;
    ble_hs_cfg.sm_sc = 1;
    ESP_ERROR_CHECK(ble_sm_configure_static_passkey(strtoul(pin, NULL, 10), true));
    explicit_bzero(pin, sizeof(pin));
    ESP_ERROR_CHECK(esp_blufi_gatt_svr_init());
    ESP_ERROR_CHECK(ble_gatts_count_cfg(identity_services));
    ESP_ERROR_CHECK(ble_gatts_add_svcs(identity_services));
    esp_blufi_btc_init();
    nimble_port_freertos_init(host_task);
    ESP_LOGI("VibeBoard", "BluFi setup: %s", device_name);

    setup_request_t request;
    int64_t remaining;
    while ((remaining = deadline - esp_timer_get_time()) > 0 &&
           xQueueReceive(requests, &request, pdMS_TO_TICKS(remaining / 1000))) {
        if (request.type == SCAN) {
            collect_networks();
            continue;
        }
        unsigned attempt = request.session;
        xEventGroupClearBits(events, BIT0 | BIT1);
        bool connected = esp_wifi_set_config(WIFI_IF_STA, &request.wifi) == ESP_OK && esp_wifi_connect() == ESP_OK &&
            (xEventGroupWaitBits(events, BIT0 | BIT1, pdTRUE, pdFALSE, pdMS_TO_TICKS(22000)) & BIT0);
        bool saved = connected && save_network(&request.wifi);
        explicit_bzero(&request, sizeof(request));
        if (saved) {
            if (attempt == atomic_load(&session)) report(true);
            vTaskDelay(pdMS_TO_TICKS(1200));
            esp_restart();
        }
        if (esp_wifi_disconnect() == ESP_OK)
            xEventGroupWaitBits(events, BIT1, pdTRUE, pdFALSE, pdMS_TO_TICKS(1000));
        atomic_store(&joining, false);
        if (attempt == atomic_load(&session)) report(false);
    }
    esp_blufi_adv_stop();
    nimble_port_stop();
    ESP_LOGI("VibeBoard", "BluFi window expired; reset to try again");
    return true;
}
