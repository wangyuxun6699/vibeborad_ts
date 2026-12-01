import { useState } from 'react'
import BoardBasePanel from './BoardBasePanel'
import catalog from 'virtual:aura-catalog'
import './AuraWorkspace.css'

const base = import.meta.env.BASE_URL
const updater = 'python3 /userdata/vibeboard/runtime/update_app.py'
export default function AuraWorkspace({ boardPicker }) {
  const [query, setQuery] = useState('')
  const text = query.toLowerCase().trim()
  const results = catalog.filter(app => [app.name, app.description, app.boardId, 'Luckfox Aura RV1126B'].join(' ').toLowerCase().includes(text))
  return (
    <main className="aura-workspace">
      <div className="aura-inner">
        <header className="aura-heading workspace-heading">
          <div><h1>Aura 本地体验</h1><p>试玩随项目提供的应用，下载应用包或查看手动安装步骤。</p></div>
          {boardPicker}
        </header>
        <BoardBasePanel boardId="rv1126b-aura" />
        <div className="aura-catalog-tools">
          <h2>兼容应用 <span>{results.length}</span></h2>
          <input type="search" aria-label="搜索应用" placeholder="搜索应用或开发板" value={query} onChange={e => setQuery(e.target.value)} />
        </div>
        {results.map(release => <AppRelease key={release.id} release={release} />)}
        {!results.length && <div className="aura-empty"><p>{query ? '没有匹配的应用' : '暂无已发布应用'}</p>
          {query && <button onClick={() => setQuery('')}>清除搜索</button>}</div>}
      </div>
    </main>
  )
}

function Command({ value }) {
  const [message, setMessage] = useState('')
  async function copy() {
    try { await navigator.clipboard.writeText(value); setMessage('已复制') }
    catch { setMessage('请选择下方命令并复制') }
  }
  return <div className="aura-command">
    <div><button onClick={copy}>复制命令</button><span role="status">{message}</span></div>
    <pre tabIndex={0}>{value}</pre>
  </div>
}

function AppRelease({ release }) {
  const packageUrl = new URL(base + release.path, document.baseURI)
  const online = packageUrl.protocol === 'https:'
  const source = online ? packageUrl.href : '/tmp/' + release.sha256 + '.json'
  const [preview, setPreview] = useState(false)
  const [receipt, setReceipt] = useState('')
  async function readStatus(event) {
    const file = event.target.files?.[0]
    if (!file) return
    try {
      if (file.size > 64 * 1024) throw new Error()
      const status = JSON.parse(await file.text())
      if (status.board?.id !== release.boardId || status.mode !== 'executed_on_board' ||
          !Object.hasOwn(status, 'active_digest')) throw new Error()
      const active = status.active_digest === release.sha256
      const loaded = active && status.kiosk_loaded_digest === release.sha256
      setReceipt(loaded ? '回报显示此版本已在设备屏幕加载' : active ? '已切换至此版本，等待屏幕加载回报' : '回报中运行的是其他版本')
    } catch {
      setReceipt('无法识别。请选择 Aura 更新工具 status 导出的 JSON 文件。')
    }
    event.target.value = ''
  }
  return (
    <>
      <article className="aura-card">
        <div className="aura-cover">
          {preview ? <iframe title={release.name + " 试玩"} sandbox="allow-scripts" src={base + release.previewPath + '?preview'} />
            : <img alt={release.name + " 应用截图"} src={base + release.coverPath} />}
        </div>
        <div className="aura-details">
          <h2>{release.name}</h2>
          <p>{release.description}</p>
          <dl className="aura-specs">
            <div><dt>适用设备</dt><dd>Luckfox Aura · RV1126B</dd></div>
            <div><dt>应用版本</dt><dd>v{release.version}</dd></div>
            <div><dt>应用画布</dt><dd>{release.viewport.join(' × ')}</dd></div>
          </dl>
          <div className="aura-actions">
            <button onClick={() => setPreview(!preview)}>{preview ? '结束试玩' : '试玩应用'}</button>
            <a href={packageUrl.href} download={release.sha256 + '.json'}>下载应用包</a>
          </div>
          {preview && <p>{release.controls}</p>}
        </div>
      </article>
      <details className="aura-disclosure"><summary>安装到 Aura <small>{online ? 'HTTPS 应用升级' : '离线应用包'}</small></summary>
        <p>{online ? '在已安装 VibeBoard 运行时的 Aura 终端以 aura 用户执行以下命令，通过 HTTPS 拉取此版本。'
          : '下载应用包并复制到 Aura 的 /tmp 目录，保留下载文件名。在已安装 VibeBoard 运行时的板上以 aura 用户执行以下命令。HTTPS 发布站支持直接从板端拉取。'}</p>
        <Command value={updater + ' install ' + source + ' --sha256 ' + release.sha256} />
      </details>
      <details className="aura-disclosure"><summary>设备回报 <small>核对已加载版本</small></summary><p>在 Aura 上导出状态，再选择该文件查看此版本的加载结果。</p>
        <Command value={updater + ' status > aura-status.json'} />
        <label>选择回报文件 <input type="file" accept=".json,application/json" onChange={readStatus} /></label>
        <p role="status">{receipt}</p>
      </details>
    </>
  )
}
