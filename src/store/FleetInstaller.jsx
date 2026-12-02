import { useEffect, useState } from 'react'
import { getOwnerKey, listDevices, publishProjectRelease } from '../fleet/client.js'

const states = { online: '在线', offline: '离线', updating: '待更新', failed: '更新失败' }
const espSteps = ['Spark 发布', '设备领取', '下载并写入', '重启确认']
const panSteps = ['Spark 发布', '设备领取', 'PAN 更新和重启确认']

function compareVersions(a, b) {
  const left = a.split('.').map(Number)
  const right = b.split('.').map(Number)
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2]
}

function isTargetRelease(device, version, projectId) {
  return device?.desiredVersion === version && (device.desiredProjectId ?? device.pendingProjectId) === projectId
}

function runningTarget(device, version, projectId) {
  return device?.version === version && device.projectId === projectId && (device.projectSource !== 'usb' || device.usbBootConfirmed)
}

function UpdateProgress({ device, version, tracking, submitting, error, replaced, pan }) {
  const steps = pan ? panSteps : espSteps
  const stage = tracking ? device.updateStage ?? 'queued' : 'confirmed'
  const failed = Boolean(tracking && device.status === 'failed')
  const statesByStage = {
    queued: [1, 'Spark 已发布固件，等待设备联网领取。'],
    claimed: [2, pan ? '设备已领取。等待黄山派通过蓝牙 PAN 更新并回报启动版本。'
      : '设备已领取，等待确认开始下载。'],
    downloading: [2, '设备正在下载并写入固件。'],
    starting: [steps.length - 1, '固件已写入，等待设备重启并通过启动检查。'],
    confirmed: [steps.length, '设备已启动并确认版本 ' + version],
  }
  const [current, message] = submitting === 'publishing' ? [0, 'Spark 正在校验固件并创建更新任务…']
    : submitting === 'checking' ? [0, '正在核对 Spark 是否已创建更新任务…']
    : error ? [0, error]
    : replaced ? [1, '此发布已被该设备的新任务替代。']
    : statesByStage[stage] ?? statesByStage.queued
  const issue = Boolean(error || replaced || failed)

  return <div className="store-ota-progress" aria-label="OTA 发布进度">
    <div className="store-ota-heading"><strong>OTA 发布进度</strong><span>{device?.name} · v{version}</span></div>
    <ol className="store-ota-steps">
      {steps.map((step, index) => <li key={step} aria-current={index === current ? 'step' : undefined}
        data-state={index < current ? 'complete' : index === current ? issue ? 'issue' : 'current' : 'upcoming'}>
        <span aria-hidden="true">{index < current ? '✓' : index + 1}</span>{step}
      </li>)}
    </ol>
    {failed && !submitting ? <div role="alert">更新失败。{device.failure || '设备未能确认目标版本。'}</div>
      : <p role={issue ? 'alert' : 'status'}>{message}</p>}
    {tracking && !failed && stage !== 'confirmed' && stage !== 'queued' && device.status === 'offline' &&
      <p>设备暂时离线，等待下一次回报。</p>}
    {!submitting && !error && <a href="?view=workbench">到硬件工作台查看设备</a>}
  </div>
}

