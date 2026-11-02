> 审计快照，基于提交 `3255074b`。文中的“本次”指 2026-11-02 审计；后续产品方向以仓库首页为准。LVGL 提取成果现已纳入本仓库 modules/lvgl-preview。

# LVGL 独立提取结果

独立目录：[modules/lvgl-preview](../../../modules/lvgl-preview/README.md)。源仓库不变，来源为 `3255074b0d0cf5fd149f817ae86193a2227a1d56`。

## 提取了什么

- `DigitalTwinPreview.jsx/css`、`utils/preview.js`、`domain/digitalTwin`：React 组件、场景/交互/manifest、前端请求与可信度显示。
- `preview_runner/runner.c`、`build_runner.py`、`lv_conf.h`：原生 LVGL 8.3 构建与 framebuffer 输出。
- `service/preview_core.py`：从原 2000 行 Flask 服务中提取 28 个预览函数，保留函数体，重新设置独立路径、依赖和默认模式。
- `service/render.py`、`service/api.py`：新增 CLI 与 loopback HTTP 适配器，不依赖固件编译器、OTA、Agent 或完整 Web 应用。
- 黄山派 semanticPreview、appTemplate、lvglRender：保留原实现，但明确这是模板生成路线。
- `reference/incomplete-wasm`：保留尚未接通的 WASM 服务作为历史参考，不加入当前运行路径。
- MIT 许可证、原文档、6 个测试脚本、`ORIGIN.json` 来源/校验记录，以及新增运行说明和计数器例子。

## 三类预览务必区分

| 路线 | 实际执行什么 | 能证明什么 |
|---|---|---|
| 可移植 C 原生渲染 | 用户 `main/app_ui.c/h`，入口 app_ui_create，宿主机 LVGL 8.3 | 这份可移植 UI 在该 LVGL 配置下的画面与部分点击回调 |
| React/Pillow/黄山模板语义预览 | 推断场景、manifest、字符串，再画示意或重新生成 C | 产品意图/模板展示；不能证明原源码布局 |
| WASM 支线 | 尚无接通的真实 LVGL WASM runtime | 当前不能作为可用仿真器 |

原生路线仍不是全芯片仿真：不会模拟 ESP-IDF/RT-Thread/Zephyr 调度、外设、屏驱动或真正固件启动。每次请求新建进程，只重放最后一次 tap，不保留持续会话；额外图像、字体 C 文件等资源尚未自动装入。

## 本次验证

独立模块的 6 个原测试脚本通过，其中黄山 SDK 条件分支仍未执行。另进行了真实宿主机 C 编译：计数器 `Count: 0` 成功渲染，点击后显示 `Count: 1`，两张图像 hash 不同。渲染标记为 `real-lvgl-8.3-headless`，并明确 `firmwareVerified: false`。

截图和请求结果位于 `modules/lvgl-preview/outputs/`。运行说明、依赖恢复及 API 见模块 [README](../../../modules/lvgl-preview/README.md)。接入新 Web 项目时将 `/preview` 代理到独立服务即可；不需要把旧 Agent 链一并迁入。

完整压缩包：[lvgl-preview-extracted.zip](../../../modules/lvgl-preview-extracted.zip)。包含最小 LVGL 源码和许可证，不包含 Python 虚拟环境。已解压到临时目录验证来源、六个测试与原生渲染，结果与原目录一致，证明没有偷偷依赖原 VibeBoard 仓库运行。
