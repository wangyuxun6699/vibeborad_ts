// SoftAP, DHCP option 114, HTTP root and probe redirect adapted from Espressif's
// ESP-IDF v5.4.4 examples/protocols/http_server/captive_portal (CC0-1.0).
#include <stdatomic.h>
#include <ctype.h>
#include <stdio.h>
#include <string.h>
#include "esp_event.h"
#include "esp_http_server.h"
#include "esp_mac.h"
#include "esp_netif.h"
#include "esp_system.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/event_groups.h"
#include "freertos/task.h"
#include "lwip/sockets.h"
#include "nvs.h"
#include "portal.h"

#define GATEWAY "http://192.168.4.1"
extern const char page[] asm("_binary_portal_html_start");
static const char portal_uri[] = GATEWAY "/";
static EventGroupHandle_t connection;
static wifi_config_t candidate;
static atomic_int phase;
enum { IDLE, JOINING, CONNECTED, WIFI_FAILED, SAVE_FAILED };
static const char *const states[] = {"idle", "joining", "connected", "wifi_failed", "save_failed"};

static bool on_ap(httpd_req_t *req)
{
    struct sockaddr_storage local;
    socklen_t len = sizeof(local);
    if (getsockname(httpd_req_to_sockfd(req), (struct sockaddr *)&local, &len) != 0) return false;
    if (local.ss_family == AF_INET)
        return ((struct sockaddr_in *)&local)->sin_addr.s_addr == inet_addr("192.168.4.1");
#if CONFIG_LWIP_IPV6
    if (local.ss_family == AF_INET6) {
        static const uint8_t mapped[16] = {0,0,0,0,0,0,0,0,0,0,255,255,192,168,4,1};
        return memcmp(&((struct sockaddr_in6 *)&local)->sin6_addr, mapped, sizeof(mapped)) == 0;
    }
#endif
    return false;
}

static esp_err_t root(httpd_req_t *req)
{
    if (!on_ap(req)) return httpd_resp_send_err(req, HTTPD_403_FORBIDDEN, "AP only");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    httpd_resp_set_type(req, "text/html; charset=utf-8");
    return httpd_resp_sendstr(req, page);
}

static esp_err_t redirect(httpd_req_t *req, httpd_err_code_t error)
{
    if (!on_ap(req)) return httpd_resp_send_err(req, HTTPD_403_FORBIDDEN, "AP only");
    httpd_resp_set_status(req, "303 See Other");
    httpd_resp_set_hdr(req, "Location", GATEWAY "/");
    return httpd_resp_sendstr(req, "Open the VibeBoard Wi-Fi setup page.");
}

static esp_err_t status(httpd_req_t *req)
{
    if (!on_ap(req)) return httpd_resp_send_err(req, HTTPD_403_FORBIDDEN, "AP only");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    return httpd_resp_sendstr(req, states[atomic_load(&phase)]);
}

static esp_err_t scan(httpd_req_t *req)
{
    if (!on_ap(req)) return httpd_resp_send_err(req, HTTPD_403_FORBIDDEN, "AP only");
    if (atomic_load(&phase) == JOINING || esp_wifi_scan_start(NULL, true) != ESP_OK)
        return httpd_resp_send_err(req, HTTPD_500_INTERNAL_SERVER_ERROR, "Scan unavailable");
    static wifi_ap_record_t aps[24];
    uint16_t count = 24;
    if (esp_wifi_scan_get_ap_records(&count, aps) != ESP_OK) {
        esp_wifi_clear_ap_list();
        return httpd_resp_send_err(req, HTTPD_500_INTERNAL_SERVER_ERROR, "Scan unavailable");
    }
    httpd_resp_set_type(req, "text/plain");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    for (unsigned i = 0; i < count; ++i) {
        size_t len = strnlen((char *)aps[i].ssid, 32);
        if (!len || (aps[i].authmode != WIFI_AUTH_WPA2_PSK && aps[i].authmode != WIFI_AUTH_WPA_WPA2_PSK &&
            aps[i].authmode != WIFI_AUTH_WPA2_WPA3_PSK
#if CONFIG_ESP_WIFI_ENABLE_WPA3_SAE
            && aps[i].authmode != WIFI_AUTH_WPA3_PSK
#endif
        )) continue;
        char line[66];
        for (size_t j = 0; j < len; ++j) snprintf(line + j*2, 3, "%02x", aps[i].ssid[j]);
        line[2*len] = '\n';
        if (httpd_resp_send_chunk(req, line, 2*len+1) != ESP_OK) return ESP_FAIL;
    }
    return httpd_resp_send_chunk(req, NULL, 0);
}

