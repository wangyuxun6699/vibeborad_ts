> 审计快照，基于提交 `3255074b`。文中的“本次”指 2026-11-02 审计；后续产品方向以仓库首页为准。LVGL 提取成果现已纳入本仓库 modules/lvgl-preview。

# Agent、链路与代码约束拆除方案

本次仅分析拆除范围与提取 LVGL，没有删原仓库。以下建议遵循你希望重新设计 Agent 和旧约束的方向，不要求沿用原 AGENTS.md 的旧产品决策。

## 现在走到哪一步

`src/config/productFlags.js` 两个开关都是 false：旧网页 Agent 和 Web 代码生成已关闭。文档转向“外部 Agent + MCP + 硬件控制台”，但 `App.jsx` 仍导入 ChatPanel、模型设置与 AI 工具，仍维护相关状态/回调。仓库处于“隐藏旧入口、加入新包装”的过渡阶段，尚未完成删除与解耦。

`backend/mcp-server/server.mjs` 按 `request.method` 分发自定义 `vibeboard.*` 方法。标准 `initialize` 返回 tool-not-found；当前中文目录下入口 URL 比较还会让进程直接退出。McpPanel 显示的能力来自静态表，不能代表真实服务连接或调用历史。因此新架构的声明领先于可用实现。

## 可以撤下的外层与必须先分离的混合代码

| 对象 | 建议 | 删除前的实际依赖处理 |
|---|---|---|
| ChatPanel.jsx/css | 删除旧聊天 UI | 移除 App 的 imports、props、回调和状态 |
| SettingsModal、aiDefaults、aiApi | 删除模型/密钥 UI 与调用 | 将仍有用的设备/编译器配置移至普通设置；清理旧 localStorage 键的读取 |
| domain/agent、utils/codeGeneration | 删除旧生成适配 | 清除 ChatPanel 与生成工作流入口 |
| domain/previewRepair | 删除自动修复意图 | 预览错误保留为普通诊断，不再生成修复提示 |
| domain/program | 生成意图/生成 manifest 部分重做 | 检查预览、验收对 manifest 的读依赖，抽出最小 UI/设备数据结构 |
| workflow 中 generationPipeline/generationWorkflow/pipelineWiring/hardwareWorkflow/events | 删除旧编排，重建简单任务状态 | `outcome`、failureCategories、acceptance 等被其他模块引用；先迁移数据合同，不能整目录直接删 |
| backend/mcp-server、McpPanel | 若不再要 Agent 接口，整体撤下 | Web 硬件路径可直接保留后端 API；以后需要自动化再另做标准适配器 |
| Agent/MCP 计划、旧 AGENTS.md | 归档历史设计，写新约定 | 不再把旧“必须通过 Agent/平台控制生成”的政策当新架构约束 |
| context/index.js | **先拆再删提示词** | 提取真实 debug.c/h、CMake/config 生成与必要板卡信息；其中包含 WS 回传固件 |
| context/boards/**/skills | 拆硬件事实和生成提示词 | 保留引脚、驱动、依赖、例程引用；删除模型措辞和隐式代码改写规则 |
| projectValidation.js | 重做为小而明确的校验层 | 停止正则自动换字体、插调试初始化、重写 UI 入口；报错不默默改源码 |
| projectAssembly/compilePackage/filePlacement | 保留工程装配职责，移除生成专用假设 | 当前编译器仍直接依赖这些；重新定义可接受工程文件与显式构建配置 |
| evidencePackage/deviceEvidence | 保留证据，去掉 AI 提示字段 | 原始日志、版本、hash、交付结果继续存在；repairContext 不再承担控制逻辑 |
| DigitalTwinPreview | 已独立提取，继续保留 | onPreviewContextChange 为可选结果回调；渲染组件和服务可脱离 Agent 使用 |

## “代码约束”具体指什么

旧约束不止一个文件：前端 `filePlacement` 决定文件路径，`compilePackage` 筛选工程内容，`projectValidation` 校验并改写生成源码，板卡 context 提供驱动/能力约定，Python 服务又用 trusted_* 重建 CMake、依赖、分区和 sdkconfig，并忽略客户端某些系统文件。

这导致用户看到的工程、发送的工程和服务器真正构建的工程可能不完全相同。你不满意的“自动规则太多、链路难懂”有代码依据。

建议新设计：选择板卡 → 生成一个可见的初始工程 → 用户编辑 → 显示本次实际构建输入 → 编译。BSP/依赖版本明确声明，不在多个层级静默改写。必要的路径检查、产物与板卡一致性检查仍实现为普通工程校验，与 AI 约束完全分离。

## 建议的新功能目录（设计稿，不是已创建的全部实现）

```text
hardware-platform/
├── apps/web/                         编辑器、构建、设备、预览、日志页面
├── packages/
│   ├── contracts/                    Project / BuildJob / Artifact / DeviceEvent
│   ├── boards/
│   │   ├── esp32s3-szpi/             板卡信息、BSP 版本、工程模板、例程
│   │   ├── huangshan-sf32lb52/       SiFli 板卡、模板、配置
│   │   └── nordic-nrf52840/          Zephyr targets、模板、引导配置
│   ├── transports/                   Web Serial、esptool、BLE、MCUmgr、WS
│   └── evidence/                     纯设备/构建结果与报告
├── services/
│   ├── esp-compiler/
│   ├── huangshan-bridge/
│   ├── nordic-compiler/
│   ├── device-registry/              如继续保留远程 OTA，再独立建设
│   └── lvgl-preview/                 本次已经先提取的部分
├── firmware/
│   ├── esp-debug/                    真正的 C 调试服务，显式初始化
│   ├── esp-ota/                      WiFi/BLE 接收器与版本回报
│   └── nordic-mcumgr/                可复现的 MCUboot + 应用配置
├── tests/fixtures/                   真实日志、坏包、断线、产物样本
└── docs/                             锁定 SDK 的安装、API、设备验收记录
```

Agent 不在这个核心目录的必要运行路径里。未来若需要生成代码，把它做成可选客户程序，提交普通工程、读取普通诊断。

## 推荐实施顺序及验收

1. **完成基线保存、审计与 LVGL 提取**：本次已执行。保留来源 commit、复制校验与复现结果。
2. **修复会误报结果的缺陷**：原文日志、SSE EOF、停止重连、黄山派摘要、编辑后证据失效、Nordic hash 与 sysbuild。每项以失败样例验证修复，而不是只匹配代码字符串。
3. **抽出设备/产物合同和 ESP 调试固件**：先保证串口、WS、OTA 接收器仍能独立运行，建立版本回传与不可变产物身份。
4. **撤掉 Agent/MCP 外层及旧生成约束**：以导入关系表逐步断开；页面不再出现模型设置或修复链。编辑→编译→下载/烧录→日志仍可使用。
5. **三平台按各自边界重建**：ESP 先锁 SDK 与板卡；黄山派补完整 bootstrap 与独立工作区；Nordic 先解决首次引导，再验证后续 DFU，不倒置顺序。
6. **补真机闭环**：每条线记录板卡型号、SDK、源码提交、产物 hash、烧录记录、重启版本、功能日志；失败与未测明确保留。

可优先暂停远程 OTA、多板卡扩张和 WASM 支线，把本地编辑/编译/烧录/回传与真实 LVGL 做稳。是否删除这些产品功能仍由你决定，本报告没有替你删除。
