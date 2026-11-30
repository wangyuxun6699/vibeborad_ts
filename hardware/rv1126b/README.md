# Luckfox Aura 应用适配

适配板型为 `rv1126b-aura`。设备使用 Linux、640 × 480 触摸屏和 Chromium。板端 HAL 监听回环地址 8765，提供状态、ADC 按键事件及 ALSA 音频操作。屏幕中央的应用画布为 480 × 360。

## 在控制台体验

运行仓库的 `npm run dev`，选择 RV1126B 或在板卡列表选择 Luckfox Aura。可以试玩 Pocket Arcade、下载当前版本、查看安装命令并读取设备导出的回报。开发服务器和生产构建均按应用包内容生成 SHA-256。生产构建将可静态托管的应用包和试玩页放在 `dist/rv1126b/`。板端只需向发布站发起出站 HTTPS 请求。目录索引在 `rv1126b/catalog.json`。增加同类应用时，在 `apps/` 下新建目录，参照 Pocket Arcade 提供 manifest.json、index.html、style.css、app.js 和封面 preview.png。构建时按清单收录，每个发布包使用独立的内容摘要。

## 板端运行时

`runtime/` 对应板上的 `/userdata/vibeboard/runtime/`。首次装机需要 Aura 的 Debian 环境、aura 用户、Xorg、Chromium、Openbox、ALSA 工具及相应驱动。由设备所有者在明确选定的设备上通过已有配对的 ADB 传输运行时。上传时仅复制源文件，排除 macOS 的 `._*` 等宿主机文件。安装之前保存板上原有运行时，核对 `install.sh` 对原显示服务的切换。首次安装在板上以 root 执行以下命令。

```sh
sh /userdata/vibeboard/runtime/install.sh
```

安装脚本设置板端 API、Xorg 和 kiosk 三个服务，记录并停用 chiform-fitness 服务。已部署旧版 Aura 的设备也需要更新运行时并重启板端 API 与 kiosk，才能使用新版加载回报。恢复原显示服务的入口为同目录的 `restore-fitness.sh`。

## 应用 OTA 和回退

从受信任的商店页面取得应用包地址和 SHA-256。在板上用 aura 用户运行页面给出的命令。HTTPS 模式从发布站下载，离线模式读取已经复制到板上的文件。普通 HTTP 开发地址使用离线方式。更新器校验摘要、包格式和板型，把文件写到新目录，再原子切换 `app/static`。上一版本保存在 `app/previous`。应用包只容纳页面、样式和脚本，硬件 API 由板端运行时提供。

kiosk 观察发布目录变更，重载页面，并在新文档加载完成且版本标记匹配后回报。20 秒内收不到回报会切回原目录。此回报能确认 Chromium 已加载这个版本。显示面板、音频、触摸等实物功能仍需实测。突然断电后可重新执行同一安装命令，或手动选择上一版本。

```sh
python3 /userdata/vibeboard/runtime/update_app.py status
python3 /userdata/vibeboard/runtime/update_app.py rollback
```

此版本更新的是应用层。公开发行时应从受控的 HTTPS 发布目录分发；此流程的信任来源为操作人取得的版本摘要。设备账户绑定、第三方应用审核签名、灰度任务和系统镜像 OTA 需要独立实现。

## 源码来源

板端 HAL、系统服务和 Pocket Arcade 游戏来自云端发布 `068063faf08e835cff4adec332b03b7d86ea9382` 中的 `runtime/rv1126b/` 和 `market-apps/vb-pocket-arcade/`。原 MIT 许可保存在同目录 LICENSE。原样例的目标为 RK3566，本地移植补充 Aura 触摸和按键映射、版本清单及设备状态读取。网页试玩以隔离的 iframe 运行，升级与回报代码在本仓库维护。
