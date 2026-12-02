import { useEffect, useRef, useState } from 'react'
import { listNearbyWifi, wifiScannerDownload, WifiScannerError } from './client.js'

export default function WifiSetup({ ssid, setSsid }) {
  const [networks, setNetworks] = useState([])
  const [manual, setManual] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [status, setStatus] = useState('')
  const [showAssistant, setShowAssistant] = useState(false)
  const operation = useRef(null)
  const passwordInput = useRef(null)

  useEffect(() => () => operation.current?.abort(), [])

  function changeNetwork(value) {
    if (value === ssid) return
    if (passwordInput.current) passwordInput.current.value = ''
    setSsid(value)
  }

  async function scan() {
    if (operation.current) return
    const controller = new AbortController()
    operation.current = controller
    setScanning(true)
    setStatus('')
    try {
      const names = await listNearbyWifi(controller.signal)
      controller.signal.throwIfAborted()
      setNetworks(names)
      setShowAssistant(false)
      if (!names.includes(ssid)) changeNetwork('')
      if (!names.length) setStatus('电脑没有发现附近的 Wi-Fi。可以重新扫描或手动输入。')
    } catch (error) {
      if (controller.signal.aborted) return
      if (error instanceof WifiScannerError) setStatus(error.message)
      else {
        setStatus('未连接到本机扫描助手。请启动助手，并允许浏览器访问本机网络。')
        setShowAssistant(true)
      }
    } finally {
      operation.current = null
      if (!controller.signal.aborted) setScanning(false)
    }
  }

  return <section className="fleet-wifi" aria-label="Wi-Fi 配网">
    <div className="fleet-wifi-heading">
      <h3>设备 Wi-Fi</h3>
      <button type="button" className="fleet-link" disabled={scanning} onClick={() => {
        if (manual && !networks.includes(ssid)) changeNetwork('')
        setManual(!manual)
        setStatus('')
      }}>{manual ? '查看附近网络' : '手动输入'}</button>
    </div>
    {!manual && <>
      <div className="fleet-wifi-actions">
        <button type="button" disabled={scanning} onClick={scan}>{scanning ? '正在扫描…' : '用电脑扫描附近 Wi-Fi'}</button>
        <button type="button" className="fleet-link" aria-expanded={showAssistant}
          onClick={() => setShowAssistant(value => !value)}>扫描助手</button>
      </div>
      {scanning || status ? <p role="status">{scanning ? '正在从本机扫描助手读取附近的 Wi-Fi…' : status}</p> : null}
      {showAssistant && <p><a href={wifiScannerDownload} download>下载 Windows / macOS 扫描助手</a>（需要 Node.js）。在终端运行
        {' '}<code>node wifi-scanner.mjs</code>，保持终端打开，然后回到这里扫描。</p>}
      {networks.length > 0 && <ul className="fleet-wifi-list" aria-label="附近的 Wi-Fi">
        {networks.map(name => <li key={name}>
          <button type="button" disabled={scanning} aria-pressed={ssid === name} onClick={() => {
            changeNetwork(name)
            requestAnimationFrame(() => passwordInput.current?.focus())
          }}>{name}</button>
        </li>)}
      </ul>}
    </>}
    {manual ? <label>Wi-Fi 名称<input name="ssid" value={ssid} onChange={event => changeNetwork(event.target.value)}
      maxLength={32} required autoComplete="off" /></label> : <input type="hidden" name="ssid" value={ssid} />}
    <label hidden={!manual && !ssid}>
      Wi-Fi 密码
      <input ref={passwordInput} name="password" type="password" required={manual || Boolean(ssid)}
        minLength={8} maxLength={64} autoComplete="off" />
    </label>
    <p>请选择支持 2.4 GHz 的 Wi-Fi。烧录会替换板上的固件和配网，开发板重启后尝试联网。</p>
  </section>
}
