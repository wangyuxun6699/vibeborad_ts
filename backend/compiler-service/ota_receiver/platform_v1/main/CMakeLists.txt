set(application_sources "main.c" "wifi_setup.c")
if(EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/app.c")
    list(APPEND application_sources "app.c")
endif()
idf_component_register(SRCS ${application_sources} INCLUDE_DIRS "."
    REQUIRES vb_platform_ota nvs_flash esp_wifi esp_event esp_netif esp_hw_support esp_driver_uart)
if(VIBEBOARD_GENERIC_RECEIVER)
    target_compile_definitions(${COMPONENT_LIB} PRIVATE VB_BOARD_ID="${IDF_TARGET}")
endif()
