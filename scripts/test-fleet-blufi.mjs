import assert from 'node:assert/strict'
import test from 'node:test'
import { build, loadConfigFromFile } from 'vite'

// Bundle the actual web adapter and the pinned EspLink mini-program codec.
const { config } = await loadConfigFromFile({ command: 'build', mode: 'test' })
const bundle = await build({ configFile: false, resolve: config.resolve, logLevel: 'error', publicDir: false, build: {
  commonjsOptions: config.build.commonjsOptions,
  write: false, rollupOptions: { input: 'src/fleet/blufiProvision.js', preserveEntrySignatures: 'strict' },
} })
const code = bundle.output.find(item => item.type === 'chunk' && item.isEntry).code
const { connectBluetooth } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
const boardName = 'Device-A1B2C3'

function peripheral(t, { identity = boardName, outcomes = [0], authorize = true, legacyWrites = false,
  scanPayload = [2, 3, 65, 66, 67], hasScan = true } = {}) {
  const device = Object.assign(new EventTarget(), { name: boardName, id: 'test-board' })
  const frames = []
  const notifications = Object.assign(new EventTarget(), { async startNotifications() {} })
  const writeMethod = legacyWrites ? 'writeValue' : 'writeValueWithResponse'
  const write = { async [writeMethod](buffer) {
    const bytes = new Uint8Array(buffer)
    frames.push([...bytes])
    if (bytes[0] === 12) {
      notifications.value = new DataView(Uint8Array.from([61, 4, 0, 3, 1, outcomes.shift(), 0]).buffer)
      notifications.dispatchEvent(new Event('characteristicvaluechanged'))
    }
  } }
  device.gatt = {
    connected: false,
    async connect() { this.connected = true; return this },
    disconnect() { this.connected = false; device.dispatchEvent(new Event('gattserverdisconnected')) },
    async getPrimaryService(id) {
      if (id.startsWith('5e98a7b0')) return { async getCharacteristic(uuid) {
        if (uuid.endsWith('cf62')) {
          if (!hasScan) throw new DOMException('missing', 'NotFoundError')
          return {
            async [writeMethod](value) { assert.deepEqual([...value], [1]) },
            async readValue() { return new DataView(Uint8Array.from(scanPayload).buffer) },
          }
        }
        return { async readValue() {
          if (!authorize) throw new Error('pairing refused')
          return new DataView(new TextEncoder().encode(identity).buffer)
        } }
      } }
      assert.equal(id, '0000ffff-0000-1000-8000-00805f9b34fb')
      return { async getCharacteristic(id) { return id.startsWith('0000ff01') ? write : notifications } }
    },
  }
  Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: { async requestDevice(options) {
    assert.equal(options.filters[0].name, boardName)
    return device
  } } })
  t.after(() => delete navigator.bluetooth)
  return { frames, device }
}
const input = {
  expectedName: boardName, ssid: '实验室 Wi-Fi 123456789', password: 'router-password-12345',
  signal: new AbortController().signal, onPairing() {}, onDisconnect() {},
}
test('BluFi sends EspLink STA frames and waits for a successful IP report', async t => {
  const { frames, device } = peripheral(t)
  const session = await connectBluetooth(input)
  assert.deepEqual(frames, [])
  assert.deepEqual(await session.scanNetworks(), ['ABC'])
  assert.equal(device.gatt.connected, true)
  await session.provision(input.ssid, input.password)
  session.close()
  assert.equal(device.gatt.connected, false)
  assert.deepEqual(frames.map(frame => frame[0]), [9, 9, 13, 13, 12])
  assert.deepEqual(frames.map(frame => frame[2]), [0, 1, 2, 3, 4])
  for (const frame of frames) {
    assert.ok(frame.length <= 20)
    assert.equal(frame.length, frame[3] + 4)
  }
  function reassemble(first, last) {
    assert.equal(first[1], 16)
    assert.equal(last[1], 0)
    const bytes = Buffer.from([...first.slice(6), ...last.slice(4)])
    assert.equal(bytes.length, first[4] + 256 * first[5])
    return bytes.toString()
  }
  assert.equal(reassemble(frames[0], frames[1]), input.ssid)
  assert.equal(reassemble(frames[2], frames[3]), input.password)
})
for (const [reason, options] of [['pairing refused', { authorize: false }], ['设备与所选开发板不符', { identity: 'Device-999999' }]]) {
  test('no credential frames before authenticated board identity: ' + reason, async t => {
    const { frames, device } = peripheral(t, options)
    await assert.rejects(connectBluetooth(input), new RegExp(reason))
    assert.deepEqual(frames, [])
    assert.equal(device.gatt.connected, false)
  })
}
test('an incorrect password can be corrected on the same paired link using legacy Web BLE writes', async t => {
  const { device } = peripheral(t, { outcomes: [1, 0], legacyWrites: true })
  const session = await connectBluetooth(input)
  assert.deepEqual(await session.scanNetworks(), ['ABC'])
  await assert.rejects(session.provision(input.ssid, input.password), /连接 WiFi 失败/)
  assert.equal(device.gatt.connected, true)
  await session.provision(input.ssid, 'correct-password')
  session.close()
})
test('old BluFi receivers still accept manually entered networks after pairing', async t => {
  peripheral(t, { hasScan: false })
  const session = await connectBluetooth(input)
  await assert.rejects(session.scanNetworks(), /手动输入/)
  await session.provision(input.ssid, input.password)
  session.close()
})
test('decode a UTF-8 long read spanning ATT packets', async t => {
  const name = '测试'.repeat(5)
  const ssid = new TextEncoder().encode(name)
  peripheral(t, { scanPayload: [2, ssid.length, ...ssid, 3, 65, 66, 67] })
  const session = await connectBluetooth(input)
  assert.deepEqual(await session.scanNetworks(), [name, 'ABC'])
  session.close()
})
test('a dropped connection closes the credential channel', async t => {
  let lost = false
  const { frames, device } = peripheral(t)
  const session = await connectBluetooth({ ...input, onDisconnect: () => { lost = true } })
  device.gatt.disconnect()
  assert.equal(lost, true)
  await assert.rejects(session.provision(input.ssid, input.password))
  assert.deepEqual(frames, [])
})
