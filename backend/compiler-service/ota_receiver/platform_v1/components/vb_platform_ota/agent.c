#include "internal.h"
#include "vb_platform_ota.h"
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "esp_app_desc.h"
#include "esp_log.h"
#include "esp_mac.h"
#include "esp_ota_ops.h"
#include "esp_system.h"
#include "esp_task_wdt.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "nvs.h"

#if !CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE || !CONFIG_ESP_TASK_WDT_PANIC || !CONFIG_MBEDTLS_HAVE_TIME_DATE
#error "VibeBoard native OTA requires rollback, a resetting task watchdog and TLS certificate date checks"
#endif

enum { STAGED = 1, SUCCESS, FAILED, ROLLED_BACK };
static const char *TAG = "vb_ota_agent";
typedef struct {
    uint32_t format, phase, address, length;
    char install_id[VB_ID_SIZE], version[VB_VERSION_SIZE], sha256[VB_SHA_SIZE], error[96];
} receipt_t;

static struct {
    const char *board;
    bool (*health)(void);
    bool (*network_ready)(void);
    TaskHandle_t task;
} agent;

static const char *string_field(cJSON *obj, const char *key)
{
    const char *value = cJSON_GetStringValue(cJSON_GetObjectItemCaseSensitive(obj, key));
    return value ? value : "";
}

static esp_err_t persist(nvs_handle_t nvs, const receipt_t *r)
{
    esp_err_t err = nvs_set_blob(nvs, "receipt", r, sizeof(*r));
    return err == ESP_OK ? nvs_commit(nvs) : err;
}

static bool valid_receipt(const receipt_t *r)
{
    return r->format == 1 && r->phase >= STAGED && r->phase <= ROLLED_BACK &&
           memchr(r->install_id, 0, sizeof(r->install_id)) && vb_safe_id(r->install_id) &&
           memchr(r->version, 0, sizeof(r->version)) && memchr(r->sha256, 0, sizeof(r->sha256)) &&
           memchr(r->error, 0, sizeof(r->error));
}

bool vb_load_credentials(vb_credentials_t *c)
{
    nvs_handle_t nvs;
    if (nvs_open("vb_device", NVS_READONLY, &nvs) != ESP_OK) return false;
    size_t origin_len = sizeof(c->origin), token_len = sizeof(c->bearer);
    bool ok = nvs_get_str(nvs, "origin", c->origin, &origin_len) == ESP_OK &&
              nvs_get_str(nvs, "bearer", c->bearer, &token_len) == ESP_OK && vb_https_url(c->origin, true) && c->bearer[0];
    nvs_close(nvs);
    for (const char *s = c->bearer; ok && *s; s++) ok = (unsigned char)*s > 32 && (unsigned char)*s < 127 && *s != ',';
    return ok;
}

static bool fleet_device(const vb_credentials_t *c)
{
    return !strncmp(c->bearer, "vbd_", 4);
}

