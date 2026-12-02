import recipes from './projectRecipes.json' with { type: 'json' }
import releases from './otaAssets.json' with { type: 'json' }
import { matchesEspFleetPartitions } from '../fleet/usbOta.js'

export const szpi = 'szpi_esp32s3'
export const MiB = 1024 * 1024
const ignoredDirs = /^(?:\.git|\.svn|\.github|\.vscode|\.idea|\.pio|build(?:[-_].*)?|managed_components|__pycache__|node_modules|tmp)$/i
const ignoredFiles = /^(?:\._.*|\.DS_Store|\.clangd|\.env(?:\..*)?|sdkconfig\.old.*|.*\.(?:log|pyc|key|p12|pfx)|(?:device[-_])?nvs\.bin|first-admin\.json)$/i
const sensitiveSetting = /^(CONFIG_[A-Z0-9_]*(?:PASSWORD|PASSWD|SSID|API_KEY|ACCESS_TOKEN|SECRET|PRIVATE_KEY)[A-Z0-9_]*)="[^"\r\n]*"/gm
const textInput = /(?:\/CMakeLists\.txt$|\.(?:c|cc|cpp|h|hpp|txt|csv|lock|yml|cmake)$|(?:^|\/)sdkconfig(?:\..*)?$)/i
const versionPattern = /^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/
const encoder = new TextEncoder()
const byteString = new TextDecoder('latin1')

export async function digest(data) {
  const hash = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}

