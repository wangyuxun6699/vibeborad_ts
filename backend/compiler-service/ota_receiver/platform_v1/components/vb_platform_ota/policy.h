#pragma once
#include <stdbool.h>

#define VB_ID_SIZE 129
#define VB_SHA_SIZE 65
#define VB_VERSION_SIZE 32
#define VB_ARTIFACT_URL_SIZE 1536

bool vb_https_url(const char *url, bool origin_only);
bool vb_safe_id(const char *id);
bool vb_compatible_release(const char *board, const char *release_board, const char *kind,
                           const char *version, const char *sha256, const char *url);
typedef enum { VB_NO_RECEIPT, VB_PREVIOUS_IMAGE, VB_UNKNOWN_SLOT_STATE, VB_CHECK_RUNNING_IMAGE } vb_boot_action_t;
vb_boot_action_t vb_boot_action(bool receipt_for_boot, bool running_target, bool pending_or_valid);
