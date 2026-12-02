#include <stdbool.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

void vb_imported_entry(void);

static void run_application(void *unused)
{
    vb_imported_entry();
    vTaskDelete(NULL);
}

bool vibe_application_start(void)
{
    return xTaskCreate(run_application, "imported_app", 12288, NULL, 2, NULL) == pdPASS;
}
