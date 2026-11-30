const FLASH_VALUES = {
  flash_mode: ['keep', 'qio', 'qout', 'dio', 'dout'],
  flash_freq: ['keep', '20m', '26m', '40m', '80m'],
  flash_size: ['keep', '1MB', '2MB', '4MB', '8MB', '16MB', '32MB', '64MB', '128MB'],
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
