#include "app_ui.h"
static lv_obj_t *counter_label;
static int count = 0;
static void increment(lv_event_t *event) {
    (void)event;
    count++;
    lv_label_set_text_fmt(counter_label, "Count: %d", count);
}
void app_ui_create(lv_obj_t *root) {
    lv_obj_set_style_bg_color(root, lv_color_hex(0x102032), 0);
    lv_obj_t *title = lv_label_create(root);
    lv_label_set_text(title, "LVGL extracted module");
    lv_obj_set_style_text_color(title, lv_color_hex(0xFFFFFF), 0);
    lv_obj_align(title, LV_ALIGN_TOP_MID, 0, 24);
    counter_label = lv_label_create(root);
    lv_label_set_text(counter_label, "Count: 0");
    lv_obj_set_style_text_color(counter_label, lv_color_hex(0x78DCFF), 0);
    lv_obj_align(counter_label, LV_ALIGN_TOP_MID, 0, 75);
    lv_obj_t *button = lv_btn_create(root);
    lv_obj_set_size(button, 140, 56);
    lv_obj_align(button, LV_ALIGN_TOP_MID, 0, 130);
    lv_obj_add_event_cb(button, increment, LV_EVENT_CLICKED, NULL);
    lv_obj_t *label = lv_label_create(button);
    lv_label_set_text(label, "Tap +1");
    lv_obj_center(label);
}
