#pragma once
#include "esp_wifi_types.h"

void vb_wifi_setup_scan(const char *board_id);
bool vb_wifi_auth_supported(wifi_auth_mode_t auth);
