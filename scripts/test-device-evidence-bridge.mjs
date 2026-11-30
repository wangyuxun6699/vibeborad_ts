import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createSerialLogStream, parseLine } from '../src/utils/logStream.js'

const logPanel = await readFile(new URL('../src/components/LogPanel.jsx', import.meta.url), 'utf8')
const app = await readFile(new URL('../src/App.jsx', import.meta.url), 'utf8')
const chatPanel = await readFile(new URL('../src/components/ChatPanel.jsx', import.meta.url), 'utf8')
const packageJson = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))

const rawBoot = 'ESP-ROM:esp32s3-20210327'
const wifiLog = 'I (4781) wifi:new:<1,0>, old:<1,1>'
const appLog = '\x1b[0;32mI (8481) App: 中文启动\x1b[0m'
const encoder = new TextEncoder()
const serialBytes = Uint8Array.from([
  0xff, 0, ...encoder.encode(`noise\r\n${rawBoot}\r\n`),
  0xff, 0xfe, 0, ...encoder.encode(`${wifiLog}\r\n${appLog}\r\n`),
  ...encoder.encode('E (9000) app: damaged '), 0xff, 0x0a,
  ...encoder.encode('plain final output'),
])
const actualSerialLines = []
const serialStatuses = []
let openedWith
let closedPorts = 0
const mockPort = {
  readable: new ReadableStream({
    start(controller) {
      for (const byte of serialBytes) controller.enqueue(Uint8Array.of(byte))
      controller.close()
    },
  }),
  async open(options) { openedWith = options },
  async close() { closedPorts++ },
}
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { serial: {} } })
globalThis.window = { isSecureContext: true }
let notifyDisconnected
const disconnected = new Promise(resolve => { notifyDisconnected = resolve })
await createSerialLogStream((line, source) => {
  assert.equal(source, 'serial')
  actualSerialLines.push(line)
}, status => {
  serialStatuses.push(status)
  if (status === 'disconnected') notifyDisconnected()
}, { port: mockPort })
await disconnected
assert.deepEqual(openedWith, { baudRate: 115200 })
assert.equal(closedPorts, 1)
assert.deepEqual(serialStatuses, ['connected', 'disconnected'])
assert.deepEqual(actualSerialLines, [
  '[串口] 收到受损数据，已跳过无法解码的片段。',
  rawBoot,
  wifiLog,
  appLog,
  'plain final output',
])
assert.equal(parseLine(wifiLog).level, 'I')
assert.equal(parseLine(appLog).text, '中文启动')
assert.equal(parseLine('quoted message: I (8481) WifiStation: Wait for next scan').level, 'raw')
assert.equal(parseLine('I (10) app: invalid output \uFFFD').text, 'invalid output \uFFFD')

assert.match(logPanel, /createDeviceEvidence/)
assert.match(logPanel, /onDeviceEvidence/)
assert.match(logPanel, /const deviceEvidence = createDeviceEvidence\(/)
assert.match(logPanel, /onAnalyze\(lines\.map\(l => l\.raw\)\.join\('\\n'\), deviceEvidence\)/)

assert.match(app, /createDeviceRepairContext/)
assert.match(app, /latestDeviceEvidence/)
assert.match(app, /setLatestDeviceEvidence/)
assert.match(app, /recentDeviceEvidence=\{latestDeviceEvidence\}/)
assert.match(app, /onDeviceEvidence=\{setLatestDeviceEvidence\}/)
assert.match(app, /createDeviceRepairContext\(\{/)

assert.match(chatPanel, /recentDeviceEvidence = null/)
assert.match(chatPanel, /recentDeviceEvidence: request\.recentDeviceEvidence \|\| recentDeviceEvidence/)
assert.match(chatPanel, /recentDeviceEvidence,\s*\n\s*source: 'generation-auto-compile'/)

assert.equal(
  packageJson.scripts['test:device-evidence-bridge'],
  'node scripts/test-device-evidence-bridge.mjs'
)

console.log('device evidence bridge tests passed')
