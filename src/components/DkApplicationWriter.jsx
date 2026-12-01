import { useEffect, useRef, useState } from 'react'
import catalog from 'virtual:board-base-packages'
import { readDkApplicationFolder, readVerifiedAsset, writeBoardUf2 } from '../utils/boardBasePackage'

export default function DkApplicationWriter({ boardId }) {
  const board = catalog[boardId]
  const folder = useRef(null)
  const pending = useRef(null)
  const [local, setLocal] = useState(null)
  const [state, setState] = useState('idle')
  const [message, setMessage] = useState('')
  const busy = state === 'loading' || state === 'writing'
  useEffect(() => () => pending.current?.abort(), [])

  async function chooseApplication(event) {
    const files = Array.from(event.target.files || [])
    event.target.value = ''
    if (!files.length) return
    setState('loading')
    try {
      setLocal(await readDkApplicationFolder(files))
      setMessage('本地应用已校验。')
      setState('idle')
    } catch (error) {
      setMessage(error.message)
      setState('invalid')
    }
  }

  async function write() {
    const controller = new AbortController()
    const { signal } = controller
    pending.current = controller
    setState('writing')
    setMessage('请选择 DK 的 UF2 引导盘。')
    try {
      const directory = await window.showDirectoryPicker({ mode: 'readwrite' })
      await writeBoardUf2(directory, board, () => local?.bytes ||
        readVerifiedAsset(board.application, import.meta.env.BASE_URL + board.application.path, signal), signal)
      setMessage(local ? 'UF2 已写入，请在重启后检查应用。' : 'UF2 已写入。请等板卡重启，确认出现 CIRCUITPY 盘。')
      setState('done')
    } catch (error) {
      if (!signal.aborted) {
        const cancelled = error.name === 'AbortError'
        setMessage(cancelled ? '已取消选择，可重新选择引导盘。' : error.message)
        setState(cancelled ? 'idle' : 'error')
      }
    } finally {
      pending.current = null
    }
  }

  return <section className="board-debug-card" aria-label="USB 更新应用">
    <div className="board-debug-card-head"><h2>USB 更新应用</h2><span className="board-debug-label">UF2</span></div>
    <p>接 nRF52840 原生 USB 口，双击 RESET 进入引导盘。自己的应用文件夹应包含本板的 manifest.json 和 UF2。</p>
    <p>待写入应用 · <strong>{state === 'invalid' ? '请选择有效的应用' : local?.name || board.application.filename}</strong></p>
    <div className="board-debug-actions">
      <input hidden type="file" webkitdirectory="" ref={folder} onChange={chooseApplication} />
      <button type="button" disabled={busy} onClick={() => folder.current.click()}>打开 DK 应用文件夹</button>
      {(local || state === 'invalid') && <button type="button" disabled={busy} onClick={() => {
        setLocal(null)
        setState('idle')
        setMessage('')
      }}>使用内置应用</button>}
      <button type="button" className="board-debug-primary" disabled={busy || state === 'invalid' || !window.showDirectoryPicker} onClick={write}>写入 DK 应用 UF2</button>
    </div>
    {!window.showDirectoryPicker && <p>当前浏览器可下载基础包，将包内 PCA10056 的 UF2 拖入引导盘。</p>}
    {message && <p className="board-debug-notice" data-state={state} role={state === 'error' || state === 'invalid' ? 'alert' : 'status'}>{message}</p>}
  </section>
}
