import { loadBundle } from './client.js'
import { createEspNvs, NVS_OFFSET } from './espNvs.js'

const espChips = {
  esp32: 'ESP32', esp32s2: 'ESP32-S2', esp32s3: 'ESP32-S3',
  esp32c2: 'ESP32-C2', esp32c3: 'ESP32-C3', esp32c6: 'ESP32-C6',
}

export function usbUnavailable() {
  return !globalThis.isSecureContext || !navigator.serial ? '请用桌面版 Chrome 或 Edge 打开 HTTPS 工作台。' : ''
}

export function requestPort(board) {
  return navigator.serial.requestPort(board.transport === 'pan' && board.browserFlash
    ? { filters: [{ usbVendorId: 0x1a86, usbProductId: 0x7523 }] } : undefined)
}

export async function flashStarter({ board, port, pairing, ssid, password, setupPassword, onProgress, onHardware, onIdentity }) {
  const { manifest, files } = await loadBundle(board)
  if (board.transport === 'wifi') {
    const { flashEsp32OverUsb } = await import('../utils/usbFlash.js')
    const origin = import.meta.env?.VITE_FLEET_DEVICE_ORIGIN || window.location.origin
    if (setupPassword && (board.id !== 'szpi_esp32s3' || manifest.wifiSetup !== 'factory-softap-v1' ||
        !files.some(file => file.offset === 0x10000 && file.size <= 0x200000))) {
      throw new Error('这个首刷包缺少实战派热点配网固件。请刷新工作台后重试。')
    }
    const nvs = createEspNvs({ origin, ssid, password, token: pairing.token, setupPassword })
    const expectedChip = espChips[manifest.target]
    if (!expectedChip || files.some(file => file.offset < NVS_OFFSET + nvs.length && file.offset + file.size > NVS_OFFSET)) {
      throw new Error('首刷包缺少正确的芯片或私有配置分区。')
    }
    const flashFiles = files.map(file => ({ name: file.name, offset: file.offset, blob: new Blob([file.data]) }))
    flashFiles.push({ name: 'device-nvs', offset: NVS_OFFSET, blob: new Blob([nvs]) })
    const flashSettings = manifest.flashSettings
    return flashEsp32OverUsb({ port, firmware: {
      expectedChip, flashSettings, flashFiles, allowManualReset: true,
    }, onProgress, onHardware, onIdentity })
  }
  const { flashHuangshanOverUsb } = await import('../utils/huangshanUsbFlash.js')
  return flashHuangshanOverUsb({ port, images: files, onProgress })
}

export async function provisionPan(port, token, baudRate) {
  await port.open({ baudRate, bufferSize: 4096 })
  const reader = port.readable.getReader()
  const writer = port.writable.getWriter()
  const decoder = new TextDecoder()
  const timer = setTimeout(() => reader.cancel().catch(() => {}), 7500)
  try {
    await writer.write(new TextEncoder().encode('\rvb_pair ' + token + '\r'))
    let buffer = ''
    for (;;) {
      const { value, done } = await reader.read()
      if (done) throw new Error('板子未响应，请确认已刷入首刷固件并选中正确串口。')
      buffer = (buffer + decoder.decode(value, { stream: true })).slice(-2048)
      if (buffer.includes('VIBEBOARD_PAIR_SAVED')) return
      if (buffer.includes('VIBEBOARD_PAIR_WAIT_PAN')) throw new Error('等手机连接 sifli_pan 并开启蓝牙网络共享后重试。')
      if (/VIBEBOARD_PAIR_(INVALID|STORAGE_ERROR)/.test(buffer)) throw new Error('设备未能保存配对信息，请重启板子后重试。')
    }
  } finally {
    clearTimeout(timer)
    writer.releaseLock()
    await reader.cancel().catch(() => {})
    reader.releaseLock()
    await port.close().catch(() => {})
  }
}
