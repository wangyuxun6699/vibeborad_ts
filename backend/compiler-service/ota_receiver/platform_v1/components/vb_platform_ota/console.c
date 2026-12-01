#include "internal.h"
#include "vb_platform_ota.h"
#include <reent.h>
#include <stdarg.h>
#include <stdatomic.h>
#include <stdio.h>
#include <string.h>
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

static struct {
    char bytes[4096];
    size_t first, used;
    char session[VB_ID_SIZE];
    int64_t probe_until;
    bool (*network_ready)(void);
    bool installing;
} console;
static portMUX_TYPE mux = portMUX_INITIALIZER_UNLOCKED;
static FILE *console_out;
static _Atomic(TaskHandle_t) uploader;

static void notify_uploader(void)
{
    TaskHandle_t task = atomic_load(&uploader);
    if (task) xTaskNotifyGive(task);
}

static void remember(const char *bytes, size_t length)
{
    if (length > sizeof(console.bytes)) {
        bytes += length - sizeof(console.bytes);
        length = sizeof(console.bytes);
    }
    portENTER_CRITICAL(&mux);
    size_t tail = (console.first + console.used) % sizeof(console.bytes);
    size_t contiguous = sizeof(console.bytes) - tail;
    if (contiguous > length) contiguous = length;
    memcpy(console.bytes + tail, bytes, contiguous);
    memcpy(console.bytes, bytes + contiguous, length - contiguous);
    console.used += length;
    if (console.used > sizeof(console.bytes)) {
        console.first = (console.first + console.used) % sizeof(console.bytes);
        console.used = sizeof(console.bytes);
    }
    portEXIT_CRITICAL(&mux);
}

static int mirror(void *cookie, const char *bytes, int length)
{
    FILE *uart = cookie;
    size_t written = fwrite(bytes, 1, length, uart);
    if (xTaskGetCurrentTaskHandle() != atomic_load(&uploader)) remember(bytes, written);
    return written || !length ? (int)written : -1;
}

static int mirror_log(const char *format, va_list args)
{
    return vfprintf(console_out, format, args);
}

void vb_platform_ota_console_init(void)
{
    if (console_out) return;
    FILE *out = funopen(stdout, NULL, mirror, NULL, NULL);
    if (!out) return;
    setvbuf(out, NULL, _IOLBF, BUFSIZ);
    console_out = out;
    FILE *err = funopen(stderr, NULL, mirror, NULL, NULL);
    if (err) {
        setvbuf(err, NULL, _IONBF, 0);
        stderr = _GLOBAL_REENT->_stderr = err;
    }
    stdout = _GLOBAL_REENT->_stdout = out;
    esp_log_set_vprintf(mirror_log);
}

static void take_output(char session[VB_ID_SIZE], char output[VB_CONSOLE_CHUNK + 1], bool latest)
{
    output[0] = 0;
    portENTER_CRITICAL(&mux);
    memcpy(session, console.session, sizeof(console.session));
    if (!session[0]) {
        portEXIT_CRITICAL(&mux);
        return;
    }
    if (latest && console.used > VB_CONSOLE_CHUNK) {
        console.first = (console.first + console.used - VB_CONSOLE_CHUNK) % sizeof(console.bytes);
        console.used = VB_CONSOLE_CHUNK;
    }
    // Overflow may leave the buffer starting in the middle of a UTF-8 character.
    while (console.used && ((unsigned char)console.bytes[console.first] & 0xc0) == 0x80) {
        console.first = (console.first + 1) % sizeof(console.bytes);
        console.used--;
    }
    size_t count = console.used < VB_CONSOLE_CHUNK ? console.used : VB_CONSOLE_CHUNK;
    while (count && count < console.used &&
           ((unsigned char)console.bytes[(console.first + count) % sizeof(console.bytes)] & 0xc0) == 0x80) count--;
    for (size_t i = 0; i < count; i++) {
        char value = console.bytes[(console.first + i) % sizeof(console.bytes)];
        output[i] = value ? value : ' ';
    }
    output[count] = 0;
    console.first = (console.first + count) % sizeof(console.bytes);
    console.used -= count;
    portEXIT_CRITICAL(&mux);
}

bool vb_console_ready(void)
{
    return atomic_load(&uploader) != NULL;
}

void vb_console_session(const cJSON *value)
{
    if (!cJSON_IsString(value) && !cJSON_IsNull(value)) return;
    const char *session = cJSON_IsString(value) && strlen(value->valuestring) == 36 &&
                          vb_safe_id(value->valuestring) ? value->valuestring : "";
    portENTER_CRITICAL(&mux);
    bool opened = strcmp(console.session, session) && session[0];
    strlcpy(console.session, session, sizeof(console.session));
    portEXIT_CRITICAL(&mux);
    if (opened) notify_uploader();
}

void vb_console_installing(bool installing)
{
    portENTER_CRITICAL(&mux);
    console.installing = installing;
    portEXIT_CRITICAL(&mux);
    if (installing) notify_uploader();
}

void vb_console_rejoin(void)
{
    portENTER_CRITICAL(&mux);
    console.probe_until = esp_timer_get_time() + 20000000;
    portEXIT_CRITICAL(&mux);
    notify_uploader();
}

void vb_console_attach(cJSON *report)
{
    char session[VB_ID_SIZE], output[VB_CONSOLE_CHUNK + 1];
    take_output(session, output, true);
    if (!output[0]) return;
    if (!cJSON_AddStringToObject(report, "consoleSession", session) ||
        !cJSON_AddStringToObject(report, "consoleText", output)) {
        cJSON_DeleteItemFromObjectCaseSensitive(report, "consoleSession");
        cJSON_DeleteItemFromObjectCaseSensitive(report, "consoleText");
    }
}

static void upload(void *arg)
{
    for (;;) {
        int64_t now = esp_timer_get_time();
        portENTER_CRITICAL(&mux);
        bool live = console.session[0] != 0;
        bool needed = live || console.installing || now < console.probe_until;
        portEXIT_CRITICAL(&mux);
        if (needed && console.network_ready() &&
            heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT) >= 32768) {
            vb_credentials_t credentials = {0};
            if (vb_load_credentials(&credentials) && !strncmp(credentials.bearer, "vbd_", 4)) {
                char session[VB_ID_SIZE], output[VB_CONSOLE_CHUNK + 1];
                take_output(session, output, false);
                cJSON *request = cJSON_CreateObject();
                if (request) {
                    bool ok = !session[0] || (cJSON_AddStringToObject(request, "session", session) &&
                                              cJSON_AddStringToObject(request, "message", output));
                    char *body = ok ? cJSON_PrintUnformatted(request) : NULL;
                    cJSON *reply = NULL;
                    if (body && vb_api_post(&credentials, "/api/v1/fleet/board/console", body, &reply) == 200)
                        vb_console_session(cJSON_GetObjectItemCaseSensitive(reply, "session"));
                    cJSON_Delete(reply);
                    cJSON_free(body);
                    cJSON_Delete(request);
                }
                memset(&credentials, 0, sizeof(credentials));
            }
        }
        ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(live ? 2000 : 5000));
    }
}

void vb_console_start(bool (*network_ready)(void))
{
    if (!console_out) return;
    console.network_ready = network_ready;
    TaskHandle_t task;
    if (xTaskCreate(upload, "vb_console", 8192, NULL, 2, &task) == pdPASS) atomic_store(&uploader, task);
}
