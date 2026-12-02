# VibeBoard：模块整理与重构交接

## 应用商店与公网后端

工作台和应用商店使用 EspLink 按设备登记和领取 OTA。员工从工作台的「设备运维」进入 device-ops，查看设备、用户和绑定关系。生产服务位于 Spark。[本地启动、服务边界与迁移验收](deploy/management/README.md)

首页通过同源 `/api/v1/` 连接可独立部署的 Node.js 平台。公开目录、授权设备、创建安装、领取任务和启动回报共用一个可配置的 HTTPS 端口，PostgreSQL 保存任务。网页端可从“硬件工作台”和“Aura 本地体验”进入原有工具。[小服务器部署、凭据和读写示例](deploy/platform/README.md)

### 将本地 ESP-IDF 工程发布到应用商店

1. 从[应用商店](http://localhost:5173/?view=store)进入「导入本地工程」，打开含根 `CMakeLists.txt` 和 `main/` 的文件夹。网页在本机读取目标芯片、板型配置、分区和现有应用镜像。
2. 填写名称和简介，选择包的内容。SZPI 例程 01–11 和 13 人脸检测的已收录源码和配置可匹配现成的 OTA 移植版。修改过的简单 C/C++ 工程可以选择「从当前源码编译 OTA 固件」。编译服务将单组件应用的入口接入实战派 OTA 接收器，用平台模板重新编译。自行移植的工程也可以携带标准 `build/` 中与实战派布局匹配的 `vb_native_v1.bin`。
3. 点「转换为项目 ZIP」或「编译并生成 ZIP」，下载结果。包内 `project/` 保存原工程源码、配置和资源，`manifest.json` 描述应用，有兼容镜像时还包含独立的 `firmware.bin`。构建缓存和托管依赖目录自动跳过，保留组件清单、依赖锁及自带组件。根目录 SDK 配置中的常见网络和密钥字符串在导出时清空。公开前可解压检查。
4. 在同一页直接上传，或选「打开已有 ZIP」重新载入。输入带 `publish` 权限的账号令牌后点「上传 ZIP 并发布到项目广场」。其他浏览器打开项目详情即可下载该包。同型号、已配置 OTA 的设备可以各自领取固件并回报启动版本。[发布账号配置](deploy/platform/README.md)

实战派接收器的每个 OTA 槽为 2 MiB。使用独立模型、不同分区布局或尚待适配的原生组件时，可以先分享源码项目。掌机与小智的原始镜像超过该容量。MP3 移植版会在首次运行时联网下载配套歌曲。网页只在选择重新编译或上传时发送对应内容。

## 本地部署

以下命令以 Windows PowerShell 为例。只想烧录内置例程或已有的固件文件夹，可以只启动网页。需要在网页里编译 ESP32-S3 源码时，再启动 ESP-IDF 编译器。

### 1. 准备电脑和仓库

1. 启动 Docker Desktop，确认它正在运行 Linux 容器。在 PowerShell 里运行 `docker compose version` 和 `docker info --format '{{.OSType}}'`，后者应输出 `linux`。[Docker Desktop 安装说明](https://docs.docker.com/desktop/setup/install/windows-install/)
2. 准备桌面版 Chrome 或 Edge、一块下文列出的开发板和一条支持数据传输的 USB 线。浏览器会直接访问插在本机的开发板，首次使用时需要在浏览器的弹窗中授权串口。Docker 无需映射 USB 设备。[Chrome 串口权限说明](https://developer.chrome.com/docs/capabilities/serial)
3. 打开 PowerShell，进入当前整合分支中包含 `compose.yaml` 的仓库根目录，执行下列命令。首次构建需要联网拉取镜像和依赖。

   ```powershell
   git submodule update --init integrations/EspLink
   docker compose config --quiet
   ```

### 2. 启动网页和编译器

**只需要网页和 USB 烧录**，执行以下命令。`--no-deps` 跳过 ESP-IDF 编译器镜像。三平台的内置固件和网页烧录器都在 Web 镜像里。这条路径无需在 Windows 安装 Node.js、Python 或板卡 SDK。

```powershell
docker compose up --build --no-deps -d --wait web
docker compose ps
```

同时体验应用商店和 USB 工作台时，可执行 `docker compose up --build --no-deps -d --wait web platform`。

**需要编译 ESP32-S3 源码**，执行以下命令。可以用它从仅网页模式补齐编译器。后端使用 `espressif/idf:v5.4.4`，首次拉取较大。宿主机无需另装 ESP-IDF。[Espressif 镜像说明](https://docs.espressif.com/projects/esp-idf/en/v5.4.4/esp32s3/api-guides/tools/idf-docker-image.html)

```powershell
docker compose up --build -d --wait
docker compose ps
Invoke-RestMethod http://localhost:5173/health
```

用 Chrome 或 Edge 打开 [本地硬件工作台](http://localhost:5173/?view=workbench)。`docker compose ps` 应显示 `web` 正在运行。启动完整环境后，`compiler` 应显示 `healthy`，通过网页端口请求 `/health` 应返回 `status: ok`。完整环境也提供[应用商店首页](http://localhost:5173/)和 `/api/v1/health`。本地平台 API 默认使用内存，初始目录为空。需要持久化和设备授权时见[平台部署说明](deploy/platform/README.md)。仅启动网页时，可以请求上面的首页检查 `web`。

| 服务 | 本地地址 | 用途 |
| --- | --- | --- |
| `web` | `http://localhost:5173` | 工作台、内置例程、固件文件夹导入和 USB 烧录 |
| `platform` | `http://localhost:5173/api/v1/` | 本地商店 API，通过网页同源代理访问 |
| `compiler` | `http://127.0.0.1:8760` | ESP-IDF 编译、固件产物和 LVGL 预览。网页通过同源接口访问 |

### 3. 选板、首次安装和后续更新

在「我的设备」接入实战派 ESP32-S3 时，用 USB 烧录 BluFi 基础固件，然后在同一网页用电脑蓝牙连接开发板，选择 2.4 GHz Wi-Fi 并发送路由器密码。设备联网后按单台领取商店应用。下表的板卡调试入口还可独立烧录和更新应用。

打开[硬件工作台](http://localhost:5173/?view=workbench)，在「开发板」选择准确型号。每款板的「基础固件」（Aura 为「基础运行时」）都能下载离线 ZIP，包内有首装说明、板型和 SHA-256 清单。网页直接首刷和下载到电脑是两个独立操作。

| 开发板 | 第一次写入 | 后续更新 |
| --- | --- | --- |
| 立创实战派 ESP32-S3 | 接 USB，点「USB 首刷蓝牙接收器」。也可用「配置 Wi-Fi 并首刷」编译局域网接收器。 | 蓝牙模式在「蓝牙更新应用」选择 ESP32-S3 应用 BIN 和设备。Wi-Fi 模式填设备 IP 推送 OTA。两种模式都要求新应用保留对应接收服务。 |
| 立创黄山派 SF32LB525UC6（ULP / NOR） | 接板载 USB 转串口，点「首刷小智基础固件」，选择 CH340。 | 本板应用可继续用 USB 写入。内置小智 v1.4.0 支持通过蓝牙 PAN 联网从小智更新源升级。 |
| Seeed XIAO nRF52840 | 双击 RESET，在普通版页面点「USB 首刷入门应用」。 | USB 写同板型例程或应用 UF2。引导盘 Board-ID 为 `nRF52840-SeeedXiao-v1`。 |
| Seeed XIAO nRF52840 Sense | 双击 RESET，在 Sense 页面点「USB 首刷入门应用」。 | USB 写 Sense 例程或应用 UF2。引导盘 Board-ID 为 `nRF52840-SeeedXiaoSense-v1`。 |
| Nordic nRF52840 DK（PCA10056） | 通过板载 J-Link 用 nRF Connect Programmer 写包内含 S140 的 HEX，再接芯片的原生 USB 口。 | 双击 RESET，在工作台点「写入 DK 应用 UF2」并选择引导盘。默认写 CircuitPython，也可打开本板的应用文件夹，清单示例见 ZIP 的 `application/`。 |
| Luckfox Aura RV1126B | 在已装 Debian、显示环境和驱动的板上，通过 ADB 按包内 `INSTALL.txt` 安装运行时。 | 工作台下载或部署 Aura 应用包。登记设备凭据后可通过网络接收平台应用 OTA。 |

两款 XIAO 的基础包都含本型号的入门应用、引导器更新 UF2 和带 S140 7.3.0 的恢复 HEX。原厂引导盘可用时直接写应用即可，缺少引导器才需要外接 SWD。DK 基础包使用 Adafruit UF2 和 S140 6.1.1，使用「工程与高级工具」构建的 MCUboot 工程需要匹配的启动链。[引导器发布说明](https://github.com/adafruit/Adafruit_nRF52_Bootloader/releases/tag/0.11.0)

实战派的离线包根目录是可直接导入的蓝牙接收器。另附的 `platform-v1/` 用于设备主动连接 HTTPS 平台，按说明写入该板自己的网络配置和设备令牌。黄山派的小智蓝牙 PAN 升级使用小智提供的更新源。[小智固件发布说明](https://github.com/78/xiaozhi-sf32/releases/tag/v1.4.0)

#### 通过 USB 写入内置例程或编译目录

插上开发板，在网页顶部选择平台。使用内置例程可直接点「USB 烧录」。使用自己的固件时，先点「打开固件文件夹」并选中下表中的**编译输出目录**，看到固件加载成功后再烧录。手中只有源码目录时，请先编译。固件如果是压缩包，请先解压并保留目录结构。

| 平台 | 烧录操作 | 本地固件文件夹要求 | 上板验收 |
| --- | --- | --- | --- |
| ESP-IDF · SZPI ESP32-S3 | 进入「板卡调试」，直接使用内置串口例程或打开自己的固件文件夹。点「USB 烧录」，首次选择开发板对应的 COM 口。 | `idf.py build` 生成的 `build` 目录，根部有 `flasher_args.json`。目标是 `esp32s3`，保留清单引用的 bootloader、分区表和应用等 `.bin` 文件及相对路径。 | 打开「串口与设备证据」，以 `115200` 波特率连接。内置例程启动后每两秒输出 `Board running`。 |
| 黄山派 · `sf32lb52-lchspi-ulp` | 数据线接板载 USB 转串口，选择「Hello 黄山派」「板载 RGB 彩灯」或「小智语音演示」。点「USB 烧录」，首次选择 CH340 串口。 | 选择 `build_sf32lb52-lchspi-ulp_hcpu`，保留 `sftool_param.json` 和它引用的全部 `.bin`。自定义 `manifest.json` 须标明对应板型或保留标准目录名，芯片和介质分别为 `SF32LB52`、`NOR`。 | 第一次可选彩灯例程，复位后观察板载灯切换颜色。Hello 例程的串口波特率为 `1000000`。小智例程启动后可查看语音界面。 |
| Nordic · XIAO nRF52840 / Sense | 先选普通版或 Sense，再选「板载 LED 闪烁」「串口计数」或「蓝牙广播」。快速双击板上 RESET，点「USB 烧录」并选择新出现的引导串口。 | 选择含有**一个应用 UF2** 的目录，通常是 `build/zephyr`。按实际板型编译，并使用与原厂 XIAO 引导程序匹配的应用布局，应用起始地址为 `0x27000`。 | 第一次可选「板载 LED 闪烁」，确认重启后 LED 持续闪烁。蓝牙例程可用 BLE 扫描器查找 `VibeBoard Beacon`。 |

Nordic 网页直刷面向使用兼容原厂引导程序的 XIAO 普通版和 Sense。若浏览器没列出引导串口，但双击 RESET 后出现了板卡的 UF2 磁盘，可点击「下载 UF2」并把对应板型的文件复制到磁盘。nRF52840 DK 的首刷 HEX 和引导盘操作见本节上表。[Seeed XIAO Zephyr 指南](https://wiki.seeedstudio.com/XIAO-nRF52840-Zephyr-RTOS/)

烧录进度走完后，请按上表观察应用启动。若提示已发送复位但板子没有反应，等串口重新出现，必要时在网页重新连接，单按一次 RESET 并观察启动日志或例程现象。测试烧录期间请关闭其他浏览器标签、串口助手及 IDE 串口终端对同一 COM 口的占用。

### 4. 从源码编译

**ESP-IDF** 在启动完整 Compose 环境后，进入「ESP-IDF」→「板卡调试」→「打开编译与烧录」。编译默认的串口工程或当前工程，编译成功后点「USB 直刷」，也可以先下载产物。串口和启动验证仍在「串口与设备证据」。

**黄山派和 Nordic** 的入门固件随 Web 镜像提供。需要修改和编译源码时，在本机安装相应的 SDK 和工具链，再按需启动下面的服务。额外服务需要宿主机 Node.js 和 npm。各命令块在单独的 PowerShell 窗口运行，路径替换为自己的安装位置。

黄山派使用 SiFli SDK 和 SCons。先按厂商流程安装工具链并确认 SDK 根目录下的 `export.ps1` 可运行。高级工作区所用的 `HUANGSHAN_WORKSPACE` 应包含 `scripts/build.ps1`。需要通过高级工具读回校验时，再准备 `sftool`。[SiFli Windows 安装说明](https://docs.sifli.com/projects/sdk/latest/sf32lb52x/quickstart/install/script/windows.html)

```powershell
$env:SIFLI_SDK_PATH = 'D:\tools\SiFli-SDK'
$env:HUANGSHAN_WORKSPACE = 'D:\projects\huangshan-pi-sf32-dev'
npm run huangshan:service
```

Nordic 使用 `west`、nRF Connect SDK / Zephyr 工作区和 Zephyr SDK。先确认 `west --version` 可运行，并让 `ZEPHYR_BASE` 指向实际使用的 `zephyr` 目录。[Zephyr 工具链安装说明](https://docs.zephyrproject.org/3.7.0/develop/getting_started/index.html)

```powershell
$env:NCS_HOME = 'D:\tools\ncs'
$env:ZEPHYR_BASE = Join-Path $env:NCS_HOME 'zephyr'
$env:ZEPHYR_SDK_INSTALL_DIR = 'D:\tools\zephyr-sdk'
$env:NORDIC_BUILD_BASE = 'D:\builds\vibeboard-nordic'
npm run nordic:service
```

在第三个窗口检查自己启动的服务。Docker Desktop 上，网页会把请求转到宿主机的 `8771` 和 `8772` 端口。

```powershell
Invoke-RestMethod http://localhost:5173/huangshan/health
Invoke-RestMethod http://localhost:5173/nordic/health
```

黄山派编译环境就绪时应返回 `ok: true`，连接设备和读回校验所需状态可查看 `bridge` 与 `checks`。Nordic 工具链就绪时应返回 `status: ok`。之后从相应平台的「工程与高级工具」进入编译。也可以先在 SDK 中完成编译，再按上表把固件文件夹交给网页烧录。

### 5. 改端口、查看日志和停止

若 `5173` 或 `8760` 已被占用，复制示例配置并编辑对应端口。以后启动、查看和停止时都带上同一个 `--env-file .env.docker`。如改了端口，也把浏览器地址和健康检查命令更新为实际的网页端口。[端口配置样例](.env.docker.example)

```powershell
Copy-Item .env.docker.example .env.docker
notepad .env.docker
docker compose --env-file .env.docker up --build -d --wait
docker compose --env-file .env.docker ps
```

仅运行网页时，在上面的 `up` 命令中加 `--no-deps` 并在末尾指定 `web`。更新代码后重新执行所选的启动命令，就能重建对应镜像。停止服务时，`down` 会保留编译缓存和 OTA 状态卷。[Compose 命令说明](https://docs.docker.com/reference/cli/docker/compose/up/)

```powershell
docker compose logs --tail=100 web
docker compose logs --tail=100 compiler
docker compose down
```

| 现象 | 检查方式 |
| --- | --- |
| 浏览器没有可选串口 | 确认使用 `localhost` 和 Chrome 或 Edge。在 Windows 设备管理器查看插拔前后的设备变化，确认 USB 线支持数据。黄山派应出现 CH340，XIAO 应在双击 RESET 后出现引导串口。 |
| ESP32-S3 连不上烧录模式 | 按住 BOOT，点按 RESET，再松开 BOOT，重新点击「USB 烧录」。如复位后 COM 口变化，重新选择串口。 |
| 烧录复位后没有日志或出现乱码 | 先核对所选 COM 口和例程波特率。用对应波特率重连，再按一下 RESET，查看完整启动输出。对只通过灯光或 BLE 展示的例程，按上表观察应用行为。 |
| 导入文件夹后提示缺少清单或镜像 | 按上表选编译产物目录。检查所有被清单引用的文件都存在，并且目录层级与清单一致。 |
| 编译接口返回 `502` | ESP32-S3 先检查 `docker compose ps` 和 `compiler` 日志。黄山派及 Nordic 先检查第 4 步的宿主机服务和健康接口。 |

若 BuildKit 在拉取 ESP-IDF 基础镜像时出现 `failed to copy: invalid input: magic number mismatch`，可在本机尝试先拉取镜像并标回 Compose 使用的名称，再启动完整环境。只需烧录时，可先按第 2 步单独启动 `web`。

```powershell
docker pull registry-1.docker.io/espressif/idf:v5.4.4
docker tag registry-1.docker.io/espressif/idf:v5.4.4 espressif/idf:v5.4.4
docker compose up --build -d --wait
```

### 6. 前端开发及迁移到服务器

开发前端时可在宿主机用 Node.js 和 npm 运行 `npm ci`、`npm run dev`，再打开终端显示的地址。若希望沿用 `5173`，先停止 Docker 中的 `web` 服务。Vite 会把编译请求代理到本机默认端口 `8760`、`8771` 和 `8772`。

后续迁移时，在本机或非生产构建机构建与服务器架构匹配的两个镜像，预载到服务器后使用同一份 Compose 配置和 `deploy/nginx.local.conf`。使用 `docker compose up --no-build --pull never -d --wait` 启动。默认端口仅绑定服务器回环地址，可通过 HTTPS 反向代理访问，开发板仍然接在运行浏览器的电脑上。[本地开发与服务器迁移指南](docs/guides/local-development.md) · [三平台入门烧录协作约定](cowork.md)

公网工作台、ESP32-S3 HTTPS OTA 和黄山派 Bluetooth PAN OTA 的 Spark 配置与验收步骤见 [Spark 部署说明](deploy/spark/README.md)。

「Aura 本地体验」提供 Luckfox Aura 的 Pocket Arcade 试玩、应用包下载、应用级 OTA 和 kiosk 加载回报。[板端安装与适配说明](hardware/rv1126b/README.md)

## 重构交接记录

> 更新：2026-11-02。旧网页不再作为后续产品保留；本仓库进入能力拆分、问题整理与重构阶段。
>
> 当前已经完成仓库审计和 LVGL 独立提取，尚未删除旧网页及 Agent 业务代码，也没有完成三平台整体代码重组。本文区分现有实现、验证结果和后续计划。

## RV1126B 本地集成

当前工作台已增加 Luckfox Aura 的应用商店入口、Pocket Arcade 试玩、应用级 OTA 和 kiosk 加载回报。板端环境和首次安装步骤见 [Aura 适配说明](hardware/rv1126b/README.md)。下文保留 11 月 2 日的重构交接记录。

## 这次整理的结论

VibeBoard 原项目把工程编辑、代码生成、三类开发板编译烧录、设备回传、LVGL 预览和 Agent/MCP 集成放进同一个 Web 应用。代码中有值得复用的硬件能力，但旧网页、生成链路与自动代码约束不再作为新项目的基础。

后续按独立功能重新组织：

1. **保留并整理硬件能力**：各平台工程模板、编译、产物管理、烧录与设备日志；存在问题的实现先修复再复用。
2. **重点保留设备回传**：原始串口日志、WebSocket、设备信息、读回校验和结果报告，脱离 Agent 运行。
3. **独立保留 LVGL**：已提取为可单独运行的预览模块，不要求保留原网页。
4. **重做旧 Agent 与生成约束**：不继续沿用提示词驱动的源码改写、复杂自动修复链和旧工作流。
5. **新网页另行设计**：原 React 页面可用于查阅旧交互，不作为必须迁移的产品资产。

三平台已有各自页面、模板和后端，但执行接口、产物身份、设备日志与任务状态尚未统一。“已经按功能梳理清楚”不等于“所有代码已拆成独立模块”。

## 功能模块与完成度

| 模块 | 现有实现 | 当前判断 | 后续处理 |
|---|---|---|---|
| ESP32 / ESP-IDF | 工程装配、IDF 编译调用、12 套示例、USB、WiFi/BLE/远程 OTA、串口/WS | 覆盖最广；主要针对 SZPI ESP32-S3；有可靠性问题，本次未真机验收 | 保留底层能力，修复并拆分 |
| 黄山派 / SiFli | 工程模板、外部 SDK 构建、本地桥烧录、串口、main.bin 读回校验 | 有实际集成代码；依赖仓库外工程与工具，产物摘要存在确定缺陷 | 明确外部依赖，重做任务与产物绑定 |
| Nordic / nRF52840 | Zephyr 工程、west 编译、产物下载、串口 MCUmgr DFU | 部分实现；首次引导、sysbuild、镜像哈希及升级后确认存在缺口 | 先修启动链和协议，再做真机闭环 |
| 设备回传 | ESP 串口/WS；黄山派串口桥；日志解析和证据报告 | 有复用价值；三平台尚未统一，Nordic 持续日志面板未接通 | 独立成连接、事件与报告模块 |
| LVGL 原生预览 | 可移植 C UI → 宿主机 LVGL → PNG | 已独立提取，真实渲染和点击回调通过验证 | 独立保留 |
| 语义预览 | React/Pillow 场景、黄山派重新生成的界面模板 | 表达界面意图，不能证明原始源码布局或固件正确 | 明确标注，按需要保留 |
| WASM 预览支线 | 服务边界和运行包结构 | 真实 LVGL WASM runtime 尚未接通 | 仅作参考，不算已完成能力 |
| 旧网页、Agent/MCP、自动修复链 | 生成入口已关闭，代码仍在；MCP 标准握手未实现 | 不沿用为新项目架构 | 解除混合依赖后移除或重做 |

ESP-IDF 是开发框架；黄山派是采用 SiFli 芯片的板卡；Nordic 是另一芯片平台。这里按实际工具链和板卡实现分组。

## 现有仓库的功能位置

```text
src/
├── App.jsx                         旧网页入口与全局状态
├── components/
│   ├── ProjectEditor               工程编辑
│   ├── CompilePanel                ESP 编译与烧录
│   ├── LogPanel                    串口 / WebSocket 日志
│   ├── HuangshanWorkspace          黄山派工作区
│   ├── NordicWorkspace             Nordic 工作区
│   ├── DigitalTwinPreview          预览组件
│   └── ChatPanel / McpPanel / SettingsModal
├── context/
│   ├── boardPlatform / boardAdapters / boardContract
│   ├── boards/                     板卡信息、驱动约定和提示词
│   └── index.js                    提示词 + 真正的 C 调试固件 + 模板
├── domain/
│   ├── huangshan / nordic          平台模板与辅助模型
│   ├── compilePackage / evidence   构建输入与结果报告
│   ├── digitalTwin                 预览场景、交互与 manifest
│   └── agent / program / workflow / previewRepair
└── utils/                          编译客户端、烧录协议、日志及旧生成工具

backend/
├── compiler-service/               ESP-IDF、模板、示例、OTA、原生预览
├── huangshan-service/               SiFli 本地构建、烧录、串口桥
├── nordic-compiler-service/         west 构建及产物服务
├── mcp-server/                     旧工具包装与自定义 stdio 分发
└── lvgl-sim-service/                未完成的 WASM 支线

hardware/                           较旧的固件与硬件资料
scripts/                            测试和辅助工具
docs/audit/2026-11-02/               本次审计与拆除交接资料
```

板卡登记表统一了元数据，尚未统一 `compile / flash / monitor` 的执行合同。三套后端的存在也不代表它们能够脱离外部 SDK 和个人工作区独立运行。

## LVGL 提取结果

提取包含原 React 组件、预览数据模型、LVGL 8.3 C runner、构建脚本、黄山派预览实现、测试和许可证，并新增独立 CLI/HTTP 入口。

提取成果已纳入本仓库，源码、依赖恢复脚本、验证记录和完整压缩包一起保存：

```text
modules/
├── lvgl-preview/
│   ├── README.md               运行、依赖与 API 说明
│   ├── ORIGIN.json             原文件/函数位置和 SHA-256
│   ├── DEPENDENCIES.json       LVGL 固定版本与归档校验
│   ├── service/                独立渲染与 HTTP 入口
│   ├── backend/                原生 runner 和黄山预览代码
│   ├── src/                    可复用前端组件与模型
│   ├── examples/               可执行计数器示例
│   └── outputs/                截图和验证记录
└── lvgl-preview-extracted.zip  模块及最小 LVGL 源码
```

[独立模块说明](modules/lvgl-preview/README.md) · [完整压缩包](modules/lvgl-preview-extracted.zip)

首次克隆后，从仓库根目录准备独立环境并运行（需要 Python 3.12 与 C 编译器）：

```bash
cd modules/lvgl-preview
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python scripts/setup-lvgl.py
.venv/bin/python service/render.py examples/counter.json --output outputs/counter.png
.venv/bin/python service/render.py examples/counter-tap.json --output outputs/counter-tap.png
.venv/bin/python service/api.py
```

HTTP 默认监听 `127.0.0.1:8780`，提供 `/preview/lvgl/status` 和 `/preview/lvgl`。其他机器的依赖安装步骤见模块自己的 README，虚拟环境需要重新创建。

本次实际验证：编译并执行 `app_ui.c/h`，生成 `Count: 0`，点击后生成 `Count: 1`；压缩包解压到全新临时目录后，来源校验、六个测试脚本与原生渲染通过，图像哈希一致。

边界必须保留：

- 原生预览执行可移植 UI，不模拟整颗芯片、操作系统、网络或外设。
- 每次请求为新进程，目前仅重放最后一次 tap，不维持长期交互会话。
- 黄山派原实现根据语义重新生成 C 界面，不是原源码布局的完整仿真。
- WASM 支线未接通；真实渲染失败不能静默冒充成功。
- 服务会执行输入 C 代码，适用于本地可信源码；现有正则校验不是执行沙箱。

## 删除旧网页与 Agent 前的拆分边界

旧网页不再保留为产品，但底层能力要先解除依赖，避免连同需要的功能一起删除。

| 范围 | 处理原则 |
|---|---|
| ChatPanel、模型设置、aiApi、codeGeneration | 撤掉旧聊天/生成入口及相关状态 |
| agent、previewRepair、生成类 workflow | 移除旧编排；构建和设备结果使用普通数据合同 |
| MCP 服务与面板 | 不作为核心依赖；以后需要自动化接口再独立设计 |
| `src/context/index.js` | **先提取实际 C 调试固件**，再删除提示词；其中包含需要保留的 ESP WebSocket 服务 |
| 板卡 skills/context | 保留引脚、驱动、依赖和例程信息，分离生成提示词 |
| projectValidation | 去掉静默换字体、插初始化、改写入口等行为；重新实现明确的工程校验 |
| compilePackage / projectAssembly | 保留工程装配职责，解除旧生成模型依赖 |
| evidence / 日志与传输工具 | 保留原始结果，去掉修复提示耦合，补产物与设备身份 |
| React 页面与样式 | 作为历史参考；新界面不要求复用原结构 |

旧 `AGENTS.md`、`CONTEXT.md`、开发计划和 Agent/MCP 设计文件尚未同步重写，其中“平台拥有系统文件”“通过 Agent/MCP 修复”等内容属于旧设计，不能当作新方案已确认的产品要求。后续迁移时应统一更新这些约定。

## 已确认的重要问题

- 普通串口文本没有 `raw` 字段，导出和证据生成会丢失原文，搜索分支也可能报错。
- ESP 与黄山派 SSE 流结束但缺少终态时，调用可能一直等待。
- WebSocket 停止后，已经排队的重连计时器仍可能创建连接。
- 黄山派构建摘要在构建完成前计算，可能返回旧固件哈希；源码编辑后旧证据未完整失效。
- Nordic 把整个上传文件的哈希用于 image state，与 MCUboot 镜像哈希定义不一致；构建命令未显式启用 sysbuild。
- 远程 OTA 的认证、并发持久化、任务状态与升级后确认不完整。
- 旧 MCP 入口不是完整标准 MCP 实现，中文路径下还有启动判定问题。

详细触发条件、源码位置及复现结果见 [问题与文档差异](docs/audit/2026-11-02/04-问题与文档差异.md)。这些问题已分析，**尚未在原业务代码中修复**。

## 验证范围

审计基线：`3255074b0d0cf5fd149f817ae86193a2227a1d56`。

- 盘点 410 个版本管理文件和 532 条静态 JS 导入关系，深入追踪主要业务链路；不声称全部资源逐行人工审计。
- 前端构建与本地页面检查通过。
- 62 个仓库测试命令通过；很多检查模板、静态字符串或模拟适配器，不能代替真机测试。
- 独立脚本复现 9 项问题或关键实现行为；黄山派真实 SDK 条件测试分支因缺少依赖跳过。
- LVGL 独立模块完成真实宿主机 C 渲染验证。
- 本次没有烧录开发板，没有完成三平台固件编译与真机端到端验收。

构建成功、写入成功、读回一致、重启成功、功能正确必须分别记录，不使用单一“完成度百分比”掩盖验证缺口。

## 后续实施顺序

1. 保存审计、独立模块与来源记录，作为重构基线。
2. 提取设备回传、板卡信息和传输代码，解除旧网页/Agent 依赖。
3. 修复日志、SSE、旧产物摘要及 Nordic 协议等关键问题。
4. 建立统一的工程、构建任务、不可变产物、设备事件合同，三平台保留各自 SDK 和传输适配。
5. 删除不再使用的网页与旧生成链，整理过时文档及开发约定。
6. 分平台锁定 SDK、构建环境与设备型号，完成构建—烧录—启动—功能验收，再设计新界面。

未来目录建议为 `apps/web`、`packages/contracts`、`packages/boards`、`packages/transports`、`services`、`firmware`、`tests`。这是目标结构，当前尚未整体迁移。

## 详细交接资料

| 资料 | 内容 |
|---|---|
| [审计总报告](docs/audit/2026-11-02/00-总报告.md) | 审计结论与证据范围 |
| [架构与三平台完成度](docs/audit/2026-11-02/01-架构与三平台完成度.md) | 调用链、功能目录和各平台边界 |
| [设备协议与回传评估](docs/audit/2026-11-02/02-设备协议与回传评估.md) | WS、串口、BLE、OTA、MCUmgr |
| [Agent 与约束拆除方案](docs/audit/2026-11-02/03-Agent与约束拆除方案.md) | 删除、保留、先拆再删清单 |
| [问题与文档差异](docs/audit/2026-11-02/04-问题与文档差异.md) | 缺陷、优先级、文档可信度 |
| [LVGL 提取说明](docs/audit/2026-11-02/05-LVGL提取说明.md) | 提取范围、真实性和验证 |
| [全仓文件清单](docs/audit/2026-11-02/全仓文件清单.csv) | 基线所有文件的功能归属 |
| [模块导入关系](docs/audit/2026-11-02/模块导入关系.csv) | 静态依赖清单 |
| [测试结果](docs/audit/2026-11-02/test-results.json) / [复现结果](docs/audit/2026-11-02/reproduction-results.json) | 审计时的验证记录 |

上述资料为固定提交的审计快照；当前产品取舍以本 README 为准。审计中提及的旧本地启动适配不属于独立模块的运行依赖。

## 许可证

原代码许可证见 [LICENSE](LICENSE)。提取模块保留原项目许可证及 LVGL 自身许可证。