static void station_event(void *ctx, esp_event_base_t base, int32_t id, void *data)
{
    xEventGroupSetBits(connection, base == IP_EVENT ? BIT0 : BIT1);
}

static void join_network(void *arg)
{
    char ssid[33] = {0}, password[65] = {0};
    memcpy(ssid, candidate.sta.ssid, 32);
    memcpy(password, candidate.sta.password, 64);
    xEventGroupClearBits(connection, BIT0 | BIT1);
    bool joined = esp_wifi_set_config(WIFI_IF_STA, &candidate) == ESP_OK && esp_wifi_connect() == ESP_OK &&
                  (xEventGroupWaitBits(connection, BIT0 | BIT1, pdFALSE, pdFALSE, pdMS_TO_TICKS(22000)) & BIT0);
    explicit_bzero(&candidate, sizeof(candidate));
    esp_err_t saved = ESP_FAIL;
    nvs_handle_t settings;
    if (joined && nvs_open("vb_device", NVS_READWRITE, &settings) == ESP_OK) {
        saved = nvs_set_str(settings, "wifi_pass", password);
        if (saved == ESP_OK) saved = nvs_set_str(settings, "ssid", ssid);
        if (saved == ESP_OK) saved = nvs_commit(settings);
        nvs_close(settings);
    }
    explicit_bzero(password, sizeof(password));
    if (saved == ESP_OK) {
        atomic_store(&phase, CONNECTED);
        vTaskDelay(pdMS_TO_TICKS(4000));
        esp_restart();
    }
    if (esp_wifi_disconnect() == ESP_OK)
        xEventGroupWaitBits(connection, BIT1, pdTRUE, pdFALSE, pdMS_TO_TICKS(1000));
    atomic_store(&phase, joined ? SAVE_FAILED : WIFI_FAILED);
    vTaskDelete(NULL);
}

static esp_err_t join(httpd_req_t *req)
{
    char type[40];
    if (!on_ap(req) || httpd_req_get_hdr_value_str(req, "Content-Type", type, sizeof(type)) != ESP_OK ||
        strcmp(type, "application/octet-stream") != 0)
        return httpd_resp_send_err(req, HTTPD_403_FORBIDDEN, "Use the setup page");
    if (atomic_load(&phase) == JOINING || atomic_load(&phase) == CONNECTED) return status(req);
    unsigned char data[97];
    if (req->content_len < 10 || req->content_len > sizeof(data))
        return httpd_resp_send_err(req, HTTPD_400_BAD_REQUEST, "Invalid credentials");
    size_t used = 0;
    while (used < req->content_len) {
        int n = httpd_req_recv(req, (char *)data + used, req->content_len - used);
        if (n <= 0) { explicit_bzero(data, sizeof(data)); return ESP_FAIL; }
        used += n;
    }
    const size_t ss = data[0];
    bool valid_key = true;
    if (used == 1+ss+64) {
        for (size_t i = 1+ss; i < used; ++i) if (!isxdigit(data[i])) valid_key = false;
    }
    if (!ss || ss > 32 || used < 1+ss+8 || used > 1+ss+64 || memchr(data+1, 0, used-1) || !valid_key) {
        explicit_bzero(data, sizeof(data));
        return httpd_resp_send_err(req, HTTPD_400_BAD_REQUEST, "Invalid credentials");
    }
    memset(&candidate, 0, sizeof(candidate));
    memcpy(candidate.sta.ssid, data+1, ss);
    memcpy(candidate.sta.password, data+1+ss, used-1-ss);
    explicit_bzero(data, sizeof(data));
    candidate.sta.threshold.authmode = WIFI_AUTH_WPA2_PSK;
#if CONFIG_ESP_WIFI_ENABLE_WPA3_SAE
    candidate.sta.sae_pwe_h2e = WPA3_SAE_PWE_BOTH;
#endif
    atomic_store(&phase, JOINING);
    if (xTaskCreate(join_network, "vb_join", 4096, NULL, 4, NULL) != pdPASS) {
        explicit_bzero(&candidate, sizeof(candidate));
        atomic_store(&phase, WIFI_FAILED);
    }
    return status(req);
}

