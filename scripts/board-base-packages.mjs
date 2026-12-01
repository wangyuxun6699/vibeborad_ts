import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { zipSync } from 'fflate'

const root = new URL('../', import.meta.url)
const inputs = new Set()
const read = path => {
  const file = fileURLToPath(new URL(path, root))
  inputs.add(file.replaceAll('\\', '/'))
  return readFileSync(file)
}
const json = path => JSON.parse(read(path))
const digest = data => createHash('sha256').update(data).digest('hex')
const text = value => Buffer.from(value, 'utf8')
const base = 'hardware/base-firmware/'
const nordic = base + 'nordic/'
const publicFiles = 'public/firmware/'
const platform = 'backend/compiler-service/ota_receiver/platform_v1/'
const vendor = json(nordic + 'sources.json')

function checked(path, expected, size) {
  const data = read(path)
  if (digest(data) !== expected || (size !== undefined && size !== data.length)) {
    throw new Error('Firmware does not match the release manifest: ' + path)
  }
  return data
}

function vendorFile(name) {
  return checked(nordic + name, vendor[name].sha256)
}

function espReceiver() {
  const dir = base + 'szpi_esp32s3/'
  const bleDir = publicFiles + 'esp-idf/szpi-ble-receiver/'
  const ble = json(bleDir + 'integrity.json')
  if (ble.boardId !== 'szpi_esp32s3') throw new Error('Unexpected BLE receiver target')
  const files = { 'integrity.json': read(bleDir + 'integrity.json') }
  for (const file of ble.files) files[file.name] = checked(bleDir + file.name, file.sha256, file.size)
  for (const row of read(dir + 'SHA256SUMS').toString().trim().split('\n')) {
    const [hash, name] = row.split(/\s+/)
    files['platform-v1/' + name] = checked(dir + name, hash)
  }
  files['platform-v1/provision_nvs.py'] = read(platform + 'provision_nvs.py')
  files['platform-v1/platform.md'] = read(platform + 'README.md')
  files['ESP-IDF-LICENSE'] = read('public/licenses/esp-idf-v5.4.4.txt')
  return {
    id: 'szpi_esp32s3', name: '立创实战派 ESP32-S3', version: 'ota-v1', files,
    source: 'BLE: ' + ble.source + ' · main.c SHA-256 ' + ble.sourceSha256 + ' · ESP-IDF ' + ble.espIdfVersion + ' / HTTPS: vb_native_v1 @ cd7b39b5 · ESP-IDF v5.4',
    first: '连接 USB 数据线，点「USB 首刷蓝牙接收器」。复位后设备会广播 ESP32-Vibe-OTA。要走局域网 Wi-Fi，可点「配置 Wi-Fi 并首刷」。',
    next: '在「蓝牙更新应用」选择本板应用 BIN 并连接设备。Wi-Fi 接收器可在编译面板填设备 IP 后推送 OTA。需连续无线升级时，新应用也须保留对应接收服务。',
    instructions: [
      '蓝牙首刷也可在工作台打开本包的解压根目录并点「USB 烧录」。该目录的 flasher_args.json 与四个镜像组成完整首刷固件。重启后串口会输出 BLE OTA receiver ready，再使用工作台蓝牙写入应用。',
      '局域网 Wi-Fi 首刷需要启动编译服务，在工作台「配置 Wi-Fi 并首刷」中设置 SSID 和密码，编译成功后点「USB 直刷」，从串口查看 Got IP。',
      'platform-v1/ 是用于平台 HTTPS 更新的另一套完整接收器。使用本板专属设备令牌、可访问的 HTTPS 平台地址和 Wi-Fi，详细步骤见 platform-v1/platform.md。',
      '平台模式：在已激活的 ESP-IDF v5.4 环境中进入 platform-v1 目录，用实际域名、SSID 和串口替换下面的参数。',
      'python provision_nvs.py --origin https://store.example.com --ssid "你的 Wi-Fi" --out nvs-private.bin',
      'python -m esptool --chip esp32s3 --port PORT write_flash @flash_args 0x9000 nvs-private.bin',
      '平台模式将替换启动固件、分区表及该板 NVS。私有 NVS 只用于这台设备。联网后使用匹配 szpi_esp32s3 的 native 发布更新，并检查启动回报。',
    ],
  }
}

function huangshanReceiver() {
  const dir = publicFiles + 'huangshan-xiaozhi-v1.4.0/'
  const manifest = json(dir + 'manifest.json')
  if (manifest.board !== 'sf32lb52-lchspi-ulp' || manifest.chip !== 'SF32LB52') throw new Error('Unexpected Huangshan release target')
  const files = { 'manifest.json': read(dir + 'manifest.json'), LICENSE: read(dir + 'LICENSE') }
  for (const image of manifest.write_flash.files) files[image.path] = checked(dir + image.path, image.sha256, image.size)
  return {
    id: 'huangshan_pi_sf32lb52', name: '立创黄山派', version: 'xiaozhi-1.4.0', files,
    source: 'https://github.com/78/xiaozhi-sf32/releases/tag/v1.4.0 · sf32lb52-lchspi-ulp.zip',
    first: '接板载 USB 转串口，点「首刷小智基础固件」，首次选择 CH340。也可解压基础包，再用「打开固件文件夹」导入。',
    next: 'USB 可写入为本板编译的镜像和清单。小智 v1.4.0 另支持蓝牙 PAN 联网后从小智固件更新源升级。',
    instructions: ['该包限 sf32lb52-lchspi-ulp 的 NOR 版。请使用完整的六段镜像和随包清单。更换分区布局前备份需要保留的数据。', '重启后检查小智界面。用其他应用覆盖小智后，后续无线更新取决于新应用的接收功能。'],
  }
}

