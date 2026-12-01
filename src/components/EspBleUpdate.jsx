import { useRef, useState } from 'react'
import { connectBle } from '../utils/bleOta'
import { readEspOtaApplication } from '../utils/localEspIdfBuild'
import { createDeliveryDeviceEvidence } from '../domain/evidence/deviceEvidence'

export default function EspBleUpdate({ onDeviceEvidence }) {
  const input = useRef(null)
  const [file, setFile] = useState(null)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)

  async function selectApp(event) {
    const selected = event.target.files?.[0]
    event.target.value = ''
    if (!selected) return
    setFile(null)
    setBusy(true)
    try {
      const bytes = await readEspOtaApplication(selected)
      setFile({ name: selected.name, bytes })
      setMessage('请选择正在广播 ESP32-Vibe-OTA 的目标板。')
    } catch (error) {
      setMessage(error.message)
    } finally {
      setBusy(false)
    }
  }

  async function flash() {
    setBusy(true)
    setMessage('请选择目标蓝牙设备。')
    let session
    try {
      session = await connectBle()
      await session.flash(file.bytes, ({ percent }) => setMessage('正在通过蓝牙写入应用 · ' + percent + '%'))
      setMessage('设备已确认接收，请在重启后检查新应用。')
      onDeviceEvidence?.(createDeliveryDeviceEvidence({
        transport: 'ble-ota', deliveryResult: { status: 'success', deviceName: session.deviceName, firmwareSize: file.bytes.byteLength, progress: 100 },
      }))
    } catch (error) {
      const cancelled = error.name === 'NotFoundError' || error.name === 'AbortError'
      setMessage(cancelled ? '已取消选择，可以重新连接。' : error.message)
      if (session && !cancelled) onDeviceEvidence?.(createDeliveryDeviceEvidence({
        transport: 'ble-ota', deliveryResult: { status: 'failure', deviceName: session.deviceName, error: error.message },
      }))
    } finally {
      session?.disconnect()
      setBusy(false)
    }
  }

  return <section className="board-debug-card" aria-label="蓝牙更新应用">
    <div className="board-debug-card-head"><h2>蓝牙更新应用</h2><span className="board-debug-label">BLE OTA</span></div>
    <p>首刷蓝牙接收器后，选择为这款板编译的应用 BIN，最大 2 MiB。需要连续无线升级时，新应用也须保留 OTA 接收功能。</p>
    <div className="board-debug-actions">
      <input hidden type="file" accept=".bin" ref={input} onChange={selectApp} />
      <button type="button" disabled={busy} onClick={() => input.current.click()}>选择应用 BIN</button>
      <button type="button" disabled={!file || busy || !navigator.bluetooth} onClick={flash}>蓝牙写入应用</button>
    </div>
    {file && <p>{file.name}</p>}
    {!navigator.bluetooth && <p>蓝牙更新需要支持 Web Bluetooth 的 Chrome 或 Edge 及 HTTPS 或 localhost。</p>}
    {message && <p className="board-debug-notice" role="status">{message}</p>}
  </section>
}
