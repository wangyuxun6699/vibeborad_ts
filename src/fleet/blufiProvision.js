import protocol from 'esplink-blufi'
import { validateEspWifi } from './espNvs.js'

const { BluFi, SERVICE_UUID, WRITE_UUID, NOTIFY_UUID } = protocol
const authService = '5e98a7b0-d0f5-47d4-9b5e-ee70db76cf60'
const authIdentity = '5e98a7b0-d0f5-47d4-9b5e-ee70db76cf61'

export async function provisionBluetooth({ ssid, password, expectedName, signal, onStatus }) {
  validateEspWifi(ssid, password)
  const device = await navigator.bluetooth.requestDevice({
    filters: [{ services: [SERVICE_UUID.toLowerCase()], ...(expectedName ? { name: expectedName } : { namePrefix: 'Device-' }) }],
    optionalServices: [authService],
  })
  signal.throwIfAborted()
  const client = new BluFi(device.id)
  let notifications
  let expired = false
  let rejectConnection
  const interrupted = new Promise((_, reject) => { rejectConnection = reject })
  const cancel = () => rejectConnection(new Error('蓝牙连接已结束，请重试。'))
  const notify = event => {
    const view = event.target.value
    client._handleNotify(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength))
  }
  device.addEventListener('gattserverdisconnected', cancel)
  signal.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(() => rejectConnection(new Error('蓝牙配对超时，请重试。')), 90000)
  async function connect() {
    onStatus('请在系统蓝牙配对窗口输入首刷时显示的六位配对码。')
    const server = await device.gatt.connect()
    if (expired) { device.gatt.disconnect(); return }
    const identity = await (await server.getPrimaryService(authService)).getCharacteristic(authIdentity)
    const name = new TextDecoder().decode(await identity.readValue())
    if (name !== device.name || (expectedName && name !== expectedName)) throw new Error('蓝牙设备与所选开发板不符。')
    const service = await server.getPrimaryService(SERVICE_UUID.toLowerCase())
    const write = await service.getCharacteristic(WRITE_UUID.toLowerCase())
    notifications = await service.getCharacteristic(NOTIFY_UUID.toLowerCase())
    if (expired) return
    notifications.addEventListener('characteristicvaluechanged', notify)
    await notifications.startNotifications()
    if (expired) return
    client._write = frame => {
      if (client.closed) throw new Error('蓝牙连接已结束。')
      return write.writeValueWithResponse(frame)
    }
    onStatus('正在等待开发板连上路由器…')
    await client.provision(ssid, password)
  }
  try {
    await Promise.race([connect(), interrupted])
  } finally {
    expired = true
    clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
    device.removeEventListener('gattserverdisconnected', cancel)
    notifications?.removeEventListener('characteristicvaluechanged', notify)
    client.dispose()
    if (device.gatt.connected) device.gatt.disconnect()
  }
}
