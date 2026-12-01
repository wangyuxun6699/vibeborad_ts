#include <stdio.h>
#include "esp32_s3_szp.h"
#include "yingwu.h"


void app_main(void)
{
    bsp_i2c_init();  // I2C初始化
    pca9557_init();  // IO扩展芯片初始化
    if (bsp_lcd_init() != ESP_OK) return;
    if (lcd_draw_pictrue(0, 0, BSP_LCD_H_RES, BSP_LCD_V_RES, gImage_yingwu) != ESP_OK) return;
    vTaskDelay(500 / portTICK_PERIOD_MS);  // 延时500毫秒
    bsp_camera_init(); // 摄像头初始化
    app_camera_lcd(); // 让摄像头画面显示到LCD上
}
