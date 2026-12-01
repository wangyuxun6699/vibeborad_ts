#include "policy.h"
#include <string.h>

bool vb_safe_id(const char *s)
{
    if (!s || !s[0] || strlen(s) >= VB_ID_SIZE) return false;
    const char *alnum = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    if (!strchr(alnum, s[0])) return false;
    for (; *s; ++s) if (!strchr(alnum, *s) && !strchr("._:-", *s)) return false;
    return true;
}

bool vb_https_url(const char *url, bool origin_only)
{
    if (!url || strncmp(url, "https://", 8)) return false;
    const char *host = url + 8;
    size_t host_len = strcspn(host, "/?#");
    if (!host_len || memchr(host, '@', host_len) || (origin_only && host[host_len])) return false;
    for (const char *s = host; *s; ++s)
        if ((unsigned char)*s < 33 || (unsigned char)*s > 126 || *s == '\\' || *s == '#') return false;
    return true;
}

bool vb_compatible_release(const char *board, const char *release_board, const char *kind,
                           const char *version, const char *sha256, const char *url)
{
    return !strcmp(board, release_board) && !strcmp(kind, "native") && version[0] && strlen(version) < VB_VERSION_SIZE &&
           strlen(sha256) == 64 && strspn(sha256, "0123456789abcdef") == 64 &&
           strlen(url) < VB_ARTIFACT_URL_SIZE && vb_https_url(url, false);
}

vb_boot_action_t vb_boot_action(bool receipt_for_boot, bool running_target, bool pending_or_valid)
{
    if (!receipt_for_boot) return VB_NO_RECEIPT;
    if (!running_target) return VB_PREVIOUS_IMAGE;
    if (!pending_or_valid) return VB_UNKNOWN_SLOT_STATE;
    return VB_CHECK_RUNNING_IMAGE;
}
