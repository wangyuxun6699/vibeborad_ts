import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import UsbConnectionInfo from '../components/UsbConnectionInfo.jsx'
import { getOwnerKey, listDevices, matchUsbDevice, recordUsbFlash } from '../fleet/client.js'
import { chooseProjectUsb, usbUnavailable, writeProjectOverUsb } from './usb.js'

const instructions = {
  xiao: '接上 USB 数据线，快速双击板上的 RESET，再选择引导串口。',
  dk: '接板卡的原生 USB 口，双击 RESET，再选择 PCA10056 的 UF2 引导盘。',
  'pan-bundle': '接上黄山派板载 USB 转串口，再选择 CH340 串口。',
  'pan-compile': '接上板载 USB 转串口并选择 CH340。开始烧录后，Spark 会先编译例程。',
  'esp-compile': '接上板卡并选择串口。开始烧录后，Spark 会先编译例程。',
  'esp-bundle': '接上 USB 数据线，在浏览器弹窗中选择开发板串口。',
}

function UsbDialog({ project, board, fleetBoardId, onBusy, onDismiss }) {
  const dialog = useRef(null)
  const logViewport = useRef(null)
  const followLog = useRef(true)
  const [ownerKey] = useState(getOwnerKey)
  const [target, setTarget] = useState(null)
  const [phase, setPhase] = useState('idle')
  const [message, setMessage] = useState('')
  const [progress, setProgress] = useState(null)
  const [hardware, setHardware] = useState(null)
  const [log, setLog] = useState('')
  const [ownedDevices, setOwnedDevices] = useState(null)
  const [selectedDevice, setSelectedDevice] = useState('')
  const [standalone, setStandalone] = useState(false)
  const [deviceListError, setDeviceListError] = useState('')
  const [record, setRecord] = useState(null)
  const [recordError, setRecordError] = useState('')
  const [recorded, setRecorded] = useState(null)
  const busy = phase === 'selecting' || phase === 'writing' || phase === 'recording'
  const drive = project.usb === 'dk'
  const unavailable = usbUnavailable(project)
  const keepOta = Boolean(fleetBoardId && project.update && !standalone)
  const selectFleetDevice = Boolean(ownerKey && fleetBoardId.startsWith('sf32'))
  const requiresSelection = (keepOta && (!ownerKey || (selectFleetDevice && !selectedDevice))) ||
    (selectFleetDevice && (ownedDevices === null || (ownedDevices.length > 0 && !selectedDevice)))

  useEffect(() => {
    const element = dialog.current
    element.showModal()
    return () => element.close()
  }, [])

  useLayoutEffect(() => {
    const viewport = logViewport.current
    if (viewport && followLog.current) viewport.scrollTop = viewport.scrollHeight
  }, [log])

  useEffect(() => {
    if (!selectFleetDevice) return
    const controller = new AbortController()
    listDevices(ownerKey, AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]))
      .then(({ devices }) => {
        if (!controller.signal.aborted) {
          setOwnedDevices(devices.filter(item => item.boardId === fleetBoardId && item.projectRevision))
        }
      }).catch(() => {
        if (controller.signal.aborted) return
        setOwnedDevices([])
        setDeviceListError('暂时无法读取我的设备，可以继续烧录。')
      })
    return () => controller.abort()
  }, [selectFleetDevice, ownerKey, fleetBoardId])

  async function choose() {
    setTarget(null)
    setSelectedDevice('')
    setLog('')
    setHardware(null)
    setProgress(null)
    setPhase('selecting')
    setMessage('请在浏览器弹窗中选择烧录接口。')
    try {
      setTarget(await chooseProjectUsb(project))
      setPhase('ready')
      setMessage('已选中接口，请核对开发板后开始烧录。')
    } catch (error) {
      const cancelled = error.name === 'NotFoundError' || error.name === 'AbortError'
      setPhase(cancelled ? 'idle' : 'error')
      setMessage(cancelled ? '已取消选择，可以重新选择接口。' : error.message)
    }
  }

  async function saveRecord(flash, beforeReset = false) {
    setPhase('recording')
    setRecordError('')
    setMessage('烧录完成，正在同步当前项目…')
    try {
      const { device } = await recordUsbFlash(ownerKey, flash, AbortSignal.timeout(6000))
      setRecorded(device)
      setMessage(flash.otaVersion ? `已写入「${project.title}」。等待「${device.name}」重启联网并回报 ${flash.otaVersion}。`
        : `烧录完成。已将「${project.title}」记为「${device.name}」的当前项目。`)
    } catch (error) {
      setMessage('烧录完成。请在开发板重启后检查例程。')
      setRecordError('当前项目同步失败。' + (error.name === 'TimeoutError' ? 'Spark 响应超时。' : error.message))
    } finally { if (!beforeReset) setPhase('done') }
  }

  async function flash() {
    if (!target || busy || unavailable || requiresSelection || phase === 'done') return
    if (!drive && target.connected === false) {
      setTarget(null)
      setPhase('error')
      setMessage('选中的串口已断开，请接好开发板后重新选择。')
      return
    }
    setPhase('writing')
    onBusy(true)
    setProgress(null)
    setHardware(null)
    followLog.current = true
    setLog('')
    setRecordError('')
    setMessage('正在准备固件…')
    let device = ownedDevices?.find(item => item.id === selectedDevice)
    let hardwareId = null
    let associationError = ''
    const matchEsp = ownerKey && fleetBoardId === 'szpi_esp32s3'
    function makeReceipt() {
      return { boardId: fleetBoardId, deviceId: device.id, projectId: project.id, hardwareId,
        revision: device.projectRevision, flashId: crypto.randomUUID(), ...(keepOta && { otaVersion: project.update.version }) }
    }
    try {
      const result = await writeProjectOverUsb(project, target, {
        otaBoardId: keepOta ? fleetBoardId : '',
        onWritten: keepOta ? async () => {
          const receipt = makeReceipt()
          setProgress(100)
          setRecord(receipt)
          await saveRecord(receipt, true)
        } : undefined,
        onProgress: setProgress,
        onHardware: setHardware,
        onIdentity: matchEsp ? async identity => {
          if (!/^[0-9a-f]{12}$/.test(identity)) {
            if (keepOta) throw new Error('无法识别已添加的 ESP。请检查连接后重试。')
            associationError = '未能识别 USB 上的芯片，当前项目未更新。'
            return
          }
          hardwareId = identity
          try {
            const result = await matchUsbDevice(ownerKey, fleetBoardId, identity, AbortSignal.timeout(3000))
            device = result.device
            if (!device) associationError = '这块 ESP 未在当前浏览器添加，当前项目未更新。'
          } catch { associationError = '暂时无法匹配已添加的 ESP，当前项目未更新。' }
          if (keepOta && !device) throw new Error(associationError)
        } : undefined,
        onStatus(status) {
          const entry = status.trim()
          if (entry) setLog(previous => previous ? previous + '\n' + entry : entry)
        },
      })
      setProgress(100)
      if (keepOta) {
        setPhase('done')
        if (result?.automaticReset === false) setMessage('固件已写入。请按板上的 RESET，再等待设备联网回报。')
        return
      }
      if (device) {
        const receipt = makeReceipt()
        setRecord(receipt)
        await saveRecord(receipt)
        return
      }
      setPhase('done')
      setMessage('烧录完成。请在开发板重启后检查例程。')
      setRecordError(associationError)
    } catch (error) {
      setPhase('error')
      setMessage(error.message)
    } finally { onBusy(false) }
  }

  const selecting = drive ? '选择引导盘' : '选择串口'
  const status = phase === 'writing' && progress !== null ? '正在写入或校验固件，请保持连接。' : message
  return <dialog ref={dialog} className="store-dialog" aria-labelledby="store-usb-dialog-title"
    onCancel={event => { event.preventDefault(); if (!busy) onDismiss() }}>
    <header>
      <div><h2 id="store-usb-dialog-title">USB 烧录接口</h2><p>{project.title}</p></div>
      <button type="button" onClick={onDismiss} disabled={busy} aria-label="关闭烧录窗口">×</button>
    </header>
    <div className="store-usb-content">
      <UsbConnectionInfo board={board} port={drive ? null : target} drive={drive} directory={drive ? target : null} hardware={hardware} />
      {(phase === 'idle' && !message) && <p>{keepOta
        ? '接上已添加的开发板并选择串口。Spark 将提供带 OTA 接收器的例程固件。'
        : instructions[project.usb]}</p>}
      {fleetBoardId && project.update && phase !== 'done' && phase !== 'recording' && <label>烧录方式
        <select value={standalone ? 'standalone' : 'ota'} disabled={busy} onChange={event => {
          setStandalone(event.target.value === 'standalone')
          setSelectedDevice('')
        }}>
          <option value="ota">保留 Spark OTA</option>
          <option value="standalone">独立 USB 烧录</option>
        </select>
      </label>}
      {keepOta && !ownerKey && <p>先<a href={`?view=workbench&add=${fleetBoardId}`}>通过 USB 添加设备</a>，再回来安装例程。</p>}
      {fleetBoardId && !keepOta && phase !== 'done' && <p>独立固件会替换 Spark OTA 接收器。恢复远程更新时，请通过 USB 重新添加设备。</p>}
      {(status || unavailable) && <p role={phase === 'error' ? 'alert' : 'status'}>{status || unavailable}</p>}
      {target && selectFleetDevice && phase !== 'done' && phase !== 'recording' && <>
        {ownedDevices === null && <p role="status">正在读取我的设备…</p>}
        {deviceListError && <p role="status">{deviceListError}</p>}
        {keepOta && ownedDevices?.length === 0 && <p>请先<a href={`?view=workbench&add=${fleetBoardId}`}>添加这块黄山派</a>。</p>}
        {ownedDevices?.length > 0 && <label>关联到我的设备
          <select value={selectedDevice} disabled={busy} onChange={event => setSelectedDevice(event.target.value)}>
            <option value="" disabled>请选择正在连接的黄山派</option>
            {ownedDevices.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            {!keepOta && <option value="local">仅烧录，不关联设备</option>}
          </select>
        </label>}
      </>}
      {recordError && <p role="alert">{recordError}</p>}
      {(phase === 'writing' || progress !== null) && <div className="store-usb-progress">
        <div><span>烧录进度</span>{progress !== null && <strong>{progress}%</strong>}</div>
        <progress value={progress ?? undefined} max={100} aria-label="USB 烧录进度" />
      </div>}
      {log && <section className="store-usb-log" aria-labelledby="store-usb-log-title">
        <h3 id="store-usb-log-title">烧录日志</h3>
        <pre ref={logViewport} tabIndex={0} onScroll={event => {
          const { scrollHeight, scrollTop, clientHeight } = event.currentTarget
          followLog.current = scrollHeight - scrollTop - clientHeight <= 1
        }}>{log}</pre>
      </section>}
      <div className="store-actions">
        {phase === 'done' ? <>
          <button type="button" className="store-primary" onClick={onDismiss}>完成</button>
          {recordError && record && <button type="button" onClick={() => saveRecord(record)}>重试同步项目</button>}
          {recorded && <a className="store-button" href="?view=workbench">到硬件工作台查看设备</a>}
        </> : <>
          <button type="button" className={target ? undefined : 'store-primary'} disabled={busy || Boolean(unavailable)} onClick={choose}>
            {phase === 'selecting' ? '等待选择…' : target ? '重新' + selecting : selecting}
          </button>
          {target && <button type="button" className="store-primary" disabled={busy || requiresSelection} onClick={flash}>
            {phase === 'recording' ? '正在同步…' : phase === 'writing' ? '正在烧录…' : phase === 'error' ? '重试烧录' : '开始烧录'}
          </button>}
        </>}
      </div>
    </div>
  </dialog>
}

export default function UsbInstaller({ project, board, fleetBoardId, onBusy }) {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" className="store-primary" onClick={() => setOpen(true)} aria-haspopup="dialog">
      USB 烧录
    </button>
    {open && <UsbDialog project={project} board={board} fleetBoardId={fleetBoardId} onBusy={onBusy} onDismiss={() => setOpen(false)} />}
  </>
}
