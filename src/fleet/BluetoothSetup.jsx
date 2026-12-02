import { useEffect, useRef, useState } from 'react'
import { provisionBluetooth } from './blufiProvision.js'

export default function BluetoothSetup({ deviceName }) {
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const request = useRef(null)
  useEffect(() => () => request.current?.abort(), [])

  async function submit(event) {
    event.preventDefault()
    if (request.current) return
    const form = event.currentTarget
    const data = new FormData(form)
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setError('')
    setStatus('请选择工作台显示的蓝牙设备。')
    try {
      await provisionBluetooth({ expectedName: deviceName, ssid: data.get('ssid'), password: data.get('password'),
        signal: controller.signal, onStatus: setStatus })
      form.reset()
      setStatus('开发板已连上 Wi-Fi，正在重启。请在首刷工作台查看首次报到。')
    } catch (err) {
      if (!controller.signal.aborted) {
        setStatus('')
        setError(err.name === 'NotFoundError' ? '未选中开发板。请确认开发板已供电并再次选择。' : err.message)
      }
    } finally {
      request.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  if (!globalThis.isSecureContext || !navigator.bluetooth) return <p>请在支持网页蓝牙的电脑 Chrome、Edge 或安卓 Chrome 中打开配网页。iPhone 用户可在首刷电脑上完成这一步。</p>
  return <form className="fleet-form" onSubmit={submit}>
    <fieldset disabled={busy} className="fleet-form">
      <label>2.4 GHz Wi-Fi 名称<input name="ssid" required autoComplete="off" /></label>
      <label>Wi-Fi 密码<input name="password" type="password" required autoComplete="off" /></label>
      <button className="fleet-primary">选择蓝牙设备并配网</button>
    </fieldset>
    {status && <p role="status">{status}</p>}
    {error && <p role="alert" className="fleet-error">{error}</p>}
  </form>
}
