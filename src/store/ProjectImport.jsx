import { useEffect, useRef, useState } from 'react'
import { compilerInputs, firmwareVersion, MiB, recognizeProject, szpi } from './importProject.js'
import { boardLabels, fleetProject, projectUrl } from './catalog.js'
import { loadUsbOtaImage } from '../fleet/usbOta.js'
import { uploadProjectPackage } from './projectPackages.js'
import '../platform/presentation/StorePage.css'

const sizeText = size => size < MiB ? Math.ceil(size / 1024) + ' KiB' : (size / MiB).toFixed(1) + ' MiB'
const boardName = id => boardLabels[id]?.name || '待确认板型'

function zipTask(data, signal, progress) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const worker = new Worker(new URL('./projectZip.worker.js', import.meta.url), { type: 'module' })
    function finish(callback, value) {
      worker.terminate()
      signal.removeEventListener('abort', abort)
      callback(value)
    }
    function abort() { finish(reject, signal.reason) }
    signal.addEventListener('abort', abort, { once: true })
    worker.onmessage = ({ data }) => {
      if (data.error) finish(reject, new Error(data.error))
      else if (data.result) finish(resolve, data.result)
      else progress?.('正在压缩源码 ' + data.done + ' / ' + data.total)
    }
    worker.onerror = () => finish(reject, new Error('读取项目包失败，请重新选择文件。'))
    worker.postMessage(data)
  })
}

