import { useEffect, useRef, useState } from 'react'
import { listNearbyWifi, wifiScannerDownload, WifiScannerError } from './client.js'
import { readBoardWifi } from './boardWifiScan.js'

export default function WifiNetworks({ boardId, selected, onSelect, onResults, onBusy }) {
  const [source, setSource] = useState('computer')
  const [networks, setNetworks] = useState(null)
  const [query, setQuery] = useState('')
  const [scanning, setScanning] = useState(false)
  const [error, setError] = useState('')
  const [showHelp, setShowHelp] = useState(false)
  const operation = useRef(null)
  const computer = source === 'computer'
  const serialAvailable = window.isSecureContext && Boolean(navigator.serial)
  const visible = networks?.filter(({ ssid }) => ssid.toLowerCase().includes(query.toLowerCase()))
  const localOrigin = ['localhost', '127.0.0.1'].includes(location.hostname) && location.protocol === 'http:'
  useEffect(() => () => operation.current?.abort(), [])

  function changeSource(value) {
    setSource(value)
    setNetworks(null)
    setQuery('')
    setError('')
    onResults?.([])
  }

  async function scan() {
    if (operation.current) return
    const controller = new AbortController()
    operation.current = controller
    const { signal } = controller
    setScanning(true)
    onBusy?.(true)
    setError('')
    try {
      const results = computer
        ? (await listNearbyWifi(signal)).map(ssid => ({ ssid }))
        : await readBoardWifi(await navigator.serial.requestPort(), boardId, signal)
      signal.throwIfAborted()
      setNetworks(results)
      setQuery('')
      setShowHelp(false)
      onResults?.(results)
    } catch (err) {
      if (signal.aborted) return
      if (computer && !(err instanceof WifiScannerError)) {
        setError('未连接到本机扫描助手。请启动助手，并允许浏览器访问本机网络，再点扫描。')
        setShowHelp(true)
      } else if (err.name === 'NotFoundError') setError('已取消串口选择。')
      else if (!computer && ['NetworkError', 'InvalidStateError'].includes(err.name)) {
        setError('无法读取串口。请检查 USB 数据线，并关闭正在使用串口的程序。')
      } else setError(err.message)
    } finally {
      if (!signal.aborted) {
        operation.current = null
        setScanning(false)
        onBusy?.(false)
      }
    }
  }

  return <div className="fleet-wifi">
    <label>扫描位置<select value={source} onChange={event => changeSource(event.target.value)} disabled={scanning}>
      <option value="computer">这台电脑附近</option>
      <option value="board">USB 开发板附近</option>
    </select></label>
    {computer ? <details open={showHelp} onToggle={event => setShowHelp(event.currentTarget.open)}>
      <summary>首次使用 · 启动电脑扫描助手</summary>
      <p>安装 Node.js 后，<a href={wifiScannerDownload} download>下载 Windows / macOS 扫描助手</a>。在下载目录打开终端，运行
        {' '}<code>node wifi-scanner.mjs{localOrigin && ' --dev-origin ' + location.origin}</code>。保持终端打开，回到这里点扫描。</p>
    </details> : <p>{serialAvailable
      ? '用 USB 数据线连接正在运行 VibeBoard 待配网固件的 ESP 开发板。选择串口即可读取网络，无需安装助手。'
      : '请用桌面版 Chrome 或 Edge 打开 HTTPS 页面，或选择用这台电脑扫描。'}</p>}
    <div className="fleet-wifi-actions">
      <button type="button" disabled={scanning || (!computer && !serialAvailable)} onClick={scan}>
        {scanning ? '正在扫描…' : computer ? '用电脑扫描附近 Wi-Fi' : '选择 USB 串口并扫描'}
      </button>
    </div>
    <p role="status" hidden={!scanning && !error && networks === null}>
      {scanning ? (computer ? '正在读取电脑附近的 Wi-Fi…' : '正在等待串口选择或开发板扫描结果…')
        : error || (networks?.length ? `${computer ? '电脑' : '开发板'}发现 ${networks.length} 个网络。`
          : '没有发现可用的 Wi-Fi。可以靠近路由器后重新扫描。')}
    </p>
    {Boolean(networks?.length) && <>
      <label>搜索网络名称<input type="search" value={query} autoComplete="off"
        onKeyDown={event => { if (event.key === 'Enter') event.preventDefault() }}
        onChange={event => setQuery(event.target.value)} /></label>
      {visible.length ? <ul className="fleet-wifi-list" aria-label="附近的 Wi-Fi">
        {visible.map(({ ssid, rssi }) => <li key={ssid}>
          {onSelect ? <button type="button" disabled={scanning} aria-pressed={selected === ssid}
            onClick={() => onSelect(ssid)}>{ssid}{rssi != null && <small>{rssi} dBm</small>}</button>
            : <span>{ssid}{rssi != null && <small>{rssi} dBm</small>}</span>}
        </li>)}
      </ul> : <p role="status">没有匹配的网络名称。</p>}
    </>}
  </div>
}
