# 单台 OTA 和员工运维

商店先校验用户拥有所选设备，EspLink 再登记该设备的发布版本、摘要和专属通道。设备领取时经过同一项归属检查，再由 EspLink 判断固件是否可用。同型号设备各用自己的通道。USB 安装、板型校验、固件下载和重启回报沿用工作台协议。旧设备无需为此重新烧录。

EspLink 的发布及决策服务和 device-ops 的员工前后端来自 `integrations/` 的两个私有 Git 子模块。构建时从上游 Prisma 模型生成 PostgreSQL 客户端。Spark 的现有 PostgreSQL 保存发布记录、设备台账和独立的员工表。员工服务只能读取台账视图，可管理自己的员工表。运维中的用户对应工作台设备所有者及平台账号。首次引入的平台账号设备使用导入时间作为登记时间。SiFli 以硬件 UUID 标识，平台账号设备以 `platform:` 加登记编号标识。

## 本地启动

需要 Node 24、Docker Desktop、两个子模块的 GitHub 读取权限。从仓库根目录在 PowerShell 运行。以下配置使用隔离的 PostgreSQL 数据卷，网页通过 Vite 连接本机服务。

```powershell
git submodule update --init integrations/EspLink integrations/device-ops
npm ci
npm ci --prefix integrations/EspLink/backend
npm ci --prefix integrations/device-ops/backend
npm ci --prefix integrations/device-ops/frontend
node deploy/management/build.mjs linux-musl-openssl-3.0.x
$privateDir = Join-Path $env:LOCALAPPDATA 'VibeBoard/workbench-management'
# 首次创建凭据。以后启动继续使用这个目录。
node deploy/management/config.mjs local $privateDir .management-build/linux-musl-openssl-3.0.x
$options = @('--project-name','vibeboard-workbench','--env-file',(Join-Path $privateDir 'management.env'),'-f','compose.yaml','-f','deploy/management/compose.yml','-f','deploy/management/local.yml')
docker compose @options up -d --build db platform esplink device-ops management-redis
node deploy/management/bootstrap.mjs $privateDir vibeboard-workbench-db-1 vibeboard-workbench-device-ops-1
docker exec vibeboard-workbench-platform-1 node src/adapters/importManagement.ts
npm run dev -- --host 127.0.0.1
```

打开 [本地工作台](http://localhost:5173/?view=workbench)，从「设备运维」进入员工登录。初始员工凭据位于私有目录的 `first-admin.json`。用同一组 Compose 参数执行 `stop` 可停止管理服务。本机的回环地址适合浏览器和模拟设备。远程开发板使用公开 HTTPS 入口。

## Spark 发布与回退

在开发机构建目标 `linux-musl-arm64-openssl-3.0.x`。核对待传输包的尺寸、哈希和剩余额度。把管理运行时放在独立发布目录的 `runtime/`，同级 `platform/src`、`platform/migrations` 来自该版本的 VibeBoard。Spark 复用预载的 Node、PostgreSQL 和 Redis 镜像。首次在服务器私有目录执行 `config.mjs spark <私有目录> <runtime绝对路径>`。升级时保留角色密码、JWT 密钥和服务间令牌，只更新运行时位置与引擎文件名。

在既有 OTA Compose 项目中依次叠加原 `compose.yaml`、`fleet-api.compose.yml`、本目录 `compose.yml` 和 `spark.yml`，同时加载原项目和管理服务环境文件。保留旧配置、挂载清单及数据库备份。先应用新增迁移，启动管理服务，执行 `bootstrap.mjs` 创建受限角色与首个员工，再运行 `src/adapters/importManagement.ts` 幂等导入历史发布。它仅读取旧任务的元数据。健康检查和台账通过后切换 API、工作台静态入口与运维代理。

官网的 [/ops/login](https://ldcx.tech/ops/login) 和 `/api/v1/ops/` 通过 [网关配置](../spark/edge-ops.inc) 转发至 Spark。EspLink 的服务间端口仅在内部网络监听。回退时恢复先前的 API 挂载、网页入口和网关配置，重新加载服务。保留数据卷和新增表，以便再次切换。
