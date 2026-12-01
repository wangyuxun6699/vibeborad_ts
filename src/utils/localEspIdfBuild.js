const flashModes = new Set(['keep', 'qio', 'qout', 'dio', 'dout', 'opi'])
const flashFrequencies = new Set(['keep', '15m', '16m', '20m', '24m', '26m', '30m', '40m', '48m', '60m', '80m', '120m'])
const normalized = value => String(value ?? '').trim().toLowerCase()

export async function readBundledEspIdfBuild(directory = 'szpi-serial-demo') {
  const base = `${import.meta.env.BASE_URL}firmware/esp-idf/${directory}/`
  const response = await fetch(`${base}integrity.json`)
  if (!response.ok) throw new Error('无法读取内置 ESP-IDF 例程，请刷新页面后重试。')
  const manifest = await response.json()
  if (manifest.boardId !== 'szpi_esp32s3' || !Array.isArray(manifest.files)) throw new Error('内置 ESP-IDF 固件板型不符。')
  const files = await Promise.all(manifest.files.map(async ({ name, size, sha256 }) => {
    if (!/^(?:[\w.-]+\/)*[\w.-]+\.(?:bin|json)$/i.test(name) || name.split('/').includes('..')) throw new Error('内置例程包含无效的固件路径。')
    const file = await fetch(`${base}${name}`)
    if (!file.ok) throw new Error(`缺少内置例程固件 ${name}。`)
    const bytes = await file.arrayBuffer()
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    if (bytes.byteLength !== size || Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('') !== sha256) {
      throw new Error(`内置例程固件 ${name} 校验失败。`)
    }
    return Object.assign(new Blob([bytes]), { webkitRelativePath: `${directory}/${name}` })
  }))
  return readLocalEspIdfBuild(files)
}

export function normalizeEspFlashSettings(settings) {
  const flashMode = normalized(settings.flashMode)
  const flashFreq = normalized(settings.flashFreq).replace(/\s*mhz$/, 'm')
  const size = normalized(settings.flashSize).replace(/\s+/g, '').replace(/ib$/, 'b')
  const flashSize = ['keep', 'detect'].includes(size) ? 'keep' : size.toUpperCase()
  if (!flashModes.has(flashMode)) throw new Error(`Flash 模式无效：${settings.flashMode ?? '清单未填写'}。`)
  if (!flashFrequencies.has(flashFreq)) throw new Error(`Flash 频率无效：${settings.flashFreq ?? '清单未填写'}。`)
  if (flashSize !== 'keep' && !/^(?:256KB|512KB|(?:1|2|4|8|16|32|64|128|256)MB)$/.test(flashSize)) {
    throw new Error(`Flash 容量无效：${settings.flashSize ?? '清单未填写'}。`)
  }
  return { flashMode, flashFreq, flashSize }
}

export function getEspIdfFlashCapacity(flashSettings) {
  const { flashSize } = normalizeEspFlashSettings(flashSettings)
  return flashSize === 'keep' ? Infinity : parseInt(flashSize, 10) * (flashSize.endsWith('KB') ? 1024 : 1024 ** 2)
}

export function getPhysicalEspFlashCapacity(flashId) {
  if (!Number.isInteger(flashId) || (flashId & 0xff) === 0 || (flashId & 0xff) === 0xff) return null
  const code = (flashId >>> 16) & 0xff
  if (code >= 0x12 && code <= 0x1c) return 2 ** code
  if (code >= 0x20 && code <= 0x22) return 2 ** (code - 6)
  if (code >= 0x32 && code <= 0x3a) return 2 ** (code - 0x20)
  return null
}

function manifestFlashSettings(manifest) {
  const value = key => {
    const direct = manifest.flash_settings?.[key]
    if (direct !== undefined) return direct
    const args = Array.isArray(manifest.write_flash_args) ? manifest.write_flash_args : []
    const aliases = ['--' + key, '--' + key.replace('_', '-')]
    for (const [index, arg] of args.entries()) {
      if (typeof arg !== 'string') continue
      if (aliases.includes(arg)) return args[index + 1]
      const option = aliases.find(alias => arg.startsWith(alias + '='))
      if (option) return arg.slice(option.length + 1)
    }
  }
  return normalizeEspFlashSettings({
    flashMode: value('flash_mode'), flashFreq: value('flash_freq'), flashSize: value('flash_size'),
  })
}

