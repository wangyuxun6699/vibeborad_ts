# 立创实战派 ESP32-S3 原生应用的云端 OTA

本目录是独立的 ESP-IDF 工程，目标板型为 `szpi_esp32s3`，对应 16 MB Flash 和上级工程的分区表。每个 OTA 槽最大 2 MiB。设备通过 HTTPS 向平台 v1 领取原生应用并回报启动结果。原有控制台和旧接收器继续使用它们已有的接口。

## 首次配置

从硬件工作台添加实战派 ESP32-S3，通过 USB 烧录 BluFi factory 固件和该板的身份、平台地址及随机六位蓝牙配对码。在同一个电脑工作台连接 Device-XXXXXX，在系统提示时输入配对码。配对成功后，网页通过已认证的 GATT 特征请求扫描，显示开发板附近的 Wi-Fi。用户在当前网页选择或填写网络名称，再输入路由器密码。浏览器通过配对后的 BLE 链路发送 2.4 GHz 路由器的名称和密码。设备取得 IP 后保存网络并重启，使用原有单设备身份向 Spark 报到。普通 OTA 保留 factory 与 NVS。

使用命令行预配时，运维先在平台配置该设备的板型、所有者和设备凭据摘要。每台板使用独立的随机 bearer。把对应的 bearer 原文、Wi-Fi 参数和平台地址写入该板自己的 NVS 镜像。地址形如 `https://store.example.com`，协议路由由组件拼接。

在已激活的 ESP-IDF 环境中，从本目录生成镜像。选用个人私有目录存放文件，工具会以隐藏输入方式读取 Wi-Fi 密码和设备 bearer。

```sh
python provision_nvs.py --origin https://store.example.com --ssid '内测网络' --out /private/tmp/device-nvs.bin
```

NVS 命名空间为 `vb_device`，已配网设备的字符串键包括 `origin`、`bearer`、`ssid` 和 `wifi_pass`。生成物为 0x6000 字节，目标分区起点为 0x9000。它含明文设备凭据，属于这台设备的私有首刷材料。后续正常换装只更新应用槽，保留 NVS。蓝牙首刷使用 ble_pin 字符串，保留六位数字的前导零。已保存网络的设备仍直接联网。

## 原生应用接入

1. 将本工程的 `components/vb_platform_ota` 加入目标工程的 ESP-IDF 组件路径。平台构建模板持有分区表、启动配置和项目名 `vb_native_v1`。该项目名保留给本板型的 v1 原生应用。
2. 沿用本目录 `sdkconfig.defaults` 所开启的双分区回退、证书束、证书有效期检查和会触发重启的任务看门狗。目标工程使用同一份分区表，并将 `CONFIG_PARTITION_TABLE_CUSTOM_FILENAME` 指向目标工程中的实际文件位置。
3. 应用初始化 NVS、网络、可信 CA 和网络授时，完成本地必要的外设初始化后尽早调用 `vb_platform_ota_start("szpi_esp32s3", local_health_check)`。自检返回值应反映该作品可用性，例如显示首帧已提交、必要外设初始化成功。自检应在看门狗期限内完成，联网和云端回报可以稍后恢复。平台验收还需覆盖应用在调用组件前就无法正常启动的情形。
4. 将构建参数 `PROJECT_VER` 设置为发布版本，版本为 1–31 个 ASCII 字节，匹配 ESP 应用描述符上限。在已激活的环境中生成示例固件。

```sh
idf.py -DIDF_TARGET=esp32s3 -DPROJECT_VER=1.0.1 build
shasum -a 256 build/vb_native_v1.bin
```

发布类型填 `native`，板型填 `szpi_esp32s3`，版本填构建时的 `PROJECT_VER`。向平台提交完整 app.bin 的 SHA-256 和最终 HTTPS 下载地址。下载连接使用独立的客户端，设备的 Authorization 仅发往已配置平台的 API。下载地址需直接返回固件，可使用 Content-Length 或 chunked 响应。

## 设备执行与恢复

设备调用 `POST /api/v1/device/jobs/claim`，领取符合条件的原生任务后写入备用槽。它通过 ESP-IDF 验证镜像，再从目标分区按下载的实际字节数读取内容，核对完整 SHA-256、项目名和应用版本。在更改启动槽之前，组件先把任务标识、槽地址、字节数和目标版本写入 `vb_ota_v1` 命名空间。

重新启动后，组件读取实际运行槽、镜像内容和 ESP 应用描述符，执行原生应用自检。全部通过后调用 ESP-IDF 的启动确认，再向 `POST /api/v1/device/jobs/{id}/report` 提交 `succeeded` 及版本、摘要。重启到旧槽时回报 `rolled_back`。错误包回报 `failed`。终态回报暂时无法送达时保留本地记录，重新联网后再发送。

当前只处理这块板的原生 ESP-IDF 产物。Lua/LVGL SD 应用需要独立的运行时安装器和更大的 Runtime 分区设计。现有任务的信任来自受认证的 HTTPS 平台及其固定摘要；签名发布、硬件安全启动与加密 NVS 需要分别配置并验收。

平台服务在启动装配层登记设备安装能力。实战派 v1 对应 `native`，Aura 对应 `runtime`。该规则同时用于公共目录、自动选版和指定版本安装，也会过滤已有数据库及缓存中的其他包型。新增板型默认按板型标识匹配，可在装配层登记自身支持的包型。

## 验证

主机测试覆盖板型、应用种类、地址、摘要格式和重启时的决策。

```sh
cc -std=c11 -Wall -Wextra -Werror -Icomponents/vb_platform_ota \
  components/vb_platform_ota/policy.c test_policy.c -o /tmp/vb-s3-policy-test
/tmp/vb-s3-policy-test
```

真机验收时应在明确指定的板上验证两次连续原生换装，并覆盖下载中断、切槽前断电、第一次启动失败和成功回报前断网。主机测试与 IDF 编译只能验证其中的部分条件。
