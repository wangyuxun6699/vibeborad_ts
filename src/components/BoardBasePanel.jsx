import { useEffect, useRef, useState } from 'react'
import catalog from 'virtual:board-base-packages'
import { readVerifiedAsset } from '../utils/boardBasePackage'
import './BoardDebugPanel.css'

export default function BoardBasePanel({ boardId, children }) {
  const board = catalog[boardId]
  const [message, setMessage] = useState('')
  const [state, setState] = useState('idle')
  const pending = useRef(null)
  useEffect(() => () => pending.current?.abort(), [boardId])
  if (!board) return null
  const title = boardId === 'rv1126b-aura' ? '基础运行时' : '基础固件'

  async function download() {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setState('loading')
    setMessage('正在下载并校验基础包…')
    try {
      const bytes = await readVerifiedAsset(board, import.meta.env.BASE_URL + board.path, controller.signal)
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }))
      const link = Object.assign(document.createElement('a'), { href: url, download: board.filename })
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      setState('done')
      setMessage('基础包已校验并交给浏览器下载。解压后打开 INSTALL.txt 查看首装步骤。')
    } catch (error) {
      if (!controller.signal.aborted) {
        setState('error')
        setMessage(error.message)
      }
    } finally {
      pending.current = null
    }
  }

  return <section className="board-debug-card board-base-panel" aria-label={title} data-board={boardId}>
    <div className="board-debug-card-head"><h2>{title}</h2><span className="board-debug-label">{board.version}</span></div>
    <p>{board.first}</p>
    <div className="board-debug-actions">
      <button type="button" className="board-debug-primary" disabled={state === 'loading'} onClick={download}>下载{title}</button>
      {children}
    </div>
    <details className="board-base-next"><summary>后续如何更新</summary><p>{board.next}</p></details>
    {message && <p className="board-debug-notice" role={state === 'error' ? 'alert' : 'status'} data-state={state}>{message}</p>}
  </section>
}
