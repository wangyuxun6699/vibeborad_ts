/* Included in the PAN application and its separate DFU program. */
#include "bf0_sibles_nvds.h"
#include "webclient.h"
#include "cJSON.h"
#include <rthw.h>
#include <ulog.h>
#include <stdbool.h>

#define VB_ORIGIN "@ORIGIN@"
#define VB_TOKEN_KEY "vb_fleet_token"
#define VB_ATTEMPT_KEY "vb_fleet_ota"
#define VB_LOG_CHUNK 768

static struct {
    char data[4096];
    size_t first, used;
    char session[37];
    rt_thread_t thread;
    struct rt_mutex transport;
    bool ready;
} vb_log;
static struct ulog_backend vb_log_backend;

static bool vb_valid(const char *value, size_t size, bool uuid)
{
    if (!value || strlen(value) != size) return false;
    for (size_t i = 0; i < size; i++)
    {
        if (uuid && (i == 8 || i == 13 || i == 18 || i == 23))
        {
            if (value[i] != '-') return false;
        }
        else if (!((value[i] >= '0' && value[i] <= '9') || (value[i] >= 'a' && value[i] <= 'f'))) return false;
    }
    return true;
}

static bool vb_read_token(char token[69])
{
    token[68] = 0;
    return sifli_nvds_flash_adaptor_read(VB_TOKEN_KEY, token, 68) == 68 &&
           !memcmp(token, "vbd_", 4) && vb_valid(token + 4, 64, false);
}

static void vb_capture(struct ulog_backend *backend, rt_uint32_t level, const char *tag,
                       rt_bool_t raw, const char *log, size_t len)
{
    if (raw == RAW_BIN || raw == RAW_BIN_MIX || rt_thread_self() == vb_log.thread ||
        (tag && (!strncmp(tag, "webclient", 9) || !strncmp(tag, "mbe.tls", 7)))) return;
    if (len > sizeof(vb_log.data))
    {
        log += len - sizeof(vb_log.data);
        len = sizeof(vb_log.data);
    }
    rt_base_t irq = rt_hw_interrupt_disable();
    size_t tail = (vb_log.first + vb_log.used) % sizeof(vb_log.data);
    size_t headroom = sizeof(vb_log.data) - tail;
    if (headroom > len) headroom = len;
    memcpy(vb_log.data + tail, log, headroom);
    memcpy(vb_log.data, log + headroom, len - headroom);
    vb_log.used += len;
    if (vb_log.used > sizeof(vb_log.data))
    {
        vb_log.first = (vb_log.first + vb_log.used) % sizeof(vb_log.data);
        vb_log.used = sizeof(vb_log.data);
    }
    rt_hw_interrupt_enable(irq);
}

static void vb_set_session(const cJSON *value)
{
    if (!cJSON_IsString(value) && !cJSON_IsNull(value)) return;
    const char *id = cJSON_IsString(value) && vb_valid(value->valuestring, 36, true) ? value->valuestring : "";
    rt_base_t irq = rt_hw_interrupt_disable();
    memcpy(vb_log.session, id, id[0] ? sizeof(vb_log.session) : 1);
    rt_hw_interrupt_enable(irq);
}

static void vb_take_log(char session[37], char output[VB_LOG_CHUNK + 1], bool latest)
{
    output[0] = 0;
    rt_base_t irq = rt_hw_interrupt_disable();
    memcpy(session, vb_log.session, sizeof(vb_log.session));
    if (session[0])
    {
        if (latest && vb_log.used > VB_LOG_CHUNK)
        {
            vb_log.first = (vb_log.first + vb_log.used - VB_LOG_CHUNK) % sizeof(vb_log.data);
            vb_log.used = VB_LOG_CHUNK;
        }
        while (vb_log.used && ((unsigned char)vb_log.data[vb_log.first] & 0xc0) == 0x80)
        {
            vb_log.first = (vb_log.first + 1) % sizeof(vb_log.data);
            vb_log.used--;
        }
        size_t count = vb_log.used < VB_LOG_CHUNK ? vb_log.used : VB_LOG_CHUNK;
        while (count && count < vb_log.used &&
               ((unsigned char)vb_log.data[(vb_log.first + count) % sizeof(vb_log.data)] & 0xc0) == 0x80) count--;
        for (size_t i = 0; i < count; i++)
        {
            char byte = vb_log.data[(vb_log.first + i) % sizeof(vb_log.data)];
            output[i] = byte ? byte : ' ';
        }
        output[count] = 0;
        vb_log.first = (vb_log.first + count) % sizeof(vb_log.data);
        vb_log.used -= count;
    }
    rt_hw_interrupt_enable(irq);
}

