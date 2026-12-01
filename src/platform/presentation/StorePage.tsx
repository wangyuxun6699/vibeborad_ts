import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { createInstallAction, isFinalStatus } from '../application/storefront.ts'
import type { Installation, InstallStatus, PlayerSession, StoreApp, Storefront } from '../application/storefront.ts'
import './StorePage.css'

interface Props {
  store: Storefront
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

export default function StorePage({ store, newRequestId, initialInstallation, rememberInstallation }: Props) {
  const [catalog, setCatalog] = useState<StoreApp[] | null>(null)
  const [catalogError, setCatalogError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [query, setQuery] = useState('')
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

  useEffect(() => {
    const controller = new AbortController()
    setCatalog(null)
    setCatalogError('')
    store.listApps(controller.signal).then(apps => {
      if (!controller.signal.aborted) setCatalog(apps)
    }).catch(err => {
      if (!controller.signal.aborted) setCatalogError(message(err))
    })
    return () => controller.abort()
  }, [store, refresh])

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
      setDeviceId(next.devices.length === 1 ? next.devices[0].id : '')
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

  const device = session?.devices.find(item => item.id === deviceId)
  const search = query.trim().toLowerCase()
  const apps = catalog?.filter(app => [app.title, app.summary, ...app.boards].join(' ').toLowerCase().includes(search))
  return <main className="store-page">
    <div className="store-inner">
      <header className="store-heading"><h1>应用商店</h1><p>发现适合你板卡的应用，直接安装到自己的设备。</p></header>
      <div className="store-layout">
        <section className="store-catalog" aria-labelledby="store-catalog-title">
          <div className="store-toolbar">
            <h2 id="store-catalog-title">在线应用</h2>
            <input type="search" aria-label="搜索在线应用" value={query} onChange={e => setQuery(e.target.value)} placeholder="搜索应用或板型" />
            <button onClick={() => setRefresh(value => value + 1)}>刷新目录</button>
          </div>
          {catalogError ? <p className="store-notice" role="alert">{catalogError}</p>
            : !apps ? <p className="store-notice" role="status">正在读取在线目录…</p>
            : apps.length === 0 ? <p className="store-notice">{search ? '没有匹配的应用。' : '平台暂未发布应用。'}</p>
            : <div className="store-apps">{apps.map(app => {
              const compatible = !device || app.boards.includes(device.boardId)
              return <article className="store-app" key={app.id}>
                <h3>{app.title}</h3><p>{app.summary}</p>
                <p className="store-boards">支持板型　{app.boards.join(' · ') || '暂无可安装版本'}</p>
                <button className="store-primary" disabled={!device || !compatible || Boolean(submitting)}
                  onClick={() => requestInstall(app.id)} aria-label={'安装 ' + app.title}>
                  {submitting === app.id ? '正在提交…' : !compatible ? '当前设备不兼容' : '安装到我的设备'}
                </button>
              </article>
            })}</div>}
          {installError && <p className="store-notice" role="alert">{installError}</p>}
        </section>
        <aside className="store-account" aria-labelledby="store-device-title">
          <h2 id="store-device-title">我的设备</h2>
          {session ? <>
            {session.devices.length > 0 ? <label>安装目标<select value={deviceId} disabled={Boolean(submitting)}
              onChange={e => { setDeviceId(e.target.value); setInstallError('') }}>
              <option value="">选择设备</option>
              {session.devices.map(device => <option key={device.id} value={device.id}>{device.name} · {device.boardId}</option>)}
            </select></label> : <p>此账号还没有已绑定的设备。</p>}
            <button onClick={disconnect}>断开账号</button>
          </> : <form onSubmit={connect}>
            <label>账号访问令牌<input type="password" ref={tokenInput} autoComplete="off" spellCheck={false} required /></label>
            <p>使用内测账号的访问令牌连接设备，令牌仅在当前页面有效。</p>
            <button className="store-primary" disabled={connecting}>{connecting ? '正在连接…' : '连接账号'}</button>
            {accountError && <p role="alert">{accountError}</p>}
          </form>}
          {receipts.length > 0 && <section className="store-history"><h2>安装进度</h2>
            {session ? receipts.map(item => <InstallationReceipt key={item.id} id={item.id} initial={item.initial} session={session}
              title={catalog?.find(app => app.id === item.initial?.appId)?.title} />) : <p>连接原账号后可继续查看这次安装。</p>}
          </section>}
        </aside>
      </div>
    </div>
  </main>
}
