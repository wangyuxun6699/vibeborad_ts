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
const { provisionBluetooth } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
const boardName = 'Device-A1B2C3'

function peripheral(t, { identity = boardName, result = 0, authorize = true } = {}) {
  const device = Object.assign(new EventTarget(), { name: boardName, id: 'test-board' })
  const frames = []
  const notifications = Object.assign(new EventTarget(), { async startNotifications() {} })
  const write = { async writeValueWithResponse(buffer) {
    const bytes = new Uint8Array(buffer)
    frames.push([...bytes])
    if (bytes[0] === 12) {
      notifications.value = new DataView(Uint8Array.from([61, 4, 0, 3, 1, result, 0]).buffer)
      notifications.dispatchEvent(new Event('characteristicvaluechanged'))
    }
  } }
  device.gatt = {
    connected: false,
    async connect() { this.connected = true; return this },
    disconnect() { this.connected = false; device.dispatchEvent(new Event('gattserverdisconnected')) },
    async getPrimaryService(id) {
      if (id.startsWith('5e98a7b0')) return { async getCharacteristic() {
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
  signal: new AbortController().signal, onStatus() {},
}
test('BluFi sends EspLink STA frames and waits for a successful IP report', async t => {
  const { frames, device } = peripheral(t)
  await provisionBluetooth(input)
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
    await assert.rejects(provisionBluetooth(input), new RegExp(reason))
    assert.deepEqual(frames, [])
    assert.equal(device.gatt.connected, false)
  })
}
test('wrong Wi-Fi password is reported and the connection released for retry', async t => {
  const { device } = peripheral(t, { result: 1 })
  await assert.rejects(provisionBluetooth(input), /连接 WiFi 失败/)
  assert.equal(device.gatt.connected, false)
})
