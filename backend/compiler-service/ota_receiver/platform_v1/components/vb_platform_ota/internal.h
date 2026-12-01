#pragma once
#include <stdbool.h>
#include <stdint.h>
#include "cJSON.h"
#include "esp_partition.h"
#include "policy.h"

#define VB_PROJECT_NAME "vb_native_v1"
#define VB_CONSOLE_CHUNK 768

typedef struct {
    char origin[256];
    char bearer[513];
} vb_credentials_t;

typedef struct {
    char version[VB_VERSION_SIZE];
    char sha256[VB_SHA_SIZE];
    char url[VB_ARTIFACT_URL_SIZE];
} vb_release_t;

int vb_api_post(const vb_credentials_t *credentials, const char *path, const char *body, cJSON **reply);
bool vb_load_credentials(vb_credentials_t *credentials);
void vb_console_start(bool (*network_ready)(void));
bool vb_console_ready(void);
void vb_console_session(const cJSON *value);
void vb_console_installing(bool installing);
void vb_console_rejoin(void);
void vb_console_attach(cJSON *report);
const char *vb_download(const vb_release_t *release, const esp_partition_t *target, uint32_t *written);
bool vb_image_matches(const esp_partition_t *partition, uint32_t length, const char *version, const char *digest);