// The example's wildcard DNS redirect, limited to a single uncompressed A/IN
// question. Bind to the provisioning interface throughout the AP+STA handoff.
static void portal_dns(void *arg)
{
    const struct sockaddr_in ap = { .sin_family=AF_INET, .sin_port=htons(53), .sin_addr.s_addr=inet_addr("192.168.4.1") };
    int fd = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
    if (fd >= 0 && bind(fd, (struct sockaddr *)&ap, sizeof(ap)) == 0) {
        for (;;) {
            uint8_t packet[528];
            struct sockaddr_in peer;
            socklen_t size = sizeof(peer);
            int n = recvfrom(fd, packet, 512, 0, (struct sockaddr *)&peer, &size);
            if (n < 0) break;
            if (n < 17 || (packet[2] & 0xf8) || packet[4] || packet[5] != 1) continue;
            size_t end = 12;
            while (end < n && packet[end] && packet[end] <= 63) end += 1 + packet[end];
            if (end+5 > n || packet[end] || packet[end+3] || packet[end+4] != 1) continue;
            bool ipv4 = packet[end+1] == 0 && packet[end+2] == 1;
            packet[2] = 0x81; packet[3] = 0x80;
            memset(packet+6, 0, 6);
            packet[7] = ipv4;
            end += 5;
            if (ipv4) {
                static const uint8_t answer[] = {192,12,0,1,0,1,0,0,0,15,0,4,192,168,4,1};
                memcpy(packet+end, answer, sizeof(answer));
                end += sizeof(answer);
            }
            sendto(fd, packet, end, 0, (struct sockaddr *)&peer, size);
        }
    }
    if (fd >= 0) close(fd);
    vTaskDelete(NULL);
}

bool vb_start_phone_portal(void)
{
    nvs_handle_t settings;
    if (nvs_open("vb_device", NVS_READONLY, &settings) != ESP_OK) return false;
    wifi_config_t ap = {0};
    size_t len = sizeof(ap.ap.password);
    esp_err_t err = nvs_get_str(settings, "setup_psk", (char *)ap.ap.password, &len);
    nvs_close(settings);
    if (err != ESP_OK || (len != 17 &&
        (len != 9 || strspn((const char *)ap.ap.password, "0123456789") != 8))) return false;
    uint8_t mac[6];
    ESP_ERROR_CHECK(esp_efuse_mac_get_default(mac));
    snprintf((char *)ap.ap.ssid, sizeof(ap.ap.ssid), "VibeBoard-%02X%02X%02X", mac[3], mac[4], mac[5]);
    ap.ap.authmode = WIFI_AUTH_WPA2_PSK;
    ap.ap.max_connection = 2;
    esp_netif_t *netif = esp_netif_create_default_wifi_ap();
    connection = xEventGroupCreate();
    ESP_ERROR_CHECK(netif && connection ? ESP_OK : ESP_ERR_NO_MEM);
    ESP_ERROR_CHECK(esp_event_handler_register(IP_EVENT, IP_EVENT_STA_GOT_IP, station_event, NULL));
    ESP_ERROR_CHECK(esp_event_handler_register(WIFI_EVENT, WIFI_EVENT_STA_DISCONNECTED, station_event, NULL));
    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_APSTA));
    ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_AP, &ap));
    explicit_bzero(&ap, sizeof(ap));
    ESP_ERROR_CHECK(esp_wifi_start());
    esp_netif_dhcps_stop(netif);
    ESP_ERROR_CHECK(esp_netif_dhcps_option(netif, ESP_NETIF_OP_SET, ESP_NETIF_CAPTIVEPORTAL_URI, (void *)portal_uri, strlen(portal_uri)));
    ESP_ERROR_CHECK(esp_netif_dhcps_start(netif));
    httpd_handle_t server;
    httpd_config_t config = HTTPD_DEFAULT_CONFIG();
    config.lru_purge_enable = true;
    ESP_ERROR_CHECK(httpd_start(&server, &config));
    const httpd_uri_t routes[] = {
        { .uri="/", .method=HTTP_GET, .handler=root }, { .uri="/scan", .method=HTTP_GET, .handler=scan },
        { .uri="/join", .method=HTTP_POST, .handler=join }, { .uri="/status", .method=HTTP_GET, .handler=status },
    };
    for (unsigned i=0; i<sizeof(routes)/sizeof(routes[0]); ++i)
        ESP_ERROR_CHECK(httpd_register_uri_handler(server, &routes[i]));
    ESP_ERROR_CHECK(httpd_register_err_handler(server, HTTPD_404_NOT_FOUND, redirect));
    ESP_ERROR_CHECK(xTaskCreate(portal_dns, "vb_portal_dns", 3072, NULL, 3, NULL) == pdPASS ? ESP_OK : ESP_ERR_NO_MEM);
    return true;
}