static int claim(const vb_credentials_t *c, cJSON **reply)
{
    if (!fleet_device(c)) return vb_api_post(c, "/api/v1/device/jobs/claim", "{}", reply);
    uint8_t mac[6];
    if (esp_read_mac(mac, ESP_MAC_WIFI_STA) != ESP_OK) return 0;
    char hwid[13];
    snprintf(hwid, sizeof(hwid), "%02x%02x%02x%02x%02x%02x", mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
    cJSON *body = cJSON_CreateObject();
    if (!body) return 0;
    bool fields = cJSON_AddStringToObject(body, "boardId", agent.board) &&
                  cJSON_AddStringToObject(body, "hardwareId", hwid) &&
                  cJSON_AddStringToObject(body, "version", esp_app_get_description()->version);
    if (fields && vb_console_ready()) cJSON_AddBoolToObject(body, "console", true);
    char *json = fields ? cJSON_PrintUnformatted(body) : NULL;
    int status = json ? vb_api_post(c, "/api/v1/fleet/board/check", json, reply) : 0;
    if (status == 200 && vb_console_ready()) vb_console_session(cJSON_GetObjectItemCaseSensitive(*reply, "console"));
    cJSON_free(json);
    cJSON_Delete(body);
    return status;
}

static int report(const vb_credentials_t *credentials, const receipt_t *r, const char *state)
{
    char path[200];
    snprintf(path, sizeof(path), fleet_device(credentials)
        ? "/api/v1/fleet/board/update/%s" : "/api/v1/device/jobs/%s/report", r->install_id);
    cJSON *message = cJSON_CreateObject();
    if (!message) return 0;
    bool ok = cJSON_AddStringToObject(message, "status", state) != NULL;
    if (!strcmp(state, "succeeded"))
        ok = ok && cJSON_AddStringToObject(message, "version", r->version) && cJSON_AddStringToObject(message, "sha256", r->sha256);
    if (r->error[0]) ok = ok && cJSON_AddStringToObject(message, "error", r->error);
    if (ok && fleet_device(credentials) && strcmp(state, "downloading")) vb_console_attach(message);
    char *body = ok ? cJSON_PrintUnformatted(message) : NULL;
    int status = body ? vb_api_post(credentials, path, body, NULL) : 0;
    cJSON_free(body);
    cJSON_Delete(message);
    return status;
}

static void result(receipt_t *r, uint32_t phase, const char *reason)
{
    r->phase = phase;
    strlcpy(r->error, reason, sizeof(r->error));
}

static bool collect_result(nvs_handle_t nvs, const vb_credentials_t *c, receipt_t *r)
{
    const char *state = r->phase == SUCCESS ? "succeeded" : r->phase == ROLLED_BACK ? "rolled_back" : "failed";
    int status = report(c, r, state);
    if (status == 404 || status == 409) {
        // A previous terminal report may already have committed before power loss.
        // Discard this receipt only when the authenticated server no longer offers this job.
        cJSON *reply = NULL;
        if (claim(c, &reply) == 200) {
            cJSON *current = cJSON_GetObjectItemCaseSensitive(reply, "job");
            const char *other = string_field(current, "installId");
            if (cJSON_IsNull(current) || (vb_safe_id(other) && strcmp(other, r->install_id))) status = 200;
        }
        cJSON_Delete(reply);
    }
    if (status != 200) return false;
    esp_err_t removed = nvs_erase_key(nvs, "receipt");
    return removed == ESP_ERR_NVS_NOT_FOUND || (removed == ESP_OK && nvs_commit(nvs) == ESP_OK);
}

static void check_boot(nvs_handle_t nvs, receipt_t *r)
{
    const esp_partition_t *running = esp_ota_get_running_partition();
    esp_ota_img_states_t state;
    bool state_known = esp_ota_get_state_partition(running, &state) == ESP_OK;
    bool tentative = state_known && state == ESP_OTA_IMG_PENDING_VERIFY;
    vb_boot_action_t action = vb_boot_action(r->phase == STAGED || r->phase == SUCCESS,
        running->address == r->address, state_known && (tentative || state == ESP_OTA_IMG_VALID));
    if (action == VB_NO_RECEIPT) {
        if (tentative) esp_ota_mark_app_invalid_rollback_and_reboot();
        return;
    }
    if (action == VB_PREVIOUS_IMAGE) {
        result(r, ROLLED_BACK, "previous image is running");
        if (tentative) esp_ota_mark_app_invalid_rollback_and_reboot();
        return;
    }
    if (action == VB_UNKNOWN_SLOT_STATE) {
        result(r, FAILED, "running slot has no verifiable boot state");
        return;
    }
    int64_t verify_start = esp_timer_get_time();
    bool matches = vb_image_matches(running, r->length, r->version, r->sha256);
    ESP_LOGI(TAG, "Boot %s: Flash verification %" PRId64 " ms (%s)", r->version,
             (esp_timer_get_time() - verify_start) / 1000, matches ? "matched" : "mismatch");
    bool monitored = tentative && esp_task_wdt_add(NULL) == ESP_OK;
    bool healthy = matches && (!tentative || monitored) && agent.health();
    if (monitored) esp_task_wdt_delete(NULL);
    if (!healthy) {
        const char *reason = !matches ? "running image digest or identity mismatch"
            : tentative && !monitored ? "startup watchdog could not be armed" : "local application startup failed";
        result(r, FAILED, reason);
        if (tentative) {
            persist(nvs, r);
            esp_ota_mark_app_invalid_rollback_and_reboot();
        }
        return;
    }
    if (tentative && esp_ota_mark_app_valid_cancel_rollback() != ESP_OK) {
        result(r, FAILED, "boot confirmation failed");
        persist(nvs, r);
        esp_ota_mark_app_invalid_rollback_and_reboot();
        return;
    }
    result(r, SUCCESS, "");
}

static bool release_fields(cJSON *job, vb_release_t *release)
{
    const char *version = string_field(job, "version"), *sha = string_field(job, "sha256"), *url = string_field(job, "artifactUrl");
    if (!vb_compatible_release(agent.board, string_field(job, "boardId"), string_field(job, "kind"), version, sha, url)) return false;
    strlcpy(release->version, version, sizeof(release->version));
    strlcpy(release->sha256, sha, sizeof(release->sha256));
    strlcpy(release->url, url, sizeof(release->url));
    return true;
}

static void install(nvs_handle_t nvs, const vb_credentials_t *c, cJSON *job, receipt_t *r)
{
    const char *id = string_field(job, "installId");
    if (!vb_safe_id(id)) return;
    memset(r, 0, sizeof(*r));
    r->format = 1;
    strlcpy(r->install_id, id, sizeof(r->install_id));
    vb_release_t release;
    const char *reason = "unsupported native release";
    if (release_fields(job, &release)) {
        const esp_partition_t *target = esp_ota_get_next_update_partition(NULL);
        if (fleet_device(c)) vb_console_installing(true);
        ESP_LOGI(TAG, "OTA %s: preparing firmware download", release.version);
        report(c, r, "downloading");
        reason = vb_download(&release, target, &r->length);
        if (!reason) {
            r->address = target->address;
            strlcpy(r->version, release.version, sizeof(r->version));
            strlcpy(r->sha256, release.sha256, sizeof(r->sha256));
            r->phase = STAGED;
            // Persist the evidence before changing boot selection. A reset at either side remains recoverable.
            if (persist(nvs, r) == ESP_OK && esp_ota_set_boot_partition(target) == ESP_OK) {
                ESP_LOGI(TAG, "OTA %s: selected new boot slot", release.version);
                report(c, r, "starting");
                esp_restart();
            }
            reason = "could not persist or select boot image";
        }
    }
    result(r, FAILED, reason);
    if (fleet_device(c)) vb_console_installing(false);
    persist(nvs, r);
}

static void worker(void *arg)
{
    nvs_handle_t nvs;
    if (nvs_open("vb_ota_v1", NVS_READWRITE, &nvs) != ESP_OK) {
        esp_ota_img_states_t state;
        if (esp_ota_get_state_partition(esp_ota_get_running_partition(), &state) == ESP_OK && state == ESP_OTA_IMG_PENDING_VERIFY)
            esp_ota_mark_app_invalid_rollback_and_reboot();
        vTaskDelete(NULL);
        return;
    }
    receipt_t receipt = {0};
    size_t len = sizeof(receipt);
    esp_err_t read = nvs_get_blob(nvs, "receipt", &receipt, &len);
    if (read != ESP_OK || len != sizeof(receipt) || !valid_receipt(&receipt)) memset(&receipt, 0, sizeof(receipt));
    check_boot(nvs, &receipt); // Boot acceptance works offline, before contacting the platform.
    if (receipt.phase) persist(nvs, &receipt);
    vb_credentials_t c = {0};
    if (vb_load_credentials(&c) && fleet_device(&c)) {
        vb_console_start(agent.network_ready);
        if (receipt.phase) vb_console_rejoin();
    }
    for (;;) {
        if (!agent.network_ready()) {
            vTaskDelay(pdMS_TO_TICKS(1000));
            continue;
        }
        int retry_ms = 10000;
        if (vb_load_credentials(&c)) {
            if (receipt.phase) {
                if (collect_result(nvs, &c, &receipt)) {
                    ESP_LOGI(TAG, "Boot %s: Spark acknowledged update result", receipt.version);
                    memset(&receipt, 0, sizeof(receipt));
                } else {
                    retry_ms = 3000;
                }
            } else {
                cJSON *reply = NULL;
                if (claim(&c, &reply) == 200) {
                    cJSON *job = cJSON_GetObjectItemCaseSensitive(reply, "job");
                    if (cJSON_IsObject(job)) install(nvs, &c, job, &receipt);
                }
                cJSON_Delete(reply);
            }
        }
        vTaskDelay(pdMS_TO_TICKS(retry_ms));
    }
}

esp_err_t vb_platform_ota_start(const char *board_id, bool (*health)(void), bool (*network_ready)(void))
{
    if (!board_id || !vb_safe_id(board_id) || !health || !network_ready) return ESP_ERR_INVALID_ARG;
    if (agent.task) return ESP_ERR_INVALID_STATE;
    agent.board = board_id;
    agent.health = health;
    agent.network_ready = network_ready;
    return xTaskCreate(worker, "vb_platform_ota", 16384, NULL, 4, &agent.task) == pdPASS ? ESP_OK : ESP_ERR_NO_MEM;
}
