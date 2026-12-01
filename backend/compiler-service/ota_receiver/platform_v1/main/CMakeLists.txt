idf_component_register(SRCS "main.c" INCLUDE_DIRS "."
    REQUIRES vb_platform_ota nvs_flash esp_wifi esp_event esp_netif)
