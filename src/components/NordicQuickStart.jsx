import { useEffect, useState } from 'react'
import BoardQuickStart, { QuickStatus } from './BoardQuickStart'
import { NORDIC_QUICK_EXAMPLES, XIAO_CIRCUITPYTHON_UF2, createNordicQuickExampleFiles } from '../domain/nordic/quickExamples'
import { checkNordicCompilerHealth, compileNordicProject, saveNordicArtifact } from '../utils/nordicCompiler'
import { selectNordicUf2Artifact } from '../utils/nordicDfuProtocol'

export default function NordicQuickStart({ board, boards, onBoardChange }) {
  const [exampleId, setExampleId] = useState(NORDIC_QUICK_EXAMPLES[0].id)
  const [health, setHealth] = useState('checking')
  const [check, setCheck] = useState(0)
  const [stage, setStage] = useState('idle')
  const [result, setResult] = useState(null)
  const [message, setMessage] = useState('')
  const [log, setLog] = useState('')
  const example = NORDIC_QUICK_EXAMPLES.find(item => item.id === exampleId)
  const scriptDownload = `data:text/plain;charset=utf-8,${encodeURIComponent(example.circuitPython)}`
  const xiao = board.boardTarget.startsWith('xiao_ble')
  const useCircuitPython = xiao && health === 'offline'
  const busy = stage === 'building' || stage === 'downloading'
  const artifacts = result?.exampleId === exampleId && result.boardTarget === board.boardTarget ? result.artifacts : []
  const artifact = xiao ? selectNordicUf2Artifact(artifacts) : artifacts.find(file => file.name === 'zephyr.hex')
  const format = xiao ? 'UF2' : 'HEX'

  useEffect(() => {
    const controller = new AbortController()
    setHealth('checking')
    checkNordicCompilerHealth({ signal: controller.signal })
      .then(payload => { if (!controller.signal.aborted) setHealth(payload.status === 'ok' ? 'online' : 'offline') })
      .catch(() => { if (!controller.signal.aborted) setHealth('offline') })
    return () => controller.abort()
  }, [check])

  function resetResult() {
    setResult(null)
    setMessage('')
    setLog('')
    setStage('idle')
  }

  async function buildExample() {
    setStage('building')
    setResult(null)
    setLog('')
    setMessage(`正在编译「${example.title}」…`)
    try {
      const payload = await compileNordicProject({ files: createNordicQuickExampleFiles(example, board.boardTarget), boardTarget: board.boardTarget })
      setLog(payload.log || '')
      setResult({ exampleId, boardTarget: board.boardTarget, artifacts: payload.artifacts || [] })
      const output = xiao ? selectNordicUf2Artifact(payload.artifacts || []) : payload.artifacts?.find(file => file.name === 'zephyr.hex')
      if (payload.status !== 'ok' || !output) throw new Error(`编译服务没有返回可烧录的 ${format} 固件。`)
      setStage('ready')
      setMessage(`「${example.title}」已编译，可以下载 ${format}。`)
    } catch (error) {
      setStage('error')
      setMessage(error.summary?.title || error.message)
      if (error.result?.log) setLog(error.result.log)
    }
  }

  async function downloadExample() {
    if (!artifact) return
    setStage('downloading')
    try {
      await saveNordicArtifact({ ...artifact, name: `${board.id}-${exampleId}.${format.toLowerCase()}` })
      setStage('ready')
      setMessage(xiao ? '下载已开始。把 UF2 拖到进入烧录模式的 XIAO BLE 磁盘。' : '下载已开始。用板载调试器将 HEX 写入开发板。')
    } catch (error) {
      setStage('error')
      setMessage(error.message)
    }
  }

  return (
    <BoardQuickStart
      board={board}
      description="选一个例程，下载对应烧录文件，再写入你的 nRF52840 开发板。"
      targetControl={<label className="board-quick-field">目标开发板
        <select value={board.id} disabled={busy} onChange={event => { resetResult(); onBoardChange(event.target.value) }}>
          {boards.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>}
      examples={NORDIC_QUICK_EXAMPLES}
      selected={example}
      onSelect={id => { resetResult(); setExampleId(id) }}
      busy={busy}
      service={<QuickStatus state={health} onRefresh={() => setCheck(value => value + 1)} title={{ online: '编译服务可用', checking: '正在检查', offline: '编译服务未就绪' }[health]} />}
      actions={useCircuitPython ? (
        <a className="board-quick-primary-link" href={scriptDownload} download="code.py">下载例程脚本</a>
      ) : <button type="button" className="board-debug-primary" disabled={busy || health !== 'online'} onClick={buildExample}>{stage === 'building' ? '编译中…' : '编译 Zephyr 例程'}</button>}
      delivery={<section className="board-debug-card" aria-label="烧录固件">
        <div className="board-debug-card-head"><h2>烧录固件</h2><span className="board-debug-label">{format}</span></div>
        {useCircuitPython ? <>
          <p>首次运行脚本时先烧录 CircuitPython。已有 <code>CIRCUITPY</code> 磁盘时，直接复制脚本即可。</p>
          <div className="board-debug-actions board-quick-actions"><a className="board-quick-primary-link" href={XIAO_CIRCUITPYTHON_UF2}>下载官方 CircuitPython UF2</a></div>
        </> : <div className="board-debug-actions"><button type="button" disabled={!artifact || busy} onClick={downloadExample}>下载 {format}</button></div>}
        {xiao && !useCircuitPython && <details className="board-debug-files">
          <summary>免编译运行 · CircuitPython</summary>
          <ol className="board-quick-steps">
            <li>首次使用时，双击 RESET，下载并拖入 <a href={XIAO_CIRCUITPYTHON_UF2}>官方 CircuitPython UF2</a>。需要 UF2 引导程序 0.6.1 或更新版本。</li>
            <li>等电脑出现 CIRCUITPY 磁盘，将下载的 <code>code.py</code> 保存到磁盘根目录。</li>
          </ol>
          <div className="board-debug-actions board-quick-actions"><a href={scriptDownload} download="code.py">下载 {example.title}脚本</a></div>
        </details>}
      </section>}
      device={<>
        <section className="board-debug-card">
          <h2>烧录步骤</h2>
          {useCircuitPython ? <ol className="board-quick-steps">
            <li>双击 <strong>RESET</strong>，将 CircuitPython UF2 拖入 <code>XIAO BLE</code> 磁盘。需要 UF2 引导程序 0.6.1 或更新版本。</li>
            <li>出现 <code>CIRCUITPY</code> 磁盘后，将下载的 <code>code.py</code> 放到根目录。</li>
            <li>观察所选例程的 LED、串口或广播效果。</li>
          </ol> : xiao ? <ol className="board-quick-steps">
            <li>用数据线连接 <strong>{board.name}</strong>。</li>
            <li>双击 <strong>RESET</strong>，等待电脑出现 <code>XIAO BLE</code> 磁盘。</li>
            <li>把编译后的 <strong>UF2</strong> 拖到磁盘。设备重启后观察例程效果。</li>
          </ol> : <ol className="board-quick-steps">
            <li>连接开发板的板载 J-Link 调试 USB。</li>
            <li>通过 nRF Connect Programmer 写入下载的 <strong>HEX</strong>。</li>
          </ol>}
        </section>
        <section className="board-debug-card board-quick-terminal">
          <h2>运行记录</h2>
          <p className="board-debug-notice" data-state={stage} role={stage === 'error' ? 'alert' : 'status'}>{message || (health === 'offline' ? (xiao ? '编译服务未就绪。可先使用免编译入口。' : '配置 nRF Connect SDK 和 Nordic 编译服务后即可编译。') : '选择例程后开始编译。')}</p>
          {log && <details className="board-debug-files"><summary>查看完整构建日志</summary><pre>{log}</pre></details>}
        </section>
      </>}
    />
  )
}
