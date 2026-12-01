"""Enable VibeBoard's four-argument launcher entries in the SiFli 2.5.2 Watch SDK."""

import argparse
from pathlib import Path


NATIVE = "#define BUILTIN_APP_EXPORT(name, icon, id, entry, n)"
RENAMED = "#define VIBEBOARD_SIFLI_APP_EXPORT(name, icon, id, entry, n)"
INSERT_BEFORE = '#include "gui_app_fwk2.h"'
ADAPTER = r"""
/* VibeBoard capsules from the SiFli 2.4 workspace use four arguments. */
#define VIBEBOARD_LEGACY_APP_EXPORT(name, icon, id, entry) \
    LV_IMG_DECLARE(img_passbook); \
    static int vibeboard_legacy_app_entry(intent_t intent) \
    { \
        (void)intent; \
        gui_app_regist_msg_handler(id, _Generic((entry), \
            gui_page_msg_cb_t: (entry), default: (gui_page_msg_cb_t)0)); \
        return 0; \
    } \
    VIBEBOARD_SIFLI_APP_EXPORT( \
        LV_EXT_STR_ID(mainmenu), LV_EXT_IMG_GET(img_passbook), id, \
        _Generic((entry), gui_page_msg_cb_t: vibeboard_legacy_app_entry, default: (entry)), 1)

#define VIBEBOARD_SELECT_APP_EXPORT(_1, _2, _3, _4, _5, selected, ...) selected
#define BUILTIN_APP_EXPORT(...) \
    VIBEBOARD_SELECT_APP_EXPORT(__VA_ARGS__, VIBEBOARD_SIFLI_APP_EXPORT, \
                                VIBEBOARD_LEGACY_APP_EXPORT)(__VA_ARGS__)

"""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sdk", type=Path)
    args = parser.parse_args()
    header = args.sdk / "middleware/include/gui_app_fwk.h"
    text = header.read_text(encoding="utf-8")
    if RENAMED in text and ADAPTER in text:
        return
    if text.count(NATIVE) != 1 or text.count(INSERT_BEFORE) != 1:
        parser.error("Expected the SiFli v2.5.2 launcher header")
    text = text.replace(NATIVE, RENAMED).replace(INSERT_BEFORE, ADAPTER + INSERT_BEFORE)
    header.write_text(text, encoding="utf-8")


if __name__ == "__main__":
    main()
