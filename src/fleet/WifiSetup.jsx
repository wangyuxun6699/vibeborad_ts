import { useRef, useState } from 'react'
import WifiNetworks from './WifiNetworks.jsx'

export default function WifiSetup({ boardId, ssid, setSsid, scanning, onBusy }) {
  const [manual, setManual] = useState(false)
  const passwordInput = useRef(null)

  function changeNetwork(value) {
    if (value === ssid) return
    if (passwordInput.current) passwordInput.current.value = ''
    setSsid(value)
  }

  return <section className="fleet-wifi" aria-label="Wi-Fi 配网">
    <div className="fleet-wifi-heading">
      <h3>设备 Wi-Fi</h3>
      <button type="button" className="fleet-link" disabled={scanning}
        onClick={() => setManual(!manual)}>{manual ? '查看附近网络' : '手动输入'}</button>
    </div>
    <div hidden={manual}>
      <WifiNetworks boardId={boardId} selected={ssid} onBusy={onBusy}
        onResults={results => { if (!results.some(network => network.ssid === ssid)) changeNetwork('') }}
        onSelect={name => {
          changeNetwork(name)
          requestAnimationFrame(() => passwordInput.current?.focus())
        }} />
    </div>
    {manual ? <label>Wi-Fi 名称<input name="ssid" value={ssid} onChange={event => changeNetwork(event.target.value)}
      maxLength={32} required autoComplete="off" /></label> : <input type="hidden" name="ssid" value={ssid} />}
    <label hidden={!manual && !ssid}>
      {ssid && !manual ? `${ssid} 的 Wi-Fi 密码` : 'Wi-Fi 密码'}
      <input ref={passwordInput} name="password" type="password" required={manual || Boolean(ssid)}
        minLength={8} maxLength={64} autoComplete="off" />
    </label>
    <p>请选择支持 2.4 GHz 的 Wi-Fi。烧录会替换板上的固件和配网，开发板重启后尝试联网。</p>
  </section>
}
