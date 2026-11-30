import { crc16Itu } from './nordicDfuProtocol.js'

const BOOTLOADER_VID = 0x2886
const XIAO_BOOTLOADER_PIDS = { xiao_ble: 0x0044, 'xiao_ble/nrf52840/sense': 0x0045 }
const APP_START = 0x27000
const APP_END = 0xec000
const BLOCK_SIZE = 512
const FAMILY_NRF52840 = 0xada52840
let activeFlash = false

export function isXiaoBootloaderPort(port, boardTarget) {
  const info = port?.getInfo()
  return info?.usbVendorId === BOOTLOADER_VID && info.usbProductId === XIAO_BOOTLOADER_PIDS[boardTarget]
}

export function requestXiaoBootloaderPort(boardTarget) {
  const usbProductId = XIAO_BOOTLOADER_PIDS[boardTarget]
  if (!usbProductId) throw new Error('请先选择 XIAO 板型。')
  return navigator.serial.requestPort({ filters: [{ usbVendorId: BOOTLOADER_VID, usbProductId }] })
}

export function decodeXiaoApplicationUf2(bytes) {
  if (!bytes.length || bytes.length % BLOCK_SIZE || bytes.length > 2 * (APP_END - APP_START) + BLOCK_SIZE) {
    throw new Error('UF2 固件大小不合法。')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const word = offset => view.getUint32(offset, true)
  const count = bytes.length / BLOCK_SIZE
  const blocks = Array(count)
  for (let offset = 0; offset < bytes.length; offset += BLOCK_SIZE) {
    const flags = word(offset + 8)
    const address = word(offset + 12)
    const length = word(offset + 16)
    const index = word(offset + 20)
    if (word(offset) !== 0x0a324655 || word(offset + 4) !== 0x9e5d5157 || word(offset + 508) !== 0x0ab16f30 ||
        flags !== 0x2000 || word(offset + 28) !== FAMILY_NRF52840 || length !== 256 ||
        word(offset + 24) !== count || index >= count || blocks[index] ||
        address !== APP_START + index * length || address + length > APP_END) {
      throw new Error('请选择适配 XIAO 原厂引导程序的 nRF52840 应用 UF2。')
    }
    blocks[index] = bytes.subarray(offset + 32, offset + 32 + length)
  }
  const image = new Uint8Array(count * 256)
  blocks.forEach((data, index) => image.set(data, index * 256))
  const vector = new DataView(image.buffer)
  const stack = vector.getUint32(0, true)
  const reset = vector.getUint32(4, true)
  if (stack < 0x20000000 || stack > 0x20040000 || !(reset & 1) || reset < APP_START || reset >= APP_START + image.length) {
    throw new Error('UF2 应用的启动地址无效。')
  }
  return image
}

function words(...values) {
  const bytes = new Uint8Array(values.length * 4)
  const view = new DataView(bytes.buffer)
  values.forEach((value, index) => view.setUint32(index * 4, value, true))
  return bytes
}

// Application-only HCI/SLIP transport for Seeed's Adafruit-derived USB bootloader.
// Framing and opcode order follow Adafruit_nRF52_nrfutil, licensed under BSD-3-Clause.
function slipPacket(sequence, payload) {
  const frame = new Uint8Array(payload.length + 6)
  frame[0] = 0xc0 | sequence | (((sequence + 1) & 7) << 3)
  frame[1] = 0x0e | ((payload.length & 15) << 4)
  frame[2] = payload.length >> 4
  frame[3] = -(frame[0] + frame[1] + frame[2])
  frame.set(payload, 4)
  const crc = crc16Itu(frame.subarray(0, -2), 0xffff)
  new DataView(frame.buffer).setUint16(frame.length - 2, crc, true)
  const encoded = [0xc0]
  for (const byte of frame) {
    if (byte === 0xc0 || byte === 0xdb) encoded.push(0xdb, byte === 0xc0 ? 0xdc : 0xdd)
    else encoded.push(byte)
  }
  return Uint8Array.from([...encoded, 0xc0])
}

function initPacket(image) {
  const packet = new Uint8Array(22)
  const view = new DataView(packet.buffer)
  packet.set(words(1, 0xffffffff, 0xffffffff))
  view.setUint16(4, 0x0052, true)
  view.setUint16(12, 2, true)
  // S140 7.2.0 and 7.3.0 both place the application at 0x27000.
  view.setUint16(14, 0x0100, true)
  view.setUint16(16, 0x0123, true)
  view.setUint16(18, crc16Itu(image, 0xffff), true)
  return packet
}

function ackReader(reader) {
  let frame = []
  let escaping = false
  return async function readAck(expected, timeout) {
    let timer
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('等不到 XIAO 引导程序响应。请双击 RESET 后重试。')), timeout)
    })
    try {
      while (true) {
        const { value, done } = await Promise.race([reader.read(), deadline])
        if (done) throw new Error('XIAO 串口断开，未收到本次写入确认。')
        for (const byte of value) {
          if (byte === 0xc0) {
            const valid = frame.length === 4 && !escaping && (frame[0] & 0xc0) === 0 &&
              frame[1] === 0 && frame[2] === 0 && (frame.reduce((sum, item) => sum + item, 0) & 255) === 0
            const ack = valid ? (frame[0] >> 3) & 7 : -1
            frame = []
            escaping = false
            if (ack === expected) return
          } else if (escaping) {
            if (byte === 0xdc || byte === 0xdd) frame.push(byte === 0xdc ? 0xc0 : 0xdb)
            else frame = []
            escaping = false
          } else if (byte === 0xdb) escaping = true
          else if (frame.length < 5) frame.push(byte)
        }
      }
    } finally {
      clearTimeout(timer)
    }
  }
}

