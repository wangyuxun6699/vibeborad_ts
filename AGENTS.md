# VibeBoard

VibeBoard is an ESP-IDF-first hardware console and local-agent integration layer.

Read these files before changing architecture or generation behavior:

- [CONTEXT.md](CONTEXT.md) for product boundary and domain language.
- [README.md](README.md) for current features and local run instructions.
- [cowork.md](cowork.md) for the bundled example flashing workflow and its release checks.
- [docs/superpowers/specs/2026-06-19-agent-mcp-hardware-console-design.md](docs/superpowers/specs/2026-06-19-agent-mcp-hardware-console-design.md) for the current MCP hardware-console architecture.

Important current rules:

- Treat SZPI ESP32-S3 + ESP-IDF as the current supported product line.
- Local coding agents may write Application Source under `main/`.
- VibeBoard owns System-Owned Project Files such as `CMakeLists.txt`,
  `sdkconfig.defaults`, `main/idf_component.yml`, `partitions.csv`, BSP files,
  and compiler templates.
- Do not add new browser-hosted code-generation or repair flows.
- Build, flash, logs, preview, MCP activity, and evidence are part of one
  hardware-console workflow; local agents repair source files through MCP
  evidence and tools.

## Agent 连接服务器与操作设备

1. 连接前核对任务指定的主机、账号和服务。仓库中记录的 4060 Ti、转发端口和临时隧道地址仅作排查线索。首次连接先只读核对主机名、服务或容器、工作目录和数据卷。
2. 在已配置阿里云部署密钥的 Mac 上，给 `ssh` 和 `scp` 加上 `-o UseKeychain=yes`。密钥仍锁定时，在本机执行 `ssh-add --apple-use-keychain <本机密钥路径>`。保留 SSH 主机指纹校验，无需向用户索取私钥口令。个人登录配置和密钥绝对路径留在本机。
3. 常规代码变更通过 Git 评审。发布前核对当前运行版本、可回滚版本及实际挂载，避免覆盖活动目录。按 [Compose 配置](deploy/docker-compose.yml) 核对远程 OTA 状态卷：容器路径 `/tmp/vibeboard-remote-ota` 对应宿主机持久数据，实际位置由 `VIBEBOARD_REMOTE_OTA_STATE` 或其默认值决定。
4. 查看服务状态、健康接口和构建日志时保持只读。仅在任务明确指定目标设备和操作时创建远程 OTA 任务、推送固件或执行 USB 烧录。分别记录编译结果、固件交付结果和设备启动回报。
