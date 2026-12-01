import { workbenchUrl } from '../utils/workbenchUrl.js'
import { useEffect, useRef, useState } from 'react'
import { createDeliveryDeviceEvidence } from '../domain/evidence/deviceEvidence'
import { readBundledEspIdfBuild, readLocalEspIdfBuild } from '../utils/localEspIdfBuild'
import { flashEsp32OverUsb, webSerialUnavailableReason } from '../utils/usbFlash'
import EspBleUpdate from './EspBleUpdate'
import BoardBasePanel from './BoardBasePanel'
import './BoardDebugPanel.css'

const SERVICE_LABELS = {
  checking: '正在检查',
  online: '服务可达',
  offline: '服务不可达',
}

const INTERFACES = [
  ['编译服务', 'GET /health · POST /compile'],
  ['官方例程', 'GET /examples · POST /compile-example'],
  ['LVGL 预览', 'GET /preview/lvgl/status · POST /preview/lvgl'],
  ['OTA 基础固件', 'POST /compile-ota-receiver · /compile-ble-ota-receiver'],
  ['远程 OTA', '/api/devices · /api/firmware · /api/ota-jobs'],
  ['板端 WiFi', 'HTTP :3232 /info · /ota · WS :3232 /log'],
]

export default function BoardDebugPanel({ board, hidden, onOpenCompile, onDeviceEvidence }) {
  const folderInput = useRef(null)
  const [service, setService] = useState('checking')
  const [refresh, setRefresh] = useState(0)
  const [firmware, setFirmware] = useState(null)
  const [operation, setOperation] = useState('idle')
  const [message, setMessage] = useState('')
  const [logs, setLogs] = useState([])
  const [progress, setProgress] = useState(0)
  const serialUnavailable = webSerialUnavailableReason()
  const busy = operation === 'loading' || operation === 'flashing'
  const bundled = board.id === 'szpi_esp32s3'

  useEffect(() => {
    if (hidden) return
    let active = true
    const controller = new AbortController()
    const timeout = window.setTimeout(() => controller.abort(), 4500)
    setService('checking')
    fetch(workbenchUrl('/health'), { signal: controller.signal, cache: 'no-store' })
      .then(async response => {
        if (!response.ok || (await response.json())?.status !== 'ok') throw new Error('Invalid compiler status')
        if (active) setService('online')
      })
      .catch(() => { if (active) setService('offline') })
      .finally(() => window.clearTimeout(timeout))
    return () => {
      active = false
      controller.abort()
      window.clearTimeout(timeout)
    }
  }, [hidden, refresh])

  async function selectBuild(event) {
    const files = Array.from(event.currentTarget.files)
    event.currentTarget.value = ''
    if (!files.length) return

    setFirmware(null)
    setOperation('loading')
    setMessage('')
    setLogs([])
    setProgress(0)
    try {
      setFirmware(await readLocalEspIdfBuild(files))
      setOperation('idle')
    } catch (error) {
      setOperation('error')
      setMessage(error.message)
    }
  }

  async function flashLocalBuild(baseReceiver = false) {
    if ((!firmware && !bundled) || busy) return

    setOperation('flashing')
    setMessage('请选择 ESP32-S3 的 USB 串口。')
    setLogs([])
    setProgress(0)
    const onLog = line => setLogs(previous => [...previous, line])
    let portSelected = false
    let activeFirmware = baseReceiver ? null : firmware
    try {
      await flashEsp32OverUsb({
        firmware: activeFirmware,
        loadFirmware: async () => {
          activeFirmware = await readBundledEspIdfBuild(baseReceiver ? 'szpi-ble-receiver' : 'szpi-serial-demo')
          return activeFirmware
        },
        onPortSelected: () => {
          portSelected = true
          setMessage('正在连接 ESP32-S3 下载模式。')
        },
        onLog,
        onProgress: value => {
          setProgress(value)
          setMessage(`正在写入 Flash · ${value}%`)
        },
      })
      setProgress(100)
      setOperation('done')
      setMessage('USB 烧录完成。串口终端将尝试重新连接，可按板上的 RESET 键查看启动日志。')
      onDeviceEvidence?.(createDeliveryDeviceEvidence({
        transport: 'usb',
        message: 'ESP-IDF 固件已烧录，板卡已复位',
        deliveryResult: { status: 'success', firmwareSize: activeFirmware.size, progress: 100 },
      }))
    } catch (error) {
      const cancelled = error.name === 'NotFoundError' && !portSelected
      setOperation(cancelled ? 'idle' : 'error')
      setMessage(cancelled ? '未选择 USB 串口，可再次连接。' : error.message)
      if (!cancelled) {
        onDeviceEvidence?.(createDeliveryDeviceEvidence({
          transport: 'usb',
          deliveryResult: { status: 'failure', firmwareSize: activeFirmware?.size, error: error.message },
        }))
      }
    }
  }

  return (
    <section className="board-debug" hidden={hidden} aria-labelledby="board-debug-title">
      <div className="board-debug-heading">
        <h1 id="board-debug-title">板卡调试工作台</h1>
        <p>烧录固件，在串口终端查看开发板的启动信息与运行日志。</p>
      </div>

      <div className="board-debug-target">
        <span className="board-debug-chip" aria-hidden="true"><i /></span>
        <div>
          <h2>{board.name}</h2>
          <p><code>{board.chip}</code><span>·</span>{board.flashSize} Flash<span>·</span>{board.psramSize} PSRAM</p>
        </div>
      </div>

      <BoardBasePanel boardId={board.id}>
        <button type="button" disabled={busy || Boolean(serialUnavailable)} onClick={() => flashLocalBuild(true)}>USB 首刷蓝牙接收器</button>
        <button type="button" disabled={busy} onClick={() => onOpenCompile('ota-receiver')}>配置 Wi-Fi 并首刷</button>
      </BoardBasePanel>

      <section className="board-debug-card" aria-labelledby="board-debug-local-title">
        <div className="board-debug-card-head">
          <h2 id="board-debug-local-title">烧录固件</h2>
          <span className="board-debug-label">USB</span>
        </div>
        <p>{bundled && !firmware ? '当前固件为内置串口测试例程，启动后每两秒输出 Board running。' : <>选择 <code>idf.py build</code> 生成的 <code>build</code> 文件夹，按烧录清单写入板卡。</>}</p>
        <div className="board-debug-actions">
          <input hidden type="file" ref={folderInput} webkitdirectory="" multiple onChange={selectBuild} aria-label="ESP-IDF build 文件夹" />
          <button type="button" onClick={() => folderInput.current.click()} disabled={busy}>打开固件文件夹</button>
          {bundled && firmware && <button type="button" disabled={busy} onClick={() => { setFirmware(null); setMessage(''); setLogs([]); setOperation('idle') }}>使用内置例程</button>}
          {(firmware || bundled) && <button type="button" className="board-debug-primary" onClick={() => flashLocalBuild()} disabled={busy || Boolean(serialUnavailable)}>USB 烧录</button>}
        </div>
        {serialUnavailable && <p className="board-debug-notice">{serialUnavailable}</p>}
        {operation === 'loading' && <p role="status">正在读取烧录清单…</p>}
        {firmware && (
          <details className="board-debug-files">
            <summary><strong>{firmware.firmwareFilename}</strong><span>{firmware.flashFiles.length} 个镜像 · {(firmware.size / 1024).toFixed(1)} KiB</span></summary>
            <ul>{firmware.flashFiles.map(file => <li key={file.offset}><code>0x{file.offset.toString(16)}</code>{file.path}</li>)}</ul>
          </details>
        )}
        {operation === 'flashing' && <progress value={progress} max="100" aria-label="USB 烧录进度" />}
        {message && <p className="board-debug-notice" data-state={operation} role={operation === 'error' ? 'alert' : 'status'}>{message}</p>}
        {logs.length > 0 && <details className="board-debug-files"><summary>查看烧录日志</summary><pre>{logs.join('\n')}</pre></details>}
      </section>

      <EspBleUpdate onDeviceEvidence={onDeviceEvidence} />

      <section className="board-debug-card" aria-labelledby="board-debug-build-title">
        <div className="board-debug-card-head">
          <h2 id="board-debug-build-title">编译与烧录</h2>
          <button type="button" className="board-debug-health" data-state={service} onClick={() => setRefresh(value => value + 1)} title="重新检查 GET /health" disabled={service === 'checking'}>
            <span aria-live="polite">{SERVICE_LABELS[service]}</span>
            <span aria-hidden="true">↻</span>
          </button>
        </div>
        {service === 'offline' ? (
          <p>编译服务不可达。运行 <code>docker compose up --build -d --wait</code>，或导入已有的 ESP-IDF 固件。</p>
        ) : <p>编译当前工程或官方例程，下载固件，或通过 USB、Wi-Fi、BLE 更新设备。</p>}
        <div className="board-debug-actions">
          <button type="button" className="board-debug-primary" onClick={() => onOpenCompile('project')} disabled={busy}>打开编译与烧录 <span aria-hidden="true">↗</span></button>
          <button type="button" onClick={() => onOpenCompile('official')} disabled={busy}>官方例程</button>
        </div>
      </section>

      <details className="board-debug-interfaces">
        <summary>后端与设备接口</summary>
        <dl>
          {INTERFACES.map(([label, routes]) => <div key={label}><dt>{label}</dt><dd><code>{routes}</code></dd></div>)}
          <div><dt>本地 USB</dt><dd>Web Serial · 115200 baud 日志</dd></div>
          <div><dt>本地 MCP</dt><dd><code>npm run mcp:server</code> · stdio</dd></div>
        </dl>
      </details>
    </section>
  )
}
