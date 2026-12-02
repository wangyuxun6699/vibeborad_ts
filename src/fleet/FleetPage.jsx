import { useCallback, useEffect, useRef, useState } from 'react'
import { createOwnerKey, getOwnerKey, listDevices, loadCatalog, pairingStatus, startPairing, vendorFirmware } from './client'
import { fleetProject, projectUrl } from '../store/catalog.js'
import UsbConnectionInfo from '../components/UsbConnectionInfo.jsx'
import WorkspaceHeader from '../components/WorkspaceHeader.jsx'
import DeviceConsole from './DeviceConsole.jsx'
import WifiSetup from './WifiSetup.jsx'
import BluetoothSetup from './BluetoothSetup.jsx'
import { flashStarter, provisionPan, requestPort, usbUnavailable } from './usb'
import { validateEspWifi } from './espNvs'
import './FleetPage.css'

const stateText = { online: '在线', offline: '离线', updating: '待更新', failed: '更新失败' }
const pendingText = { claimed: '设备已领取', downloading: '正在下载并写入', starting: '等待重启确认' }
const prettyBoard = {
  szpi_esp32s3: '立创实战派 ESP32-S3', esp32: 'ESP32', esp32s2: 'ESP32-S2', esp32s3: 'ESP32-S3',
  esp32c2: 'ESP32-C2', esp32c3: 'ESP32-C3', esp32c6: 'ESP32-C6',
  'sf32lb52-lchspi-ulp': '立创黄山派 ULP', 'sf32lb52-lcd_n16r8': 'SiFli LCD N16R8',
  'sf32lb52-nano_a128r16': 'SiFli Nano A128R16',
}

function Dialog({ title, busy, children, onCancel }) {
  const dialog = useRef(null)
  useEffect(() => {
    const element = dialog.current
    element.showModal()
    return () => element.close()
  }, [])
  return <dialog ref={dialog} className="fleet-dialog" aria-labelledby="fleet-dialog-title"
    onCancel={event => { event.preventDefault(); if (!busy) onCancel() }}>
    <header><h2 id="fleet-dialog-title">{title}</h2><button type="button" disabled={busy} onClick={onCancel} aria-label="关闭">×</button></header>
    {children}
  </dialog>
}

