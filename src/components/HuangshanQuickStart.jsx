import { useState } from 'react'
import BoardQuickStart from './BoardQuickStart'
import { HUANGSHAN_BOARD_PROFILE } from '../domain/huangshan/boardProfile'
import { HUANGSHAN_BUNDLED_EXAMPLES } from '../domain/huangshan/quickExamples'
import { flashHuangshanOverUsb, readHuangshanBundledFirmware } from '../utils/huangshanUsbFlash'

export default function HuangshanQuickStart({ usb }) {
  const [selection, setSelection] = useState('xiaozhi')
  const [stage, setStage] = useState('idle')
  const [progress, setProgress] = useState(0)
  const [message, setMessage] = useState('')
  const [log, setLog] = useState([])
  const example = HUANGSHAN_BUNDLED_EXAMPLES.find(item => item.id === selection)
  const busy = stage === 'selecting' || stage === 'flashing'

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

  async function flashExample() {
    setProgress(0)
    setLog([])
    try {
      setStage('selecting')
      setMessage(usb.port ? '正在准备烧录…' : '请选择黄山派的 CH340 串口。')
      const port = usb.port || await usb.selectPort()
      setStage('flashing')
      setMessage(`正在烧录「${example.title}」…`)
      const images = await readHuangshanBundledFirmware(selection)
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
      description="插上黄山派，选择例程后点击 USB 烧录。"
      examples={HUANGSHAN_BUNDLED_EXAMPLES}
      selected={example}
      onSelect={id => { setStage('idle'); setMessage(''); setLog([]); setSelection(id) }}
      busy={busy}
      service={<span className="board-debug-label">固件已内置</span>}
      delivery={<section className="board-debug-card" aria-label="烧录固件">
        <div className="board-debug-card-head"><h2>烧录固件</h2><span className="board-debug-label">USB 串口</span></div>
        <p role="status">{portStatus}</p>
        <div className="board-debug-actions board-quick-actions">
          <button type="button" className="board-debug-primary" disabled={busy || Boolean(usb.unavailable)} onClick={flashExample}>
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
