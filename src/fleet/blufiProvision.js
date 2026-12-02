import protocol from 'esplink-blufi'
import { validateEspWifi } from './espNvs.js'

const { BluFi, SERVICE_UUID, WRITE_UUID, NOTIFY_UUID } = protocol
const authService = '5e98a7b0-d0f5-47d4-9b5e-ee70db76cf60'
const authIdentity = '5e98a7b0-d0f5-47d4-9b5e-ee70db76cf61'
const wifiScan = '5e98a7b0-d0f5-47d4-9b5e-ee70db76cf62'

function writeValue(characteristic, data) {
  // Some iOS Web Bluetooth implementations expose the original GATT write API.
  return characteristic.writeValueWithResponse
    ? characteristic.writeValueWithResponse(data) : characteristic.writeValue(data)
}

function readNetworks(view) {
  if (!view.byteLength) throw new Error('开发板返回了无效的 Wi-Fi 列表。')
  const state = view.getUint8(0)
  if (state === 1) return null
  if (state !== 2) throw new Error('开发板扫描失败，可重新扫描或手动输入。')
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const names = []
  for (let offset = 1; offset < view.byteLength;) {
    const length = view.getUint8(offset++)
    if (!length || length > 32 || offset + length > view.byteLength) throw new Error('Wi-Fi 列表不完整，请重新扫描。')
    try { names.push(decoder.decode(new Uint8Array(view.buffer, view.byteOffset + offset, length))) }
    catch { /* Only UTF-8 names can round-trip through the text-based EspLink codec. */ }
    offset += length
  }
  return names
}

export async function connectBluetooth({ expectedName, signal, onPairing, onDisconnect }) {
  const device = await navigator.bluetooth.requestDevice({
    filters: [{ services: [SERVICE_UUID.toLowerCase()], ...(expectedName ? { name: expectedName } : { namePrefix: 'Device-' }) }],
    optionalServices: [authService],
  })
  if (signal.aborted) throw new Error('已取消连接。')
  const client = new BluFi(device.id)
  let notifications, setup
  let ready = false
  let rejectClosed
  const interrupted = new Promise((_, reject) => { rejectClosed = reject })
  function close() {
    if (client.closed) return
    signal.removeEventListener('abort', close)
    device.removeEventListener('gattserverdisconnected', disconnected)
    notifications?.removeEventListener('characteristicvaluechanged', notify)
    rejectClosed(new Error('蓝牙连接已结束，请重新连接开发板。'))
    client.dispose()
    if (device.gatt.connected) device.gatt.disconnect()
  }
  function disconnected() {
    close()
    if (ready) onDisconnect()
  }
  function notify(event) {
    const view = event.target.value
    client._handleNotify(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength))
  }
  async function open() {
    onPairing()
    const server = await device.gatt.connect()
    if (client.closed) { device.gatt.disconnect(); return }
    setup = await server.getPrimaryService(authService)
    const identity = await setup.getCharacteristic(authIdentity)
    const name = new TextDecoder().decode(await identity.readValue())
    if (name !== device.name || (expectedName && name !== expectedName)) throw new Error('蓝牙设备与所选开发板不符。')
    const service = await server.getPrimaryService(SERVICE_UUID.toLowerCase())
    const write = await service.getCharacteristic(WRITE_UUID.toLowerCase())
    notifications = await service.getCharacteristic(NOTIFY_UUID.toLowerCase())
    if (client.closed) return
    notifications.addEventListener('characteristicvaluechanged', notify)
    await notifications.startNotifications()
    client._write = frame => {
      if (client.closed) throw new Error('蓝牙连接已结束。')
      return writeValue(write, frame)
    }
  }
  device.addEventListener('gattserverdisconnected', disconnected)
  signal.addEventListener('abort', close, { once: true })
  const timer = setTimeout(() => rejectClosed(new Error('蓝牙配对超时，请重试。')), 90000)
  try {
    await Promise.race([open(), interrupted])
    ready = true
  } catch (error) {
    close()
    throw error
  } finally { clearTimeout(timer) }

  async function scan() {
    let characteristic
    try { characteristic = await setup.getCharacteristic(wifiScan) }
    catch (err) {
      if (err.name === 'NotFoundError') throw new Error('这版固件支持手动输入 Wi-Fi 名称。')
      throw err
    }
    await writeValue(characteristic, Uint8Array.of(1))
    const deadline = Date.now() + 8000
    while (!client.closed && Date.now() < deadline) {
      const names = readNetworks(await characteristic.readValue())
      if (names !== null) return names
      await new Promise(resolve => setTimeout(resolve, 300))
    }
    throw new Error('扫描超时，可重新扫描或手动输入。')
  }
  return {
    name: device.name, close,
    async scanNetworks() {
      let timeout
      const limit = new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error('扫描超时，可重新扫描或手动输入。')), 10000)
      })
      try { return await Promise.race([scan(), interrupted, limit]) }
      finally { clearTimeout(timeout) }
    },
    async provision(ssid, password) {
      validateEspWifi(ssid, password)
      await Promise.race([client.provision(ssid, password), interrupted])
    },
  }
}