export async function flashXiaoApplication({ port, boardTarget, uf2, onProgress, onLog }) {
  if (!isXiaoBootloaderPort(port, boardTarget)) throw new Error('所选串口与当前 XIAO 板型不匹配。')
  const image = decodeXiaoApplicationUf2(uf2)
  if (activeFlash) throw new Error('已有 XIAO 烧录任务，请稍候。')
  activeFlash = true
  let reader
  let writer
  let opened = false
  try {
    await port.open({ baudRate: 115200 })
    opened = true
    await port.setSignals({ dataTerminalReady: true })
    reader = port.readable.getReader()
    writer = port.writable.getWriter()
    const readAck = ackReader(reader)
    let sequence = 0
    async function send(payload, timeout = 5000) {
      sequence = (sequence + 1) & 7
      await writer.write(slipPacket(sequence, payload))
      await readAck((sequence + 1) & 7, timeout)
    }

    onLog?.('已打开 XIAO 引导串口，开始写入应用分区。')
    await send(words(3, 4, 0, 0, image.length), 20000)
    // The bootloader can acknowledge START before flash erasure has finished.
    await new Promise(resolve => setTimeout(resolve, Math.max(500, Math.ceil(image.length / 4096) * 90)))
    await send(initPacket(image))
    for (let offset = 0; offset < image.length; offset += 512) {
      const chunk = image.subarray(offset, offset + 512)
      const packet = new Uint8Array(chunk.length + 4)
      packet.set(words(4))
      packet.set(chunk, 4)
      await send(packet)
      if ((offset + 512) % 4096 === 0) await new Promise(resolve => setTimeout(resolve, 100))
      onProgress?.(Math.floor((offset + chunk.length) / image.length * 95))
    }
    await new Promise(resolve => setTimeout(resolve, 100))
    await send(words(5), 25000)
    onProgress?.(100)
    onLog?.('引导程序已确认传输结束，等待开发板重启。')
  } finally {
    try {
      if (reader) {
        await reader.cancel().catch(() => {})
        reader.releaseLock()
      }
      writer?.releaseLock()
      if (opened) await port.close().catch(() => {})
    } finally {
      activeFlash = false
    }
  }
}
