import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { closeDeviceConsole, getOwnerKey, openDeviceConsole, readDeviceConsole } from './client.js'

const timeout = () => AbortSignal.timeout(8000)
const logLimit = 64 * 1024

export default function DeviceConsole({ deviceId, pan }) {
  const storageKey = 'vibeboard.console.' + deviceId
  const [session, setSession] = useState(() => sessionStorage.getItem(storageKey) || '')
  const [connected, setConnected] = useState(false)
  const [expired, setExpired] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [text, setText] = useState('')
  const output = useRef(null)
  const follow = useRef(true)

  useEffect(() => {
    if (!session) return
    const key = getOwnerKey()
    const controller = new AbortController()
    let after = '0'
    let timer
    async function update() {
      try {
        const result = await readDeviceConsole(key, deviceId, session, after, AbortSignal.any([controller.signal, timeout()]))
        if (controller.signal.aborted) return
        if (!result.console) {
          sessionStorage.removeItem(storageKey)
          setSession('')
          setConnected(false)
          setExpired(true)
          return
        }
        setConnected(result.console.connected)
        setError('')
        if (result.chunks.length) {
          after = result.chunks.at(-1).seq
          const incoming = result.chunks.map(chunk => chunk.message).join('')
          setText(current => (current + incoming).slice(-logLimit))
        }
      } catch (err) {
        if (!controller.signal.aborted) { setConnected(false); setError(err.message) }
      }
      if (!controller.signal.aborted) timer = setTimeout(update, 2000)
    }
    void update()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [deviceId, session, storageKey])

  useLayoutEffect(() => {
    if (follow.current && output.current) output.current.scrollTop = output.current.scrollHeight
  }, [text])

  async function toggle() {
    setBusy(true)
    setError('')
    try {
      const key = getOwnerKey()
      if (session) {
        await closeDeviceConsole(key, deviceId, session, timeout())
        sessionStorage.removeItem(storageKey)
        setSession('')
        setConnected(false)
      } else {
        const { console } = await openDeviceConsole(key, deviceId, timeout())
        setText('')
        follow.current = true
        setExpired(false)
        setConnected(console.connected)
        sessionStorage.setItem(storageKey, console.session)
        setSession(console.session)
      }
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return <section className="fleet-console" aria-labelledby={'console-title-' + deviceId}>
    <div className="fleet-console-heading">
      <h3 id={'console-title-' + deviceId}>远程串口</h3>
      {session && <span role="status">{connected ? '接收中' : text ? '等待设备重连' : '等待设备连接'}</span>}
      <button type="button" disabled={busy} onClick={toggle}>{session ? '关闭' : '打开远程串口'}</button>
    </div>
    {error && <p className="fleet-error" role="alert">{error}</p>}
    {expired && <p role="status">远程串口会话已结束，可以重新打开。</p>}
    {(session || text) && <pre ref={output} aria-label="板端串口日志" tabIndex={0}
      onScroll={event => {
        const { scrollHeight, scrollTop, clientHeight } = event.currentTarget
        follow.current = scrollHeight - scrollTop - clientHeight <= 4
      }}>{text || (connected ? '等待板端输出…' : pan ? '等待板端日志。请确认手机已开启蓝牙网络共享。'
        : '等待板端日志。设备需要支持远程串口的固件。')}</pre>}
  </section>
}