static cJSON *vb_json_post(const char *token, const char *url, const char *body, bool read_response)
{
    struct webclient_session *session = webclient_session_create(2048);
    if (!session) return NULL;
    int len = strlen(body);
    cJSON *reply = NULL;
    webclient_header_fields_add(session, "Authorization: Bearer %s\r\n", token);
    webclient_header_fields_add(session, "Content-Type: application/json\r\n");
    webclient_header_fields_add(session, "Content-Length: %d\r\n", len);
    if (webclient_post(session, url, body, len) == 200 && read_response)
    {
        char response[768] = {0};
        int size = webclient_content_length_get(session);
        if (size > 0 && size < sizeof(response) && webclient_read(session, response, size) == size)
            reply = cJSON_Parse(response);
    }
    webclient_close(session);
    return reply;
}

static void vb_send_console(const char *token, bool latest)
{
    if (!vb_log.ready || rt_mutex_take(&vb_log.transport, 0) != RT_EOK) return;
    char session[37], text[VB_LOG_CHUNK + 1];
    vb_take_log(session, text, latest);
    cJSON *body = cJSON_CreateObject();
    if (body)
    {
        bool ok = !session[0] || (cJSON_AddStringToObject(body, "session", session) &&
                                  cJSON_AddStringToObject(body, "message", text));
        char *json = ok ? cJSON_PrintUnformatted(body) : NULL;
        cJSON *answer = json ? vb_json_post(token, VB_ORIGIN "/api/v1/fleet/board/console", json, true) : NULL;
        if (answer) vb_set_session(cJSON_GetObjectItemCaseSensitive(answer, "session"));
        cJSON_Delete(answer);
        cJSON_free(json);
        cJSON_Delete(body);
    }
    rt_mutex_release(&vb_log.transport);
}

#ifdef VB_CONSOLE_DFU
static void vb_pan_phase(const char *status)
{
    char token[69] = {0}, attempt[37] = {0};
    if (!vb_read_token(token) ||
        sifli_nvds_flash_adaptor_read(VB_ATTEMPT_KEY, attempt, 36) != 36 || !vb_valid(attempt, 36, true)) return;
    char url[180];
    rt_snprintf(url, sizeof(url), VB_ORIGIN "/api/v1/fleet/board/update/%s", attempt);
    cJSON *body = cJSON_CreateObject();
    if (!body) return;
    bool ok = cJSON_AddStringToObject(body, "status", status) != NULL;
    if (!strcmp(status, "starting"))
    {
        char session[37], text[VB_LOG_CHUNK + 1];
        vb_take_log(session, text, true);
        if (text[0] && (!cJSON_AddStringToObject(body, "consoleSession", session) ||
                        !cJSON_AddStringToObject(body, "consoleText", text)))
        {
            cJSON_DeleteItemFromObjectCaseSensitive(body, "consoleSession");
            cJSON_DeleteItemFromObjectCaseSensitive(body, "consoleText");
        }
    }
    char *json = ok ? cJSON_PrintUnformatted(body) : NULL;
    if (json) vb_json_post(token, url, json, false);
    cJSON_free(json);
    cJSON_Delete(body);
}
#endif

static void vb_console_worker(void *unused)
{
    for (;;)
    {
        rt_base_t irq = rt_hw_interrupt_disable();
        bool live = vb_log.session[0] != 0;
        rt_hw_interrupt_enable(irq);
#ifdef VB_CONSOLE_DFU
        bool poll = true;
#else
        bool poll = live;
#endif
        if (poll && VB_CONSOLE_NETWORK)
        {
            char token[69] = {0};
            if (vb_read_token(token)) vb_send_console(token, false);
        }
        rt_thread_mdelay(live ? 2500 : 1500);
    }
}

static int vb_console_start(void)
{
    vb_log_backend.output = vb_capture;
    if (rt_mutex_init(&vb_log.transport, "vb_http", RT_IPC_FLAG_PRIO) != RT_EOK ||
        ulog_backend_register(&vb_log_backend, "vb_log", RT_FALSE) != RT_EOK) return -RT_ERROR;
    vb_log.thread = rt_thread_create("vb_log", vb_console_worker, RT_NULL, 9216, 27, 10);
    vb_log.ready = vb_log.thread != RT_NULL;
    return vb_log.ready ? rt_thread_startup(vb_log.thread) : -RT_ENOMEM;
}
INIT_APP_EXPORT(vb_console_start);
