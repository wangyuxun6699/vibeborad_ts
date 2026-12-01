# Luckfox Aura 应用适配

适配板型为 `rv1126b-aura`。设备使用 Linux、640 × 480 触摸屏和 Chromium。板端 HAL 监听回环地址 8765，提供状态、ADC 按键事件及 ALSA 音频操作。屏幕中央的应用画布为 480 × 360。

## 在控制台体验

运行仓库的 `npm run dev`，打开「Aura 本地体验」，或在硬件工作台的开发板列表选择 Luckfox Aura。可以试玩 Pocket Arcade、下载当前版本、查看安装命令并读取设备导出的回报。开发服务器和生产构建均按应用包内容生成 SHA-256。生产构建将可静态托管的应用包和试玩页放在 `dist/rv1126b/`。板端只需向发布站发起出站 HTTPS 请求。目录索引在 `rv1126b/catalog.json`。增加同类应用时，在 `apps/` 下新建目录，参照 Pocket Arcade 提供 manifest.json、index.html、style.css、app.js 和封面 preview.png。构建时按清单收录，每个发布包使用独立的内容摘要。

## 板端运行时

`runtime/` 对应板上的 `/userdata/vibeboard/runtime/`。首次装机需要 Aura 的 Debian 环境、aura 用户、Xorg、Chromium、Openbox、ALSA 工具及相应驱动。由设备所有者在明确选定的设备上通过已有配对的 ADB 传输运行时。上传时仅复制源文件，排除 macOS 的 `._*` 等宿主机文件。安装之前保存板上原有运行时，核对 `install.sh` 对原显示服务的切换。首次安装在板上以 root 执行以下命令。

```sh
sh /userdata/vibeboard/runtime/install.sh
```

安装脚本设置板端 API、Xorg 和 kiosk 三个服务，记录并停用 chiform-fitness 服务。已部署旧版 Aura 的设备也需要更新运行时并重启板端 API 与 kiosk，才能使用新版加载回报。恢复原显示服务的入口为同目录的 `restore-fitness.sh`。

## 从平台商店接收安装任务

装好运行时以后，网页应用商店可以向登记在该账号下的 Aura 分发 `rv1126b-aura` 的 `runtime` 应用包。板端主动访问平台 HTTPS 接口，接入时仅需向设备交付一次专属配置。系统镜像和 Linux 原生程序需要独立安装适配。

1. 运维人员通过仓库的 `scripts/provision-platform.mjs` 为指定设备生成私有文件 `device-<设备ID>.json`。文件中的 `platformUrl` 为公开可达的 HTTPS API 地址，例如 `https://store.example.org/api/v1/`。其中的 `deviceToken` 仅供这块板使用；服务端配置保存它的 SHA-256。
2. 经已配对的 USB 通道将该设备专属文件放到板上，安装为 `/etc/vibeboard/platform-device.json`，所有者 `aura:aura`，权限 `0600`。已有配置的设备运行上述 `install.sh` 时会启用客户端。先装运行时、后配设备的流程，在设备上执行 `systemctl enable --now vibeboard-platform-device.service`。配置轮换后重启此服务。
3. 在商店选设备并提交安装。板上服务凭设备身份领取任务，从 HTTPS 发布站下载内容并核对目标板型、应用 ID、版本和平台指定的 SHA-256。板端独立观察到 kiosk 加载的摘要后，网页才显示成功。平台令牌仅发往配置的 API，下载服务器无须接收该令牌。凭据文件缺失时服务不启动。

安装结果会先写入 `/var/lib/vibeboard-platform-device/receipt.json`。如果回报中途断网，恢复后会为同一任务重发结果。设备在切换版本后重启时，可以直接检查已经启动的目标版本。若 kiosk 未在期限内确认，更新器重新选择上一版并向平台回报回退。运维可用 `systemctl status vibeboard-platform-device.service` 查看进程状态。

## 应用 OTA 和回退

从受信任的商店页面取得应用包地址和 SHA-256。在板上用 aura 用户运行页面给出的命令。HTTPS 模式从发布站下载，离线模式读取已经复制到板上的文件。普通 HTTP 开发地址使用离线方式。更新器校验摘要、包格式和板型，把文件写到新目录，再原子切换 `app/static`。上一版本保存在 `app/previous`。应用包只容纳页面、样式和脚本，硬件 API 由板端运行时提供。

kiosk 观察发布目录变更，重载页面，并在新文档加载完成且版本标记匹配后回报。20 秒内收不到回报会切回原目录。此回报能确认 Chromium 已加载这个版本。显示面板、音频、触摸等实物功能仍需实测。突然断电后可重新执行同一安装命令，或手动选择上一版本。

```sh
python3 /userdata/vibeboard/runtime/update_app.py status
python3 /userdata/vibeboard/runtime/update_app.py rollback
```

此版本更新应用层。平台任务以经过身份验证的 HTTPS 接口给出的摘要作为信任来源，手工安装则以操作员取得的摘要为准。设备归属由运维配置。第三方发布签名、灰度任务和系统镜像 OTA 需要独立实现。

## 源码来源

板端 HAL、系统服务和 Pocket Arcade 游戏来自云端发布 `068063faf08e835cff4adec332b03b7d86ea9382` 中的 `runtime/rv1126b/` 和 `market-apps/vb-pocket-arcade/`。原 MIT 许可保存在同目录 LICENSE。原样例的目标为 RK3566，本地移植补充 Aura 触摸和按键映射、版本清单及设备状态读取。网页试玩以隔离的 iframe 运行，升级与回报代码在本仓库维护。
