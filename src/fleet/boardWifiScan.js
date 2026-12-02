const prefix = 'VIBEBOARD_WIFI1 '
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

// The unprovisioned VibeBoard receiver sends a complete scan every few seconds.
// Listen for a fresh BEGIN so opening the port mid-scan never returns a partial list.
function scanFrames(boardId) {
  let tail = ''
  let networks
  return chunk => {
    const lines = (tail + chunk).split('\n')
    tail = lines.pop().slice(-512)
    for (const raw of lines) {
      if (!raw.startsWith(prefix)) continue
      const line = raw.slice(prefix.length).replace(/\r$/, '')
      const begin = /^BEGIN ([a-z0-9_-]+) [a-f0-9]{12}$/.exec(line)
      if (begin) {
        if (boardId && begin[1] !== boardId) throw new Error('串口上的开发板型号与所选型号不同。请重新选择。')
        networks = new Map()
      } else if (networks && line === 'END') {
        return [...networks].sort((a, b) => b[1] - a[1]).map(([ssid, rssi]) => ({ ssid, rssi }))
      } else if (networks) {
        const ap = /^AP ((?:[a-f0-9]{2}){1,32}) (-?\d{1,3})$/.exec(line)
        if (!ap) continue
        const rssi = Number(ap[2])
        if (rssi < -127 || rssi > 0) continue
        let ssid
        try {
          ssid = decoder.decode(Uint8Array.from(ap[1].match(/../g), byte => parseInt(byte, 16)))
        } catch { continue }
        if (!ssid.trim() || /[\x00-\x1f\x7f]/.test(ssid)) continue
        if (networks.has(ssid) || networks.size < 32) networks.set(ssid, Math.max(networks.get(ssid) ?? -128, rssi))
      }
    }
  }
}

export async function readBoardWifi(port, boardId, signal) {
  signal.throwIfAborted()
  await port.open({ baudRate: 115200, bufferSize: 4096 })
  let reader
  let timer
  const cancel = () => reader?.cancel().catch(() => {})
  try {
    signal.throwIfAborted()
    reader = port.readable.getReader()
    signal.addEventListener('abort', cancel, { once: true })
    timer = setTimeout(cancel, 12_000)
    const parse = scanFrames(boardId)
    const stream = new TextDecoder()
    for (;;) {
      const { value, done } = await reader.read()
      signal.throwIfAborted()
      if (done) throw new Error('未收到开发板的扫描结果。请确认它正在运行 VibeBoard 待配网固件，或手动输入网络名称。')
      const networks = parse(stream.decode(value, { stream: true }))
      if (networks) return networks
    }
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
    if (reader) {
      await reader.cancel().catch(() => {})
      reader.releaseLock()
    }
    await port.close()
  }
}
