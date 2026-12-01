import { useEffect, useRef, useState } from 'react'
import BoardQuickStart from './BoardQuickStart'
import { NORDIC_QUICK_EXAMPLES } from '../domain/nordic/quickExamples'
import { loadNordicExampleUf2, nordicFirmwareUrl, readNordicUf2Folder } from '../utils/nordicFirmware'
import { flashXiaoApplication, isXiaoBootloaderPort, requestXiaoBootloaderPort } from '../utils/nordicXiaoFlash'
import { nordicDfuUnavailableReason } from '../utils/nordicDfu'

export default function NordicQuickStart({ board, boards, onBoardChange }) {
  const [exampleId, setExampleId] = useState(NORDIC_QUICK_EXAMPLES[0].id)
  const [localFirmware, setLocalFirmware] = useState(null)
  const [connection, setConnection] = useState(null)
  const [stage, setStage] = useState('idle')
  const [progress, setProgress] = useState(0)
  const [message, setMessage] = useState('')
  const folderInput = useRef(null)
  const example = NORDIC_QUICK_EXAMPLES.find(item => item.id === exampleId)
  const unavailable = nordicDfuUnavailableReason()
  const busy = ['selecting', 'reading', 'flashing'].includes(stage)
  const ports = connection?.target === board.boardTarget ? connection.ports : []
  const local = localFirmware?.target === board.boardTarget ? localFirmware : null

  useEffect(() => {
    if (unavailable) return
    const serial = navigator.serial
    let revision = 0
    async function refresh() {
      const ticket = ++revision
      let ports = []
      try {
        ports = (await serial.getPorts()).filter(port => isXiaoBootloaderPort(port, board.boardTarget) && port.connected !== false)
      } catch {
        // The serial picker can still be opened when a device is connected.
      }
      if (revision === ticket) setConnection({ target: board.boardTarget, ports })
    }
    refresh()
    serial.addEventListener('connect', refresh)
    serial.addEventListener('disconnect', refresh)
    return () => {
      revision += 1
      serial.removeEventListener('connect', refresh)
      serial.removeEventListener('disconnect', refresh)
    }
  }, [board.boardTarget, unavailable])

  function resetResult() {
    setLocalFirmware(null)
    setMessage('')
    setStage('idle')
  }

  async function chooseFolder(event) {
    const files = Array.from(event.currentTarget.files || [])
    event.currentTarget.value = ''
    if (!files.length) return
    setLocalFirmware(null)
    setStage('reading')
    setMessage('正在检查固件文件夹…')
    try {
      const result = await readNordicUf2Folder(files, board.boardTarget)
      setLocalFirmware({ ...result, target: board.boardTarget })
      setStage('idle')
      setMessage(`已加载 ${result.name}，可以点击 USB 烧录。`)
    } catch (error) {
      setStage('error')
      setMessage(error.message)
    }
  }

  async function flash() {
    setStage('selecting')
    setProgress(0)
    setMessage('如未看到串口，取消选择，双击板上 RESET 后再试。')
    try {
      const port = ports.length === 1 ? ports[0] : await requestXiaoBootloaderPort(board.boardTarget)
      setStage('flashing')
      setMessage(`正在准备「${local?.name || example.title}」…`)
      const uf2 = local?.data || await loadNordicExampleUf2(board, example)
      await flashXiaoApplication({ port, boardTarget: board.boardTarget, uf2, onProgress: setProgress, onLog: setMessage })
      setStage('done')
    } catch (error) {
      const cancelled = error.name === 'NotFoundError' || error.name === 'AbortError'
      setStage(cancelled ? 'idle' : 'error')
      setMessage(cancelled ? '未选择串口。双击 RESET 后可重新选择。' : error.message)
    }
  }

  return (
    <BoardQuickStart
      board={{ ...board, framework: 'Zephyr' }}
      description="插上 XIAO，选一个例程或打开固件文件夹，再点击 USB 烧录。"
      targetControl={<label className="board-quick-field">目标开发板
        <select value={board.id} disabled={busy} onChange={event => { resetResult(); onBoardChange(event.target.value) }}>
          {boards.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>}
      examples={NORDIC_QUICK_EXAMPLES}
      selected={example}
      onSelect={id => { resetResult(); setExampleId(id) }}
      busy={busy}
      service={<span className="board-debug-label">固件已内置</span>}
      actions={<>
        <input ref={folderInput} type="file" webkitdirectory="" hidden onChange={chooseFolder} />
        <button type="button" disabled={busy} onClick={() => folderInput.current?.click()}>打开固件文件夹</button>
      </>}
      delivery={<section className="board-debug-card" aria-label="烧录固件">
        <div className="board-debug-card-head"><h2>烧录固件</h2><span className="board-debug-label">USB 串口</span></div>
        <p role="status">{unavailable || (ports.length ? '已识别 XIAO 引导串口。' : '用 USB 数据线连接板卡，再快速双击板上的 RESET。')}</p>
        {local && <p>当前固件 <strong>{local.name}</strong> <button type="button" disabled={busy} onClick={resetResult}>使用内置例程</button></p>}
        <div className="board-debug-actions board-quick-actions">
          <button type="button" className="board-debug-primary" disabled={busy || Boolean(unavailable)} onClick={flash}>
            {stage === 'flashing' ? '烧录中…' : 'USB 烧录'}
          </button>
          {!local && <a href={nordicFirmwareUrl(board.id, example.id, 'app.uf2')} download={`${board.id}-${exampleId}.uf2`}>下载 UF2</a>}
        </div>
        {stage === 'flashing' && <progress value={progress} max="100" aria-label="USB 烧录进度" />}
      </section>}
      device={<section className="board-debug-card board-quick-terminal">
        <h2>运行记录</h2>
        <p className="board-debug-notice" data-state={stage} role={stage === 'error' ? 'alert' : 'status'}>{message || '等待烧录。首次使用时，在浏览器的弹窗中选择 XIAO 串口。'}</p>
      </section>}
    />
  )
}
