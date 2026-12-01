#include "policy.h"
#include <assert.h>
#include <string.h>

int main(void)
{
    const char *hash = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const char *board = "szpi_esp32s3";
    const char *url = "https://cdn.example/1.bin?ticket=short";
    assert(vb_https_url("https://platform.example:7443", true));
    assert(!vb_https_url("https://platform.example/path", true));
    assert(!vb_https_url("https://user@host", true));
    assert(!vb_https_url("https://host\\@bad", false));
    assert(!vb_https_url("http://plain/path", false));
    assert(!vb_https_url("https://host\nHeader", false));
    assert(vb_safe_id("job-123"));
    assert(!vb_safe_id("../claim"));
    assert(!vb_safe_id("job/2"));
    assert(vb_compatible_release(board, board, "native", "1.0.0", hash, url));
    assert(!vb_compatible_release(board, "rv1126b-aura", "native", "1.0.0", hash, url));
    assert(!vb_compatible_release(board, board, "runtime", "1.0.0", hash, url));
    assert(!vb_compatible_release(board, board, "native", "", hash, url));
    assert(!vb_compatible_release(board, board, "native", "12345678901234567890123456789012", hash, url));
    assert(!vb_compatible_release(board, board, "native", "1.0.0", hash + 1, url));
    // Includes loss of power after staging but before boot selection, and loss of the cloud ACK after local boot acceptance.
    assert(vb_boot_action(false, true, true) == VB_NO_RECEIPT);
    assert(vb_boot_action(true, false, true) == VB_PREVIOUS_IMAGE);
    assert(vb_boot_action(true, true, false) == VB_UNKNOWN_SLOT_STATE);
    assert(vb_boot_action(true, true, true) == VB_CHECK_RUNNING_IMAGE);
    return 0;
}
