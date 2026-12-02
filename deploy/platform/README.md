# 独立服务器上的 VibeBoard 平台 API

网页和 API 可以分别部署。网页请求同源的 `/api/v1/`，主站反向代理把这个前缀转到小服务器。设备和授权脚本也可以通过同一公网 HTTPS 端口直接访问。PostgreSQL 保存作品、设备归属和安装记录。独立 Compose 仅把 Node API 映射到宿主回环地址，数据库使用私有容器网络和持久卷。

## 准备初始目录和访问凭据

发布工程 ZIP 时，在发布者的 `accounts[].scopes` 中加入 `publish`，按下文生成凭据。该账号使用自己的 `account-*.token` 在商店导入页上传。匿名用户可以浏览或下载已发布项目。PostgreSQL 原子保存项目清单、ZIP 和已校验的应用镜像，重复上传同一 ZIP 返回同一个项目链接。内存模式的数据随进程退出清空。

平台账号设备安装上传的项目时，通过 `PLATFORM_PUBLIC_API_URL` 配置设备可访问的 HTTPS API 根地址（以 `/api/v1/` 结尾）。使用 Fleet 的部署也可以从 `PLATFORM_FLEET_ORIGIN` 获取这个地址。包含兼容固件的项目同时进入公开应用目录。网关需要将 `/api/v1/project-packages` 转给平台，ZIP 上传上限为 128 MiB。

在仓库根目录使用 Node 24。把 [inventory.example.json](inventory.example.json) 复制到自己的运维目录，改成实际账号与设备。每个账号分配 `read`（查看自己的设备和安装）或 `install`（创建安装）权限，网页玩家需要两项。不同程序可使用不同账号或为已有账号配置单独的凭据。公共应用目录支持匿名浏览。

```sh
npm ci
npm ci --prefix apps/platform-api
npm run build
export PLATFORM_PUBLIC_API_URL=https://api.example.com:18443/api/v1/
node scripts/provision-platform.mjs --inventory deploy/platform/inventory.example.json \
  --out "$HOME/vibeboard-access" --aura-site https://store.example.com/
```

用实际地址替换示例域名。可选的 `--aura-site` 从本次网页构建的 `dist/rv1126b/catalog.json` 导入 Pocket Arcade 等作品，重算文件摘要并生成下载地址。将同一次构建的 `dist/` 发布到填写的站点。要发布 ESP 原生版本，在清单的 `apps[].releases[]` 中填写唯一 `id`、`appId`、`boardId`、`kind`、`version`、真实文件的 `sha256` 和 HTTPS `artifactUrl`。同一发布 ID 固定对应一份产物。

生成器只写新目录。交给服务器的 `provisioning.json` 含令牌摘要；`account-*.token` 给相应用户或程序集成，`device-*.json` 给对应的设备。原始凭据放在运维私有目录。设备在首次接入时获得公网地址与自己的身份，之后直接向小服务器发起出站请求。[Aura 配置](../../hardware/rv1126b/README.md) · [ESP32-S3 配置与固件接入](../../backend/compiler-service/ota_receiver/platform_v1/README.md)

当前接入的安装器接受以下产物。公开目录和指定版本安装都按同一张能力表过滤，硬件工作台的原有路径独立保留。

| 板型 | 安装产物 | 启动确认 |
| --- | --- | --- |
| `rv1126b-aura` | `runtime` 网页应用包 | kiosk 加载目标摘要并完成回报 |
| `szpi_esp32s3` | `native` 原生 ESP-IDF 应用，编入 v1 更新组件 | 重启后核对运行分区、版本、固件摘要和应用自检 |

## 启动小服务器

从仓库根目录运行。首次部署为 `POSTGRES_PASSWORD` 生成并保存随机十六进制值，此后继续使用同一个值。容器内的非 root 用户需要能读取挂载的单个 `provisioning.json`。

```sh
export PLATFORM_PROVISIONING_FILE="$HOME/vibeboard-access/provisioning.json"
export PLATFORM_API_PORT=8080
# 首次部署时生成，并保存到本机服务环境配置
export POSTGRES_PASSWORD="$(openssl rand -hex 32)"
docker compose -f deploy/platform/compose.yml up -d --build
curl --fail http://127.0.0.1:8080/api/v1/health
```

生产部署时，在本机或非生产构建机准备 API、PostgreSQL 和所需的 Redis 镜像，将镜像预载到服务器，再用 `docker compose -f deploy/platform/compose.yml up -d --no-build --pull never` 启动。

