#pragma once
#include <stdbool.h>
#include "esp_err.h"

// Call once at startup, after NVS and the application's hardware are initialized.
// Keep board_id alive for the worker lifetime. health checks local application readiness.
esp_err_t vb_platform_ota_start(const char *board_id, bool (*health)(void));
