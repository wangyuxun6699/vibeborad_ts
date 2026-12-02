#include "wifi_setup.h"
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <strings.h>
#include <unistd.h>
#include "driver/uart.h"
#include "esp_event.h"
#include "esp_mac.h"
#include "esp_netif.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/event_groups.h"
#include "freertos/task.h"
#if CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG_ENABLED
#include "driver/usb_serial_jtag.h"
#endif

#define SCAN_RECORDS 32
#define FRAME "VIBEBOARD_WIFI1 "
#define PROBE_CMD "VB_WIFI_PROBE "
#define TEST_CMD "VB_WIFI_TEST "

#define GOT_IP BIT0
#define DISCONNECTED BIT1
#define AUTH_FAILED BIT2
#define NO_AP BIT3
#define ASSOCIATED BIT4
#define CONNECT_EVENTS (GOT_IP | DISCONNECTED | AUTH_FAILED | NO_AP | ASSOCIATED)

static wifi_ap_record_t records[SCAN_RECORDS];
static EventGroupHandle_t events;

typedef struct {
    char line[224];
    size_t used;
    bool discard;
    char nonce[17];
} setup_input_t;

static bool setup_uart(void)
{
#if CONFIG_ESP_CONSOLE_UART
    return uart_driver_install(CONFIG_ESP_CONSOLE_UART_NUM, 512, 0, 0, NULL, 0) == ESP_OK;
#elif CONFIG_IDF_TARGET_ESP32S2 && CONFIG_ESP_CONSOLE_USB_CDC
    const uart_config_t cfg = {
        .baud_rate = 115200, .data_bits = UART_DATA_8_BITS, .parity = UART_PARITY_DISABLE,
        .stop_bits = UART_STOP_BITS_1, .flow_ctrl = UART_HW_FLOWCTRL_DISABLE, .source_clk = UART_SCLK_DEFAULT,
    };
    return uart_param_config(UART_NUM_0, &cfg) == ESP_OK &&
           uart_set_pin(UART_NUM_0, 43, 44, UART_PIN_NO_CHANGE, UART_PIN_NO_CHANGE) == ESP_OK &&
           uart_driver_install(UART_NUM_0, 512, 0, 0, NULL, 0) == ESP_OK;
#else
    return false;
#endif
}

#if CONFIG_IDF_TARGET_ESP32S2 && CONFIG_ESP_CONSOLE_USB_CDC
static bool mirror_uart;
#endif

static void send_line(const char *line)
{
    fputs(line, stdout);
    fflush(stdout);
#if CONFIG_IDF_TARGET_ESP32S2 && CONFIG_ESP_CONSOLE_USB_CDC
    if (mirror_uart) uart_write_bytes(UART_NUM_0, line, strlen(line));
#endif
    // Secondary USB Serial/JTAG drains its small endpoint buffer asynchronously.
    vTaskDelay(pdMS_TO_TICKS(30));
}

static void hex(const uint8_t *bytes, size_t len, char *text)
{
    static const char digits[] = "0123456789abcdef";
    for (size_t i = 0; i < len; i++) {
        text[2 * i] = digits[bytes[i] >> 4];
        text[2 * i + 1] = digits[bytes[i] & 0xf];
    }
    text[2 * len] = '\0';
}

bool vb_wifi_auth_supported(wifi_auth_mode_t auth)
{
#if CONFIG_ESP_WIFI_ENABLE_WPA3_SAE
    if (auth == WIFI_AUTH_WPA3_PSK) return true;
#endif
    return auth == WIFI_AUTH_WPA2_PSK || auth == WIFI_AUTH_WPA_WPA2_PSK || auth == WIFI_AUTH_WPA2_WPA3_PSK;
}

static void scan(const char *board_id, const char *device)
{
    if (esp_wifi_scan_start(NULL, true) != ESP_OK) return;
    uint16_t count = SCAN_RECORDS;
    if (esp_wifi_scan_get_ap_records(&count, records) != ESP_OK) {
        esp_wifi_clear_ap_list();
        return;
    }
    char line[96];
    snprintf(line, sizeof(line), "\n" FRAME "BEGIN %s %s\n", board_id, device);
    send_line(line);
    for (uint16_t i = 0; i < count; i++) {
        const wifi_ap_record_t *ap = &records[i];
        size_t size = strnlen((const char *)ap->ssid, 32);
        if (!size || !vb_wifi_auth_supported(ap->authmode)) continue;
        char ssid[65];
        hex(ap->ssid, size, ssid);
        snprintf(line, sizeof(line), FRAME "AP %s %d\n", ssid, ap->rssi);
        send_line(line);
    }
    send_line(FRAME "END\n");
}

