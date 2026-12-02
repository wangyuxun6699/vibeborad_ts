"""Build an original SZPI example as an application for the fleet OTA partitions."""

import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys


SINGLE_IMAGE_EXAMPLES = (
    "02-attitude", "03-micro_sd", "04-audio_es7210", "05-audio_es8311",
    "06-lcd", "07-lcd_camera", "08-lcd_lvgl", "09-wifi_scan_connect", "10-ble_hid_device",
    "11-mp3_player", "13-human_face_detection",
)


def merge_defaults(original, receiver):
    # Keep the example's peripheral configuration and the receiver's partition layout.
    keys = {line.split("=", 1)[0] for line in receiver.splitlines() if line.startswith("CONFIG_")}
    kept = [line for line in original.splitlines()
            if line.split("=", 1)[0] not in keys and not (line.startswith("# ") and line[2:].split(" ", 1)[0] in keys)]
    return "\n".join(kept) + "\n" + receiver.replace('"../partitions.csv"', '"partitions.csv"')


def adapt_wifi_example(app):
    entry = app / "main.c"
    main, count = re.subn(r"    esp_err_t ret = nvs_flash_init\(\);.*?ESP_ERROR_CHECK\( ret \);\n", "",
                          entry.read_text(encoding="utf-8"), flags=re.S)
    if count != 1:
        raise ValueError("Unexpected Wi-Fi example NVS startup")
    entry.write_text(main, encoding="utf-8")

    ui = app / "app_ui.c"
    text = ui.read_text(encoding="utf-8")
    text, count = re.subn(r"    ESP_ERROR_CHECK\(esp_netif_init\(\)\);.*?ESP_ERROR_CHECK\(esp_wifi_init\(&cfg\)\);\n",
                          "", text, flags=re.S)
    if count != 1:
        raise ValueError("Unexpected Wi-Fi example station setup")
    # The receiver owns the station. Wait for initial association, then reuse it for the demo.
    text = text.replace('    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));\n'
                        '    ESP_ERROR_CHECK(esp_wifi_start());\n    esp_wifi_scan_start(NULL, true);', '''    esp_err_t scan = ESP_FAIL;
    for (int retry = 0; retry < 8 && scan != ESP_OK; ++retry) {
        scan = esp_wifi_scan_start(NULL, true);
        if (scan != ESP_OK) vTaskDelay(pdMS_TO_TICKS(1000));
    }
    if (scan != ESP_OK) {
        *ap_number = 0;
        return;
    }''')
    text = re.sub(r'^[ \t]*ESP_LOGI\(TAG, "[^"\n]*password:%s",\s*[^;]+;\n', '', text, flags=re.M)
    text = text.replace('            ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_STA, &wifi_config) );\n'
                        '            esp_wifi_connect();', '''            ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_STA, &wifi_config));
            xEventGroupClearBits(s_wifi_event_group, WIFI_CONNECTED_BIT | WIFI_FAIL_BIT);
            esp_wifi_disconnect();
            esp_wifi_connect();''')
    text = text.replace('lv_textarea_set_password_mode(ta_pass_text, false)', 'lv_textarea_set_password_mode(ta_pass_text, true)')
    if 'esp_wifi_start();' in text or 'password:%s' in text:
        raise ValueError("Unexpected Wi-Fi example scan or logging code")
    ui.write_text(text, encoding="utf-8")
    subset_wifi_font(app / "font_alipuhui20.c", text + main)