export function collectProjectFiles(selection) {
  const files = new Map()
  const build = new Map()
  let folder
  for (const file of selection) {
    const [root, ...parts] = (file.webkitRelativePath || '').split('/')
    if (!root || !parts.length || (folder && folder !== root)) throw new Error('请选择一个 ESP-IDF 工程的根文件夹。')
    folder = root
    const path = parts.join('/')
    if (parts[0] === 'build' && (path === 'build/flasher_args.json' || path === 'build/partition_table/partition-table.bin' || /^build\/[\w.-]+\.bin$/.test(path))) {
      build.set(path.slice(6), file)
    }
    if (parts.slice(0, -1).some(part => ignoredDirs.test(part)) || ignoredFiles.test(parts.at(-1))) continue
    if (files.has(path) || parts.some(part => !part || part === '.' || part === '..' || /[<>:"|?*\\\x00-\x1f]/.test(part))) {
      throw new Error('工程包含无效或重复的文件名。')
    }
    files.set(path, file)
  }
  return { folder, files, build }
}

export async function sourceBytes(path, file) {
  if (/^sdkconfig(?:\..*)?$/.test(path)) {
    return encoder.encode((await file.text()).replace(sensitiveSetting, '$1=""'))
  }
  return new Uint8Array(await file.arrayBuffer())
}

// Include build inputs and resources, not the folder name. A renamed project has the
// same identity. A changed source, configuration or additional file requires a new port.
export async function sourceFingerprint(files) {
  const hashes = []
  for (const name of [...files.keys()].sort()) {
    let bytes = await sourceBytes(name, files.get(name))
    if (textInput.test(name) && bytes.includes(13)) {
      // Normalize CRLF without altering binary resources.
      const out = new Uint8Array(bytes.length)
      let used = 0
      for (let i = 0; i < bytes.length; i++) if (bytes[i] !== 13 || bytes[i + 1] !== 10) out[used++] = bytes[i]
      bytes = out.subarray(0, used)
    }
    hashes.push(name + '\0' + await digest(bytes) + '\n')
  }
  return digest(encoder.encode(hashes.join('')))
}

export function firmwareVersion(bytes) {
  if (bytes.length < 1024 || bytes.length > 2 * MiB) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const field = at => byteString.decode(bytes.subarray(at, at + 32)).split('\0')[0]
  const version = field(48)
  return bytes[0] === 0xe9 && bytes[1] >= 1 && bytes[1] <= 16 && view.getUint16(12, true) === 9 &&
    view.getUint32(32, true) === 0xabcd5432 && field(80) === 'vb_native_v1' && versionPattern.test(version) &&
    byteString.decode(bytes).includes('VIBEBOARD-FLEET/1/szpi_esp32s3|') ? version : null
}

async function textFile(files, path, limit = MiB) {
  const file = files.get(path)
  return file && file.size <= limit ? file.text() : ''
}

const simpleSource = /^main\/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,95}\.(?:c|cc|cpp|h|hpp)$/
const stripComments = text => text.replace(/#[^\n]*/g, '').trim()

async function simpleApplication(files, root, component, defaults) {
  // Only port a declarative single-component project. Do not drop custom build
  // steps, component manifests, binary resources or application-specific defaults.
  const cmake = stripComments(root).replace(/cmake_minimum_required\s*\([^()]*\)|include\s*\(\s*"?\$ENV\{IDF_PATH\}\/tools\/cmake\/project\.cmake"?\s*\)|project\s*\(\s*"?[\w.-]+"?\s*\)/gi, '').trim()
  const declared = /^idf_component_register\s*\(\s*SRCS\s+((?:"?[\w.-]+\.(?:c|cc|cpp)"?\s+)+)INCLUDE_DIRS\s+"?\."?\s*\)$/i.exec(stripComments(component))
  if (cmake || !declared || defaults.split(/\r?\n/).some(line => line.startsWith('CONFIG_') &&
      !/^CONFIG_(?:IDF_TARGET|ESPTOOLPY_FLASHSIZE(?:_16MB)?)=/.test(line))) return false
  const names = [...files.keys()]
  if (names.some(name => !simpleSource.test(name) && !/^(?:CMakeLists\.txt|main\/CMakeLists\.txt|sdkconfig(?:\.defaults)?|(?:LICENSE|README)[^/]*)$/i.test(name))) return false
  const units = names.filter(name => /\.(c|cc|cpp)$/.test(name)).sort()
  const requested = declared[1].trim().split(/\s+/).map(name => 'main/' + name.replaceAll('"', '')).sort()
  const inputs = names.filter(name => simpleSource.test(name))
  if (!units.length || units.join('\n') !== requested.join('\n') || inputs.length > 128 ||
      inputs.reduce((n, name) => n + files.get(name).size, 0) > MiB) return false
  const code = (await Promise.all(inputs.map(name => files.get(name).text()))).join('\n')
  return /\bapp_main\s*\(/.test(code) && !/\b(?:esp_wifi_init|esp_netif_init|nvs_flash_erase|esp_event_loop_create_default|esp_ota_begin)\s*\(/.test(code)
}

export async function compilerInputs(files) {
  return Object.fromEntries(await Promise.all([...files].filter(([name]) => simpleSource.test(name))
    .map(async ([path, file]) => [path, await file.text()])))
}

export async function recognizeProject(selection) {
  const { folder, files, build } = collectProjectFiles(selection)
  const [root, component, config, defaults, flashJson] = await Promise.all([
    textFile(files, 'CMakeLists.txt'), textFile(files, 'main/CMakeLists.txt'), textFile(files, 'sdkconfig'),
    textFile(files, 'sdkconfig.defaults'), textFile(build, 'flasher_args.json'),
  ])
  if (!/tools\/cmake\/project\.cmake/i.test(stripComments(root)) || !component ||
      ![...files.keys()].some(path => /^main\/.+\.(?:c|cc|cpp|cxx|s)$/i.test(path))) {
    throw new Error('请选择同时含有根 CMakeLists.txt 和 main/ 应用源码的 ESP-IDF 工程目录。')
  }
  const name = /\bproject\s*\(\s*"?([\w.-]+)/i.exec(stripComments(root))?.[1] || folder
  const pools = Object.entries(recipes).filter(([, recipe]) => recipe.name === name && recipe.counts.includes(files.size))
  const fingerprint = pools.length ? await sourceFingerprint(files) : null
  const recipeId = pools.find(([, recipe]) => recipe.inputs.includes(fingerprint))?.[0]
  const release = recipeId && releases[recipeId]
  let flash = null
  try { flash = JSON.parse(flashJson) } catch { /* Source-only and partial builds are valid imports. */ }
  const chip = text => /^CONFIG_IDF_TARGET="(esp32[a-z0-9]*)"/m.exec(text)?.[1]
  const configuredTarget = chip(config)
  const defaultTarget = chip(defaults)
  const target = release ? 'esp32s3' : configuredTarget || defaultTarget ||
    (/^esp32[a-z0-9]*$/.test(flash?.extra_esptool_args?.chip) ? flash.extra_esptool_args.chip : 'unknown')
  const settings = config || defaults
  const variant = /^CONFIG_BOARD_TYPE_([A-Z0-9_]+)=y$/m.exec(settings)?.[1]
  const boardId = target === 'esp32s3' && (recipeId || variant === 'LICHUANG_DEV' || files.has('main/esp32_s3_szp.h')) ? szpi : null
  const partitionPath = /^CONFIG_PARTITION_TABLE_CUSTOM_FILENAME="([^"]+)"/m.exec(settings)?.[1] || 'partitions.csv'
  const partitions = (await textFile(files, partitionPath)).split(/\r?\n/).map(line => line.split('#')[0].trim())
    .filter(Boolean).map(line => line.split(',').map(field => field.trim()))
  const dataParts = partitions.filter(([label, type, subtype]) => type === 'data' && !['nvs', 'phy', 'ota'].includes(subtype)).map(row => row[0])
  const appFile = build.get(flash?.app?.file)
  const evidence = []
  if (configuredTarget && defaultTarget && configuredTarget !== defaultTarget) {
    evidence.push('当前 sdkconfig 的目标为 ' + configuredTarget + '，工程默认目标为 ' + defaultTarget + '。')
  }
  if (variant) evidence.push('工程选择的板型配置为 ' + variant + '。')
  if (dataParts.length) evidence.push('工程使用数据分区 ' + dataParts.join('、') + '。')
  if (appFile?.size > 2 * MiB) evidence.push('原始应用镜像为 ' + (appFile.size / MiB).toFixed(2) + ' MiB，实战派 OTA 单槽为 2 MiB。')
  if (files.has('components/esp-dl/CMakeLists.txt')) evidence.push(release ? '此移植版已将 ESP-DL 人脸检测库编入 OTA 镜像。'
    : '包含 ESP-DL 预编译库，需要验证 ESP-IDF 版本和链接后镜像大小。')
  let localImage = null
  const table = build.get('partition_table/partition-table.bin')
  const tableEntry = flash?.['partition-table']
  if (!release && appFile && appFile.size <= 2 * MiB && flash?.extra_esptool_args?.chip === 'esp32s3' &&
      target === 'esp32s3' && flash.app.file === 'vb_native_v1.bin' && flash.flash_files?.[flash.app.offset] === flash.app.file &&
      tableEntry?.file === 'partition_table/partition-table.bin' && Number(tableEntry.offset) === 0x8000 &&
      flash.flash_files[tableEntry.offset] === tableEntry.file && String(flash.flash_settings?.flash_size).toUpperCase() === '16MB' &&
      !Object.values(flash).some(entry => String(entry?.encrypted).toLowerCase() === 'true') &&
      !dataParts.some(name => name !== 'storage') && table?.size === 3072 && await matchesEspFleetPartitions(new Uint8Array(await table.arrayBuffer()))) {
    const version = firmwareVersion(new Uint8Array(await appFile.arrayBuffer()))
    if (version) localImage = { file: appFile, version }
  }
  const canBuild = ['esp32s3', 'unknown'].includes(target) &&
    await simpleApplication(files, root, component, defaults)
  if (!release && !localImage && !canBuild && !evidence.length) evidence.push('此工程的组件或构建配置需要移植到实战派 OTA 模板。')
  const bytes = [...files.values()].reduce((total, file) => total + file.size, 0)
  return { folder, name, files, bytes, target, boardId, recipeId, release, evidence, canBuild, localImage }
}
