"""Build the two versions of the SiFli PAN example in an activated SDK shell."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import zlib


BOARD = "sf32lb52-lchspi-ulp"
FLEET_BOARDS = {
    BOARD: ("立创黄山派 ULP", "NOR", 0x12218000, 0x00300000),
    "sf32lb52-lcd_n16r8": ("SiFli SF32LB52 LCD N16R8", "NOR", 0x12218000, 0x00300000),
    "sf32lb52-nano_a128r16": ("SiFli SF32LB52 Nano A128R16", "NAND", 0x620A0000, 0x00400000),
}
SDK_ORIGIN = b"https://ota.sifli.com"
APP_START = 0x12218000
APP_SIZE = 0x00300000
DEMO_UPDATE_VERSION = "v1.2"
ISRG_X1_PEM_SHA256 = "22b557a27055b33606b6559f37703928d3e4ad79f110b407d04986e1843543d1"


def build_images(project, board, jobs, memory="NOR"):
    subprocess.run(
        [shutil.which("scons") or "scons", f"--board={board}", f"-j{jobs}"],
        cwd=project,
        check=True,
    )
    build = project / f"build_{board}_hcpu"
    flash_manifest = build / "sftool_param.json"
    flash = json.loads(flash_manifest.read_text())
    if flash["chip"].upper() != "SF32LB52" or flash["memory"].upper() != memory:
        raise ValueError(f"Expected SF32LB52 {memory} build")
    return build, flash_manifest, flash["write_flash"]["files"]


def make_release(build, images, output, version):
    images = [file for file in images if file["path"] == "main.bin"]
    if len(images) != 1 or int(images[0]["address"], 0) != APP_START:
        raise ValueError("PAN demo flash layout changed")
    payload = (build / "main.bin").read_bytes()
    if not payload or len(payload) > APP_SIZE:
        raise ValueError("PAN demo application does not fit the HCPU flash region")
    release = output / version
    release.mkdir()
    (release / "main.bin").write_bytes(payload)
    (release / f"{version}.bin").touch()
    metadata = {
        "board": BOARD,
        "version": version,
        "address": f"0x{APP_START:08x}",
        "regionSize": f"0x{APP_SIZE:08x}",
        "size": len(payload),
        "crc32": f"0x{zlib.crc32(payload, 0xffffffff):08x}",
        "sha256": hashlib.sha256(payload).hexdigest(),
    }
    (release / "manifest.json").write_text(json.dumps(metadata, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(metadata), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sdk", type=Path, required=True)
    parser.add_argument("--ca", type=Path, required=True, help="Official Let's Encrypt ISRG Root X1 PEM")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--origin", default="https://ldcx.tech")
    parser.add_argument("--jobs", type=int, default=8)
    parser.add_argument("--fleet-board", choices=FLEET_BOARDS)
    parser.add_argument("--version", default="1.0.0")
    parser.add_argument("--ota-only", action="store_true", help="Export only main.bin for the selected fleet board")
    demos = parser.add_mutually_exclusive_group()
    demos.add_argument("--hello-demo", action="store_true", help="Run the Hello World greeting alongside the fleet receiver")
    demos.add_argument("--rgb-demo", type=Path, help="Run the Huangshan RGB example source alongside the fleet receiver")
    args = parser.parse_args()
    if args.ota_only and not args.fleet_board:
        parser.error("--ota-only requires --fleet-board")
    if (args.hello_demo or args.rgb_demo) and (args.fleet_board != BOARD or not args.ota_only):
        parser.error("Example variants need an OTA-only Huangshan ULP fleet image")
    if not re.fullmatch(r"(?:0|[1-9][0-9]{0,5})(?:\.(?:0|[1-9][0-9]{0,5})){2}", args.version):
        parser.error("Use a numeric version such as 1.0.0")
    sdk = args.sdk.resolve()
    if not re.fullmatch(r"https://[a-z0-9.-]+", args.origin) or args.jobs < 1:
        parser.error("Expected a public HTTPS origin and a positive job count")
    if not os.environ.get("SIFLI_SDK") or Path(os.environ["SIFLI_SDK"]).resolve() != sdk:
        parser.error("Run from the activated environment for the specified SiFli SDK")
    ca = args.ca.read_bytes()
    if hashlib.sha256(ca).hexdigest() != ISRG_X1_PEM_SHA256:
        parser.error("Unrecognized ISRG Root X1 PEM")
    example = sdk / "example/bt/pan_ota"
    project = example / "project"
    board = args.fleet_board or BOARD
    name, memory, app_start, app_size = FLEET_BOARDS[board]
    ptab = json.loads((project / f"{board}_hcpu/ptab.json").read_text())
    hcpu = [region for region in ptab[0]["regions"] if region.get("img") == "main"]
    if len(hcpu) != 1 or int(ptab[0]["base"], 0) + int(hcpu[0]["offset"], 0) != app_start or int(hcpu[0]["max_size"], 0) != app_size:
        parser.error("Unrecognized SiFli PAN demo partition layout")
    source = example / "src/main.c"
    network = example / "src/ota_network.c"
    loader = sdk / "example/dfu_pan/src/main.c"
    config = project / "proj.conf"
    loader_config = sdk / "example/dfu_pan/project/proj.conf"
    middleware = sdk / "middleware/dfu_pan/bt_pan_ota.c"
    original = {path: path.read_bytes() for path in [source, network, loader, config, loader_config, middleware]}
    if b'"V1.0"' not in original[source] or SDK_ORIGIN not in original[network] or b'"ota.sifli.com"' not in original[loader]:
        parser.error("Expected the unmodified SiFli v2.5.2 PAN demo sources")
    root_cert = sdk / "external/mbedtls_228/certs/VibeBoard_ISRG_Root_X1.crt"
    rgb_file = source.parent / "vb_store_rgb.c"
    output = args.output.resolve()
    output.mkdir()
    endpoint = (args.origin + "/sifli-ota").encode("ascii")
    host = args.origin.removeprefix("https://").encode("ascii")
    rgb_created = False

    with root_cert.open("xb") as cert:
        cert.write(ca)
    try:
        # The v2.5.2 example assigns a boolean to this integer Kconfig option.
        config.write_bytes(original[config].replace(
            b"CONFIG_LV_TINY_TTF_CACHE_GLYPH_CNT=y",
            b"CONFIG_LV_TINY_TTF_CACHE_GLYPH_CNT=128",
        ))
        # LVGL allocates RT-Thread memory heaps in the loader.
        loader_config.write_bytes(original[loader_config] + b"\nCONFIG_RT_USING_MEMHEAP=y\n")
        # The Bluetooth SDK expects the byte array owned by the MAC struct.
        middleware.write_bytes(original[middleware].replace(
            b"&g_bt_app_env_ota.bd_addr",
            b"g_bt_app_env_ota.bd_addr.addr",
        ))
        loader.write_bytes(original[loader].replace(b'"ota.sifli.com"', b'"' + host + b'"'))
        if args.fleet_board:
            router = Path(__file__).with_name("fleet-sifli.c").read_text(encoding="utf8").replace("@BOARD@", board)
            console = Path(__file__).with_name("fleet-sifli-console.c").read_text(encoding="utf8").replace("@ORIGIN@", args.origin)
            firmware = "#define VB_CONSOLE_NETWORK g_bt_app_env.pan_connected\n" + console + "\n" + router
            loader_main = loader.read_bytes()
            for before, after in [
                (b"int main(void)\n{", b"static void vb_pan_phase(const char *status);\n\nint main(void)\n{"),
                (b"int ret = dfu_pan_download_firmware(firmware_files, file_count);",
                 b'vb_pan_phase("downloading");\n                int ret = dfu_pan_download_firmware(firmware_files, file_count);'),
                (b"HAL_PMU_Reboot(); // Restart the device",
                 b'vb_pan_phase("starting");\n                    HAL_PMU_Reboot(); // Restart the device'),
            ]:
                if loader_main.count(before) != 1:
                    raise ValueError("Unexpected SiFli DFU program source")
                loader_main = loader_main.replace(before, after, 1)
            loader.write_bytes(loader_main + b"\n#define VB_CONSOLE_DFU\n#define VB_CONSOLE_NETWORK dfu_pan_connected\n"
                               + console.encode("utf8"))
            loader_config.write_bytes(loader_config.read_bytes().replace(
                b"CONFIG_RT_MAIN_THREAD_STACK_SIZE=4096", b"CONFIG_RT_MAIN_THREAD_STACK_SIZE=8192", 1))
            version = args.version.encode("ascii")
            fleet_main = original[source]
            if args.hello_demo:
                entry = b"int main(void)\n{\n"
                if fleet_main.count(entry) != 1:
                    raise ValueError("Unexpected SiFli PAN application entry point")
                fleet_main = fleet_main.replace(entry, entry + b'    rt_kprintf("Hello world!\\n");\n', 1)
            if args.rgb_demo:
                rgb_config = sdk / "example/rt_device/rgb_led/project/proj.conf"
                config.write_bytes(config.read_bytes() + b"\n" + rgb_config.read_bytes())
                with rgb_file.open("xb") as rgb:
                    rgb_created = True
                    rgb.write(b"#define main vb_store_rgb_example\n" + args.rgb_demo.read_bytes() + b'''
#undef main
static void vb_rgb_task(void *unused)
{
    vb_store_rgb_example();
}
static int vb_start_rgb(void)
{
    rt_thread_t task = rt_thread_create("vb_rgb", vb_rgb_task, RT_NULL, 3072, 23, 10);
    return task ? rt_thread_startup(task) : -RT_ERROR;
}
INIT_APP_EXPORT(vb_start_rgb);
''')
            source.write_bytes(fleet_main.replace(b'"V1.0"', b'"' + version + b'"')
                               .replace(b'uint8_t pan_connected;', b'volatile uint8_t pan_connected;')
                               .replace(b'MSH_CMD_EXPORT(check_dynamic_cmd,', b'// MSH_CMD_EXPORT(check_dynamic_cmd,')
                               .replace(b'MSH_CMD_EXPORT(reset_to_dload_cmd,', b'// MSH_CMD_EXPORT(reset_to_dload_cmd,')
                               + b"\n" + firmware.encode("utf8"))
            network.write_bytes(original[network].replace(b'"v1.0"', b'"' + version + b'"').replace(SDK_ORIGIN, endpoint))
            build, flash_manifest, images = build_images(project, board, args.jobs, memory)
            package_fleet(build, flash_manifest, images, output, board, name, memory, args.version, app_start, app_size, args.ota_only)
            return
        build, manifest, images = build_version(project, source, network, original, endpoint, "v1.0", args.jobs)
        initial = output / "usb-v1.0" / f"build_{BOARD}_hcpu"
        initial.mkdir(parents=True)
        shutil.copyfile(manifest, initial / manifest.name)
        for image in images:
            target = initial / image["path"]
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(build / image["path"], target)
        build, _, images = build_version(project, source, network, original, endpoint, DEMO_UPDATE_VERSION, args.jobs)
        make_release(build, images, output, DEMO_UPDATE_VERSION)
    finally:
        for path, data in original.items():
            path.write_bytes(data)
        root_cert.unlink()
        if rgb_created:
            rgb_file.unlink(missing_ok=True)


def package_fleet(build, flash_manifest, images, output, board, name, memory, version, app_start, app_size, ota_only=False):
    output.mkdir(exist_ok=True)
    paths = [Path(image["path"]) for image in images]
    if any(path.is_absolute() or ".." in path.parts for path in paths):
        raise ValueError("Unexpected relative SiFli image path")
    apps = [(path, int(image["address"], 0)) for path, image in zip(paths, images) if path.name == "main.bin"]
    if len(apps) != 1 or apps[0][1] != app_start:
        raise ValueError("Unexpected SiFli HCPU application address")
    application = (build / apps[0][0]).read_bytes()
    if len(application) > app_size or f"VIBEBOARD-FLEET/1/{board}|{version}|".encode() not in application:
        raise ValueError("Firmware does not fit the board or lacks the fleet identity")
    if ota_only:
        (output / "main.bin").write_bytes(application)
        return
    files = []
    for relative, image in zip(paths, images):
        data = application if relative == apps[0][0] else (build / relative).read_bytes()
        address = int(image["address"], 0)
        dest = output / relative
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
        files.append({"name": relative.as_posix(), "address": address, "size": len(data),
                      "sha256": hashlib.sha256(data).hexdigest()})
    shutil.copyfile(flash_manifest, output / "sftool_param.json")
    manifest = {"boardId": board, "name": name, "transport": "pan", "target": "SF32LB52",
                "memory": memory, "version": version, "files": files}
    (output / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf8")
    if memory == "NAND":
        for script in ("uart_download.bat", "uart_download.sh"):
            if (build / script).is_file():
                shutil.copyfile(build / script, output / script)
        zip_path = shutil.make_archive(str(output.parent / (output.name + "-usb")), "zip", output.parent, output.name)
        Path(zip_path).replace(output / "vendor-first-flash.zip")


def build_version(project, source, network, original, endpoint, version, jobs):
    quoted_version = b'"' + version.encode("ascii") + b'"'
    source.write_bytes(original[source].replace(b'"V1.0"', quoted_version))
    network.write_bytes(original[network].replace(b'"v1.0"', quoted_version).replace(SDK_ORIGIN, endpoint))
    return build_images(project, BOARD, jobs)


if __name__ == "__main__":
    main()