static int nibble(char digit)
{
    if (digit >= '0' && digit <= '9') return digit - '0';
    if (digit >= 'a' && digit <= 'f') return digit - 'a' + 10;
    return -1;
}

static int unhex(const char *input, uint8_t *output, size_t capacity)
{
    size_t length = strlen(input);
    if (!length || length % 2 || length / 2 > capacity) return -1;
    for (size_t i = 0; i < length / 2; i++) {
        int high = nibble(input[i * 2]), low = nibble(input[i * 2 + 1]);
        if (high < 0 || low < 0 || !(high || low)) return -1;
        output[i] = (high << 4) | low;
    }
    return length / 2;
}

static void network_event(void *context, esp_event_base_t base, int32_t id, void *data)
{
    if (base == IP_EVENT && id == IP_EVENT_STA_GOT_IP) {
        xEventGroupSetBits(events, GOT_IP);
    } else if (id == WIFI_EVENT_STA_CONNECTED) {
        xEventGroupSetBits(events, ASSOCIATED);
    } else if (id == WIFI_EVENT_STA_DISCONNECTED) {
        wifi_event_sta_disconnected_t *details = data;
        EventBits_t bits = DISCONNECTED;
        switch (details->reason) {
            case WIFI_REASON_AUTH_FAIL:
            case WIFI_REASON_4WAY_HANDSHAKE_TIMEOUT:
            case WIFI_REASON_HANDSHAKE_TIMEOUT: bits |= AUTH_FAILED; break;
            case WIFI_REASON_NO_AP_FOUND:
            case WIFI_REASON_NO_AP_FOUND_W_COMPATIBLE_SECURITY:
            case WIFI_REASON_NO_AP_FOUND_IN_AUTHMODE_THRESHOLD:
            case WIFI_REASON_NO_AP_FOUND_IN_RSSI_THRESHOLD: bits |= NO_AP; break;
        }
        xEventGroupSetBits(events, bits);
    }
}

static const char *test_connection(char *fields)
{
    char *password = strchr(fields, ' ');
    if (!password) return "ERROR";
    *password++ = '\0';
    wifi_config_t wifi = {0};
    int ssid_size = unhex(fields, wifi.sta.ssid, sizeof(wifi.sta.ssid));
    int pass_size = unhex(password, wifi.sta.password, sizeof(wifi.sta.password));
    wifi.sta.threshold.authmode = WIFI_AUTH_WPA2_PSK;
#if CONFIG_ESP_WIFI_ENABLE_WPA3_SAE
    wifi.sta.sae_pwe_h2e = WPA3_SAE_PWE_BOTH;
#endif
    esp_err_t set_config = ESP_ERR_INVALID_ARG;
    xEventGroupClearBits(events, CONNECT_EVENTS);
    if (ssid_size > 0 && pass_size >= 8) set_config = esp_wifi_set_config(WIFI_IF_STA, &wifi);
    explicit_bzero(&wifi, sizeof(wifi));
    if (set_config != ESP_OK || esp_wifi_connect() != ESP_OK) return "ERROR";
    EventBits_t bits = xEventGroupWaitBits(events, GOT_IP | DISCONNECTED, pdFALSE, pdFALSE, pdMS_TO_TICKS(15000));
    esp_wifi_disconnect();
    if (!(bits & DISCONNECTED)) {
        xEventGroupWaitBits(events, DISCONNECTED, pdFALSE, pdFALSE, pdMS_TO_TICKS(1000));
    }
    if (bits & GOT_IP) return "OK";
    if (bits & AUTH_FAILED) return "AUTH";
    if (bits & NO_AP) return "NO_AP";
    return bits & ASSOCIATED ? "NO_IP" : "TIMEOUT";
}