export async function readLocalEspIdfBuild(files) {
  const selected = Array.from(files)
  const manifestFile = selected.find(file => /^[^/]+\/flasher_args\.json$/.test(file.webkitRelativePath))
  if (!manifestFile) throw new Error('请选择直接包含 flasher_args.json 的 ESP-IDF build 文件夹。')

  let manifest
  try {
    manifest = JSON.parse(await manifestFile.text())
  } catch {
    throw new Error('flasher_args.json 无法读取或格式无效。')
  }

  if (manifest?.extra_esptool_args?.chip !== 'esp32s3') {
    throw new Error('请导入使用 esp32s3 作为编译目标的固件。')
  }
  if (manifest.extra_esptool_args.stub === false ||
      manifest.write_flash_args?.some?.(arg => /^--encrypt/.test(arg)) ||
      Object.values(manifest).some(entry => entry?.encrypted === true || entry?.encrypted === 'true')) {
    throw new Error('此产物需要专用烧录参数，请使用 ESP-IDF 的 idf.py flash。')
  }

  const flashEntries = Object.entries(manifest.flash_files || {})
  if (!['bootloader', 'partition-table', 'app'].every(key =>
    flashEntries.some(([offset, path]) => manifest[key]?.file === path && Number(manifest[key]?.offset) === Number(offset)))) {
    throw new Error('烧录清单必须包含 bootloader、分区表和应用固件。')
  }

  const folder = manifestFile.webkitRelativePath.split('/')[0]
  const filesByPath = new Map(selected.map(file => [file.webkitRelativePath, file]))
  const flashFiles = flashEntries.map(([offset, path]) => {
    const address = Number(offset)
    if (!/^0x[0-9a-f]+$/i.test(offset) || !Number.isSafeInteger(address) || address % 4096 !== 0 ||
        typeof path !== 'string' || !/^[^/\\]+(?:\/[^/\\]+)*\.bin$/i.test(path) ||
        path.split('/').some(part => part === '..' || part === '.')) {
      throw new Error('烧录清单包含无效的镜像路径或 Flash 地址。')
    }
    const blob = filesByPath.get(`${folder}/${path}`)
    if (!blob?.size) throw new Error(`build 文件夹缺少有效镜像 ${path}。`)
    return { path, offset: address, blob }
  }).sort((a, b) => a.offset - b.offset)

  const flashSettings = manifestFlashSettings(manifest)
  const capacity = getEspIdfFlashCapacity(flashSettings)
  for (const [index, file] of flashFiles.entries()) {
    const end = file.offset + file.blob.size
    if (end > capacity || end > (flashFiles[index + 1]?.offset ?? Infinity)) {
      throw new Error(`镜像 ${file.path} 超出 Flash 容量或与其他镜像重叠。`)
    }
  }

  return {
    folder,
    firmwareFilename: manifest.app.file,
    size: flashFiles.reduce((total, file) => total + file.blob.size, 0),
    flashFiles,
    flashSettings,
  }
}

export async function readEspOtaApplication(file) {
  if (file.size < 288 || file.size > 2 * 1024 * 1024) throw new Error('请选择 2 MiB 以内的 ESP32-S3 应用 BIN。')
  const bytes = await file.arrayBuffer()
  const image = new DataView(bytes)
  // esp_image_header_t.chip_id and esp_app_desc_t.magic_word in the first segment.
  if (image.getUint8(0) !== 0xe9 || image.getUint16(12, true) !== 9 || image.getUint32(32, true) !== 0xabcd5432) {
    throw new Error('文件与 ESP32-S3 应用镜像格式不符，请选择应用 BIN。')
  }
  return bytes
}