def subset_wifi_font(path, screen_text):
    """Keep the original UI glyphs and common SSID glyphs inside the OTA slot."""
    source = path.read_text(encoding="utf-8")
    bitmap_start = source.index("glyph_bitmap[] = {")
    bitmap_end = source.index("};", bitmap_start)
    bitmap = source[bitmap_start:bitmap_end]
    glyphs = list(re.finditer(r"/\* U\+([\dA-F]+) [^\n]*?\*/", bitmap))
    dsc_start = source.index("glyph_dsc[] = {")
    metrics = re.findall(r"\{\.bitmap_index = [^}]+\}", source[dsc_start:source.index("};", dsc_start)])
    if len(metrics) != len(glyphs) + 1:
        raise ValueError("Unexpected Alibaba font glyph table")

    wanted = set(range(32, 256)) | {ord(char) for char in screen_text if 32 <= ord(char) <= 0xffff} | {0xf1eb}
    for row in range(0xb0, 0xc5):
        for column in range(0xa1, 0xff):
            wanted.update(map(ord, bytes((row, column)).decode("gb2312", errors="ignore")))

    kept = []
    for i, glyph in enumerate(glyphs):
        code = int(glyph[1], 16)
        if code in wanted:
            end = glyphs[i + 1].start() if i + 1 < len(glyphs) else len(bitmap)
            kept.append((code, bitmap[glyph.end():end], metrics[i + 1]))
    kept.sort(key=lambda glyph: glyph[0])
    raw = []
    dsc = [metrics[0]]
    offset = 0
    for code, data, metric in kept:
        raw.append(data)
        dsc.append(re.sub(r"\.bitmap_index = \d+", f".bitmap_index = {offset}", metric, count=1))
        offset += len(re.findall(r"0x[\dA-Fa-f]+", data))
    codepoints = [glyph[0] for glyph in kept]
    if len(codepoints) != len(set(codepoints)):
        raise ValueError("Duplicate glyph in the source font")
    first = codepoints[0]
    offsets = ",\n".join("    " + ", ".join(str(code - first) for code in codepoints[i:i+12]) for i in range(0, len(codepoints), 12))
    tables = "static LV_ATTRIBUTE_LARGE_CONST const uint8_t glyph_bitmap[] = {\n" + "".join(raw) + "};\n"
    tables += "static const lv_font_fmt_txt_glyph_dsc_t glyph_dsc[] = {\n    " + ",\n    ".join(dsc) + "\n};\n"
    tables += f'''static const uint16_t glyph_offsets[] = {{\n{offsets}\n}};
static const lv_font_fmt_txt_cmap_t cmaps[] = {{
    {{ .range_start = {first}, .range_length = {codepoints[-1] - first + 1}, .glyph_id_start = 1,
       .unicode_list = glyph_offsets, .list_length = {len(kept)}, .type = LV_FONT_FMT_TXT_CMAP_SPARSE_TINY }},
}};
'''
    descriptor = source[source.index("#if LVGL_VERSION_MAJOR == 8\n/*Store all the custom data of the font*/"):]
    descriptor = descriptor.replace(".kern_dsc = &kern_pairs", ".kern_dsc = NULL").replace(".kern_scale = 16", ".kern_scale = 0")
    descriptor = re.sub(r"\.cmap_num = \d+", ".cmap_num = 1", descriptor)
    header = source[:source.index("static LV_ATTRIBUTE_LARGE_CONST const uint8_t glyph_bitmap")]
    path.write_text(header + tables + descriptor, encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("example", choices=SINGLE_IMAGE_EXAMPLES)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--project", type=Path, help="Original local project (defaults to the compiler example directory)")
    parser.add_argument("--camera-cache", type=Path, help="Offline managed_components with esp32-camera 2.1.4 and esp_jpeg 1.3.1 for face detection")
    parser.add_argument("--work", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--version", required=True)
    parser.add_argument("--asset-base", "--origin", default="https://ldcx.tech/Vibeboard")
    parser.add_argument("--jobs", type=int, default=4)
    args = parser.parse_args()
    if (not re.fullmatch(r"(?:0|[1-9][0-9]{0,5})(?:\.(?:0|[1-9][0-9]{0,5})){2}", args.version) or
            args.jobs < 1 or not re.fullmatch(r"https://[a-z0-9.-]+(?:/[A-Za-z0-9_-]+)*", args.asset_base)):
        parser.error("Use a three-part version, positive job count, and HTTPS asset base URL")

    source = args.source.resolve()
    receiver = source / "ota_receiver/platform_v1"
    project = args.work.resolve()
    original = args.project or source / "examples" / args.example
    face = args.example == "13-human_face_detection"
    env = os.environ.copy()
    if args.camera_cache and not face:
        parser.error("--camera-cache applies to face detection")
    excluded = ["build", "sdkconfig", "managed_components", ".git", ".vscode"]
    if face:
        excluded.append("esp-dl")
    shutil.copytree(original, project, ignore=shutil.ignore_patterns(*excluded))
    if face:
        # Only the S3 headers and inference libraries are build inputs.
        dl = Path("components/esp-dl")
        for name in ("include", "lib/esp32s3"):
            shutil.copytree(original / dl / name, project / dl / name)
        for name in ("CMakeLists.txt", "LICENSE"):
            shutil.copyfile(original / dl / name, project / dl / name)
        if args.camera_cache:
            for component, version in (("espressif__esp32-camera", "2.1.4"), ("espressif__esp_jpeg", "1.3.1")):
                cached = args.camera_cache / component
                manifest = (cached / "idf_component.yml").read_text(encoding="utf-8")
                if not re.search(r"(?m)^version:\s*['\"]?" + re.escape(version) + r"['\"]?\s*$", manifest):
                    raise ValueError(f"Expected {component} {version}")
                shutil.copytree(cached, project / "components" / component)
            env["IDF_COMPONENT_MANAGER"] = "0"
            with (project / "components/espressif__esp32-camera/CMakeLists.txt").open("a", encoding="utf-8") as cmake:
                cmake.write("\ntarget_link_libraries(${COMPONENT_LIB} PUBLIC idf::espressif__esp_jpeg)\n")
    shutil.copytree(receiver / "components/vb_platform_ota", project / "components/vb_platform_ota")
    shutil.copyfile(receiver.parent / "partitions.csv", project / "partitions.csv")
    app = project / "main"
    for name in ("wifi_setup.c", "wifi_setup.h", "main.c"):
        shutil.copyfile(receiver / "main" / name, app / ("fleet_main.c" if name == "main.c" else name))
    (app / "fleet_example.c").write_text('''#include <stdbool.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
void vb_example_entry(void);
static void run_example(void *arg)
{
    vb_example_entry();
    vTaskDelete(NULL);
}
bool vibe_application_start(void)
{
    return xTaskCreate(run_example, "vb_example", 12288, NULL, 2, NULL) == pdPASS;
}
''', encoding="utf-8")
    if args.example in ("03-micro_sd", "04-audio_es7210"):
        entry = app / "main.c"
        entry.write_text(entry.read_text(encoding="utf-8").replace(".format_if_mount_failed = true", ".format_if_mount_failed = false"),
                         encoding="utf-8")
    if args.example == "09-wifi_scan_connect":
        adapt_wifi_example(app)
    mp3 = args.example == "11-mp3_player"
    if mp3:
        shutil.copyfile(receiver / "examples/mp3_assets.c", app / "mp3_assets.c")
        files = sorted((project / "spiffs").glob("*.mp3"))
        if len(files) != 3 or any(not re.fullmatch(r"[\w-]{1,20}\.mp3", track.name, re.ASCII) for track in files):
            raise ValueError("Unexpected bundled MP3 resources")
        assets = [f'    {{"vb_{track.name}", "{args.asset_base}/firmware/store/szpi_esp32s3/{args.version}/assets/{track.name}", '
                  f'"{sha256(track.read_bytes()).hexdigest()}", {track.stat().st_size}}},\n' for track in files]
        (app / "mp3_assets.inc").write_text("".join(assets), encoding="utf-8")
        shutil.copyfile(receiver / "examples/mp3_start.c", app / "fleet_example.c")
        cmake = app / "CMakeLists.txt"
        cmake.write_text(re.sub(r"(?m)^spiffs_create_partition_image\([^\n]+\)\n?", "", cmake.read_text(encoding="utf-8")), encoding="utf-8")
    with (app / "CMakeLists.txt").open("a", encoding="utf-8") as cmake:
        entry = "main.cpp" if face else "main.c"
        cmake.write(f"\nset_source_files_properties({entry} PROPERTIES COMPILE_DEFINITIONS app_main=vb_example_entry)\n")
        cmake.write('''
target_sources(${COMPONENT_LIB} PRIVATE fleet_main.c wifi_setup.c fleet_example.c)
target_compile_definitions(${COMPONENT_LIB} PRIVATE VB_HAS_APPLICATION=1)
target_link_libraries(${COMPONENT_LIB} PRIVATE idf::vb_platform_ota idf::esp_driver_usb_serial_jtag idf::esp_timer)
''')
        if mp3:
            cmake.write('target_sources(${COMPONENT_LIB} PRIVATE mp3_assets.c)\n')
    cmake = project / "CMakeLists.txt"
    text, count = re.subn(r"(?m)^project\([^\r\n]+\)", "project(vb_native_v1)", cmake.read_text(encoding="utf-8"))
    if count != 1:
        raise ValueError("Unexpected example project file")
    cmake.write_text(text, encoding="utf-8")
    defaults = project / "sdkconfig.defaults"
    settings = (receiver / "sdkconfig.defaults").read_text(encoding="utf-8")
    if mp3:
        settings += "\nCONFIG_ESP_MAIN_TASK_STACK_SIZE=12288\n"
    defaults.write_text(merge_defaults(defaults.read_text(encoding="utf-8"), settings), encoding="utf-8")
    idf = [sys.executable, str(Path(os.environ["IDF_PATH"]) / "tools" / "idf.py")] if os.environ.get("IDF_PATH") else ["idf.py"]
    subprocess.run([*idf, "-DIDF_TARGET=esp32s3", f"-DPROJECT_VER={args.version}", "reconfigure"], cwd=project, env=env, check=True)
    subprocess.run(["cmake", "--build", "build", "--parallel", str(args.jobs)], cwd=project, env=env, check=True)
    build = project / "build"
    image = (build / "vb_native_v1.bin").read_bytes()
    flash = json.loads((build / "flasher_args.json").read_bytes())
    if (len(image) > 0x200000 or b"VIBEBOARD-FLEET/1/szpi_esp32s3|" not in image or
            image[48:80].split(b"\0", 1)[0] != args.version.encode() or flash["flash_settings"]["flash_size"].upper() != "16MB" or
            (build / "partition_table/partition-table.bin").read_bytes().find(b"ota_1\0") < 0):
        raise ValueError("Image does not match the SZPI fleet layout and version")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_bytes(image)
    if mp3:
        shutil.copytree(project / "spiffs", args.output.parent / "assets")


if __name__ == "__main__":
    main()
