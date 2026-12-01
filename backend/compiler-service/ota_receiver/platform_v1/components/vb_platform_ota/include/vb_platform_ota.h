#pragma once
#include <stdbool.h>
#include "esp_err.h"

// Mirror the app's console output before starting its tasks and Wi-Fi.
void vb_platform_ota_console_init(void);

// Call once at startup, after NVS and the application's hardware are initialized.
// Keep board_id alive for the worker lifetime. health works before network_ready.
esp_err_t vb_platform_ota_start(const char *board_id, bool (*health)(void), bool (*network_ready)(void));
