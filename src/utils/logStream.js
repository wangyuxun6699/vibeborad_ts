/**
 * Log stream manager
 * Supports two backends:
 *   - WiFi WebSocket  → ws://<ip>:3232/log
 *   - WebSerial       → USB serial port (115200 baud)
 */

/* ── WiFi WebSocket ────────────────────────────────────────── */
export function createWsLogStream(ip, onLine, onStatus) {
  let ws = null
  let stopped = false
  let reconnectTimer

  function connect() {
    onStatus('connecting')
    ws = new WebSocket(`ws://${ip}:3232/log`)

    ws.onopen  = () => onStatus('connected')
    ws.onclose = () => {
      onStatus('disconnected')
      if (!stopped) reconnectTimer = setTimeout(connect, 3000)
    }
    ws.onerror = () => onStatus('error')
    ws.onmessage = (e) => { if (typeof e.data === 'string') onLine(e.data, 'wifi') }
  }

  connect()

  return {
    stop() {
      stopped = true
      clearTimeout(reconnectTimer)
      if (ws) {
        ws.onopen = ws.onclose = ws.onerror = ws.onmessage = null
        ws.close()
      }
    },
  }
}

/* ── WebSerial ─────────────────────────────────────────────── */
export const SERIAL_DEBUG_FILTERS = [
  { usbVendorId: 0x303a }, // Espressif USB JTAG/serial debug unit
  { usbVendorId: 0x10c4 }, // Silicon Labs USB-UART bridges
  { usbVendorId: 0x1a86 }, // CH34x USB-UART bridges
]
export const SERIAL_AUTO_CONNECT_KEY = 'vibeboard-log-serial-auto-connect'

export function isSerialAutoConnectBlocked() {
  if (typeof localStorage === 'undefined') return false
  return localStorage.getItem(SERIAL_AUTO_CONNECT_KEY) === 'blocked'
}

export function isWebSerialSupported() {
  return typeof navigator !== 'undefined' &&
    typeof window !== 'undefined' &&
    'serial' in navigator &&
    window.isSecureContext
}

export function isLikelySerialDebugPort(port) {
  const info = port?.getInfo?.() || {}
  return SERIAL_DEBUG_FILTERS.some(filter => filter.usbVendorId === info.usbVendorId)
}

export async function getPairedSerialDebugPorts() {
  if (!('serial' in navigator)) {
    return []
  }
  const ports = await navigator.serial.getPorts()
  return ports.filter(isLikelySerialDebugPort)
}

export function describeSerialPort(port) {
  const info = port?.getInfo?.() || {}
  const vendor = info.usbVendorId ? `0x${info.usbVendorId.toString(16).padStart(4, '0')}` : 'unknown'
  const product = info.usbProductId ? `0x${info.usbProductId.toString(16).padStart(4, '0')}` : 'unknown'
  if (info.usbVendorId === 0x303a) return `USB JTAG/serial debug unit (${vendor}:${product})`
  return `USB serial (${vendor}:${product})`
}

export async function createSerialLogStream(onLine, onStatus, options = {}) {
  if (!isWebSerialSupported()) {
    throw new Error('浏览器不支持 WebSerial（请用 Chrome/Edge，并使用 HTTPS 或 localhost）')
  }

  const port = options.port || await navigator.serial.requestPort()
  await port.open({ baudRate: options.baudRate ?? 115200 })

  const decoder = new TextDecoder()
  const reader = port.readable.getReader()
  onStatus('connected')

  let buffer = ''
  let stopped = false

  const reading = (async () => {
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split(/\r?\n/)
        buffer = lines.pop()
        for (const line of lines) {
          if (line.trim()) onLine(line, 'serial')
        }
        if (buffer.length > 16_384) {
          onLine(buffer, 'serial')
          buffer = ''
        }
      }
    } catch (error) {
      if (!stopped) onLine(`[串口] ${error.message}`, 'serial')
    } finally {
      buffer += decoder.decode()
      if (buffer.trim()) onLine(buffer, 'serial')
      reader.releaseLock()
      await port.close().catch(() => {})
      if (!stopped) onStatus('disconnected')
    }
  })()

  return {
    async stop() {
      stopped = true
      try { await reader.cancel() } catch {}
      await reading
    },
    port,
  }
}

/* ── Log line parser ───────────────────────────────────────── */
// ESP-IDF log format: I (1234) tag: message
const LOG_RE = /([IWEDV])\s+\((\d+)\)\s+([\w-]+):\s*(.*)$/

export function parseLine(raw) {
  const text = raw.replace(/\x1b\[[0-9;]*m/g, '')
  const m = text.match(LOG_RE)
  // A serial connection can start with undecodable bytes before a complete log entry.
  const prefix = m ? text.slice(0, m.index) : ''
  if (!m || (prefix && !prefix.includes('\uFFFD'))) {
    return { level: 'raw', ms: null, tag: null, text, raw }
  }
  return {
    level: m[1],   // I W E D V
    ms:    parseInt(m[2]),
    tag:   m[3],
    text:  m[4],
    raw,
  }
}

export const LEVEL_COLOR = {
  E: 'var(--red)',
  W: 'var(--orange)',
  I: 'var(--text-primary)',
  D: 'var(--text-secondary)',
  V: 'var(--text-muted)',
  raw: 'var(--text-muted)',
}
