import { useState, useRef, useEffect, useCallback } from 'react'
import {
  createWsLogStream, createSerialLogStream,
  describeSerialPort, getPairedSerialDebugPorts, isWebSerialSupported,
  parseLine, LEVEL_COLOR, SERIAL_AUTO_CONNECT_KEY,
} from '../utils/logStream'
import { loadOtaIp } from '../utils/ota'
import {
  USB_FLASH_FINISHED_EVENT,
  USB_LOG_RELEASE_REQUEST_EVENT,
  USB_LOG_RELEASED_EVENT,
  setMonitoredUsbPort,
  webSerialUnavailableReason,
} from '../utils/usbFlash'
import { createDeviceEvidence } from '../domain/evidence/deviceEvidence'
import './LogPanel.css'

const MAX_LINES = 1000
const SERIAL_BAUD_RATES = [9600, 19200, 38400, 57600, 74880, 115200, 230400, 460800, 921600]
const SERIAL_AUTO_POLL_MS = 2000
const SERIAL_AUTO_ERROR_COOLDOWN_MS = 8000

function copyTextFallback(text) {
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.left = '-9999px'
  textarea.style.top = '0'
  document.body.appendChild(textarea)
  textarea.focus()
  textarea.select()
  textarea.setSelectionRange(0, textarea.value.length)
  const ok = document.execCommand('copy')
  document.body.removeChild(textarea)
  if (!ok) throw new Error('copy failed')
}

