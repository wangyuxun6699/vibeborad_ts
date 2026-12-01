#include <stdbool.h>
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

static void heartbeat(void *arg)
{
    unsigned int tick = 0;
    for (;;) {
        ESP_LOGI("vibeboard", "Board running (%u)", ++tick);
        vTaskDelay(pdMS_TO_TICKS(2000));
    }
}

bool vibe_application_start(void)
{
    return xTaskCreate(heartbeat, "vb_heartbeat", 3072, NULL, 2, NULL) == pdPASS;
}
