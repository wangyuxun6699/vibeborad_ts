import { workbenchUrl } from '../utils/workbenchUrl.js'

const sectorSize = 0x1000
const otaDataOffset = 0x610000
const otaSlots = [0x210000, 0x410000]
const ESP = 'szpi_esp32s3'
const PAN = 'sf32lb52-lchspi-ulp'

// Immutable boot segments from the Spark fleet 1.0.0 starter packages.
const espBootLayout = [
  { offset: 0, size: 21088, sha256: '54ae6bf858421bed7a7db2ba2140244b80496e49d9c1ae77d977d3da3614b696' },
  { offset: 0x8000, size: 3072, sha256: 'b6c1419817e1f5ada5b5aea2348ca0f4d1feaba8d5ab3ca79b225cda1ebda576' },
]
const panBootLayout = [
  { name: '引导程序', address: 0x12208000, size: 58704, crc: 0xa0ce320c },
  { name: 'PAN 升级程序', address: 0x12008000, size: 1554860, crc: 0x5aa0fce8 },
  { name: '分区表', address: 0x12000000, size: 11288, crc: 0xecf5f832 },
]
const panConsoleBootLayout = [
  panBootLayout[0],
  { name: 'PAN 升级程序', address: 0x12008000, size: 1563144, crc: 0xd55e262c },
  { name: '分区表', address: 0x12000000, size: 11288, crc: 0x6da237e9 },
]
const panMainDomainBootLayout = [
  panBootLayout[0],
  { name: 'PAN 升级程序', address: 0x12008000, size: 1563000, crc: 0x4623892e },
  { name: '分区表', address: 0x12000000, size: 11288, crc: 0xf55ead71 },
]
export const usbRecoveryHint = '未检测到兼容的 OTA 首刷布局。请在硬件工作台通过 USB 重新添加设备，然后再安装例程。'

async function sha256(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
}

export async function matchesEspFleetPartitions(bytes) {
  const table = espBootLayout.find(segment => segment.offset === 0x8000)
  return bytes.length === table.size && await sha256(bytes) === table.sha256
}

export async function loadUsbOtaImage(release, boardId) {
  const limit = boardId === ESP ? 0x200000 : 0x300000
  if (![ESP, PAN].includes(boardId) || release.boardId !== boardId || release.size < 1024 || release.size > limit ||
      !/^[0-9]+\.[0-9]+\.[0-9]+$/.test(release.version) || !/^[a-z0-9][a-z0-9_-]*\.bin$/.test(release.filename)) {
    throw new Error('例程镜像与当前开发板不匹配。')
  }
  const url = workbenchUrl(`/firmware/store/${boardId}/${release.version}/${release.filename}?sha256=${release.sha256}`)
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) })
  if (!response.ok) throw new Error('无法从 Spark 下载 OTA 兼容固件。')
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.length !== release.size || await sha256(bytes) !== release.sha256) throw new Error('OTA 兼容固件校验失败。')
  return bytes
}

// ESP-IDF's select entry uses the CRC of the first four bytes with initial 0xffffffff.
function selectCrc(bytes) {
  let crc = 0
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}

export function selectEspUsbSlot(otaData) {
  if (otaData.length !== 2 * sectorSize) throw new Error(usbRecoveryHint)
  const entries = [0, 1].map(sector => {
    const bytes = otaData.subarray(sector * sectorSize, sector * sectorSize + 32)
    const entry = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const sequence = entry.getUint32(0, true)
    const state = entry.getUint32(24, true)
    if (sequence === 0xffffffff || state === 3 || state === 4 || entry.getUint32(28, true) !== selectCrc(bytes.subarray(0, 4))) return null
    if (!sequence || ![0, 1, 2, 0xffffffff].includes(state)) throw new Error(usbRecoveryHint)
    return { sector, sequence, state }
  }).filter(Boolean).sort((a, b) => b.sequence - a.sequence)
  const active = entries[0]
  if (active && (active.state < 2 || active.sequence >= 0xfffffffe)) {
    throw new Error('当前 OTA 启动状态尚未稳定。请重启开发板，确认上线后再安装。')
  }
  const sequence = active ? active.sequence + 1 : 1
  const selector = new Uint8Array(sectorSize).fill(0xff)
  const view = new DataView(selector.buffer)
  view.setUint32(0, sequence, true)
  // USB already verified the written bytes. Existing receivers require a persisted
  // OTA receipt for trial boot, so this selection uses the confirmed boot state.
  view.setUint32(24, 2, true)
  view.setUint32(28, selectCrc(selector.subarray(0, 4)), true)
  return { slot: otaSlots[(sequence - 1) % otaSlots.length],
    selectorOffset: otaDataOffset + (active ? 1 - active.sector : 0) * sectorSize, selector }
}

export async function writeEspUsbOta(loader, bytes, md5, onLog, onProgress) {
  if (!/^[a-f0-9]{32}$/.test(md5 || '')) throw new Error('此例程缺少 USB 写入校验信息。')
  onLog('正在确认 OTA 引导和分区布局…')
  for (const segment of espBootLayout) {
    if (await sha256(await loader.readFlash(segment.offset, segment.size)) !== segment.sha256) throw new Error(usbRecoveryHint)
  }
  const { slot, selectorOffset, selector } = selectEspUsbSlot(await loader.readFlash(otaDataOffset, 2 * sectorSize))
  const write = (address, data, reportProgress) => loader.writeFlash({
    fileArray: [{ address, data }], flashMode: 'keep', flashFreq: 'keep', flashSize: 'keep',
    eraseAll: false, compress: true, reportProgress,
  })
  onLog('正在写入备用应用分区，保留 Wi-Fi 和设备配对…')
  await write(slot, bytes, (_, written, total) => { if (total) onProgress?.(Math.round(90 * written / total)) })
  if (await loader.flashMd5sum(slot, bytes.length) !== md5) throw new Error('备用应用分区写入校验失败。')
  onLog('应用写入校验通过，正在切换启动分区…')
  await write(selectorOffset, selector)
  const writtenSelector = await loader.readFlash(selectorOffset, 32)
  if (writtenSelector.length !== 32 || !writtenSelector.every((byte, index) => byte === selector[index])) {
    throw new Error('启动分区记录校验失败。')
  }
  onProgress?.(100)
}

export function panUsbOtaPlan(filename, data) {
  return {
    images: [{ address: 0x12218000, name: filename, data }],
    otaLayouts: [panMainDomainBootLayout, panConsoleBootLayout, panBootLayout],
  }
}
