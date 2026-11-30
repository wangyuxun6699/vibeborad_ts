# Local Development

## Run the ESP32-S3 console with Docker

Start Docker Desktop in Linux container mode. From the repository root run:

```powershell
docker compose up --build -d --wait
docker compose ps
```

Open [http://localhost:5173](http://localhost:5173) in Chrome or Edge. The web and compiler containers serve the console, ESP-IDF builds, official examples and LVGL preview. Windows exposes the board directly to the browser through Web Serial. Node.js and ESP-IDF on the host are optional for this path.

1. Connect the board with a USB data cable. Close any VS Code serial monitor using its COM port.
2. Select **连接串口** and choose the board in the browser dialog. Use **115200 baud** for the included test project.
3. Open **编译与烧录**, click **编译**, wait for **编译成功**, then click **USB 直刷**. If you already built your own project, select its `build` directory under **本地固件** and click **USB 烧录**.
4. Return to **串口与设备证据**. Press the board's RESET key to see startup logs. The test project logs `Board running` every two seconds.

If the port is missing, check that Windows lists the USB device and that the cable supports data. If the board fails to enter download mode, hold BOOT, tap RESET, then release BOOT and retry. If reconnecting after the flash takes longer, select **连接串口** again when the board's COM port reappears.

If the compiler is unavailable, run `docker compose logs --tail=100 compiler` and check [http://localhost:5173/health](http://localhost:5173/health). The first clean build may need internet access to download dependencies. To change the host port or SDK image, copy `.env.docker.example` to `.env.docker`, edit it, and start with `docker compose --env-file .env.docker up --build -d --wait`.

`docker compose down` stops the console and preserves the named build and OTA volumes. The local stack provides the SZPI ESP32-S3 compiler. The host MCP process can use the compiler on its default port, `8760`.

### Recover from an ESP-IDF image pull failure

If BuildKit reports `magic number mismatch` while downloading the ESP-IDF base image, prefetch the 5.4.4 image from the Docker Hub registry on your development machine and give it the name used by Compose. Then retry the local build. The official image provides the ESP-IDF cross-compiler and build tools. [Espressif Docker image guide](https://docs.espressif.com/projects/esp-idf/en/v5.4.4/esp32s3/api-guides/tools/idf-docker-image.html)

```powershell
docker pull registry-1.docker.io/espressif/idf:v5.4.4
docker tag registry-1.docker.io/espressif/idf:v5.4.4 espressif/idf:v5.4.4
docker compose up --build -d --wait
```

### Run the same stack on a server later

Build the `vibeboard-web` and `vibeboard-compiler` images locally or on a non-production build machine for the server's Linux architecture. Once those images are available on the server through the approved release process, use the root `compose.yaml` with `deploy/nginx.local.conf` at its relative path. Start the stack from the directory containing `compose.yaml` using the preloaded images. [Docker Compose up reference](https://docs.docker.com/reference/cli/docker/compose/up/)

```sh
docker compose up --no-build --pull never -d --wait
```

The web service serves both the console and compiler requests on the same origin. The Compose ports bind to the server's loopback interface. For browser access, use an SSH local port forward or route the server's HTTPS reverse proxy to the web port, `5173` by default. The board stays connected to the computer running the browser for Web Serial.

Firmware projects can declare additional ESP-IDF components. Run the projects you plan to deploy on a non-production build machine and prepare their dependencies before switching to production.

## Prerequisites

- Node.js with npm.
- Chrome or Edge for Web Serial testing.
- Docker if you need the ESP-IDF compiler service locally.
- Python only for compiler-service security tests.

Compiler-service Python tests import the Flask server module directly. Install
those dependencies in a repo-local virtual environment:

```bash
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r backend/compiler-service/requirements-dev.txt
```

## Start The Frontend

```bash
npm install
npm run dev
```

Open:

```text
http://localhost:5173
```

`localhost` is treated as a secure browser context, so Web Serial can be tested
locally over HTTP.

## Focused Test Commands

Core generation and project assembly:

```bash
npm run test:code-generation
npm run test:compile-package
npm run test:project-validation
npm run test:project-config
npm run test:program-manifest
```

Workflow and evidence:

```bash
npm run test:build-evidence
npm run test:device-evidence
npm run test:hardware-workflow
npm run test:workflow-compiler-adapter
```

Compiler and delivery guards:

```bash
npm run test:python-runner
npm run test:compiler-security
npm run test:official-examples-backend
npm run test:remote-ota-backend
npm run test:ble-ota-guard
```

Digital twin:

```bash
npm run test:digital-twin-scene
npm run test:digital-twin-interaction
npm run test:lvgl-runtime-package
npm run test:lvgl-sim-service
```

Huangshan workspace:

```bash
npm run test:huangshan-profile
npm run test:huangshan-app-template
npm run test:huangshan-app-builder
npm run test:huangshan-build-evidence
npm run test:huangshan-build-artifacts
npm run test:huangshan-workspace-files
npm run test:huangshan-device-actions
npm run test:huangshan-semantic-preview
npm run test:huangshan-real-preview
npm run test:huangshan-workspace-ui
```

Nordic workspace:

```bash
npm run test:nordic-app-template
npm run test:nordic-workspace-ui
npm run test:nordic-compiler-service
npm run test:nordic-compiler-service-config
npm run test:nordic-dfu-protocol
npm run test:nordic-dfu-ui
```

Build the browser app:

```bash
npm run build
```

## Local Files To Ignore

The following are local/generated and should not be committed:

- `node_modules/`
- `dist/`
- `*.log`
- `__pycache__/`
- exported zips or presentation drafts

See `.gitignore` for the current ignored paths.
