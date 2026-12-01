import { ESPLoader, Transport } from 'esptool-js'
import { getEspIdfFlashCapacity } from './localEspIdfBuild'
import { DEFAULT_SERIAL_BAUD_RATE } from './logStream'

export const USB_FLASH_APP_OFFSET = 0x10000
export const USB_LOG_RELEASE_REQUEST_EVENT = 'vibeboard:usb-log-release-request'
export const USB_LOG_RELEASED_EVENT = 'vibeboard:usb-log-released'
export const USB_FLASH_FINISHED_EVENT = 'vibeboard:usb-flash-finished'

let monitoredUsbPort = null
let usbFlashActive = false

export function setMonitoredUsbPort(port) {
  monitoredUsbPort = port
}

export function isWebSerialSupported() {
  return typeof navigator !== 'undefined' && !!navigator.serial && window.isSecureContext
}

export function webSerialUnavailableReason() {
  if (typeof window !== 'undefined' && !window.isSecureContext) {
    return 'USB 连接需要 HTTPS 或 localhost。'
  }
  if (typeof navigator === 'undefined' || !navigator.serial) {
    return '当前浏览器不支持 Web Serial，请使用 Chrome 或 Edge 桌面版。'
  }
  return ''
}

async function requestUsbFlashPort() {
  if (!isWebSerialSupported()) throw new Error(webSerialUnavailableReason())
  return monitoredUsbPort || navigator.serial.requestPort()
}

function releaseUsbLogPortForFlash(onLog) {
  const requestId = crypto.randomUUID()
  const controller = new AbortController()

  return new Promise((resolve, reject) => {
    const handleReleased = event => {
      if (event.detail?.requestId !== requestId) return
      window.clearTimeout(timer)
      window.removeEventListener(USB_LOG_RELEASED_EVENT, handleReleased)
      if (event.detail.error) {
        reject(new Error(event.detail.error))
        return
      }
      if (event.detail.released) onLog?.('已暂停串口监视，开始 USB 烧录。')
      resolve()
    }
    const timer = window.setTimeout(() => {
      window.removeEventListener(USB_LOG_RELEASED_EVENT, handleReleased)
      controller.abort()
      reject(new Error('等待串口释放超时，请关闭串口选择窗口后重试。'))
    }, 3000)

    window.addEventListener(USB_LOG_RELEASED_EVENT, handleReleased)
    window.dispatchEvent(new CustomEvent(USB_LOG_RELEASE_REQUEST_EVENT, {
      detail: { requestId, signal: controller.signal },
    }))
  })
}

export async function flashEsp32OverUsb({ firmware, loadFirmware, port, onPortSelected, onLog, onProgress }) {
  if (usbFlashActive) throw new Error('已有 USB 烧录任务，请等待当前任务结束。')
  if (!firmware && !loadFirmware) throw new Error('请先选择或编译固件。')
  if (firmware?.flashError) throw new Error(firmware.flashError)
  usbFlashActive = true
  let selectedPort
  try {
    selectedPort = port || await requestUsbFlashPort()
    onPortSelected?.()
    const image = firmware || await loadFirmware()
    if (image.flashError) throw new Error(image.flashError)
    await releaseUsbLogPortForFlash(onLog)
    await new Promise(resolve => setTimeout(resolve, 250))
    await writeEsp32Flash({ firmware: image, port: selectedPort, onLog, onProgress })
  } finally {
    usbFlashActive = false
    if (selectedPort) {
      window.dispatchEvent(new CustomEvent(USB_FLASH_FINISHED_EVENT, { detail: { port: selectedPort } }))
    }
  }
}

async function writeEsp32Flash({ firmware, port, onLog, onProgress }) {
  const flashFiles = await resolveFlashFiles(firmware)
  const flashSettings = firmware.flashSettings || { flashMode: 'dio', flashFreq: '80m', flashSize: '16MB' }
  const capacity = getEspIdfFlashCapacity(flashSettings)
  for (const [index, file] of flashFiles.entries()) {
    const end = file.address + file.data.byteLength
    if (!file.data.byteLength || !Number.isSafeInteger(file.address) || file.address < 0 || file.address % 4096 ||
        end > capacity || end > (flashFiles[index + 1]?.address ?? Infinity)) {
      throw new Error('烧录分段无效或与其他分段重叠：' + file.name)
    }
  }

  const terminal = {
    clean() {},
    writeLine(data) { if (data) onLog?.(String(data)) },
    write(data) { if (data) onLog?.(String(data)) },
  }

  const transport = new Transport(port, false)
  const loader = new ESPLoader({
    transport,
    baudrate: 460800,
    terminal,
    debugLogging: false,
  })

  try {
    onLog?.('连接 ESP32 ROM bootloader...')
    const chipName = await loader.main('default_reset')
    onLog?.(`已连接：${chipName}`)
    if (loader.chip.CHIP_NAME !== 'ESP32-S3') {
      throw new Error(`检测到 ${chipName}，当前工作台仅烧录 ESP32-S3。`)
    }

    const totalBytes = flashFiles.reduce((sum, file) => sum + file.data.byteLength, 0)
    let completedBytes = 0

    onLog?.(`准备烧录 ${flashFiles.length} 个镜像，总大小 ${totalBytes} bytes`)
    flashFiles.forEach(file => {
      onLog?.(`- ${file.name} -> 0x${file.address.toString(16)} (${file.data.byteLength} bytes)`)
    })

    await loader.writeFlash({
      fileArray: flashFiles.map(file => ({ data: file.data, address: file.address })),
      ...flashSettings,
      eraseAll: false,
      compress: true,
      reportProgress: (fileIndex, written, total) => {
        const previousBytes = flashFiles
          .slice(0, fileIndex)
          .reduce((sum, file) => sum + file.data.byteLength, 0)
        completedBytes = Math.max(completedBytes, previousBytes + written)
        const percent = totalBytes ? Math.round((completedBytes / totalBytes) * 100) : Math.round((written / total) * 100)
        onProgress?.(Math.min(100, percent))
      },
    })

    // The ROM and default app console start at 115200 as soon as RTS releases reset.
    onLog?.('固件已写入，正在恢复串口波特率并复位设备...')
    try {
      await transport.disconnect()
      await transport.connect(DEFAULT_SERIAL_BAUD_RATE)
      await transport.setDTR(false)
      await loader.after('hard_reset')
    } catch (error) {
      throw new Error(`固件已写入，复位失败：${error.message}`, { cause: error })
    }
  } finally {
    try { await transport.disconnect() } catch {}
  }
  onLog?.('已发送 RTS 复位，USB 烧录结束。')
}

async function resolveFlashFiles(firmware) {
  if (Array.isArray(firmware.flashFiles) && firmware.flashFiles.length > 0) {
    const files = []
    for (const file of firmware.flashFiles) {
      files.push({
        name: file.name || file.path || `0x${Number(file.offset).toString(16)}`,
        address: Number(file.offset),
        data: new Uint8Array(await file.blob.arrayBuffer()),
      })
    }
    return files.sort((a, b) => a.address - b.address)
  }

  const data = new Uint8Array(await firmware.arrayBuffer())
  return [{
    name: 'app',
    address: USB_FLASH_APP_OFFSET,
    data,
  }]
}