export default function FleetInstaller({ project, boardId }) {
  const [key] = useState(getOwnerKey)
  const [devices, setDevices] = useState(null)
  const [selected, setSelected] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [submitting, setSubmitting] = useState('')
  const [receipt, setReceipt] = useState(false)
  const [readError, setReadError] = useState('')
  const [publishError, setPublishError] = useState('')
  const matching = devices?.filter(device => device.boardId === boardId) || []
  const deviceId = selected || (matching.length === 1 ? matching[0].id : '')
  const device = matching.find(item => item.id === deviceId)
  const version = project.update.version
  const tracking = isTargetRelease(device, version, project.id)
  const confirmed = runningTarget(device, version, project.id)
  const replaced = Boolean(receipt && !tracking && !confirmed)
  const busy = Boolean(submitting)
  const poll = tracking && !confirmed && device.status !== 'failed'
  const pan = boardId.startsWith('sf32')
  const standalone = device?.projectSource === 'usb' && !device.usbOtaVersion
  const blockedVersion = pan && device && (compareVersions(device.usbOtaVersion ?? device.version, version) >= 0 ||
    device.desiredVersion && compareVersions(device.desiredVersion, version) > 0)

  useEffect(() => {
    if (!key || busy) return
    const controller = new AbortController()
    let timer
    async function update() {
      try {
        const result = await listDevices(key, AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]))
        if (controller.signal.aborted) return
        setDevices(result.devices)
        setReadError('')
      } catch (error) {
        if (controller.signal.aborted) return
        setReadError(error.message)
      }
      if (poll) timer = setTimeout(update, 3000)
    }
    void update()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [key, refresh, busy, poll])

  async function publish(event) {
    event.preventDefault()
    if (!device || busy || standalone || blockedVersion || tracking || confirmed) return
    setPublishError('')
    setReceipt(false)
    setSubmitting('publishing')
    try {
      const release = await publishProjectRelease(key, device.id, project.id, version, AbortSignal.timeout(12000))
      setDevices(current => current.map(item => item.id === device.id && item.desiredReleaseId !== release.id ? {
        ...item, desiredReleaseId: release.id, desiredProjectId: project.id, desiredVersion: release.version, updateStage: 'queued',
        status: item.status === 'offline' ? 'offline' : 'updating', failure: null,
      } : item))
      setReceipt(true)
    } catch (error) {
      setSubmitting('checking')
      const refreshed = await listDevices(key, AbortSignal.timeout(5000)).catch(() => null)
      if (refreshed) setDevices(refreshed.devices)
      const found = refreshed?.devices.find(item => item.id === device.id)
      if (isTargetRelease(found, version, project.id) || runningTarget(found, version, project.id)) {
        setReceipt(true)
      } else {
        setPublishError(error.name === 'TimeoutError' || error.name === 'AbortError' || error instanceof TypeError
          ? '发布结果暂未确认。可在硬件工作台查看设备，或重试发布同一版本。'
          : error.message)
      }
    } finally { setSubmitting('') }
  }

  return <>
    <p>{project.packageUrl ? '项目版本' : '内置版本'} <strong>{project.update.version}</strong>。选择设备后即可发布，板子重启后会回报运行版本。</p>
    {readError && <p role="alert">{readError} <button type="button" onClick={() => setRefresh(value => value + 1)}>重试</button></p>}
    {key && !devices && !readError && <p role="status">正在读取已添加设备…</p>}
    {(!key || devices && !matching.length) && <p>还没有在此浏览器添加的同型号设备。 <a href={`?view=workbench&add=${encodeURIComponent(boardId)}`}>通过 USB 添加设备</a></p>}
    {matching.length > 0 && <form className="store-form" onSubmit={publish}>
      <label>OTA 目标设备<select value={deviceId} disabled={busy} required onChange={event => {
        setSelected(event.target.value); setPublishError(''); setReceipt(false)
      }}>
        <option value="" disabled>选择设备</option>
        {matching.map(item => <option key={item.id} value={item.id}>{item.name} · {item.version} · {states[item.status]}</option>)}
      </select></label>
      {standalone && <p>这台设备已写入独立固件。<a href={`?view=workbench&add=${boardId}`}>通过 USB 恢复 OTA</a>后再更新。</p>}
      {!standalone && blockedVersion && !tracking && !confirmed && <p>请为这台设备选择比当前运行版本和待更新版本更高的固件。</p>}
      <button className="store-primary" disabled={!device || busy || standalone || Boolean(blockedVersion) || tracking || confirmed}>
        {submitting === 'checking' ? '正在核对…' : busy ? '正在发布…' : '发布 OTA 更新'}
      </button>
    </form>}
    {(busy || tracking || confirmed || publishError || replaced) && <UpdateProgress device={device} version={version}
      tracking={tracking} submitting={submitting} error={publishError} replaced={replaced} pan={pan} />}
  </>
}
