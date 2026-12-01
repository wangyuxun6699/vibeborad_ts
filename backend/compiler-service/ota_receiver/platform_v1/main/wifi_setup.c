#include "wifi_setup.h"
#include <stdio.h>
#include <string.h>
#include "driver/uart.h"
#include "esp_mac.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#define SCAN_RECORDS 32
#define FRAME "VIBEBOARD_WIFI1 "

static wifi_ap_record_t records[SCAN_RECORDS];

#if CONFIG_IDF_TARGET_ESP32S2 && CONFIG_ESP_CONSOLE_USB_CDC
static bool mirror_uart;

static void setup_uart_mirror(void)
{
    const uart_config_t cfg = {
        .baud_rate = 115200, .data_bits = UART_DATA_8_BITS, .parity = UART_PARITY_DISABLE,
        .stop_bits = UART_STOP_BITS_1, .flow_ctrl = UART_HW_FLOWCTRL_DISABLE, .source_clk = UART_SCLK_DEFAULT,
    };
    mirror_uart = uart_param_config(UART_NUM_0, &cfg) == ESP_OK &&
                  uart_set_pin(UART_NUM_0, 43, 44, UART_PIN_NO_CHANGE, UART_PIN_NO_CHANGE) == ESP_OK &&
                  uart_driver_install(UART_NUM_0, 256, 0, 0, NULL, 0) == ESP_OK;
}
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

static bool compatible(wifi_auth_mode_t auth)
{
#if CONFIG_ESP_WIFI_ENABLE_WPA3_SAE
    if (auth == WIFI_AUTH_WPA3_PSK) return true;
#endif
    return auth == WIFI_AUTH_WPA2_PSK || auth == WIFI_AUTH_WPA_WPA2_PSK || auth == WIFI_AUTH_WPA2_WPA3_PSK;
}

void vb_wifi_setup_scan(const char *board_id)
{
#if CONFIG_IDF_TARGET_ESP32S2 && CONFIG_ESP_CONSOLE_USB_CDC
    setup_uart_mirror();
#endif
    uint8_t mac[6];
    ESP_ERROR_CHECK(esp_efuse_mac_get_default(mac));
    char device[13], line[124];
    hex(mac, sizeof(mac), device);
    for (;;) {
        if (esp_wifi_scan_start(NULL, true) == ESP_OK) {
            uint16_t count = SCAN_RECORDS;
            if (esp_wifi_scan_get_ap_records(&count, records) == ESP_OK) {
                snprintf(line, sizeof(line), "\n" FRAME "BEGIN %s %s\n", board_id, device);
                send_line(line);
                for (uint16_t i = 0; i < count; i++) {
                    const wifi_ap_record_t *ap = &records[i];
                    size_t size = strnlen((const char *)ap->ssid, 32);
                    if (!size || !compatible(ap->authmode)) continue;
                    char ssid[65];
                    hex(ap->ssid, size, ssid);
                    snprintf(line, sizeof(line), FRAME "AP %s %d\n", ssid, ap->rssi);
                    send_line(line);
                }
                send_line(FRAME "END\n");
            } else {
                esp_wifi_clear_ap_list();
            }
        }
        vTaskDelay(pdMS_TO_TICKS(3500));
    }
}