export default function LogPanel({ onAnalyze, onDeviceEvidence }) {
  const [lines,      setLines]      = useState([])
  const [filter,     setFilter]     = useState('')    // level filter E/W/I/D/V/all
  const [search,     setSearch]     = useState('')
  const [source,     setSource]     = useState('serial') // 'wifi' | 'serial'
  const [wifiIp,     setWifiIp]     = useState(loadOtaIp)
  const [connStatus, setConnStatus] = useState('idle') // idle|connecting|connected|disconnected|error
  const [autoScroll, setAutoScroll] = useState(true)
  const [serialHint, setSerialHint] = useState('')
  const [copyState,  setCopyState]  = useState('idle')
  const [usbBusy, setUsbBusy] = useState(false)
  const [baudRate, setBaudRate] = useState(115200)

  const streamRef  = useRef(null)
  const pendingSerialRef = useRef(null)
  const preferredSerialPort = useRef(null)
  const streamClosing = useRef(null)
  const bottomRef  = useRef(null)
  const listRef    = useRef(null)
  const sourceRef  = useRef(source)
  const statusRef  = useRef(connStatus)
  const autoSerialBlockedRef = useRef(localStorage.getItem(SERIAL_AUTO_CONNECT_KEY) === 'blocked')
  const autoSerialPausedForFlashRef = useRef(false)
  const autoSerialCooldownUntilRef = useRef(0)

  /* Auto-scroll */
  useEffect(() => {
    if (autoScroll) bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [lines, autoScroll])

  /* Detect manual scroll up → disable auto-scroll */
  function handleScroll() {
    if (!listRef.current) return
    const { scrollTop, scrollHeight, clientHeight } = listRef.current
    setAutoScroll(scrollHeight - scrollTop - clientHeight < 40)
  }

  const addLine = useCallback((raw, src) => {
    const parsed = parseLine(raw.trimEnd())
    const entry = { ...parsed, src, id: Date.now() + Math.random() }
    setLines(prev => [...prev.slice(-(MAX_LINES - 1)), entry])
  }, [])

  useEffect(() => {
    if (!lines.length) return
    onDeviceEvidence?.(createDeviceEvidence({
      source: lines.at(-1).src,
      status: connStatus === 'error' ? 'failure' : 'observed',
      lines: lines.map(line => line.raw),
    }))
  }, [lines, connStatus, onDeviceEvidence])

  useEffect(() => { sourceRef.current = source }, [source])
  useEffect(() => { statusRef.current = connStatus }, [connStatus])

  const connectSerialPort = useCallback(async (port, { automatic = false } = {}) => {
    if (pendingSerialRef.current || autoSerialPausedForFlashRef.current) return
    setSource('serial')
    setLines(prev => automatic ? prev : [])
    setConnStatus('connecting')
    setSerialHint('')

    try {
      const pending = createSerialLogStream(addLine, status => {
        if (status === 'disconnected') {
          streamRef.current = null
          setMonitoredUsbPort(null)
          setSerialHint('串口已断开。')
        }
        setConnStatus(status)
      }, { port, baudRate })
      pendingSerialRef.current = pending
      const stream = await pending
      streamRef.current = stream
      preferredSerialPort.current = stream.port
      setMonitoredUsbPort(stream.port)
      setSerialHint(`${automatic ? '自动连接' : '已连接'} ${describeSerialPort(stream.port)}`)
      autoSerialBlockedRef.current = false
      localStorage.removeItem(SERIAL_AUTO_CONNECT_KEY)
    } catch (e) {
      streamRef.current = null
      autoSerialCooldownUntilRef.current = Date.now() + SERIAL_AUTO_ERROR_COOLDOWN_MS
      setConnStatus(e.name === 'NotFoundError' ? 'idle' : 'error')
      if (e.name !== 'NotFoundError') {
        setSerialHint('请关闭占用此串口的 VS Code 监视器或其他串口工具。')
        addLine(`[错误] ${e.message}`, 'serial')
      }
    } finally {
      pendingSerialRef.current = null
    }
  }, [addLine, baudRate])

  function stopStream() {
    const stream = streamRef.current
    if (!stream) return
    streamRef.current = null
    if (stream.port) setMonitoredUsbPort(null)
    const closing = Promise.resolve(stream.stop()).catch(() => {})
    streamClosing.current = closing
    void closing.then(() => {
      if (streamClosing.current === closing) streamClosing.current = null
    })
  }

  function connect() {
    if (source === 'serial') {
      void connectSerialPort()
      return
    }
    stopStream()
    setLines([])
    setConnStatus('connecting')

    try {
      streamRef.current = createWsLogStream(wifiIp.trim(), addLine, setConnStatus)
    } catch (e) {
      streamRef.current = null
      setConnStatus('error')
      addLine(`[错误] ${e.message}`, source)
    }
  }

  function selectSource(nextSource) {
    if (source === nextSource) return
    stopStream()
    sourceRef.current = nextSource
    setConnStatus('idle')
    setSource(nextSource)
  }

  function disconnect() {
    stopStream()
    if (sourceRef.current === 'serial') {
      autoSerialBlockedRef.current = true
      localStorage.setItem(SERIAL_AUTO_CONNECT_KEY, 'blocked')
      setSerialHint('已手动断开 USB 串口自动连接')
    }
    setConnStatus('idle')
  }

  async function copyLogLines() {
    const text = lines.map(line => line.raw).join('\n')
    if (!text) return
    try {
      if (navigator.clipboard?.writeText && window.isSecureContext) {
        await navigator.clipboard.writeText(text)
      } else {
        copyTextFallback(text)
      }
      setCopyState('ok')
      setTimeout(() => setCopyState('idle'), 1500)
    } catch {
      try {
        copyTextFallback(text)
        setCopyState('ok')
        setTimeout(() => setCopyState('idle'), 1500)
      } catch {
        setCopyState('error')
        setTimeout(() => setCopyState('idle'), 1500)
      }
    }
  }

  useEffect(() => {
    async function handleReleaseRequest(event) {
      const { requestId, signal } = event.detail
      autoSerialPausedForFlashRef.current = true
      setUsbBusy(true)
      await streamClosing.current
      if (pendingSerialRef.current) await pendingSerialRef.current.catch(() => {})
      if (signal.aborted) return

      let released = false
      if (sourceRef.current === 'serial' && streamRef.current) {
        const stream = streamRef.current
        streamRef.current = null
        setMonitoredUsbPort(null)
        try { await stream.stop() } catch {}
        setConnStatus('idle')
        setSerialHint('USB 烧录中，串口日志已临时断开')
        released = true
      }

      window.dispatchEvent(new CustomEvent(USB_LOG_RELEASED_EVENT, {
        detail: { requestId, released },
      }))
    }

    function handleFlashFinished(event) {
      autoSerialPausedForFlashRef.current = false
      autoSerialCooldownUntilRef.current = 0
      setUsbBusy(false)
      if (!autoSerialBlockedRef.current && sourceRef.current === 'serial') {
        if (event.detail?.port) preferredSerialPort.current = event.detail.port
        setSerialHint('等待烧录端口重新连接。')
      }
    }

    window.addEventListener(USB_LOG_RELEASE_REQUEST_EVENT, handleReleaseRequest)
    window.addEventListener(USB_FLASH_FINISHED_EVENT, handleFlashFinished)
    return () => {
      window.removeEventListener(USB_LOG_RELEASE_REQUEST_EVENT, handleReleaseRequest)
      window.removeEventListener(USB_FLASH_FINISHED_EVENT, handleFlashFinished)
    }
  }, [])

  useEffect(() => {
    if (!isWebSerialSupported()) return undefined

    let cancelled = false
    let probing = false

    async function probe() {
      if (cancelled || probing || sourceRef.current !== 'serial' || autoSerialBlockedRef.current) return
      if (autoSerialPausedForFlashRef.current) return
      if (Date.now() < autoSerialCooldownUntilRef.current) return
      if (streamRef.current || streamClosing.current || ['connecting', 'connected'].includes(statusRef.current)) return

      probing = true
      try {
        const preferred = preferredSerialPort.current
        const ports = preferred ? await navigator.serial.getPorts() : await getPairedSerialDebugPorts()
        const port = preferred ? ports.find(item => item === preferred) : ports.length === 1 ? ports[0] : null
        if (!cancelled && port && sourceRef.current === 'serial' && !autoSerialBlockedRef.current && !streamRef.current) {
          await connectSerialPort(port, { automatic: true })
        }
      } catch {
        /* WebSerial can reject while permissions are changing; try again later. */
      } finally {
        probing = false
      }
    }

    probe()
    const id = window.setInterval(probe, SERIAL_AUTO_POLL_MS)
    return () => {
      cancelled = true
      window.clearInterval(id)
    }
  }, [connectSerialPort])

  /* Cleanup on unmount */
  useEffect(() => () => {
    setMonitoredUsbPort(null)
    streamRef.current?.stop()
    pendingSerialRef.current?.then(stream => {
      setMonitoredUsbPort(null)
      return stream.stop()
    }).catch(() => {})
  }, [])

  /* Filtered lines */
  const visible = lines.filter(l => {
    if (filter && filter !== 'all' && l.level !== filter) return false
    if (search && !l.raw.toLowerCase().includes(search.toLowerCase())) return false
    return true
  })

  const statusDot = {
    idle:         'offline',
    connecting:   'connecting',
    connected:    'online',
    disconnected: 'offline',
    error:        'error',
  }[connStatus]
  const statusLabel = { idle: '未连接', connecting: '连接中', connected: '已连接', disconnected: '已断开', error: '连接失败' }[connStatus]
  const serialReason = source === 'serial' ? webSerialUnavailableReason() : ''

  const counts = { E: 0, W: 0 }
  lines.forEach(l => { if (l.level === 'E') counts.E++; if (l.level === 'W') counts.W++ })

  return (
    <div className="log-panel">
      {/* Header */}
      <div className="log-header">
        <div className="log-title">
          <span className="log-icon" aria-hidden="true">›_</span>
          <span>设备终端</span>
          {counts.E > 0 && <span className="badge error">{counts.E} ERR</span>}
          {counts.W > 0 && <span className="badge warn">{counts.W} WARN</span>}
        </div>
        <div className="log-header-right">
          <button
            className={`icon-btn ${copyState === 'ok' ? 'copy-ok' : copyState === 'error' ? 'copy-error' : ''}`}
            onClick={copyLogLines}
            disabled={lines.length === 0}
            title={copyState === 'ok' ? '已复制' : copyState === 'error' ? '复制失败' : '复制串口内容'}
            aria-label="复制日志"
          >
            {copyState === 'ok' ? '✓' : '⧉'}
          </button>
          <button className="icon-btn" onClick={() => setLines([])} title="清空日志" aria-label="清空日志" disabled={!lines.length}>×</button>
          {onAnalyze && lines.length > 0 && (
            <button className="icon-btn analyze-btn"
              onClick={() => {
                const deviceEvidence = createDeviceEvidence({
                  source,
                  status: connStatus === 'error' ? 'failure' : 'observed',
                  lines: lines.map(l => l.raw),
                })
                onDeviceEvidence?.(deviceEvidence)
                onAnalyze(lines.map(l => l.raw).join('\n'), deviceEvidence)
              }}
              title="AI 分析日志">
              ✨
            </button>
          )}
        </div>
      </div>

      {/* Connection bar */}
      <div className="log-conn-bar">
        <div className="source-tabs">
          <button className={`src-tab ${source === 'serial' ? 'active' : ''}`}
            disabled={connStatus === 'connecting'} aria-pressed={source === 'serial'} onClick={() => selectSource('serial')}>USB 串口</button>
          <button className={`src-tab ${source === 'wifi' ? 'active' : ''}`}
            disabled={connStatus === 'connecting'} aria-pressed={source === 'wifi'} onClick={() => selectSource('wifi')}>Wi-Fi</button>
        </div>

        {source === 'wifi' && (
          <input className="log-ip-input" value={wifiIp}
            onChange={e => setWifiIp(e.target.value)}
            aria-label="板卡 IP 地址"
            placeholder="192.168.1.88" />
        )}

        {source === 'serial' && (
          <>
            <select className="log-baud" aria-label="串口波特率" value={baudRate} onChange={event => setBaudRate(Number(event.target.value))}
              disabled={usbBusy || connStatus === 'connecting' || connStatus === 'connected'}>
              {SERIAL_BAUD_RATES.map(rate => <option key={rate} value={rate}>{rate} baud</option>)}
            </select>
            {serialHint && <span className="serial-hint" title={serialHint}>{serialHint}</span>}
          </>
        )}

        <span className="log-connection-state" role="status"><span className={`conn-dot ${statusDot}`} />{statusLabel}</span>

        {connStatus === 'connected' ? (
          <button className="log-conn-btn stop" onClick={disconnect}>断开</button>
        ) : (
          <button className="log-conn-btn"
            onClick={connect}
            disabled={connStatus === 'connecting' || (source === 'wifi' ? !wifiIp.trim() : usbBusy || Boolean(serialReason))}>
            {source === 'serial' ? '连接串口' : '连接日志'}
          </button>
        )}
      </div>

      {/* Filter bar */}
      <div className="log-filter-bar">
        {['all', 'E', 'W', 'I', 'D', 'V'].map(lv => (
          <button key={lv}
            className={`level-btn lv-${lv} ${filter === lv || (lv === 'all' && !filter) ? 'active' : ''}`}
            onClick={() => setFilter(lv === 'all' ? '' : lv)}>
            {lv === 'all' ? 'ALL' : lv}
          </button>
        ))}
        <input className="log-search" value={search}
          onChange={e => setSearch(e.target.value)}
          aria-label="搜索设备日志" placeholder="搜索设备日志" />
      </div>

      {/* Log lines */}
      <div className="log-lines" ref={listRef} onScroll={handleScroll}>
        {visible.length === 0 && (
          <div className="log-empty">
            <div className="log-empty-prompt" aria-hidden="true">›_</div>
            <p>{lines.length ? '没有匹配的日志' : connStatus === 'connected' ? '等待设备输出' : '等待连接设备'}</p>
            {!lines.length && <p className="log-empty-sub">{serialReason || (source === 'serial' ? (connStatus === 'connected' ? '可按板上的 RESET 键查看启动日志。' : '插入开发板，点击「连接串口」并选择端口。') : '输入运行 WebSocket 日志服务的板卡 IP。')}</p>}
          </div>
        )}
        {visible.map(l => (
          <div key={l.id} className={`log-line lv-${l.level}`}>
            <span className="log-badge lv-bg-${l.level}">{l.level}</span>
            {l.ms !== null && (
              <span className="log-ms">{(l.ms / 1000).toFixed(3)}s</span>
            )}
            {l.tag && <span className="log-tag">{l.tag}</span>}
            <span className="log-text" style={{ color: LEVEL_COLOR[l.level] }}>
              {l.text ?? l.raw}
            </span>
          </div>
        ))}
        <div ref={bottomRef} />
      </div>

      {!autoScroll && (
        <button className="scroll-to-bottom" onClick={() => {
          setAutoScroll(true)
          bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
        }}>
          ↓ 滚动到底部
        </button>
      )}
    </div>
  )
}
