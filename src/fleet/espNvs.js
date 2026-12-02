// ESP-IDF NVS format v2 with one populated page and five erased pages.
export const NVS_OFFSET = 0x9000
const byteEncoder = new TextEncoder()
const lowerHex = /^[a-f0-9]{64}$/

function nvsCrc(...parts) {
  let crc = 0
  for (const part of parts) {
    for (const byte of part) {
      crc ^= byte
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

export function validateEspWifi(ssid, password) {
  if (typeof ssid !== 'string' || typeof password !== 'string') throw new Error('请选择 Wi-Fi 并填写密码。')
  const ssidBytes = byteEncoder.encode(ssid)
  const passBytes = byteEncoder.encode(password)
  if (!ssidBytes.length || ssidBytes.length > 32 || passBytes.length < 8 ||
      (passBytes.length > 63 && !/^[a-f0-9]{64}$/i.test(password)) ||
      /[\0\r\n]/.test(ssid + password)) {
    throw new Error('请核对 2.4 GHz Wi-Fi 名称和密码。')
  }
}

export function createEspNvs({ origin, ssid, password, token, setupPassword }) {
  if (setupPassword === undefined) validateEspWifi(ssid, password)
  else if (typeof setupPassword !== 'string' || !/^(?:[0-9]{8}|[0-9a-f]{16})$/.test(setupPassword) || ssid || password) {
    throw new Error('配网热点参数无效。')
  }
  const address = new URL(origin)
  if (address.protocol !== 'https:' || address.origin !== origin || byteEncoder.encode(origin).length > 255) {
    throw new Error('平台地址无效。')
  }
  if (!token.startsWith('vbd_') || !lowerHex.test(token.slice(4))) throw new Error('设备配对凭据无效。')

  const partition = new Uint8Array(0x6000).fill(0xff)
  const page = new DataView(partition.buffer)
  page.setUint32(0, 0xfffffffe, true)
  page.setUint32(4, 0, true)
  partition[8] = 0xfe
  page.setUint32(28, nvsCrc(partition.subarray(4, 28)), true)
  let entry = 0

  function append(key, text) {
    const data = text === undefined ? undefined : byteEncoder.encode(text + '\0')
    const span = 1 + (data ? Math.ceil(data.length / 32) : 0)
    const start = 64 + entry * 32
    partition.set([data ? 1 : 0, data ? 0x21 : 0x01, span, 0xff], start)
    partition.fill(0, start + 8, start + 24)
    partition.set(byteEncoder.encode(key), start + 8)
    if (data) {
      page.setUint16(start + 24, data.length, true)
      page.setUint32(start + 28, nvsCrc(data), true)
      partition.set(data, start + 32)
    } else partition[start + 24] = 1
    page.setUint32(start + 4, nvsCrc(partition.subarray(start, start + 4), partition.subarray(start + 8, start + 32)), true)
    for (let i = 0; i < span; i++, entry++) partition[32 + Math.floor(entry / 4)] &= ~(1 << (entry % 4 * 2))
  }

  append('vb_device')
  append('origin', origin)
  if (setupPassword === undefined) {
    append('ssid', ssid)
    append('wifi_pass', password)
  } else append('setup_psk', setupPassword)
  append('bearer', token)
  return partition
}
