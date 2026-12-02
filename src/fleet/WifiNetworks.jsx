import { useEffect, useRef, useState } from 'react'
import { readBoardWifi } from './boardWifiScan.js'

export default function WifiNetworks({ boardId, selected, onSelect, onResults, onBusy }) {
  const [networks, setNetworks] = useState(null)
  const [query, setQuery] = useState('')
  const [scanning, setScanning] = useState(false)
  const [error, setError] = useState('')
  const operation = useRef(null)
  const serialAvailable = window.isSecureContext && Boolean(navigator.serial)
  const visible = networks?.filter(({ ssid }) => ssid.toLowerCase().includes(query.toLowerCase()))
  useEffect(() => () => operation.current?.abort(), [])

  async function scan() {
    if (operation.current) return
    const controller = new AbortController()
    operation.current = controller
    const { signal } = controller
    setScanning(true)
    onBusy?.(true)
    setError('')
    try {
      const results = await readBoardWifi(await navigator.serial.requestPort(), boardId, signal)
      signal.throwIfAborted()
      setNetworks(results)
      setQuery('')
      onResults?.(results)
    } catch (err) {
      if (signal.aborted) return
      if (err.name === 'NotFoundError') setError('已取消串口选择。')
      else if (['NetworkError', 'InvalidStateError'].includes(err.name)) {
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
    <div className="fleet-wifi-actions">
      <button type="button" disabled={scanning || !serialAvailable} onClick={scan}>
        {scanning ? '正在扫描…' : '选择 USB 串口并扫描'}
      </button>
    </div>
    <p role="status" hidden={!scanning && !error && networks === null}>
      {scanning ? '正在等待串口选择或开发板扫描结果…'
        : error || (networks?.length ? `开发板发现 ${networks.length} 个网络。`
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
