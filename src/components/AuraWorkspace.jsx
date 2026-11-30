import { useState } from 'react'
import catalog from 'virtual:aura-catalog'
import './AuraWorkspace.css'

const base = import.meta.env.BASE_URL
const updater = 'python3 /userdata/vibeboard/runtime/update_app.py'
export default function AuraWorkspace() {
  const [selected, setSelected] = useState(catalog[0]?.id)
  const release = catalog.find(entry => entry.id === selected)
  return (
    <main className="aura-workspace">
      <header><h1>Luckfox Aura 应用商店</h1><p>RV1126B · Linux · 640 × 480 触摸屏</p></header>
      {catalog.length > 1 && <select aria-label="选择应用" value={selected} onChange={e => setSelected(e.target.value)}>
        {catalog.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
      </select>}
      {release ? <AppRelease key={selected} release={release} /> : <p>暂无已发布应用。</p>}
    </main>
  )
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
          <p>v{release.version} · {release.viewport.join(" × ")}</p>
          <div className="aura-actions">
            <button onClick={() => setPreview(!preview)}>{preview ? '结束试玩' : '试玩应用'}</button>
            <a href={packageUrl.href} download={release.sha256 + '.json'}>下载应用包</a>
          </div>
          {preview && <p>{release.controls}</p>}
        </div>
      </article>
      <section><h2>安装到 Aura</h2>
        <p>{online ? '在已安装 VibeBoard 运行时的 Aura 终端以 aura 用户执行以下命令，通过 HTTPS 拉取此版本。'
          : '下载应用包并复制到 Aura 的 /tmp 目录，保留下载文件名。在已安装 VibeBoard 运行时的板上以 aura 用户执行以下命令。HTTPS 发布站支持直接从板端拉取。'}</p>
        <pre>{updater + ' install ' + source + ' --sha256 ' + release.sha256}</pre>
      </section>
      <section><h2>设备回报</h2><p>在 Aura 上导出状态，再选择该文件查看此版本的加载结果。</p>
        <pre>{updater} status &gt; aura-status.json</pre>
        <label>选择回报文件 <input type="file" accept=".json,application/json" onChange={readStatus} /></label>
        <p role="status">{receipt}</p>
      </section>
    </>
  )
}