static void handle_line(setup_input_t *input, const char *board_id, const char *device)
{
    char reply[104];
    if (strncmp(input->line, PROBE_CMD, sizeof(PROBE_CMD) - 1) == 0) {
        const char *nonce = input->line + sizeof(PROBE_CMD) - 1;
        if (strlen(nonce) != 16 || strspn(nonce, "0123456789abcdef") != 16) return;
        memcpy(input->nonce, nonce, sizeof(input->nonce));
        snprintf(reply, sizeof(reply), "\n" FRAME "READY %s %s %s\n", nonce, board_id, device);
    } else if (input->nonce[0] && strncmp(input->line, TEST_CMD, sizeof(TEST_CMD) - 1) == 0) {
        char *nonce = input->line + sizeof(TEST_CMD) - 1;
        if (strncmp(nonce, input->nonce, 16) != 0 || nonce[16] != ' ') return;
        const char *result = test_connection(nonce + 17);
        snprintf(reply, sizeof(reply), "\n" FRAME "RESULT %s %s\n", input->nonce, result);
        input->nonce[0] = '\0';
    } else return;
    send_line(reply);
}

static void handle_input(setup_input_t *input, const uint8_t *bytes, int count, const char *board_id, const char *device)
{
    for (int i = 0; i < count; i++) {
        uint8_t byte = bytes[i];
        if (byte == '\n' || byte == '\r') {
            if (!input->discard && input->used) {
                input->line[input->used] = '\0';
                handle_line(input, board_id, device);
            }
            explicit_bzero(input->line, input->used);
            input->used = 0;
            input->discard = false;
        } else if (byte == 0 || input->used == sizeof(input->line) - 1) {
            input->discard = true;
        } else if (!input->discard) {
            input->line[input->used++] = byte;
        }
    }
}

void vb_wifi_setup_scan(const char *board_id)
{
    const bool uart = setup_uart();
    events = xEventGroupCreate();
    ESP_ERROR_CHECK(events ? ESP_OK : ESP_ERR_NO_MEM);
    ESP_ERROR_CHECK(esp_event_handler_register(WIFI_EVENT, WIFI_EVENT_STA_CONNECTED, network_event, NULL));
    ESP_ERROR_CHECK(esp_event_handler_register(WIFI_EVENT, WIFI_EVENT_STA_DISCONNECTED, network_event, NULL));
    ESP_ERROR_CHECK(esp_event_handler_register(IP_EVENT, IP_EVENT_STA_GOT_IP, network_event, NULL));
#if CONFIG_IDF_TARGET_ESP32S2 && CONFIG_ESP_CONSOLE_USB_CDC
    mirror_uart = uart;
    fcntl(STDIN_FILENO, F_SETFL, O_NONBLOCK);
    static setup_input_t cdc_input;
#endif
#if CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG_ENABLED
    usb_serial_jtag_driver_config_t usb_cfg = { .rx_buffer_size = 512, .tx_buffer_size = 512 };
    const bool usb_jtag = usb_serial_jtag_driver_install(&usb_cfg) == ESP_OK;
    static setup_input_t usb_input;
#endif
    static setup_input_t uart_input;
    uint8_t mac[6];
    ESP_ERROR_CHECK(esp_efuse_mac_get_default(mac));
    char device[13];
    hex(mac, sizeof(mac), device);
    int64_t next_scan = 0;
    for (;;) {
        uint8_t bytes[256];
#if CONFIG_ESP_CONSOLE_UART
        if (uart) {
            int count = uart_read_bytes(CONFIG_ESP_CONSOLE_UART_NUM, bytes, sizeof(bytes), 0);
            handle_input(&uart_input, bytes, count, board_id, device);
        }
#elif CONFIG_IDF_TARGET_ESP32S2 && CONFIG_ESP_CONSOLE_USB_CDC
        if (uart) {
            int count = uart_read_bytes(UART_NUM_0, bytes, sizeof(bytes), 0);
            handle_input(&uart_input, bytes, count, board_id, device);
        }
        handle_input(&cdc_input, bytes, read(STDIN_FILENO, bytes, sizeof(bytes)), board_id, device);
#endif
#if CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG_ENABLED
        if (usb_jtag) {
            int count = usb_serial_jtag_read_bytes(bytes, sizeof(bytes), 0);
            handle_input(&usb_input, bytes, count, board_id, device);
        }
#endif
        explicit_bzero(bytes, sizeof(bytes));
        if (esp_timer_get_time() >= next_scan) {
            scan(board_id, device);
            next_scan = esp_timer_get_time() + 3500000;
        }
        vTaskDelay(pdMS_TO_TICKS(20));
    }
}