function xiaoReceiver(sense) {
  const id = sense ? 'seeed_xiao_nrf52840_sense' : 'seeed_xiao_nrf52840'
  const model = sense ? 'xiao_nrf52840_ble_sense' : 'xiao_nrf52840_ble'
  const boardTarget = sense ? 'xiao_ble/nrf52840/sense' : 'xiao_ble'
  const boardId = sense ? 'nRF52840-SeeedXiaoSense-v1' : 'nRF52840-SeeedXiao-v1'
  const updater = 'update-' + model + '_bootloader-0.11.0_nosd.uf2'
  const recovery = model + '_bootloader-0.11.0_s140_7.3.0.hex'
  const dir = publicFiles + 'nordic/' + id + '/hello/'
  const manifest = json(dir + 'manifest.json')
  if (manifest.boardTarget !== boardTarget) throw new Error('Wrong XIAO release target: ' + id)
  return {
    id, name: 'Seeed XIAO nRF52840' + (sense ? ' Sense' : ''), version: 'uf2-0.11.0', uf2BoardId: boardId,
    files: { ['bootloader/' + updater]: vendorFile(updater), ['recovery/' + recovery]: vendorFile(recovery),
      'S140-7.3-LICENSE': read(nordic + 'S140-7.3-LICENSE'), 'Bootloader-NOTICES': read(nordic + 'Bootloader-NOTICES'),
      'hello/app.uf2': checked(dir + 'app.uf2', manifest.sha256, manifest.size),
      'hello/manifest.json': read(dir + 'manifest.json'), 'Adafruit-LICENSE': read(nordic + 'Adafruit-LICENSE'),
      'Zephyr-LICENSE': read('public/licenses/zephyr-v3.7.1.txt'), 'CMSIS-LICENSE': read('public/licenses/cmsis.txt') },
    source: vendor[updater].url + '\n' + vendor[recovery].url + ' · Seeed stock S140 7.2/7.3 · Zephyr 3.7.1 hello',
    first: '双击 RESET 进入原厂 UF2 引导盘，核对 INFO_UF2.TXT 的 Board-ID 为 ' + boardId + '。已有兼容引导器时点「USB 首刷入门应用」。',
    next: '选内置例程或导入同板型的应用 UF2，点击「USB 烧录」。也可双击 RESET 后将 hello/app.uf2 拖入引导盘。',
    instructions: ['需要更新已有引导器时，先确认 Board-ID，再将 bootloader/ 中的 UF2 复制到该板引导盘。更新器保留原有 SoftDevice；空片或缺少引导器时，用外接 SWD 调试器和 nRF Connect Programmer 写入 recovery/ 中本板专用的 HEX（含 S140 7.3.0），再双击 RESET。', 'USB 例程要求原厂 S140 7.2.0 或 7.3.0 布局。应用目录 hello/ 可直接在工作台导入。复位后通过串口确认计数输出。'],
  }
}

function nordicDk() {
  const hex = 'pca10056_bootloader-0.11.0_s140_6.1.1.hex'
  const app = 'circuitpython-pca10056-10.0.3.uf2'
  const firmware = vendorFile(app)
  const manifest = { boardTarget: 'nrf52840dk/nrf52840', file: app, size: firmware.length, sha256: digest(firmware) }
  return {
    id: 'nrf52840dk_nrf52840', name: 'Nordic nRF52840 DK（PCA10056）', version: 'uf2-0.11.0',
    uf2BoardId: 'nRF52840-pca10056-v1', application: 'application/' + app,
    files: { [hex]: vendorFile(hex), ['application/' + app]: firmware,
      'application/manifest.json': text(JSON.stringify(manifest, null, 2)),
      'Adafruit-LICENSE': read(nordic + 'Adafruit-LICENSE'), 'S140-LICENSE': read(nordic + 'S140-LICENSE'),
      'Bootloader-NOTICES': read(nordic + 'Bootloader-NOTICES'), 'CircuitPython-LICENSE': read(nordic + 'CircuitPython-LICENSE') },
    source: vendor[hex].url + '\n' + vendor[app].url,
    first: '首次通过 DK 的调试 USB 口连接板载 J-Link，在 nRF Connect for Desktop 的 Programmer 中选中 PCA10056 并写入包内 HEX。此操作会替换原固件。',
    next: '改接 nRF52840 原生 USB 口，双击 RESET 打开 UF2 引导盘。点「写入 DK 应用 UF2」选择该盘，或将包内 PCA10056 的 UF2 拖入。启动后应出现 CIRCUITPY 盘。',
    instructions: ['application/ 含可直接写入的 CircuitPython 固件。工作台也可打开其他同布局的应用文件夹；参照 application/manifest.json 填写实际文件名、大小与 SHA-256。', 'HEX 包含 PCA10056 专用的 Adafruit 引导器和 S140 6.1.1。请在操作 Programmer 前确认目标和备份。', '此路径使用 Adafruit UF2，引导盘 INFO_UF2.TXT 的 Board-ID 为 nRF52840-pca10056-v1。MCUboot 签名的 BIN 需要切换到配套的 MCUboot 启动链。'],
  }
}

