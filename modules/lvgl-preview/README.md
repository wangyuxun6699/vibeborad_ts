# 独立 LVGL 预览模块

从 VibeBoard `3255074b0d0cf5fd149f817ae86193a2227a1d56` 提取，保留原 MIT 许可证和来源记录。本目录可单独复制；不需要原 VibeBoard Web 应用、Agent/MCP、ESP-IDF、SiFli 或 Nordic SDK。

当前可独立运行的主入口是 **可移植 LVGL C → 宿主机编译执行 → PNG**。已在本机验证 LVGL 8.3.11、Python 3.12、macOS C 编译器，计数器点击回调从 0 变成 1。它不是完整芯片/固件仿真。

## 目录

```text
src/components/               原 React 预览组件与 CSS
src/domain/digitalTwin/        场景、manifest、交互模型
src/domain/huangshan/          黄山语义提取/模板（原样保留）
src/utils/preview.js           原前端客户端
src/theme.css                 可选主题变量
backend/compiler-service/
  preview_runner/             原 C runner、构建脚本、LVGL 配置
backend/huangshan-service/     黄山原生引擎 + 语义重新生成路线
service/preview_core.py        从原 Flask 大文件提取的预览核心
service/render.py             新增独立 CLI
service/api.py                新增独立 HTTP 服务
examples/                     可运行的计数器 C、JSON 请求
outputs/                      本次真实渲染截图与验证记录
scripts/                      原 6 个测试、依赖恢复、来源校验
reference/incomplete-wasm/     未接通的旧 WASM 支线，仅参考
docs/                         原始设计文档，保留历史内容
ORIGIN.json                   原仓库文件/函数位置与 SHA-256
DEPENDENCIES.json             LVGL 固定版本、下载地址、归档 SHA-256
```

## 安装与运行

以下命令从 VibeBoard 仓库根目录开始；需要 Python 3.12 和 C 编译器。

```bash
cd modules/lvgl-preview
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python scripts/setup-lvgl.py
.venv/bin/python service/render.py examples/counter.json --output outputs/counter.png
.venv/bin/python service/render.py examples/counter-tap.json --output outputs/counter-tap.png
.venv/bin/python service/api.py
```

HTTP 地址为 `http://127.0.0.1:8780`。已有服务占用该端口时，可设置 LVGL_PREVIEW_PORT 使用其他端口。

复制到其他目录/机器后，先安装 Python 3.12 与 C 编译器（macOS 可用 Xcode Command Line Tools；Linux 可用 GCC），然后在模块目录执行：

```bash
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python scripts/setup-lvgl.py
.venv/bin/python scripts/verify-origin.py
npm test
.venv/bin/python service/render.py examples/counter-tap.json --output outputs/counter-tap.png
```

依赖脚本从 Espressif 公开组件存储下载固定 LVGL 8.3.11，核对记录的归档 SHA-256，只安装核心源文件与许可证。归档包已经包含最小 LVGL 源码时可跳过下载。`.venv` 不可跨机器搬运，必须重建。

## HTTP API

- `GET /preview/lvgl/status`：模式及 LVGL/C 编译器/runner 是否存在。ready 表示依赖检查通过，不替代一次实际编译。
- `POST /preview/lvgl`：接受 `examples/counter.json` 形式的工程对象，返回 `screenshotPng` base64、renderer、诊断、SHA-256、viewport、`firmwareVerified: false`。
- 默认端口 8780，可用 `LVGL_PREVIEW_PORT` 改；默认只监听 loopback。

```bash
curl --fail http://127.0.0.1:8780/preview/lvgl/status
curl --fail -H 'Content-Type: application/json' \
  --data-binary @examples/counter-tap.json \
  http://127.0.0.1:8780/preview/lvgl
```

最小 C 合同是 `main/app_ui.c` 与 `main/app_ui.h`，导出 `void app_ui_create(lv_obj_t *root)`。请求可带 `{width,height}` 和 tap 交互；精确格式以两个示例 JSON 为准。

**运行范围：本地可信 C 源码。** 此服务会编译并执行输入的 C，原来的 include/函数正则校验不是安全沙箱。它是本地开发模块，不应直接暴露为公开多用户执行服务。

## React 接入

现有组件依赖 React 18/19，使用能编译 JSX/CSS 的工程（例如 Vite）。可以直接导入目录文件，或通过本包的 `./component` 和 `./client` exports 引入。

```jsx
import DigitalTwinPreview from './lvgl-preview/src/components/DigitalTwinPreview.jsx'
import './lvgl-preview/src/theme.css'

<DigitalTwinPreview
  files={projectFiles}
  selectedSkills={['lvgl']}
  board={{ id: 'portable-lvgl', name: 'Portable LVGL' }}
/>
```

组件请求相对 `/preview/*`，开发服务器应代理 `/preview` 到 `http://127.0.0.1:8780`。模块不自动更改原应用的代理。`onPreviewContextChange` 是可选结果回调；不需要连接 Agent。

## 真实性和已知限制

| 内容 | 当前状态 |
|---|---|
| app_ui.c/h 原生 LVGL | 真正编译并执行 C，输出 framebuffer；本次已验证 |
| React 数字场景、Pillow fallback | 语义/示意预览，可能包含示例数据；不是设备实测 |
| 黄山 lvglRender.mjs | 用原生 LVGL 执行重新生成的模板，不是原源码布局；依赖外部 SiFli/LVGL 路径，本次没有验证该引擎 |
| WASM 服务 | 未接通，放在 reference，不提供运行承诺 |
| 全固件/外设 | 不模拟，不验证真实芯片、WiFi、传感器、屏幕驱动 |

默认 `LVGL_PREVIEW_MODE=real`，真实渲染失败就返回错误。只有主动设为 `intent` 或 `auto` 才使用语义预览/回退，并返回 `intent-lvgl-preview`。可用 `LVGL_SOURCE_DIR` 指向其他相同版本源码，`LVGL_BUILD_BASE` 指定临时目录，`LVGL_PREVIEW_TIMEOUT_SECONDS` 指定每阶段超时。

每次请求使用新进程，目前仅重放最后一次 tap；多次点击不会在不同请求间持续累加。原生输入仅装入 app_ui.c/h，额外字体/图像 C 资源需要后续显式支持。LVGL 8 与 9 的 API 不兼容，不能直接把 LVGL 9 工程当作本模块输入。

## 本次验证记录

- 六个提取测试脚本通过；黄山真实 SDK 分支因依赖缺失跳过。
- 原生 `counter.png` 为 Count: 0；`counter-tap.png` 为 Count: 1。
- 独立 HTTP 服务 health 和原生 render 请求通过，见 `outputs/http-verification.json`。
- React 组件依赖打包检查与来源校验结果见 `outputs/verification.json`。
- 打包后解压至全新临时目录，再执行来源校验、6 个测试及真实 C 渲染均通过；图像 hash 与原目录一致，见 `outputs/isolation-verification.json`。
- [完整压缩包](../lvgl-preview-extracted.zip) 包含模块源码与最小 LVGL 8.3.11 源码，不包含虚拟环境或构建缓存。
- `ORIGIN.json` 可核对原样复制文件和 28 个提取函数；独立入口、示例、依赖恢复脚本是本次新增的配套代码。

原仓库未删除任何代码。模块提取不是宣称原项目所有预览、固件或已有作品已通过验证。
