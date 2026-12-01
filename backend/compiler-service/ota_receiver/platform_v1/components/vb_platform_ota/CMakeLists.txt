idf_component_register(SRCS "agent.c" "transport.c" "image.c" "policy.c" "console.c"
    INCLUDE_DIRS "include"
    PRIV_REQUIRES app_update esp_http_client esp_partition esp_system esp_hw_support esp_timer esp_wifi json mbedtls nvs_flash)