export default function ProjectImport() {
  const folderInput = useRef(null)
  const zipInput = useRef(null)
  const active = useRef(null)
  const [project, setProject] = useState(null)
  const [title, setTitle] = useState('')
  const [summary, setSummary] = useState('')
  const [mode, setMode] = useState('source')
  const [version, setVersion] = useState('2.0.1')
  const [confirmed, setConfirmed] = useState(false)
  const [archive, setArchive] = useState(null)
  const [published, setPublished] = useState(null)
  const [token, setToken] = useState('')
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  useEffect(() => () => active.current?.abort(), [])

  async function run(message, work) {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    setStatus(message)
    setError('')
    try { await work(controller.signal) }
    catch (err) { if (!controller.signal.aborted) setError(err.message) }
    finally {
      active.current = null
      if (!controller.signal.aborted) setStatus('')
    }
  }

  function select(input, zipped) {
    const selected = Array.from(input.files)
    input.value = ''
    if (!selected.length) return
    run(zipped ? '正在校验项目 ZIP…' : '正在识别本地工程…', async signal => {
      setProject(null); setArchive(null); setPublished(null)
      if (zipped) {
        const [blob] = selected
        const preview = await zipTask({ blob }, signal)
        setArchive({ ...preview, blob, filename: blob.name })
        return
      }
      const result = await recognizeProject(selected)
      if (signal.aborted) return
      const example = result.recipeId && fleetProject(szpi, result.recipeId)
      setProject(result)
      setTitle(example?.title || result.folder)
      setSummary(example?.summary || result.name + ' · ESP-IDF 工程')
      setMode(result.release ? 'recipe' : result.localImage ? 'local' : result.canBuild ? 'build' : 'source')
      setConfirmed(Boolean(result.boardId))
    })
  }

  function convert(event) {
    event.preventDefault()
    run('正在转换项目…', async signal => {
      let image = null
      let expectedVersion
      if (mode === 'recipe') {
        image = await loadUsbOtaImage(project.release, szpi)
        expectedVersion = project.release.version
      } else if (mode === 'build') {
        const { compileStoreApplication } = await import('../utils/compiler.js')
        const blob = await compileStoreApplication(await compilerInputs(project.files), version, setStatus, signal)
        image = new Uint8Array(await blob.arrayBuffer())
        expectedVersion = version
      } else if (mode === 'local') {
        image = new Uint8Array(await project.localImage.file.arrayBuffer())
        expectedVersion = project.localImage.version
      }
      if (image && firmwareVersion(image) !== expectedVersion) throw new Error('构建结果与目标板型或版本不一致。')
      const metadata = { title, summary, target: image ? 'esp32s3' : project.target, boardId: image ? szpi : project.boardId }
      setStatus('正在生成项目 ZIP…')
      const result = await zipTask({ files: project.files, metadata, image }, signal, setStatus)
      setArchive({ ...result, sourceFiles: project.files.size, filename: project.folder + '.vibeboard.zip' })
    })
  }

  function publish(event) {
    event.preventDefault()
    run('正在上传并校验项目 ZIP…', async signal => {
      setPublished(await uploadProjectPackage(archive.blob, token, signal))
      setToken('')
    })
  }

  return <main className="store-page"><div className="store-inner store-detail">
    <a className="store-back" href={projectUrl(szpi)}>← 返回应用商店</a>
    <header className="store-project-heading"><h1>导入本地工程</h1>
      <p>选择 ESP-IDF 工程文件夹，查看板型、源码和可用的 OTA 移植版本。</p></header>
    <section className="store-delivery import-actions" aria-label="导入方式">
      <input ref={folderInput} hidden type="file" webkitdirectory="" multiple aria-label="本地工程文件夹" onChange={e => select(e.target, false)} />
      <input ref={zipInput} hidden type="file" accept=".zip,application/zip" aria-label="本地项目 ZIP" onChange={e => select(e.target, true)} />
      <button className="store-primary" disabled={Boolean(status)} onClick={() => folderInput.current.click()}>打开工程文件夹</button>
      <button disabled={Boolean(status)} onClick={() => zipInput.current.click()}>打开已有 ZIP</button>
    </section>
    {project && !archive && <form className="store-delivery store-form import-form" onSubmit={convert}>
      <h2>{project.folder}</h2>
      <p>ESP-IDF · {project.target} · {boardName(project.boardId)}<br />{project.files.size} 个工程文件 · {sizeText(project.bytes)}</p>
      {project.evidence.length > 0 && <ul>{project.evidence.map(line => <li key={line}>{line}</li>)}</ul>}
      <label>应用名称<input required maxLength={80} value={title} disabled={Boolean(status)} onChange={e => setTitle(e.target.value)} /></label>
      <label>应用简介<input required maxLength={400} value={summary} disabled={Boolean(status)} onChange={e => setSummary(e.target.value)} /></label>
      <label>项目包内容<select value={mode} disabled={Boolean(status)} onChange={e => setMode(e.target.value)}>
        {project.release && <option value="recipe">源码与已适配的商店固件 · v{project.release.version}</option>}
        {project.localImage && <option value="local">源码与本地已编译的 OTA 镜像 · v{project.localImage.version}</option>}
        {project.canBuild && <option value="build">从当前源码编译 OTA 固件</option>}
        <option value="source">仅分享源码与工程资源</option>
      </select></label>
      {mode === 'recipe' && <p>源码和配置与已收录的版本匹配，将复用实战派移植固件。
        {project.recipeId === '11-mp3_player' && '此移植版首次运行需要联网下载三首配套歌曲。'}</p>}
      {mode === 'local' && <p>将打包 build/ 中已有的应用镜像。请确认已为当前源码重新编译。</p>}
      {mode === 'source' && <p>项目广场会提供源码 ZIP 下载。完成板型和分区适配、生成兼容固件后即可发布 OTA 版。</p>}
      {mode === 'build' && <>
        <p>编译服务将接收 main/ 应用源码，并使用实战派的联网接收器和 2 MiB OTA 分区模板。修改源码后请使用新的固件版本。</p>
        <label>固件版本<input required pattern="(0|[1-9][0-9]{0,5})(\.(0|[1-9][0-9]{0,5})){2}" value={version} disabled={Boolean(status)} onChange={e => setVersion(e.target.value)} /></label>
      </>}
      {!project.boardId && mode !== 'source' && <label className="import-check"><input type="checkbox" required checked={confirmed}
        onChange={e => setConfirmed(e.target.checked)} />确认应用的引脚和外设适配立创实战派 ESP32-S3</label>}
      <button className="store-primary" disabled={Boolean(status) || !title.trim() || !summary.trim()}>{mode === 'build' ? '编译并生成 ZIP' : '转换为项目 ZIP'}</button>
    </form>}
    {archive && <section className="store-delivery import-result">
      <h2>{archive.manifest.title}</h2><p>{archive.manifest.summary}</p>
      <p>{archive.sourceFiles} 个工程文件 · ZIP {sizeText(archive.blob.size)}<br />
        {archive.manifest.ota ? boardName(archive.manifest.boardId) + ' · OTA v' + archive.manifest.ota.version : '源码项目 · 待适配 OTA'}</p>
      <div className="import-actions"><button type="button" onClick={async () => {
        const { downloadBin } = await import('../utils/compiler.js')
        downloadBin(archive.blob, archive.filename)
      }}>下载项目 ZIP</button>
        {project && !published && <button type="button" disabled={Boolean(status)} onClick={() => setArchive(null)}>修改项目信息</button>}
      </div>
      {published ? <p role="status">已发布到项目广场。 <a href={projectUrl(published.boardId || 'esp-idf-source', published.id)}>查看商店项目</a></p>
        : <form className="store-form" onSubmit={publish}>
          <p>发布后，其他人可以在应用商店下载包内的源码、配置和资源。请确认可以公开分享。</p>
          <label>发布令牌<input type="password" required autoComplete="off" value={token} onChange={e => setToken(e.target.value)} /></label>
          <button className="store-primary" disabled={Boolean(status) || !token.trim()}>上传 ZIP 并发布到项目广场</button>
        </form>}
    </section>}
    {status && <p className="store-notice" role="status">{status}</p>}
    {error && <p className="store-notice" role="alert">{error}</p>}
  </div></main>
}