有现有 HTTPS 网关时，将公网端口的 `/api/v1/*` 转到上述回环地址并保留路径。单独使用 Caddy 的站点模板见 [Caddyfile.example](Caddyfile.example)，可指定已签发证书和映射端口。设备信任链要求证书域名与配置的公网域名一致。没有容器时，用 `DATABASE_URL` 指向 PostgreSQL，指定 `PLATFORM_CONFIG_FILE` 后运行 `npm run platform:start`。启动时会在数据库内自动迁移。

启用可选 Redis 时设置 `REDIS_URL=redis://redis:6379/0` 并在同一 Compose 命令加 `--profile cache`。Redis 保存短期公开目录缓存和跨实例写入计数。每个已认证账号或设备默认每分钟最多执行 120 次写请求，可用 `PLATFORM_WRITE_LIMIT_PER_MINUTE` 调整。超限返回 429 和 `Retry-After`，Redis 离线时使用进程内计数。安装任务以 PostgreSQL 为准。使用 PostgreSQL 自带的备份工具备份 `vibeboard` 数据库，同时单独保存运维配置和访问凭据。

凭据由 API 启动时加载。要撤销访问，从私有配置的 `credentials` 删除对应摘要，再重建 API 容器以重新挂载文件（`docker compose -f deploy/platform/compose.yml up -d --force-recreate api`）。种子数据用于添加设备和不可变版本，已有设备的所有者不会随配置文件被隐式改写。

## 连接网页主站

在**前端主站**设置同一个 `PLATFORM_PUBLIC_API_URL`。Vite 本地开发默认转到 `http://127.0.0.1:8080/api/v1/`。生产网页镜像在启动时为 Nginx 生成上游配置，验证上游 TLS 并保留完整请求路径。直接维护宿主 Nginx 时，先用 `sh deploy/render-platform-proxy.sh` 生成 `/etc/nginx/snippets/vibeboard-platform-upstream.conf`，再加载仓库提供的站点配置。变更地址后重载主站代理。旧工作台的 `/api/devices/`、`/api/ota-jobs` 等继续由原服务处理。

使用仓库根目录的 Docker Desktop 部署时，可把 `PLATFORM_PUBLIC_API_URL` 写入 `.env.docker`。如果 API 正运行在同一台 Docker Desktop 主机的 8080 端口，网页容器可使用 `http://host.docker.internal:8080/api/v1/`。板端配置继续使用公开 HTTPS 地址。修改后运行 `docker compose --env-file .env.docker up -d --no-deps web` 以更新网页容器的配置。

## 外部程序读写

下面示例使用运维分配的账号和设备。对同一次点击的网络重试复用同一个 `Idempotency-Key`，一次新的安装意图使用新值。

```sh
api="${PLATFORM_PUBLIC_API_URL%/}"
curl --fail "$api/apps"
token="$(cat "$HOME/vibeboard-access/account-owner.token")"
curl --fail -H "Authorization: Bearer $token" "$api/devices"
curl --fail -X POST "$api/installations" \
  -H "Authorization: Bearer $token" -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: my-first-install' \
  -d '{"appId":"vb-pocket-arcade","deviceId":"my-aura"}'
# 用上一步返回的 install.id 替换 INSTALL_ID
curl --fail -H "Authorization: Bearer $token" "$api/installations/INSTALL_ID"
```

创建成功返回 HTTP 201。重复提交相同请求返回原任务；冲突请求或已有进行中的任务返回 409。板端用单独的凭据访问 `POST /api/v1/device/jobs/claim` 和 `POST /api/v1/device/jobs/{id}/report`。下载和写入后继续等待启动回报，成功状态必须匹配任务的版本和 SHA-256。

## 本地验收

```sh
npm run platform:typecheck
npm run test:platform
```

在 Linux 的仓库根目录运行 `npm run test:aura-update` 和 `npm run test:aura-platform-device`，验证板端应用切换、回退和安装回报。Windows 可通过 Linux 容器运行这两组 Python 测试。

用 `PLATFORM_TEST_DATABASE_URL` 指向专用于测试的 PostgreSQL，可运行双连接并发和跨进程重启验收。设置 `PLATFORM_TEST_REDIS_SERVER` 为本机 `redis-server` 可执行文件路径，可验证多实例共享计数与掉线恢复。用 `PLATFORM_STORE=memory` 可显式启动临时开发实例。真实 API 构建及使用要求 Node 24；主站和旧编译器可独立升级。
