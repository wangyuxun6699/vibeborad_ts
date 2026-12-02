const prefix = 'VIBEBOARD_WIFI1 '
const ssidDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export function createWifiScanParser(boardId) {
  let pending = ''
  let hardwareId
  let networks = new Map()

  return chunk => {
    const lines = (pending + chunk).split('\n')
    pending = lines.pop()
    if (pending.length > 512) pending = ''
    for (const raw of lines) {
      const line = raw.replace(/\r$/, '')
      if (!line.startsWith(prefix)) continue
      const payload = line.slice(prefix.length)
      const begin = /^BEGIN ([a-z0-9_-]+) ([a-f0-9]{12})$/.exec(payload)
      if (begin) {
        if (begin[1] !== boardId) throw new Error('串口上的开发板型号与所选型号不同，请核对后重试。')
        hardwareId = begin[2]
        networks = new Map()
      } else if (hardwareId && payload === 'END') {
        return { hardwareId, networks: [...networks.values()].sort((a, b) => b.rssi - a.rssi) }
      } else if (hardwareId) {
        const ap = /^AP ((?:[a-f0-9]{2}){1,32}) (-?\d{1,3})$/.exec(payload)
        if (!ap) continue
        const rssi = Number(ap[2])
        if (rssi < -127 || rssi > 0) continue
        let ssid
        try {
          ssid = ssidDecoder.decode(Uint8Array.from(ap[1].match(/../g), byte => parseInt(byte, 16)))
        } catch {
          continue
        }
        if (!ssid.trim() || /[\x00-\x1f\x7f]/.test(ssid)) continue
        const existing = networks.get(ssid)
        if ((existing && rssi > existing.rssi) || (!existing && networks.size < 32)) {
          networks.set(ssid, { ssid, rssi })
        }
      }
    }
  }
}

async function withWifiPort(port, signal, operation) {
  signal.throwIfAborted()
  await port.open({ baudRate: 115200, bufferSize: 4096 })
  let reader
  const cancel = () => { void reader?.cancel().catch(() => {}) }
  try {
    signal.throwIfAborted()
    reader = port.readable.getReader()
    signal.addEventListener('abort', cancel, { once: true })
    const decode = new TextDecoder()
    async function readUntil(parse, timeout, message) {
      const timer = setTimeout(cancel, timeout)
      try {
        for (;;) {
          const { value, done } = await reader.read()
          signal.throwIfAborted()
          if (done) throw new Error(message)
          const result = parse(decode.decode(value, { stream: true }))
          if (result) return result
        }
      } finally {
        clearTimeout(timer)
      }
    }
    async function send(command) {
      signal.throwIfAborted()
      const writer = port.writable.getWriter()
      try {
        await writer.write(new TextEncoder().encode(`\n${command}\n`))
      } finally {
        writer.releaseLock()
      }
    }
    return await operation(readUntil, send)
  } finally {
    signal.removeEventListener('abort', cancel)
    if (reader) {
      await reader.cancel().catch(() => {})
      reader.releaseLock()
    }
    await port.close().catch(() => {})
  }
}

export function readWifiScan(port, boardId, signal) {
  return withWifiPort(port, signal, readUntil => readUntil(createWifiScanParser(boardId), 11_000,
    '没有收到开发板的扫描结果。请检查 USB 串口和板上的配网固件。'))
}

function readReply(command, nonce) {
  const prefixForReply = `${prefix}${command} ${nonce} `
  let pending = ''
  return chunk => {
    const lines = (pending + chunk).split('\n')
    pending = lines.pop()
    if (pending.length > 512) pending = ''
    const reply = lines.find(line => line.startsWith(prefixForReply))
    return reply?.slice(prefixForReply.length).replace(/\r$/, '')
  }
}

const statusMessages = {
  AUTH: 'Wi-Fi 认证失败，请核对密码后重试。',
  NO_AP: '开发板找不到这个 2.4 GHz Wi-Fi，请核对网络名称和信号。',
  NO_IP: 'Wi-Fi 已通过认证，但开发板没有获取到 IP。请检查路由器的 DHCP 设置。',
  TIMEOUT: 'Wi-Fi 连接超时，请检查信号后重试。',
}

function encodeHex(value) {
  return Array.from(new TextEncoder().encode(value), byte => byte.toString(16).padStart(2, '0')).join('')
}

export function verifyWifiConnection(port, boardId, ssid, password, signal) {
  return withWifiPort(port, signal, async (readUntil, send) => {
    const nonce = crypto.getRandomValues(new Uint32Array(2)).reduce((value, word) =>
      value + word.toString(16).padStart(8, '0'), '')
    await send('VB_WIFI_PROBE ' + nonce)
    const identity = await readUntil(readReply('READY', nonce), 8500,
      '当前串口没有响应烧录前验证。请确认选的是开发板，并且它已运行支持验证的配网固件。')
    const [model, hardwareId] = identity.split(' ')
    if (model !== boardId || !/^[a-f0-9]{12}$/.test(hardwareId || '')) {
      throw new Error('串口上的开发板与所选型号不同，请核对后重试。')
    }
    await send(`VB_WIFI_TEST ${nonce} ${encodeHex(ssid)} ${encodeHex(password)}`)
    const result = await readUntil(readReply('RESULT', nonce), 22_000, '没有收到 Wi-Fi 验证结果，请检查 USB 连接后重试。')
    if (result !== 'OK') throw new Error(statusMessages[result] ?? '开发板未能完成 Wi-Fi 验证，请重试。')
    return hardwareId
  })
}
