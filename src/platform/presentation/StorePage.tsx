import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { createInstallAction, isFinalStatus } from '../application/storefront.ts'
import type { Installation, InstallStatus, PlayerSession, StoreApp, Storefront } from '../application/storefront.ts'
import './StorePage.css'

interface Props {
  store: Storefront
  app: StoreApp | null
  boardId?: string
  newRequestId: () => string
  initialInstallation: string | null
  rememberInstallation: (id: string | null) => void
}

const labels: Record<InstallStatus, string> = {
  queued: '等待设备领取', claimed: '设备已领取', downloading: '正在下载', starting: '正在启动',
  succeeded: '设备已确认启动', failed: '安装失败', rolled_back: '设备已回退',
}

function message(error: unknown) {
  return error instanceof Error ? error.message : '操作失败，请重试。'
}

function InstallationReceipt({ id, initial, session, title }: {
  id: string; initial: Installation | null; session: PlayerSession; title?: string
}) {
  const [record, setRecord] = useState(initial)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const complete = record !== null && isFinalStatus(record.status)

  useEffect(() => {
    if (complete) return
    const controller = new AbortController()
    let timeout: ReturnType<typeof setTimeout>
    async function update() {
      try {
        const next = await session.readInstallation(id, controller.signal)
        if (controller.signal.aborted) return
        setRecord(next)
        setError('')
        if (!isFinalStatus(next.status)) timeout = setTimeout(update, 3000)
      } catch (err) {
        if (!controller.signal.aborted) setError(message(err))
      }
    }
    void update()
    return () => { controller.abort(); clearTimeout(timeout) }
  }, [id, session, retry, complete])

  const device = session.devices.find(item => item.id === record?.deviceId)
  return <article className="store-receipt">
    <div><strong>{title || record?.appId || '安装记录'}</strong>
      {record && <span>{device?.name || record.deviceId} · v{record.version}</span>}
    </div>
    <p role="status">{record ? labels[record.status] : '正在读取安装记录…'}</p>
    {record?.status === 'queued' && <small>设备联网后会领取任务。</small>}
    {record?.error && <p>{record.error}</p>}
    {error && <div role="alert">{error} <button onClick={() => setRetry(count => count + 1)}>重试读取</button></div>}
  </article>
}

export default function StorePage({ store, app, boardId, newRequestId, initialInstallation, rememberInstallation }: Props) {
  const [session, setSession] = useState<PlayerSession | null>(null)
  const [deviceId, setDeviceId] = useState('')
  const [connecting, setConnecting] = useState(false)
  const [accountError, setAccountError] = useState('')
  const [installError, setInstallError] = useState('')
  const [submitting, setSubmitting] = useState('')
  const [receipts, setReceipts] = useState<{id: string; initial: Installation | null}[]>(
    () => initialInstallation ? [{id: initialInstallation, initial: null}] : [],
  )
  const tokenInput = useRef<HTMLInputElement>(null)
  const accountRequest = useRef<AbortController | null>(null)
  const installRequest = useRef<AbortController | null>(null)
  const install = useMemo(() => session ? createInstallAction(session, newRequestId) : null, [session, newRequestId])

  useEffect(() => () => { accountRequest.current?.abort(); installRequest.current?.abort() }, [])

  async function connect(event: FormEvent) {
    event.preventDefault()
    const token = tokenInput.current?.value.trim()
    if (!token || accountRequest.current) return
    const controller = new AbortController()
    accountRequest.current = controller
    setConnecting(true)
    setAccountError('')
    try {
      const next = await store.connect(token, controller.signal)
      if (controller.signal.aborted) return
      if (tokenInput.current) tokenInput.current.value = ''
      setSession(next)
      const compatible = next.devices.filter(device => device.boardId === boardId)
      setDeviceId(compatible.length === 1 ? compatible[0].id : '')
    } catch (err) {
      if (!controller.signal.aborted) setAccountError(message(err))
    } finally {
      if (!controller.signal.aborted) { accountRequest.current = null; setConnecting(false) }
    }
  }

  function disconnect() {
    installRequest.current?.abort()
    installRequest.current = null
    setSession(null)
    setDeviceId('')
    setSubmitting('')
    setInstallError('')
    setReceipts([])
    rememberInstallation(null)
  }

  async function requestInstall(appId: string) {
    if (!install || !deviceId || installRequest.current) return
    const controller = new AbortController()
    installRequest.current = controller
    setSubmitting(appId)
    setInstallError('')
    try {
      const record = await install(appId, deviceId, controller.signal)
      if (controller.signal.aborted) return
      setReceipts(previous => [{ id: record.id, initial: record }, ...previous.filter(item => item.id !== record.id)])
      rememberInstallation(record.id)
    } catch (err) {
      if (!controller.signal.aborted) setInstallError(message(err))
    } finally {
      if (!controller.signal.aborted) { installRequest.current = null; setSubmitting('') }
    }
  }

  const devices = session?.devices.filter(device => device.boardId === boardId) ?? []
  return <div className="store-account">
    {session ? <>
      {app && (devices.length ? <label>安装目标<select value={deviceId} disabled={Boolean(submitting)}
        onChange={e => { setDeviceId(e.target.value); setInstallError('') }}>
        <option value="">选择设备</option>
        {devices.map(device => <option key={device.id} value={device.id}>{device.name}</option>)}
      </select></label> : <p>这个账号没有匹配此项目板型的设备。</p>)}
      <div className="store-actions">
        {app && <button className="store-primary" disabled={!deviceId || Boolean(submitting)} onClick={() => requestInstall(app.id)}
          aria-label={'安装 ' + app.title}>{submitting ? '正在提交…' : '发布 OTA 更新'}</button>}
        <button onClick={disconnect}>断开账号</button>
      </div>
    </> : <form onSubmit={connect}>
      <label>账号访问令牌<input type="password" ref={tokenInput} autoComplete="off" spellCheck={false} required /></label>
      <p>仅已通过平台账号登记的设备需要令牌。</p>
      <button className="store-primary" disabled={connecting}>{connecting ? '正在连接…' : '连接账号'}</button>
      {accountError && <p role="alert">{accountError}</p>}
    </form>}
    {installError && <p role="alert">{installError}</p>}
    {receipts.length > 0 && <section className="store-history"><h3>安装进度</h3>
      {session ? receipts.map(item => <InstallationReceipt key={item.id} id={item.id} initial={item.initial} session={session}
        title={app?.title} />) : <p>连接原账号后可继续查看这次安装。</p>}
    </section>}
  </div>
}
