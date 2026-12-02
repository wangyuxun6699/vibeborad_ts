import { useCallback, useEffect, useRef, useState } from 'react'
import { createOwnerKey, getOwnerKey, listDevices, loadCatalog, pairingStatus, startPairing, vendorFirmware } from './client'
import { fleetProject, projectUrl } from '../store/catalog.js'
import UsbConnectionInfo from '../components/UsbConnectionInfo.jsx'
import WorkspaceHeader from '../components/WorkspaceHeader.jsx'
import DeviceConsole from './DeviceConsole.jsx'
import WifiSetup from './WifiSetup.jsx'
import { flashStarter, provisionPan, requestPort, usbUnavailable } from './usb'
import { validateEspWifi } from './espNvs'
import { verifyWifiConnection } from './wifiScan.js'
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

function AddDevice({ onClose, onComplete, initialBoard }) {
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
  const [wifiProof, setWifiProof] = useState(null)
  const [scanning, setScanning] = useState(false)
  const wifiPort = useRef(null)
  const verification = useRef(null)
  const pairing = useRef(null)
  const deviceName = useRef('')
  const board = catalog.find(item => item.id === selected)
  const busy = phase === 'flash' || phase === 'provision' || phase === 'verify'
  const serialIssue = usbUnavailable()
  const updateWifiPort = useCallback(next => {
    if (wifiPort.current === next) return
    wifiPort.current = next
    setWifiProof(null)
    setError('')
  }, [])

  function invalidateWifi() {
    setWifiProof(null)
    setError('')
  }

  useEffect(() => () => verification.current?.abort(), [])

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
      if (Date.now() - started > 90_000) {
        setError(board.transport === 'wifi' ? '还没收到设备回报。请确认 Wi-Fi 可用，重启板子后再检查。'
          : '还没收到设备回报。请确认手机仍已连接 sifli_pan，并能访问互联网。')
        setPhase('retry')
      } else timer = setTimeout(refresh, 2500)
    }
    void refresh()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [phase, board, onComplete])

  async function preparePairing() {
    if (!pairing.current || Date.now() - pairing.current.created > 13 * 60_000) {
      const key = createOwnerKey()
      pairing.current = { key, ...(await startPairing(key, board.id, deviceName.current)), created: Date.now() }
    }
    return pairing.current
  }

  async function add(event) {
    event.preventDefault()
    if (busy || scanning || serialIssue) return
    const form = new FormData(event.currentTarget)
    const ssid = form.get('ssid')
    const password = form.get('password')
    const wifi = board.transport === 'wifi'
    const proof = wifiProof && wifiProof.port.connected !== false && wifiProof.ssid === ssid && wifiProof.password === password
      ? wifiProof : null
    setError('')
    if (wifi && !proof) {
      setWifiProof(null)
      const controller = new AbortController()
      verification.current = controller
      try {
        validateEspWifi(ssid, password)
        setPhase('verify')
        const selectedPort = wifiPort.current && wifiPort.current.connected !== false
          ? wifiPort.current : await requestPort(board)
        controller.signal.throwIfAborted()
        updateWifiPort(selectedPort)
        const hardwareId = await verifyWifiConnection(selectedPort, board.id, ssid, password, controller.signal)
        setWifiProof({ port: selectedPort, hardwareId, ssid, password })
      } catch (err) {
        if (!controller.signal.aborted) {
          setError(err.name === 'NotFoundError' ? '已取消串口选择。' :
            err.name === 'NetworkError' ? '串口连接失败，请重新插拔开发板后重试。' : err.message)
        }
      } finally {
        verification.current = null
        if (!controller.signal.aborted) setPhase('form')
      }
      return
    }
    deviceName.current = String(form.get('name') || '').trim() || board.name
    pairing.current = null
    setProgress(null)
    setPort(null)
    setHardware(null)
    setPhase('flash')
    try {
      const selectedPort = proof?.port || await requestPort(board)
      setPort(selectedPort)
      const pending = await preparePairing()
      if (wifi) {
        const result = await flashStarter({ board, port: selectedPort, pairing: pending, ssid, password,
          wifiHardwareId: proof.hardwareId,
          onProgress: setProgress, onHardware: setHardware })
        setWifiProof(null)
        if (!result.automaticReset) setError('固件和 Wi-Fi 已写入，请按一下板上的 RESET。')
        setPhase('wait')
      } else {
        if (board.browserFlash) await flashStarter({ board, port: selectedPort, onProgress: setProgress })
        setPhase('pan')
      }
    } catch (err) {
      if (wifi) setWifiProof(null)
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

  return <Dialog title="通过 USB 添加设备" busy={busy} onCancel={onClose}>
    {loading ? <p role="status">正在读取 Spark 上的首刷固件…</p> : !board
      ? <button type="button" onClick={() => { setLoading(true); setError(''); setCatalogRetry(value => value + 1) }}>重新读取</button>
      : <form onSubmit={add} hidden={phase !== 'form' && phase !== 'verify'}>
        <fieldset className="fleet-form" disabled={phase !== 'form'}>
          <label>开发板型号<select value={selected} onChange={event => {
            setSelected(event.target.value)
            wifiPort.current = null
            setWifiSsid('')
            setScanning(false)
            invalidateWifi()
          }}>
            {['wifi', 'pan'].map(transport => <optgroup key={transport} label={transport === 'wifi' ? 'ESP · Wi-Fi' : 'SiFli · 蓝牙 PAN'}>
              {catalog.filter(item => item.transport === transport).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </optgroup>)}
          </select></label>
          <label>设备名称<input name="name" maxLength={48} placeholder={board.name} /></label>
          {board.transport === 'wifi' ? <WifiSetup key={board.id} board={board} serialIssue={serialIssue}
            portRef={wifiPort} ssid={wifiSsid} setSsid={value => { setWifiSsid(value); invalidateWifi() }}
            onPort={updateWifiPort} onScan={setScanning} onPasswordChange={invalidateWifi} /> : <>
            <p>黄山派通过手机的蓝牙网络共享联网。插上 USB 数据线，烧录后在手机上配对 sifli_pan。</p>
            {!board.browserFlash && <label className="fleet-check">
              <input type="checkbox" required /> 已用思澈工具通过 USB 烧录 Spark 提供的首刷包
              <a href={vendorFirmware(board)} download>下载这个型号的首刷包</a>
            </label>}
            {board.browserFlash && <p>烧录会替换板上的固件。</p>}
          </>}
          {serialIssue && <p>{serialIssue}</p>}
          {wifiProof && <p className="fleet-wifi-confirmed" role="status">Wi-Fi 验证通过，开发板已获取 IP。烧录会替换板上的固件和配网。</p>}
          <button className="fleet-primary" disabled={Boolean(serialIssue) || scanning || (board.transport === 'wifi' && !wifiSsid)}>
            {board.transport === 'wifi' ? (wifiProof ? '开始烧录' : '验证 Wi-Fi')
              : board.browserFlash ? '选择串口并烧录' : '选择串口并添加'}
          </button>
        </fieldset>
        {phase === 'verify' && <p role="status">正在验证 Wi-Fi。若浏览器弹出串口列表，请选择开发板。</p>}
      </form>}
    {phase !== 'form' && phase !== 'verify' && <UsbConnectionInfo board={board.name} port={port} hardware={hardware} />}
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
      <p>等待板子联网并向 Spark 报到…</p>
      {phase === 'retry' && <div className="fleet-actions">
        <button className="fleet-primary" onClick={() => { setError(''); setPhase('wait') }}>继续检查</button>
        {board.transport === 'wifi' && <button type="button" onClick={() => { setError(''); setPhase('form') }}>修改 Wi-Fi 并重试</button>}
      </div>}
    </div>}
    {error && <p className="fleet-error" role="alert">{error}</p>}
  </Dialog>
}

export default function FleetPage({ addBoard }) {
  const [devices, setDevices] = useState([])
  const [refresh, setRefresh] = useState(0)
  const [adding, setAdding] = useState(Boolean(addBoard))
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
    setAdding(false)
    setRefresh(value => value + 1)
  }, [])

  return <div className="fleet-shell">
    <WorkspaceHeader current="workbench" />
    <main className="fleet-main">
      <div className="fleet-heading"><h1>我的设备</h1>
        <button className="fleet-primary" onClick={() => { setNotice(''); setAdding(true) }}>添加设备</button>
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
    {adding && <AddDevice initialBoard={addBoard} onClose={() => setAdding(false)} onComplete={addComplete} />}
  </div>
}
