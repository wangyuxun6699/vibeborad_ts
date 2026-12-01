"""Prepare the pinned SDK components for an offline ESP-IDF build worker."""

import argparse
from pathlib import Path
from shutil import copytree
from tempfile import TemporaryDirectory


COMPONENTS = {
    "lvgl__lvgl": "lvgl",
    "espressif__esp32-camera": "esp32-camera",
    "espressif__esp_jpeg": "esp_jpeg",
    "espressif__esp_lcd_touch": "esp_lcd_touch",
    "espressif__esp_lcd_touch_ft5x06": "esp_lcd_touch_ft5x06",
    "espressif__esp_lvgl_port": "esp_lvgl_port",
}


def change_cmake(root, component, original, replacement):
    path = root / component / "CMakeLists.txt"
    text = path.read_text(encoding="utf-8")
    if text.count(original) != 1:
        raise ValueError(f"Unexpected CMake file in pinned component {component}")
    path.write_text(text.replace(original, replacement), encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("managed_components", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    if args.destination.exists():
        parser.error("Destination already exists")
    with TemporaryDirectory(dir=args.destination.parent) as temporary:
        output = Path(temporary) / "components"
        output.mkdir()
        for managed_name, name in COMPONENTS.items():
            copytree(args.managed_components / managed_name, output / name, symlinks=True)
        # Explicit CMake requirements replace links normally supplied by Component Manager.
        change_cmake(output, "esp32-camera", "REQUIRES ${req}", "REQUIRES ${req} esp_jpeg")
        change_cmake(output, "esp_lcd_touch_ft5x06", 'REQUIRES "esp_lcd")', 'REQUIRES "esp_lcd" "esp_lcd_touch")')
        change_cmake(output, "esp_lvgl_port", 'REQUIRES "esp_lcd" PRIV_REQUIRES', 'REQUIRES "esp_lcd" "lvgl" PRIV_REQUIRES')
        change_cmake(output, "esp_lvgl_port", 'if("espressif__esp_lcd_touch" IN_LIST build_components)', 'if("esp_lcd_touch" IN_LIST build_components)')
        change_cmake(output, "esp_lvgl_port", "idf::espressif__esp_lcd_touch)", "idf::esp_lcd_touch)")
        output.rename(args.destination)


if __name__ == "__main__":
    main()
