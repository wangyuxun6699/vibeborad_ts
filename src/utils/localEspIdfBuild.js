const FLASH_VALUES = {
  flash_mode: ['keep', 'qio', 'qout', 'dio', 'dout'],
  flash_freq: ['keep', '20m', '26m', '40m', '80m'],
  flash_size: ['keep', '1MB', '2MB', '4MB', '8MB', '16MB', '32MB', '64MB', '128MB'],
}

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

export function getEspIdfFlashCapacity(flashSettings) {
  const { flashMode, flashFreq, flashSize } = flashSettings
  if (!FLASH_VALUES.flash_mode.includes(flashMode) || !FLASH_VALUES.flash_freq.includes(flashFreq) || !FLASH_VALUES.flash_size.includes(flashSize)) {
    throw new Error('浏览器烧录不支持此清单的 Flash 模式、频率或容量。')
  }
  return flashSize === 'keep' ? Infinity : parseInt(flashSize, 10) * 1024 ** 2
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

  const settings = manifest.flash_settings || {}
  const flashSettings = {
    flashMode: settings.flash_mode,
    flashFreq: settings.flash_freq,
    flashSize: settings.flash_size,
  }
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
