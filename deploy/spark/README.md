# 在 Spark 发布 VibeBoard

公网工作台和应用商店位于 [ldcx.tech/Vibeboard/](https://ldcx.tech/Vibeboard/)。设备使用 `https://ldcx.tech` 报到、取固件和回报 OTA 状态。官网网关终止公网 HTTPS，经现有 FRP 转发和双向 TLS 到 `spark-0138`。访客可以编译、下载固件和使用浏览器 USB 烧录。公开编译服务使用独立内部网络和临时工作目录。应用商店目录公开，设备远程安装通过平台 API 核验账号与设备归属。

## 服务部署

1. 在开发机运行 `npm ci`。将构建环境变量 `VITE_FLEET_DEVICE_ORIGIN` 设为 `https://ldcx.tech`，然后运行 `npm run build -- --base=./`。首刷写入这项地址，设备使用同一域名下的根路径 API。验证打包的例程，在开发机打包 `dist/`，校验包大小及 SHA-256 后发布到 Spark 的 `~/vibeboard-spark/site/`。发布时先放置带哈希的资源，再切换 `index.html`。
2. 将本目录的 Compose、Nginx 和源站配置部署到 `~/vibeboard-spark/`。将 `backend/huangshan-service`、`modules/huangshan`、`modules/huangshan-examples`、`modules/lvgl-preview`、`backend/compiler-service/server.py` 和 `backend/compiler-service/ble_ota_receiver/main/main.c` 按仓库路径放到该目录的 `service/`。
3. 确认 Spark 已有 Nginx、Node 和 ARM64 编译镜像，以及 `vibeboard-ota-test_default` 和 `vibeboard-compiler_default` 两个 Docker 网络。创建 `sifli-releases/`，按下节准备 SDK 和工作目录，启动三个 Compose 文件对应的服务。
4. 将 [origin.conf](origin.conf) 合入 Spark 上 `~/vibeboard-ota-test/web.conf`，使用现有源站证书和客户端 CA。保留其他设备使用的源站入口。
5. 将 [edge-subpath.inc](edge-subpath.inc) 和 [edge-workbench-upstream.inc](edge-workbench-upstream.inc) 分别安装到官网网关的 `/etc/letsencrypt/vibeboard-spark-origin/subpath.inc` 和 `workbench-upstream.inc`，由 `ldcx.tech` 的 HTTPS 配置引入。执行 `nginx -t` 并重载。检查工作台 `/Vibeboard/api/v1/health`、首刷目录 `/Vibeboard/firmware/fleet/catalog.json`，以及根路径下设备报到接口 `POST /api/v1/fleet/board/check`。未携带设备凭据时，报到接口返回 401。

### 启用黄山派在线编译

将经过核验的 SiFli SDK v2.5.2 源码和两个子模块解包到 `sdk/`，将厂商的 Linux ARM64 GCC 14.2.1 解包到 `toolchain-arm64/`。在非生产构建机按 [Python 依赖清单](sifli-requirements.txt)准备 CPython 3.12 AArch64 wheels，按适用传输限额发布。使用 Spark 上已有的 Ubuntu 24.04 ARM64 镜像和宿主机 Node。在 Spark 上从本地 wheels 安装依赖。

SDK 自带的 `ezip_linux` 和 `font2c_linux` 是 x86-64 程序。使用 Spark 已注册的 x86-64 QEMU 用户态支持，并从 Ubuntu 24.04 AMD64 构建机准备 `sifli-x86/lib64/ld-linux-x86-64.so.2` 和 `sifli-x86/lib/x86_64-linux-gnu/libc.so.6` 两个实际文件。Compose 将这个目录作为兼容工具的运行时根目录。固件本身由 ARM64 GCC 交叉编译。

```sh
python3 -m pip install --no-index --find-links wheelhouse --target sifli-python -r sifli-requirements.txt
cp -a sdk/example/multimedia/lvgl/watch huangshan-workspace
python3 service/deploy/spark/enable-sifli-launcher-compat.py sdk
install -D -m 755 service/deploy/spark/build-huangshan.sh huangshan-workspace/scripts/build.sh
cp -a sdk/example/multimedia/lvgl/watch public-huangshan-workspace
install -D -m 755 service/deploy/spark/build-huangshan.sh public-huangshan-workspace/scripts/build.sh
python3 prepare-public-idf-components.py ~/vibeboard-compiler/data/build-cache/project-spark-acceptance-cd7b39b5/managed_components public-idf-components
docker compose -f compose.yml -f compiler.compose.yml -f public-workbench.compose.yml config --quiet
docker compose -f compose.yml -f compiler.compose.yml -f public-workbench.compose.yml up -d --pull never
```

部署时把 `sifli-env.sh`、`build-huangshan.sh` 和 `enable-sifli-launcher-compat.py` 放到 `service/deploy/spark/`，保留编译产物和 SDK 工作区的属主。兼容脚本保留原生五参数注册接口，也让现有工作台生成的四参数应用在新启动器上注册。直接请求 `GET /huangshan/health` 应返回 SDK 与工程检查结果。通过 `POST /huangshan/build` 提交 `{"exampleId":"hello"}` 可验证编译器，响应包含烧录产物的地址和摘要。公开自定义编译接收应用源码和工作台支持的板卡配置。真实 LVGL 渲染和宿主串口工具通过本机桥使用。

公开 ESP-IDF 容器使用已预装的组件源码。新增例程依赖时，在非生产环境解析并验证所需组件后再更新该目录。

应用商店的 WS2812 例程使用上游 `ws2812/project` 和 `ws2812/src`，放在 `service/examples/huangshan-vendor/ws2812/`。将 SDK v2.5.2 的 `sdk/example/rt_device/rgb_led/project/proj.conf` 复制到该例程的 `project/`，与新版板级定义使用同一个 `pwmt2` DMA 配置。`/huangshan/health` 中 `rgb` 应显示可用。[OpenSiFli 黄山派例程](https://github.com/OpenSiFli/lckfb-hspi-ulp_example/tree/3c0dbdf23ae9b2c561d0c1b7246de9f107bc7b3a/ws2812)

应用商店的 OTA 连通性测试分别使用实战派接收器的 `app-ota.bin` 和黄山派 ULP 的 `main.bin`。按 `site/firmware/store/<板型>/<版本>/` 发布。`src/store/otaAssets.json` 是内置镜像的板型、版本、长度和 SHA-256 清单，部署时复制为 `site/firmware/store/releases.json`。API 通过只读挂载加载这份目录。网页只提交项目和版本，Spark 校验本地 `.bin` 后创建更新任务。

内置例程只在已发布 OTA 镜像时显示设备选择。使用独立的接收器工程副本，把 `platform_v1/examples/serial_heartbeat.c` 或 `boot_key.c` 复制为 `platform_v1/main/app.c`。构建 BOOT 按键时还要把原例程 `examples/01-boot_key/main/main.c` 复制为同目录的 `boot_key_original.inc`。两者都用 `build-fleet-esp.py szpi_esp32s3` 的 `--ota-only` 选项。其余实战派 OTA 例程用 `build-store-esp-example.py` 在独立工作目录构建。MP3 需要把同版 `assets/` 和应用镜像一起发布，设备首次启动会下载并校验歌曲。语音识别使用独立模型分区，通过 USB 写入配套固件和数据。黄山派 Hello 使用 `build-sifli-pan.py --fleet-board sf32lb52-lchspi-ulp --ota-only --hello-demo`。两项彩灯例程用 `--rgb-demo` 指定 SDK 或立创的彩灯源码，从含 SiFli SDK v2.5.2 的可写构建副本导出。发布前核对板型、版本和 SHA-256，并更新 `src/store/otaAssets.json`。

实战派的预编译例程在开发机构建。用 `python deploy/spark/package-store-examples.py <build-dir> public/firmware/esp-idf/<example-id>` 复制烧录清单及所有分段，生成浏览器使用的长度与 SHA-256 清单。

## 工作台添加设备与发布

公网工作台首页显示「我的设备」。使用 Windows 或 macOS 上的桌面版 Chrome 或 Edge，插上 USB 数据线，从「添加设备」选实际板型。Spark 的 `site/firmware/fleet/catalog.json` 列出已发布首刷包的型号。网页校验每个分段的大小和 SHA-256。

实战派 ESP32-S3 从[工作台首刷入口](https://ldcx.tech/Vibeboard/?view=workbench&add=szpi_esp32s3)选择「USB 烧录蓝牙配网固件」。烧录后记录 Device-XXXXXX 和六位蓝牙配对码。首刷完成后，在同一个电脑工作台点击「连接开发板蓝牙」。使用 Chrome 或 Edge 选择同名设备，在系统提示中输入六位配对码，随后工作台显示板子扫描到的 2.4 GHz Wi-Fi。已刷入 BluFi 固件且正在等待配网的板子可直接点工作台的「蓝牙配网」。选择网络并输入路由器密码，隐藏网络可以手动填写。旧版 BluFi 首刷固件可在连接蓝牙后手动填写网络。板子取得 IP 后保存网络并重启，使用 USB 注入的专属凭据报到。首次报到的配对凭据有效期为 15 分钟。

浏览器复用 integrations/EspLink 中的 BluFi 分帧、连接指令及结果通知。板端使用 ESP-IDF 5.4.4 的 NimBLE BluFi，网页在认证加密的 GATT 读取完成后写入路由器凭据。尚未配网的板子每次上电开放蓝牙 10 分钟。factory 分区起点为 0x10000，容量为 2 MiB。普通 OTA 和应用商店的兼容 USB 更新只写 OTA 槽。其他 4 MiB ESP 继续使用各自的 USB 配网流程。

黄山派通过手机的蓝牙网络共享联网，连接 `sifli_pan` 后保持 USB 连接并点「完成添加」。SiFli Nano 的 NAND 首刷包通过同一对话框下载，先用包内的思澈脚本烧录，再选串口完成接入。

Spark 沿用平台 API 的 PostgreSQL 实例。应用新迁移并启动带有 `PLATFORM_FLEET_ORIGIN` 的 API。首次部署把 `apps/platform-api/src` 和 `apps/platform-api/migrations` 发布至 `~/vibeboard-spark/fleet-api/`，把本目录的 `fleet-api.compose.yml` 放在现有 `~/vibeboard-ota-test/compose.yaml` 旁边。部署时从对应目录运行 `docker compose -f compose.yaml -f fleet-api.compose.yml up -d --pull never --no-deps api`。网页设备管理凭据保存在添加设备时所用的浏览器。

例程详情的「保留 Spark OTA」直接使用同版已校验的应用镜像。实战派 ESP32-S3 先校验首刷引导和分区表，把应用写入备用 OTA 分区，校验后切换启动记录。黄山派 ULP 校验现有引导、分区表和 PAN 升级程序后只写 HCPU 应用。新版启动回报到达后，Spark 才把 USB 安装标为已确认，并交付下一条 OTA 任务。`src/fleet/usbOta.js` 的布局校验值对应已发布的 1.0.0 首刷包，更新首刷布局时须同步核对。ESP 例程清单的 `usbMd5` 用于 Flash 回读校验，网络下载仍用 SHA-256 校验。已被独立固件覆盖的板卡先走 USB 添加流程恢复最小固件和配网。

在激活的 ESP-IDF 5.4 环境构建首刷包与 OTA 应用。要加入自己的应用，可在接收器工程的 `main/app.c` 实现 `bool vibe_application_start(void)`，在本地硬件自检通过后返回 `true`。

```sh
python deploy/spark/build-fleet-esp.py esp32c3 \
  --project backend/compiler-service/ota_receiver/platform_v1 \
  --build /tmp/vb-c3-release --output /tmp/vb-c3-files --version 1.0.1 --ota-only
```

SiFli 在独立 SDK 工作副本中构建。将板上应用接入这个 PAN 工程并保留版本回报线程，从输出选 `main.bin`。

```sh
python deploy/spark/build-sifli-pan.py --sdk "$SIFLI_SDK" --ca /path/to/isrgrootx1.pem \
  --output /tmp/vb-sifli-release --fleet-board sf32lb52-lchspi-ulp --version 1.0.1 --ota-only
```

生成首刷包时使用 `1.0.0`，省略 `--ota-only`。实战派构建用仓库首刷包中的引导和分区表，让已有 USB 应用更新继续识别布局。按板型目录发布到 `site/firmware/fleet/`，运行 `python deploy/spark/prepare-fleet-catalog.py site/firmware/fleet` 校验并写出目录。实战派真机验收覆盖 USB 首刷、按广播名和六位码配对、错误路由器密码后重试、取得 IP 后重启及平台收到本台设备首次报到。发布更新时打开应用商店的项目详情，选择同板型设备。Spark 本地校验该例程的镜像并创建任务。设备重新联网并确认新版本后，工作台将它显示为「当前项目」。初次接入和没有项目记录的旧发布显示「未识别」。ESP 可以切换已校验的内置例程，启动确认会核对分区、版本和完整镜像 SHA-256。SiFli DFU 需要递增版本，检查写入后的 CRC32，重启后回报运行版本。

## ESP32-S3 HTTPS OTA

实战派首刷包和内置 HTTPS OTA 例程共用 `vb_platform_ota`。接收器用 4 KiB HTTP 接收缓冲和最多 8 KiB 写入缓冲，按已知镜像长度擦除目标区域，传输期间临时关闭 Wi-Fi 省电。完整镜像 SHA-256、启动自检和回滚仍由接收器处理。优化由板上当前运行的固件执行，装入新版后的下一次 OTA 才使用优化的下载路径。 [Espressif OTA 性能调优](https://github.com/espressif/esp-idf/blob/v5.4.4/docs/en/api-reference/system/ota.rst#tuning-ota-performance)

沿用 [平台原生 OTA 接收器](../../backend/compiler-service/ota_receiver/platform_v1/README.md)。新板首次通过 USB 配置平台地址 `https://ldcx.tech` 和独立设备凭据。已经写入停用域名的 ESP 设备需要通过 USB 更新配网配置。在应用商店使用有安装权限的账号发起安装，设备从 `/api/v1/device/jobs/claim` 领取版本并下载 HTTPS 固件。板端校验镜像及摘要，切换分区，启动自检通过后回报成功。

以下入口可复验部署。已配置设备只在明确指定的测试板上发起安装。

```sh
curl -fsS https://ldcx.tech/Vibeboard/health
curl -fsS https://ldcx.tech/Vibeboard/api/v1/health
curl -fsS https://ldcx.tech/Vibeboard/api/v1/apps
curl -fsSI https://ldcx.tech/vibeboard-ota/firmware/vb-native-1.0.1.bin
```

设备通过平台 v1 路径执行公网 OTA。应用商店继续接受设备所有者的访问令牌。

## 黄山派 Bluetooth PAN OTA

黄山派 ULP 的「远程串口」使用同一个设备会话接收应用和 DFU 升级程序的输出。首刷过旧版的板卡需要从「硬件工作台 → 添加设备」用 USB 写入新版首刷包，更新相互配套的 DFU 和分区表。保持手机蓝牙网络共享开启，打开设备下的远程串口，再从商店发布 PAN OTA 连通性测试或版本更高的例程。普通 OTA 仍只更新 HCPU 应用，设备重启并回报目标版本后才显示安装完成。

目标为 `sf32lb52-lchspi-ulp`。板卡通过手机蓝牙网络共享访问主站的 PAN 服务。PAN 例程和 DFU loader 使用 `https://ldcx.tech` 和用于验证证书链的 ISRG Root X1。[SiFli PAN 例程](https://docs.sifli.com/projects/sdk/latest/sf32lb52x/example/bt/pan_ota/README.html) · [DFU PAN 协议](https://docs.sifli.com/projects/sdk/latest/sf32lb52x/middleware/dfu_service/dfu_pan_firmware_generation.html)

1. 在开发机准备包含子模块的 SiFli SDK `v2.5.2` 并激活工具链。将 [ISRG Root X1](https://letsencrypt.org/certs/isrgrootx1.pem) 存为 PEM。用以下命令生成 `usb-v1.0/` 首刷目录和 `v1.2/` OTA 发布目录。

   ```sh
   python deploy/spark/build-sifli-pan.py --sdk /path/to/SiFli-SDK --ca /path/to/isrgrootx1.pem --output /path/to/pan-release
   ```

2. 校验 `v1.2/manifest.json` 内的应用大小、CRC32、SHA-256 和分区范围。将完整的 `v1.2/` 放到 Spark 的 `~/vibeboard-spark/sifli-releases/`，然后将内容为 `v1.2` 的临时文件原子重命名为该目录的 `latest`。保留先前发布目录供已领取的任务下载。每个版本目录对应一份固定产物。
3. 解压[主站版 PAN 首刷包](https://ldcx.tech/Vibeboard/firmware/huangshan-pan-ota-v1.0.zip)，用工作台选择黄山派，打开 `build_sf32lb52-lchspi-ulp_hcpu/` 固件文件夹并通过 USB 首刷。手机开启蓝牙网络共享，与板端配对。串口收到 PAN 连接成功后运行 `check_dynamic_cmd`，确认发现 `v1.2`，再运行 `reset_to_dload_cmd`。记录升级日志和重启后 `show_version_cmd` 的版本。已安装旧域名版本的设备需要先更新首刷包中的 PAN 引导程序。

服务可通过版本查询检查。设备注册请求校验板型和标识格式。固件清单只分发这套分区布局的单应用镜像，应用分区起点为 `0x12218000`，上限 3 MiB。

```sh
curl -fsS 'https://ldcx.tech/sifli-ota/v2/example/pan_ota/SF32LB52_ULP_NOR_TFT_CO5300/sf32lb52-lchspi-ulp?chip_id=01234567-89ab-cdef-0123-456789abcdef&version=latest'
node --test scripts/test-sifli-pan-ota.mjs
```

Spark 容器以只读方式挂载 OTA 发布目录。首刷包可发布到 `site/firmware/`。更新 `latest` 后从公网重新查询版本并下载文件，核对长度、CRC32 和 SHA-256。

## 本地人脸检测工程的 OTA 构建

在 ESP-IDF v5.4.4 环境运行以下命令。人脸检测沿用原工程的 ESP-DL v2.0.0 实战派库。摄像头依赖为 esp32-camera 2.1.4 和 esp_jpeg 1.3.1。已有这两个托管组件时可使用本地缓存离线编译。

```sh
python deploy/spark/build-store-esp-example.py 13-human_face_detection \
  --source backend/compiler-service --project /path/to/13-human_face_detection \
  --camera-cache /path/to/07-lcd_camera/managed_components --work /tmp/face-ota-build \
  --output /tmp/face-ota/human-face-detection.bin --version 1.0.34
```

构建会校验实战派板型、嵌入版本和 OTA 槽大小。打入商店的 v1.0.34 镜像为 1,905,840 字节。导入页通过源码、配置和资源的内容摘要识别对应工程。
