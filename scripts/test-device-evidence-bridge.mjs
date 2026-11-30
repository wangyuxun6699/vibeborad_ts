import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { parseLine } from '../src/utils/logStream.js'

const logPanel = await readFile(new URL('../src/components/LogPanel.jsx', import.meta.url), 'utf8')
const app = await readFile(new URL('../src/App.jsx', import.meta.url), 'utf8')
const chatPanel = await readFile(new URL('../src/components/ChatPanel.jsx', import.meta.url), 'utf8')
const packageJson = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))

const noisyLog = '\u0300Jo\uFFFD\uFFFDI (8481) WifiStation: Wait for next scan'
assert.deepEqual(parseLine(noisyLog), {
  level: 'I',
  ms: 8481,
  tag: 'WifiStation',
  text: 'Wait for next scan',
  raw: noisyLog,
})
assert.equal(parseLine('I (20771) wifi:pm start, type: 1').level, 'I')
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
