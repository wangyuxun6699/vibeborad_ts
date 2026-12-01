import { useRef, useState } from 'react'
import BoardQuickStart from './BoardQuickStart'
import { HUANGSHAN_BOARD_PROFILE } from '../domain/huangshan/boardProfile'
import { HUANGSHAN_BUNDLED_EXAMPLES } from '../../modules/huangshan-examples/index.js'
import { flashHuangshanOverUsb, readHuangshanBundledFirmware, readHuangshanFirmwareFolder } from '../utils/huangshanUsbFlash'

export default function HuangshanQuickStart({ usb }) {
  const [selection, setSelection] = useState('xiaozhi')
  const [local, setLocal] = useState(null)
  const [stage, setStage] = useState('idle')
  const [progress, setProgress] = useState(0)
  const [message, setMessage] = useState('')
  const [log, setLog] = useState([])
  const folderInput = useRef(null)
  const example = HUANGSHAN_BUNDLED_EXAMPLES.find(item => item.id === selection)
  const busy = ['selecting', 'reading', 'flashing'].includes(stage)

  function resetResult() {
    setLocal(null)
    setStage('idle')
    setMessage('')
    setLog([])
  }

  async function chooseFolder(event) {
    const files = Array.from(event.currentTarget.files || [])
    event.currentTarget.value = ''
    if (!files.length) return
    resetResult()
    setStage('reading')
    setMessage('正在检查固件文件夹…')
    try {
      const firmware = await readHuangshanFirmwareFolder(files)
      setLocal(firmware)
      setStage('idle')
      setMessage(`已加载 ${firmware.name}，可以点击 USB 烧录。`)
    } catch (error) {
      showError(error)
    }
  }

  async function selectPort() {
    setStage('selecting')
    setMessage('请选择黄山派的 CH340 串口。')
    try {
      await usb.selectPort()
      setStage('idle')
      setMessage('USB 串口已连接，可以烧录。')
    } catch (error) {
      showError(error)
    }
  }

  function appendLog(line) {
    setLog(previous => [...previous.slice(-299), line])
  }

  function showError(error) {
    const cancelled = error.name === 'NotFoundError' || error.name === 'AbortError'
    setStage(cancelled ? 'idle' : 'error')
    setMessage(cancelled ? '未选择串口，可以再连接一次。' : error.message)
  }

  async function flashExample(chosen = example, imported = local) {
    setProgress(0)
    setLog([])
    try {
      setStage('selecting')
      setMessage(usb.port ? '正在准备烧录…' : '请选择黄山派的 CH340 串口。')
      const port = usb.port || await usb.selectPort()
      setStage('flashing')
      setMessage(`正在烧录「${imported?.name || chosen.title}」…`)
      const images = imported?.images || await readHuangshanBundledFirmware(chosen.id)
      await flashHuangshanOverUsb({ port, images, onLog: appendLog, onProgress: setProgress })
      setStage('done')
      setMessage('固件已写入并校验，已发送复位指令。')
    } catch (error) {
      showError(error)
    }
  }

  const portStatus = usb.unavailable || (usb.port ? '已识别 CH340 USB 串口' : usb.portCount > 1 ? '检测到多个 CH340，请选择黄山派串口。' : '首次使用时，从浏览器列表选择黄山派串口。')

  return (
    <BoardQuickStart
      board={{ ...HUANGSHAN_BOARD_PROFILE, name: '立创黄山派', framework: 'SiFli SDK · RT-Thread' }}
      description="插上黄山派，选一个例程或打开固件文件夹，再点击 USB 烧录。"
      baseActions={<button disabled={busy || Boolean(usb.unavailable)} onClick={() => {
        resetResult()
        setSelection('xiaozhi')
        flashExample(HUANGSHAN_BUNDLED_EXAMPLES.find(item => item.id === 'xiaozhi'), null)
      }}>首刷小智基础固件</button>}
      examples={HUANGSHAN_BUNDLED_EXAMPLES}
      selected={example}
      onSelect={id => { resetResult(); setSelection(id) }}
      busy={busy}
      service={<span className="board-debug-label">固件已内置</span>}
      actions={<>
        <input ref={folderInput} type="file" webkitdirectory="" hidden onChange={chooseFolder} />
        <button type="button" disabled={busy} onClick={() => folderInput.current?.click()}>打开固件文件夹</button>
      </>}
      delivery={<section className="board-debug-card" aria-label="烧录固件">
        <div className="board-debug-card-head"><h2>烧录固件</h2><span className="board-debug-label">USB 串口</span></div>
        <p role="status">{portStatus}</p>
        {local && <p>当前固件 <strong>{local.name}</strong> <button type="button" disabled={busy} onClick={resetResult}>使用内置例程</button></p>}
        <div className="board-debug-actions board-quick-actions">
          <button type="button" className="board-debug-primary" disabled={busy || Boolean(usb.unavailable)} onClick={() => flashExample()}>
            {stage === 'flashing' ? '烧录中…' : 'USB 烧录'}
          </button>
          <button type="button" disabled={busy || Boolean(usb.unavailable)} onClick={selectPort}>{usb.port ? '切换串口' : '连接串口'}</button>
        </div>
        {stage === 'flashing' && <progress value={progress} max="100" aria-label="USB 烧录进度" />}
      </section>}
      device={<section className="board-debug-card board-quick-terminal">
        <h2>运行记录</h2>
        <p className="board-debug-notice" data-state={stage} role={stage === 'error' ? 'alert' : 'status'}>{message || '使用板上标记为 USB 转串口的接口。'}</p>
        {log.length > 0 && <details className="board-debug-files"><summary>查看操作日志</summary><pre>{log.join('\n')}</pre></details>}
      </section>}
    />
  )
}