function AddDevice({ onClose, onComplete, onUseBluetooth, initialBoard }) {
  const [catalog, setCatalog] = useState([])
  const [selected, setSelected] = useState('')
  const [phase, setPhase] = useState('form')
  const [progress, setProgress] = useState(null)
  const [port, setPort] = useState(null)
  const [hardware, setHardware] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [catalogRetry, setCatalogRetry] = useState(0)
  const [wifiSsid, setWifiSsid] = useState('')
  const [wifiScanning, setWifiScanning] = useState(false)
  const [bluetooth, setBluetooth] = useState(null)
  const pairing = useRef(null)
  const deviceName = useRef('')
  const board = catalog.find(item => item.id === selected)
  const usesBlufi = board?.id === 'szpi_esp32s3'
  const needsDeviceOrigin = usesBlufi && !(import.meta.env.VITE_FLEET_DEVICE_ORIGIN || location.origin).startsWith('https://')
  const busy = phase === 'flash' || phase === 'provision'
  const serialIssue = usbUnavailable()

  useEffect(() => {
    const controller = new AbortController()
    loadCatalog(controller.signal).then(boards => {
      setCatalog(boards)
      setSelected(boards.find(item => item.id === initialBoard)?.id ?? boards[0]?.id ?? '')
    }).catch(err => { if (!controller.signal.aborted) setError(err.message) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [catalogRetry, initialBoard])

  useEffect(() => {
    if (phase !== 'wait') return
    const controller = new AbortController()
    let timer
    const started = Date.now()
    async function refresh() {
      try {
        const { key, id } = pairing.current
        const status = await pairingStatus(key, id, controller.signal)
        if (controller.signal.aborted) return
        if (status.deviceId) {
          onComplete(status.deviceId)
          return
        }
      } catch (err) {
        if (controller.signal.aborted) return
        if (Date.now() - started > 15_000) setError(err.message)
      }
      if (usesBlufi && Date.now() - pairing.current.created > 15 * 60_000) {
        setError('首次报到的配对时间已结束，请重新添加设备以更新配对凭据。')
        setPhase('retry')
      } else if (!usesBlufi && Date.now() - started > 90_000) {
        setError(board.transport === 'wifi' ? '还没收到设备回报。请确认网络支持 2.4 GHz 且密码正确，重启板子后再检查。'
          : '还没收到设备回报。请确认手机仍已连接 sifli_pan，并能访问互联网。')
        setPhase('retry')
      } else timer = setTimeout(refresh, 2500)
    }
    void refresh()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [phase, board, usesBlufi, onComplete])

  async function preparePairing() {
    if (!pairing.current || Date.now() - pairing.current.created > 13 * 60_000) {
      const key = createOwnerKey()
      pairing.current = { key, ...(await startPairing(key, board.id, deviceName.current)), created: Date.now() }
    }
    return pairing.current
  }

  async function add(event) {
    event.preventDefault()
    if (busy || serialIssue || wifiScanning) return
    const form = new FormData(event.currentTarget)
    const ssid = form.get('ssid')
    const password = form.get('password')
    const wifi = board.transport === 'wifi'
    setError('')
    if (wifi && !usesBlufi) {
      try {
        validateEspWifi(ssid, password)
      } catch (err) {
        setError(err.message)
        return
      }
    }
    deviceName.current = String(form.get('name') || '').trim() || board.name
    pairing.current = null
    setProgress(null)
    setPort(null)
    setHardware(null)
    setBluetooth(null)
    setPhase('flash')
    try {
      const selectedPort = await requestPort(board)
      setPort(selectedPort)
      const pending = await preparePairing()
      if (wifi) {
        const bluetoothPin = usesBlufi
          ? String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0') : undefined
        const result = await flashStarter({ board, port: selectedPort, pairing: pending, ssid, password, bluetoothPin,
          onIdentity: usesBlufi ? mac => {
            if (!/^[a-f0-9]{12}$/.test(mac)) throw new Error('未能读取开发板的蓝牙名称，请重新连接开发板。')
            setBluetooth({ name: 'Device-' + mac.slice(-6).toUpperCase(), pin: bluetoothPin })
          } : undefined,
          onProgress: setProgress, onHardware: setHardware })
        if (!result.automaticReset) setError('固件已写入，请按一下板上的 RESET。')
        setPhase('wait')
      } else {
        if (board.browserFlash) await flashStarter({ board, port: selectedPort, onProgress: setProgress })
        setPhase('pan')
      }
    } catch (err) {
      setError(err.name === 'NotFoundError' ? '已取消串口选择。' : err.message)
      setPhase('form')
    }
  }

  async function connectPan(reselect = false) {
    setError('')
    setPhase('provision')
    try {
      const selectedPort = reselect ? await requestPort(board) : port
      setPort(selectedPort)
      await provisionPan(selectedPort, (await preparePairing()).token, board.baudRate || 1_000_000)
      setPhase('wait')
    } catch (err) {
      setError(err.name === 'NotFoundError' ? '已取消串口选择。' : err.message)
      setPhase('pan')
    }
  }

  return <Dialog title={usesBlufi && phase === 'wait' ? '实战派蓝牙配网' : '通过 USB 添加设备'} busy={busy} onCancel={onClose}>
    {loading ? <p role="status">正在读取 Spark 上的首刷固件…</p> : !board
      ? <button type="button" onClick={() => { setLoading(true); setError(''); setCatalogRetry(value => value + 1) }}>重新读取</button>
      : <form onSubmit={add} hidden={phase !== 'form'}>
        <fieldset className="fleet-form" disabled={phase !== 'form'}>
          <label>开发板型号<select value={selected} disabled={wifiScanning} onChange={event => {
            setSelected(event.target.value)
            setWifiSsid('')
            setError('')
          }}>
            {['wifi', 'pan'].map(transport => <optgroup key={transport} label={transport === 'wifi' ? 'ESP · Wi-Fi' : 'SiFli · 蓝牙 PAN'}>
              {catalog.filter(item => item.transport === transport).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </optgroup>)}
          </select></label>
          <label>设备名称<input name="name" maxLength={48} placeholder={board.name} /></label>
          {usesBlufi ? <p>USB 首刷会替换板上固件。烧录后留在本页，用电脑蓝牙连接开发板，再选择 2.4 GHz Wi-Fi 并输入密码。</p>
            : board.transport === 'wifi' ? <WifiSetup key={board.id} boardId={board.id} ssid={wifiSsid} setSsid={setWifiSsid}
            scanning={wifiScanning} onBusy={setWifiScanning} /> : <>
            <p>黄山派通过手机的蓝牙网络共享联网。插上 USB 数据线，烧录后在手机上配对 sifli_pan。</p>
            {!board.browserFlash && <label className="fleet-check">
              <input type="checkbox" required /> 已用思澈工具通过 USB 烧录 Spark 提供的首刷包
              <a href={vendorFirmware(board)} download>下载这个型号的首刷包</a>
            </label>}
            {board.browserFlash && <p>烧录会替换板上的固件。</p>}
          </>}
          {serialIssue && <p>{serialIssue}</p>}
          {needsDeviceOrigin && <p>本机回环服务仅供模拟设备使用。真板可从 <a href="https://ldcx.tech/Vibeboard/?view=workbench&amp;add=szpi_esp32s3">Spark 工作台首刷</a>，也可为本地平台配置开发板能访问的 HTTPS 地址。</p>}
          <button className="fleet-primary" disabled={Boolean(serialIssue) || needsDeviceOrigin || wifiScanning || (board.transport === 'wifi' && !usesBlufi && !wifiSsid)}>
            {usesBlufi ? 'USB 烧录蓝牙配网固件' : board.transport === 'wifi' || board.browserFlash ? '选择串口并烧录' : '选择串口并添加'}
          </button>
          {usesBlufi && <button type="button" onClick={onUseBluetooth}>已刷入 BluFi 固件，直接配网</button>}
        </fieldset>
      </form>}
    {phase !== 'form' && <UsbConnectionInfo board={board.name} port={port} hardware={hardware} />}
    {phase === 'flash' && <div className="fleet-form" role="status">
      <p>{port ? '接口已选中，正在准备或写入首刷固件。请保持数据线连接。' : '请在浏览器弹窗中选择开发板串口。'}</p>
      {port && <progress max={100} value={progress ?? undefined} aria-label="首刷进度" />}
    </div>}
    {(phase === 'pan' || phase === 'provision') && <div className="fleet-form">
      <p>手机开启蓝牙网络共享后，配对 sifli_pan。板子的 USB 线保持连接。</p>
      <div className="fleet-actions">
        <button className="fleet-primary" disabled={busy} onClick={() => connectPan()}>手机已连接，完成添加</button>
        <button type="button" disabled={busy} onClick={() => connectPan(true)}>重新选串口</button>
      </div>
    </div>}
    {(phase === 'wait' || phase === 'retry') && <div className="fleet-form" role="status">
      {usesBlufi && bluetooth && phase === 'wait' && <section className="fleet-wifi">
        <h3>通过蓝牙连接 {bluetooth.name}</h3>
        <p>系统蓝牙配对码 <strong>{bluetooth.pin}</strong>。请保持开发板供电。</p>
        <p>请用本机蓝牙选择上方的设备，在系统配对窗口输入六位码，再在本页选择 Wi-Fi。若上电已超过 10 分钟，请按 RESET 重新开启蓝牙。首刷后 15 分钟内需完成首次报到。</p>
        <BluetoothSetup deviceName={bluetooth.name} />
      </section>}
      <p>等待板子联网并向 Spark 报到…</p>
      {phase === 'retry' && <div className="fleet-actions">
        <button className="fleet-primary" onClick={() => { setError(''); setPhase('wait') }}>继续检查</button>
        {board.transport === 'wifi' && <button type="button" onClick={() => { setError(''); setPhase('form') }}>{usesBlufi ? '重新添加设备' : '修改 Wi-Fi 并重试'}</button>}
      </div>}
    </div>}
    {error && <p className="fleet-error" role="alert">{error}</p>}
  </Dialog>
}

export default function FleetPage({ addBoard }) {
  const [devices, setDevices] = useState([])
  const [refresh, setRefresh] = useState(0)
  const [dialog, setDialog] = useState(addBoard ? 'add' : null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    const key = getOwnerKey()
    if (!key) return
    const controller = new AbortController()
    let timer
    async function update() {
      try {
        const { devices: found } = await listDevices(key, controller.signal)
        if (!controller.signal.aborted) { setDevices(found); setError('') }
      } catch (err) {
        if (!controller.signal.aborted) setError(err.message)
      }
      if (!controller.signal.aborted) timer = setTimeout(update, 10_000)
    }
    void update()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [refresh])

  const addComplete = useCallback(() => {
    setNotice('设备已联网并添加成功。')
    setDialog(null)
    setRefresh(value => value + 1)
  }, [])

  return <div className="fleet-shell">
    <WorkspaceHeader current="workbench" />
    <main className="fleet-main">
      <div className="fleet-heading"><h1>我的设备</h1>
        <div className="fleet-actions">
          <a href="/ops/overview">设备运维</a>
          <button type="button" onClick={() => setDialog('bluetooth')}>蓝牙配网</button>
          <button className="fleet-primary" onClick={() => { setNotice(''); setDialog('add') }}>添加设备</button>
        </div>
      </div>
      {notice && <p className="fleet-notice" role="status">{notice}</p>}
      {error && <p className="fleet-error" role="alert">{error}</p>}
      {devices.length === 0 ? <div className="fleet-empty">
        <h2>还没有设备</h2>
        <p>插入 USB 数据线，添加 ESP 或黄山派。通过应用商店发布例程后，可在这里查看运行项目。</p>
      </div> : <ul className="fleet-list" aria-label="设备列表">
        {devices.map(device => {
          const project = fleetProject(device.boardId, device.projectId)
          const pending = fleetProject(device.boardId, device.pendingProjectId)
          return <li key={device.id}>
            <div>
              <h2>{device.name}</h2>
              <p>{prettyBoard[device.boardId] || device.boardId} · {device.projectSource === 'usb' && !device.usbBootConfirmed ? 'USB 已写入' : device.version}
                {device.desiredVersion && device.desiredVersion !== device.version && ` → ${device.desiredVersion}`}</p>
              <p>当前项目 · {project ? <a href={projectUrl(project.boardId, project.id)}>{project.title}</a> : '未识别'}</p>
              {device.usbOtaVersion && !device.usbBootConfirmed && <p>等待设备重启联网并回报 {device.usbOtaVersion}</p>}
              {pending && <p>{pendingText[device.updateStage] || '等待设备领取'} ·
                {' '}<a href={projectUrl(pending.boardId, pending.id)}>{pending.title}</a></p>}
              {device.failure && <p className="fleet-error">{device.failure}</p>}
            </div>
            <span className="fleet-state" data-state={device.status}>{stateText[device.status]}</span>
            {(!device.boardId.startsWith('sf32') || device.boardId === 'sf32lb52-lchspi-ulp') &&
              <DeviceConsole deviceId={device.id} pan={device.boardId === 'sf32lb52-lchspi-ulp'} />}
          </li>
        })}
      </ul>}
      {devices.length > 0 && <p className="fleet-hint">设备管理凭据保存在当前浏览器。</p>}
    </main>
    {dialog === 'add' && <AddDevice initialBoard={addBoard} onClose={() => setDialog(null)} onComplete={addComplete}
      onUseBluetooth={() => setDialog('bluetooth')} />}
    {dialog === 'bluetooth' && <Dialog title="实战派蓝牙配网" onCancel={() => setDialog(null)}>
      <p>给已刷入 BluFi 固件、等待配网的开发板供电，准备好首刷时显示的六位配对码。在本页连接 Device- 设备后即可选择 Wi-Fi。</p>
      <BluetoothSetup />
    </Dialog>}
  </div>
}
