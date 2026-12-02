import { useEffect, useState } from 'react'
import PlatformInstaller from '../platform/presentation/StorePage.tsx'
import FleetInstaller from './FleetInstaller.jsx'
import UsbInstaller from './UsbInstaller.jsx'
import { groupProjects, projectUrl } from './catalog.js'
import { listProjectPackages } from './projectPackages.js'
import '../platform/presentation/StorePage.css'

function ProjectDetail({ project, group, platformProps, onlinePending }) {
  const [busy, setBusy] = useState(false)
  const boardId = project.fleetBoard || (group.id === 'szpi_esp32s3' ? group.id : group.id === 'huangshan_pi_sf32lb52' ? 'sf32lb52-lchspi-ulp' : '')
  const useFleet = Boolean(boardId && project.update)

  return <>
    <a className="store-back" href={projectUrl(group.id)} aria-disabled={busy || undefined}
      onClick={event => { if (busy) event.preventDefault() }}>← 返回 {group.name} 例程</a>
    <header className="store-project-heading">
      <p>{group.name}{group.stack && ` · ${group.stack}`}</p>
      <h1>{project.title}</h1>
      <p>{project.summary}</p>
      {project.source && <a href={project.source} target="_blank" rel="noreferrer">例程出处 ↗</a>}
    </header>
    {project.packageUrl && <section className="store-delivery"><h2>工程文件</h2>
      <p>{project.sourceFiles} 个源码、配置和资源文件。</p>
      <a className="store-button" href={project.packageUrl} download>下载项目 ZIP</a></section>}
    {project.usb && <section className="store-delivery" aria-labelledby="store-usb-title">
      <h2 id="store-usb-title">USB 烧录</h2>
      {project.usb === 'pair' ? <>
        <p>首次使用时，通过 USB 安装此板型的最小固件并添加设备。设备上线后回来选择 OTA。</p>
        <a className="store-button" href={`?view=workbench&add=${boardId}`}>USB 首刷并添加设备</a>
      </> : project.usb === 'aura' ? <>
        <p>Aura 应用可以下载后通过 USB / ADB 安装到已配置的板卡。</p>
        <a className="store-button" href="?view=local">打开 Aura 安装说明</a>
      </> : <>
        <UsbInstaller project={project} board={group.name} fleetBoardId={boardId} onBusy={setBusy} />
        {boardId && <p>{project.update ? '已添加设备默认刷入带 Spark OTA 的版本，保留网络和配对配置。'
          : '本例程使用独立固件。若要恢复 Spark OTA，请在硬件工作台通过 USB 重新添加设备。'}</p>}
      </>}
    </section>}
    <section className="store-delivery" aria-labelledby="store-ota-title" inert={busy ? '' : undefined}>
      <h2 id="store-ota-title">OTA 更新</h2>
      {useFleet && <FleetInstaller project={project} boardId={boardId} />}
      {project.platformApp && (useFleet ? <details><summary>使用平台账号登记的设备</summary>
        <PlatformInstaller {...platformProps} boardId={group.id} app={project.platformApp} />
      </details> : <PlatformInstaller {...platformProps} boardId={group.id} app={project.platformApp} />)}
      {!useFleet && !project.platformApp && <p>{project.platformId
        ? onlinePending ? '正在读取 OTA 目录…' : '暂未读到平台 OTA 版本。'
        : project.otaNote || '此例程目前通过 USB 烧录。'}</p>}
    </section>
  </>
}

function installMethods(project) {
  if (project.packageUrl) return project.update ? '项目 ZIP · OTA 更新' : '源码 ZIP'
  if (project.update) return project.usb === 'pair' ? 'USB 首刷 · OTA 更新' : project.usb ? 'USB 烧录 · OTA 更新' : 'OTA 更新'
  if (project.usb === 'aura') return 'USB / ADB · OTA 更新'
  return project.usb ? 'USB 烧录' : 'OTA 更新'
}

export default function BoardStore({ store, model, projectId, ...platformProps }) {
  const [online, setOnline] = useState([])
  const [packages, setPackages] = useState([])
  const [packageStatus, setPackageStatus] = useState('loading')
  const [onlineStatus, setOnlineStatus] = useState('loading')
  const [refresh, setRefresh] = useState(0)
  const [query, setQuery] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    listProjectPackages(controller.signal).then(rows => {
      if (!controller.signal.aborted) { setPackages(rows); setPackageStatus('ready') }
    }).catch(() => { if (!controller.signal.aborted) setPackageStatus('error') })
    store.listApps(controller.signal).then(apps => {
      if (!controller.signal.aborted) { setOnline(apps); setOnlineStatus('ready') }
    }).catch(() => {
      if (!controller.signal.aborted) setOnlineStatus('error')
    })
    return () => controller.abort()
  }, [store, refresh])

  const groups = groupProjects(online, packages)
  const group = groups.find(board => board.id === model) || groups[0]
  const project = group.projects.find(item => item.id === projectId)
  const search = query.trim().toLowerCase()
  const results = group.projects.filter(item => [item.title, item.summary, item.id, item.keywords].join(' ').toLowerCase().includes(search))
  const installer = { ...platformProps, store }
  return <main className="store-page">
    <div className={`store-inner${project ? ' store-detail' : ''}`}>
      {project ? <ProjectDetail key={project.id} project={project} group={group} platformProps={installer} onlinePending={onlineStatus === 'loading'} /> : <>
        <header className="store-heading store-toolbar"><div><h1>应用商店</h1><p>按开发板查找例程和社区项目。</p></div>
          <a className="store-button" href="?view=store&import=1">导入本地工程</a></header>
        <div className="store-layout">
          <nav className="store-models" aria-label="开发板型号">
            {groups.map(board => <a key={board.id} href={projectUrl(board.id)} aria-current={board.id === group.id ? 'page' : undefined}>
              <strong>{board.name}</strong>{board.stack && <span>{board.stack}</span>}
            </a>)}
          </nav>
          <section className="store-catalog" aria-labelledby="store-catalog-title">
            <div className="store-toolbar">
              <h2 id="store-catalog-title">{group.name}</h2>
              <input type="search" aria-label="搜索本板例程" value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索本板例程" />
            </div>
            {projectId && onlineStatus !== 'loading' && packageStatus !== 'loading' && <p className="store-notice" role="status">没有找到该项目，可以从下方选择同板型例程。</p>}
            {installer.initialInstallation && <section className="store-delivery" aria-label="查看安装记录"><h2>查看安装记录</h2>
              <PlatformInstaller {...installer} app={null} />
            </section>}
            {results.length ? <div className="store-apps">{results.map(item => <a className="store-app" key={item.id} href={projectUrl(group.id, item.id)}>
              <h3>{item.title}</h3><p>{item.summary}</p><span className="store-method">{installMethods(item)} <span aria-hidden="true">→</span></span>
            </a>)}</div> : <p className="store-notice">没有匹配的例程。</p>}
          </section>
        </div>
      </>}
      {(onlineStatus === 'error' || packageStatus === 'error') && <p className="store-notice store-catalog-status" role="status">
        {onlineStatus === 'error' ? '在线 OTA 目录暂不可用。' : '社区项目暂不可用。'} <button type="button"
        onClick={() => { setOnlineStatus('loading'); setPackageStatus('loading'); setRefresh(value => value + 1) }}>重试读取</button></p>}
    </div>
  </main>
}
