#include <stdbool.h>

// Run the original BOOT key example after the fleet receiver configures Wi-Fi.
#define app_main boot_key_start
#include "boot_key_original.inc"
#undef app_main

bool vibe_application_start(void)
{
    boot_key_start();
    return gpio_evt_queue != NULL;
}
