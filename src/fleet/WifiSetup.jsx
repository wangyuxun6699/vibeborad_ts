import { useCallback, useEffect, useRef, useState } from 'react'
import { requestPort } from './usb.js'
import { readWifiScan } from './wifiScan.js'

export default function WifiSetup({ board, serialIssue, portRef, ssid, setSsid, onPort, onScan, onPasswordChange }) {
  const [networks, setNetworks] = useState([])
  const [manual, setManual] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [status, setStatus] = useState('')
  const operation = useRef(null)
  const passwordInput = useRef(null)

  const scan = useCallback(async ({ automatic = false, choose = false } = {}) => {
    if (serialIssue || operation.current) return
    const controller = new AbortController()
    const { signal } = controller
    operation.current = controller
    setScanning(true)
    onScan(true)
    try {
      let port = choose || portRef.current?.connected === false ? null : portRef.current
      if (!port && automatic) {
        const authorized = (await navigator.serial.getPorts()).filter(item => item.getInfo().usbVendorId)
        if (authorized.length !== 1) return
        port = authorized[0]
      }
      signal.throwIfAborted()
      setStatus('')
      port ??= await requestPort(board)
      signal.throwIfAborted()
      if (!automatic) {
        if (portRef.current !== port) setNetworks([])
        onPort(port)
      }
      const result = await readWifiScan(port, board.id, signal)
      signal.throwIfAborted()
      if (automatic) onPort(port)
      setNetworks(result.networks)
      if (!result.networks.length) setStatus('没有发现可选的 2.4 GHz Wi-Fi。可以重新扫描或手动输入。')
    } catch (error) {
      if (signal.aborted) return
      setStatus(error.name === 'NotFoundError' ? '已取消串口选择。' :
        error.name === 'NetworkError' ? '无法打开串口，请检查 USB 连接并关闭占用串口的程序。' : error.message)
    } finally {
      if (operation.current === controller) {
        operation.current = null
        setScanning(false)
        onScan(false)
      }
    }
  }, [board, serialIssue, portRef, onPort, onScan])

  useEffect(() => {
    void scan({ automatic: true })
    return () => {
      operation.current?.abort()
      operation.current = null
    }
  }, [scan])

  function changeNetwork(value) {
    if (value === ssid) return
    if (passwordInput.current) passwordInput.current.value = ''
    setSsid(value)
  }

  return <section className="fleet-wifi" aria-label="Wi-Fi 配网">
    <div className="fleet-wifi-heading">
      <h3>设备 Wi-Fi</h3>
      <button type="button" className="fleet-link" onClick={() => {
        if (manual && !networks.some(network => network.ssid === ssid)) changeNetwork('')
        setManual(!manual)
      }}>{manual ? '查看附近网络' : '手动输入'}</button>
    </div>
    {!manual && <>
      {networks.length > 0 && <ul className="fleet-wifi-list" aria-label="附近的 Wi-Fi">
        {networks.map(network => <li key={network.ssid}>
          <button type="button" aria-pressed={ssid === network.ssid} onClick={() => {
            changeNetwork(network.ssid)
            requestAnimationFrame(() => passwordInput.current?.focus())
          }}>
            <span className="fleet-wifi-ssid">{network.ssid}</span>
            <span className="fleet-wifi-signal" aria-label={`信号 ${network.rssi} dBm`}>{network.rssi} dBm</span>
          </button>
        </li>)}
      </ul>}
      <div className="fleet-wifi-actions">
        <button type="button" className={networks.length ? 'fleet-link' : undefined} disabled={scanning || !!serialIssue}
          onClick={() => void scan()}>{scanning ? '正在扫描…' : portRef.current?.connected !== false && portRef.current
            ? '重新扫描' : '连接 USB 并扫描'}</button>
        {portRef.current && <button type="button" className="fleet-link" disabled={scanning || !!serialIssue}
          onClick={() => void scan({ choose: true })}>更换串口</button>}
      </div>
    </>}
    {(scanning || status) && <p role="status">{scanning ? '正在从开发板读取附近的 Wi-Fi…' : status}</p>}
    {manual && <label>Wi-Fi 名称<input name="ssid" value={ssid} onChange={event => changeNetwork(event.target.value)}
      maxLength={32} required autoComplete="off" /></label>}
    {!manual && <input type="hidden" name="ssid" value={ssid} />}
    <label hidden={!manual && !ssid}>
      Wi-Fi 密码
      <input ref={passwordInput} name="password" type="password" required={manual || Boolean(ssid)}
        minLength={8} maxLength={64} autoComplete="off" onChange={onPasswordChange} />
    </label>
    <p>选用 2.4 GHz 网络。开发板通过 USB 接收密码并尝试联网，验证通过后可烧录。</p>
  </section>
}
