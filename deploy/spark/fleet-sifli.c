/* Appended to the SiFli PAN example's main.c by build-sifli-pan.py. */
#define VB_BOARD "@BOARD@"

static const char vb_image_identity[] = "VIBEBOARD-FLEET/1/" VB_BOARD "|" VERSION "|";

static void vb_pair(int argc, char **argv)
{
    if (argc != 2 || strlen(argv[1]) != 68 || strncmp(argv[1], "vbd_", 4) || !vb_valid(argv[1] + 4, 64, false))
    {
        rt_kprintf("VIBEBOARD_PAIR_INVALID\n");
        return;
    }
    if (!g_bt_app_env.pan_connected)
    {
        rt_kprintf("VIBEBOARD_PAIR_WAIT_PAN\n");
        return;
    }
    if (sifli_nvds_flash_adaptor_write(VB_TOKEN_KEY, argv[1], 68) != NVDS_OK)
    {
        rt_kprintf("VIBEBOARD_PAIR_STORAGE_ERROR\n");
        return;
    }
    rt_kprintf("VIBEBOARD_PAIR_SAVED\n");
}
MSH_CMD_EXPORT(vb_pair, Provision USB device credential);

static cJSON *vb_fleet_check(const char *token, const char *attempt)
{
    const char *chip = get_client_id();
    if (!vb_valid(chip, 36, true)) return NULL;
    char body[256];
    int len = rt_snprintf(body, sizeof(body),
                          "{\"boardId\":\"%s\",\"hardwareId\":\"%s\",\"version\":\"%s\",\"attempt\":\"%s\",\"console\":true}",
                          VB_BOARD, chip, VERSION, attempt);
    if (len < 1 || len >= sizeof(body)) return NULL;
    return vb_json_post(token, VB_ORIGIN "/api/v1/fleet/board/check", body, true);
}

static void vb_fleet_worker(void *unused)
{
    rt_kprintf("%s\n", vb_image_identity);
    for (;;)
    {
        char token[69] = {0};
        if (!g_bt_app_env.pan_connected || !vb_read_token(token))
        {
            rt_thread_mdelay(2000);
            continue;
        }
        char attempt[37] = {0};
        if (sifli_nvds_flash_adaptor_read(VB_ATTEMPT_KEY, attempt, 36) != 36 || !vb_valid(attempt, 36, true))
            attempt[0] = '\0';
        cJSON *reply = vb_fleet_check(token, attempt);
        if (reply)
        {
            const cJSON *console = cJSON_GetObjectItemCaseSensitive(reply, "console");
            vb_set_session(console);
            cJSON *target = cJSON_GetObjectItemCaseSensitive(reply, "pan");
            const char *id = cJSON_IsString(target) ? target->valuestring : NULL;
            if (vb_valid(id, 36, true))
            {
                char url[180], next[32] = {0};
                rt_snprintf(url, sizeof(url), VB_ORIGIN "/api/v1/fleet/pan/%s/manifest", id);
                if (dfu_pan_query_latest_version(url, VERSION, next, sizeof(next)) > 0 &&
                    sifli_nvds_flash_adaptor_write(VB_ATTEMPT_KEY, id, 36) == NVDS_OK &&
                    dfu_pan_set_update_flags() == 0)
                {
                    rt_kprintf("VibeBoard PAN OTA: switching to DFU for %s\n", next);
                    if (cJSON_IsString(console)) vb_send_console(token, true);
                    HAL_PMU_Reboot();
                }
            }
            cJSON_Delete(reply);
        }
        memset(token, 0, sizeof(token));
        rt_thread_mdelay(15000);
    }
}

static int vb_fleet_start(void)
{
    rt_thread_t thread = rt_thread_create("vb_fleet", vb_fleet_worker, RT_NULL, 12288, 26, 10);
    return thread ? rt_thread_startup(thread) : -RT_ENOMEM;
}
INIT_APP_EXPORT(vb_fleet_start);