function auraRuntime() {
  const dir = 'hardware/rv1126b/'
  const files = { 'Aura.md': read(dir + 'README.md'), LICENSE: read(dir + 'LICENSE') }
  const names = ['chromium-policy.json','install.sh','kiosk.html','platform_device.py','restore-fitness.sh',
    'server.py','start-kiosk.sh','update_app.py','vibeboard-api.service','vibeboard-kiosk.service',
    'vibeboard-platform-device.service','vibeboard-xorg.service','xorg-start.sh']
  for (const name of names) files['runtime/' + name] = read(dir + 'runtime/' + name)
  return {
    id: 'rv1126b-aura', name: 'Luckfox Aura', version: 'runtime-v1', files,
    source: 'VibeBoard hardware/rv1126b/runtime · Debian / Chromium',
    first: '在已有 Debian 和显示环境的 Aura 上，通过已配对的 ADB 安装包内运行时。安装会切换当前显示服务，具体命令见包内说明。',
    next: '可在 Aura 本地体验下载应用包，或为设备配好专属凭据后从平台商店接收应用 OTA。',
    instructions: ['先用 adb devices 核对序列号，将下文 SERIAL 替换为目标设备。在板上备份现有 /userdata/vibeboard/runtime/。以下步骤需要有 root 权限的 ADB shell。', 'adb -s SERIAL shell mkdir -p /userdata/vibeboard', 'adb -s SERIAL push runtime /userdata/vibeboard/', 'adb -s SERIAL shell sh /userdata/vibeboard/runtime/install.sh', '按 Aura.md 配置 /etc/vibeboard/platform-device.json，或按本地体验页面的说明导入应用包。检查 kiosk 启动回报。'],
  }
}

export function buildBoardPackages() {
  const catalog = {}
  const assets = new Map()
  for (const entry of [espReceiver(), huangshanReceiver(), xiaoReceiver(false), xiaoReceiver(true), nordicDk(), auraRuntime()]) {
    const { files, instructions, application, ...meta } = entry
    files['INSTALL.txt'] = text([meta.name, meta.first, ...instructions, meta.next, meta.source].join('\n\n') + '\n')
    const sizes = Object.entries(files).map(([path, data]) => ({path, size: data.length, sha256: digest(data)}))
    files['vibeboard-package.json'] = text(JSON.stringify({ ...meta, files: sizes }, null, 2))
    const bytes = zipSync(files, {level: 6, mtime: new Date(2000, 0, 1)})
    const sha256 = digest(bytes)
    const dir = 'firmware/base/' + meta.id + '/'
    const filename = meta.id + '-' + meta.version + '.zip'
    const path = dir + sha256.slice(0, 16) + '/' + filename
    assets.set(path, bytes)
    catalog[meta.id] = {...meta, path, filename, sha256, size: bytes.length}
    if (application) {
      const binary = files[application]
      const filename = application.split('/').at(-1)
      const appPath = dir + digest(binary).slice(0, 16) + '/' + filename
      assets.set(appPath, binary)
      catalog[meta.id].application = { path: appPath, filename, size: binary.length, sha256: digest(binary) }
    }
  }
  return {catalog, assets}
}

export function boardPackagesPlugin() {
  const id = 'virtual:board-base-packages'
  const {catalog, assets} = buildBoardPackages()
  return {
    name: 'board-base-packages',
    configResolved(config) {
      config.configFileDependencies.push(...inputs)
    },
    resolveId(name) { if (name === id) return '\0' + id },
    load(name) { if (name === '\0' + id) return 'export default ' + JSON.stringify(catalog) },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = (req.url || '').split('?')[0]
        if (!url.startsWith(server.config.base) || !['GET','HEAD'].includes(req.method)) return next()
        const path = url.slice(server.config.base.length)
        const data = assets.get(path)
        if (!data) return next()
        res.setHeader('Content-Type', path.endsWith('.zip') ? 'application/zip' : 'application/octet-stream')
        res.setHeader('Content-Length', data.length)
        res.end(req.method === 'HEAD' ? undefined : data)
      })
    },
    generateBundle() {
      for (const [fileName, source] of assets) this.emitFile({ type: 'asset', fileName, source })
    },
  }
}
