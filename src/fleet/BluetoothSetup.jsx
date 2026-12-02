import { useEffect, useRef, useState } from 'react'
import { connectBluetooth } from './blufiProvision.js'

export default function BluetoothSetup({ deviceName }) {
  const [phase, setPhase] = useState('start')
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [networks, setNetworks] = useState([])
  const [manual, setManual] = useState(false)
  const request = useRef(null)
  const session = useRef(null)
  useEffect(() => () => {
    session.current = null
    request.current?.abort()
  }, [])

  function disconnect() {
    request.current?.abort()
    request.current = null
    session.current = null
    setNetworks([])
    setManual(false)
    setPhase('start')
    setStatus('')
    setError('')
  }

  async function scan() {
    const connection = session.current
    setPhase('scan')
    setError('')
    setStatus('正在扫描开发板附近的 2.4 GHz Wi-Fi…')
    try {
      const names = await connection.scanNetworks()
      if (session.current !== connection) return
      setNetworks(names)
      setManual(!names.length)
      setStatus(names.length ? '' : '未发现可用网络，可以手动输入名称。')
    } catch (err) {
      if (session.current !== connection) return
      setNetworks([])
      setManual(true)
      setStatus(err.message)
    }
    setPhase('network')
  }

  async function connect() {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setPhase('connect')
    setError('')
    setStatus('请选择首刷工作台显示的 Device- 设备。')
    try {
      const connection = await connectBluetooth({ expectedName: deviceName, signal: controller.signal,
        onPairing: () => setStatus('请在系统蓝牙配对窗口输入六位配对码。'),
        onDisconnect() {
          if (controller.signal.aborted) return
          disconnect()
          setError('与开发板的蓝牙连接已断开，请重新连接。')
        },
      })
      if (controller.signal.aborted) { connection.close(); return }
      session.current = connection
      await scan()
    } catch (err) {
      if (controller.signal.aborted) return
      disconnect()
      setError(err.name === 'NotFoundError' ? '未选中开发板，请确认开发板已供电后重试。' : err.message)
    }
  }

  async function submit(event) {
    event.preventDefault()
    if (phase !== 'network' || !session.current) return
    const connection = session.current
    const data = new FormData(event.currentTarget)
    setPhase('join')
    setStatus('正在等待开发板连上路由器…')
    setError('')
    try {
      await connection.provision(data.get('ssid'), data.get('password'))
      if (session.current !== connection) return
      disconnect()
      setPhase('done')
      setStatus('开发板已连上 Wi-Fi，正在重启。上线状态可在工作台的设备列表查看。')
    } catch (err) {
      if (session.current !== connection) return
      setPhase('network')
      setStatus('')
      setError(err.message)
    }
  }

  if (!globalThis.isSecureContext || !navigator.bluetooth?.requestDevice) {
    const url = new URL(location.href)
    return <section className="fleet-form">
      <p>请开启电脑蓝牙，用桌面版 Chrome 或 Edge 打开 HTTPS 工作台。安卓可用 Chrome，iPhone 可用 Bluefy。</p>
      <details><summary>在 iPhone 上打开</summary>
        <p>在 Bluefy 中打开下面的网址，并允许访问蓝牙。</p>
        <a href="https://apps.apple.com/cn/app/bluefy-web-ble-browser/id1492822055">在 App Store 获取 Bluefy</a>
        <label>配网页地址<input readOnly value={new URL('./wifi-scan.html', url).href} onFocus={event => event.target.select()} /></label>
      </details>
    </section>
  }
  return <section className="fleet-form" aria-label="蓝牙配网">
    {phase === 'start' && <button type="button" className="fleet-primary" onClick={connect}>连接开发板蓝牙</button>}
    {session.current && <p>蓝牙已连接 <strong>{session.current.name}</strong></p>}
    {(phase === 'network' || phase === 'join') && <form onSubmit={submit}>
      <fieldset disabled={phase === 'join'} className="fleet-form">
        {manual ? <label>2.4 GHz Wi-Fi 名称<input name="ssid" required autoComplete="off" /></label>
          : <label>附近的 Wi-Fi<select name="ssid" required defaultValue="">
            <option value="" disabled>请选择路由器</option>
            {networks.map(name => <option key={name} value={name}>{name}</option>)}
          </select></label>}
        <label>Wi-Fi 密码<input name="password" type="password" required autoComplete="off" /></label>
        <button className="fleet-primary">让开发板连接 Wi-Fi</button>
        <div className="fleet-actions">
          {networks.length > 0 && <button type="button" onClick={() => setManual(value => !value)}>
            {manual ? '从列表选择' : '手动输入网络名称'}
          </button>}
          <button type="button" onClick={scan}>重新扫描</button>
        </div>
      </fieldset>
    </form>}
    {status && <p role="status">{status}</p>}
    {error && <p role="alert" className="fleet-error">{error}</p>}
    {phase !== 'start' && phase !== 'done' && phase !== 'join' &&
      <button type="button" onClick={disconnect}>{phase === 'connect' ? '取消连接' : '断开蓝牙'}</button>}
  </section>
}
