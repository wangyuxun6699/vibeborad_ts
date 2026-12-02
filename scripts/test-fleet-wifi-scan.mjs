import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { request } from 'node:http'
import { test } from 'node:test'
import { createWifiScanner, parseMacWifiNames, parseWindowsWifiNames } from '../public/firmware/tools/wifi-scanner.mjs'
import { readBoardWifi } from '../src/fleet/boardWifiScan.js'
import { createEspNvs, validateEspWifi } from '../src/fleet/espNvs.js'
import { getEspIdfFlashCapacity, getPhysicalEspFlashCapacity, normalizeEspFlashSettings, readLocalEspIdfBuild } from '../src/utils/localEspIdfBuild.js'

test('parses Windows netsh and macOS CoreWLAN names without including BSSIDs or invalid SSIDs', () => {
  const names = ['办公室', 'Test: West']
  assert.deepEqual(parseWindowsWifiNames('    BSSID 1 : 01:23:45:67:89:ab\r\nSSID 1 : 办公室\r\n' +
    'SSID 2 : Test: West\r\nSSID 3 : 办公室\r\nSSID 4 : \r\nSSID 5 : ' + '字'.repeat(11)), names)
  assert.deepEqual(parseMacWifiNames(JSON.stringify({ networks: [...names, '办公室', null, 'a\u0000b'] })), names)
  assert.throws(() => parseMacWifiNames('{"error":"location_required"}'), /location_required/)
})

test('USB scan reads a complete frame, checks the model, and releases the port on abort', async () => {
  const line = s => 'VIBEBOARD_WIFI1 ' + s + '\r\n'
  const start = line('BEGIN szpi_esp32s3 012345abcdef')
  const bytes = s => new TextEncoder().encode(s)
  const ssid = Buffer.from('办公室').toString('hex')
  function port(chunks) {
    return {
      closed: false,
      async open() {
        this.readable = new ReadableStream({ start(controller) {
          for (const chunk of chunks) controller.enqueue(bytes(chunk))
        } })
      },
      async close() { assert.equal(this.readable.locked, false); this.closed = true },
    }
  }
  const signal = new AbortController().signal
  const capture = port([line('AP 58 -10') + line('END') + start.slice(0, 4),
    start.slice(4) + line('AP 41 -60') + line('AP ff -22') + line('AP 20 -5') +
    line(`AP ${ssid} -80`) + line(`AP ${ssid} -35`) + line('END')])
  assert.deepEqual(await readBoardWifi(capture, undefined, signal),
    [{ ssid: '办公室', rssi: -35 }, { ssid: 'A', rssi: -60 }])
  assert.ok(capture.closed)
  const wrong = port([start])
  await assert.rejects(readBoardWifi(wrong, 'esp32c3', signal), /型号/)
  assert.ok(wrong.closed)
  assert.deepEqual(await readBoardWifi(port([start + line('END')]), 'szpi_esp32s3', signal), [])
  const controller = new AbortController()
  const idle = port([])
  const pending = readBoardWifi(idle, 'szpi_esp32s3', controller.signal)
  await Promise.resolve()
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.ok(idle.closed)
})

test('the scanner serves only allowed loopback requests and recovers after a scan fails', async t => {
  let scans = 0
  const server = createWifiScanner(() => {
    if (++scans === 1) throw new Error('location_required')
    return ['Fixture WiFi']
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const { port } = server.address()
  const origin = 'https://ldcx.tech'
  const scan = (headers, method = 'GET', path = '/wifi/scan') => new Promise((resolve, reject) => {
    request({ hostname: '127.0.0.1', port, path, headers, method }, async response => {
      let body = ''
      for await (const chunk of response) body += chunk
      resolve({ code: response.statusCode, headers: response.headers, body })
    }).on('error', reject).end()
  })
  assert.equal((await scan({ Origin: 'https://other.example' })).code, 403)
  assert.equal((await scan({ Origin: origin, Host: `other.example:${port}` })).code, 403)
  assert.equal((await scan({}, 'GET')).code, 403)
  assert.equal((await scan({ Origin: origin }, 'POST')).code, 404)
  assert.equal((await scan({ Origin: origin }, 'GET', '/wifi/scan?input=abc')).code, 404)
  assert.equal((await scan({ Origin: origin }, 'OPTIONS')).code, 204)
  assert.equal(scans, 0)
  const denied = await scan({ Origin: origin })
  assert.equal(denied.code, 503)
  assert.deepEqual(JSON.parse(denied.body), { error: 'location_required' })
  const result = await scan({ Origin: origin })
  assert.equal(result.code, 200)
  assert.equal(result.headers['access-control-allow-origin'], origin)
  assert.equal(result.headers['cache-control'], 'no-store')
  assert.deepEqual(JSON.parse(result.body), { networks: ['Fixture WiFi'] })
})

test('keeps the ESP-IDF NVS format and rejects invalid inputs', () => {
  const data = createEspNvs({ origin: 'https://ldcx.tech', ssid: 'Fixture WiFi',
    password: 'fixture-password', token: 'vbd_' + 'a'.repeat(64) })
  assert.equal(data.length, 0x6000)
  assert.equal(createHash('sha256').update(data.slice(4, 4096)).digest('hex'),
    'b0eb1109abf7aa7c6b7acd4bc9de7ab6e47fab18596b1f350d46f392a7153a9a')
  assert.throws(() => validateEspWifi('中文'.repeat(7), 'test-password'), /Wi-Fi/)
})

test('phone setup writes only hotspot access and board identity before the router is selected', () => {
  const settings = { origin: 'https://ldcx.tech', token: 'vbd_' + 'c'.repeat(64), setupPassword: '01234567' }
  const data = Buffer.from(createEspNvs(settings))
  assert.equal(data.length, 0x6000)
  for (const field of ['setup_psk', settings.setupPassword, settings.origin, settings.token]) assert.ok(data.includes(Buffer.from(field)))
  for (const key of ['ssid', 'wifi_pass']) assert.ok(!data.includes(Buffer.from(key)))
  assert.throws(() => createEspNvs({ ...settings, setupPassword: '' }), /热点/)
  assert.throws(() => createEspNvs({ ...settings, setupPassword: '1234abcd' }), /热点/)
  assert.ok(Buffer.from(createEspNvs({ ...settings, setupPassword: '0123456789abcdef' })).includes(Buffer.from('0123456789abcdef')))
  assert.throws(() => createEspNvs({ ...settings, ssid: 'unexpected' }), /热点/)
})

test('Flash metadata and JEDEC hardware IDs have independent validation', () => {
  const settings = { flashMode: ' DIO ', flashFreq: '80 MHz', flashSize: '16 MiB' }
  assert.deepEqual(normalizeEspFlashSettings(settings), { flashMode: 'dio', flashFreq: '80m', flashSize: '16MB' })
  assert.equal(getEspIdfFlashCapacity(settings), 16 * 1024 ** 2)
  assert.equal(getPhysicalEspFlashCapacity(0x1840ef), 16 * 1024 ** 2)
  assert.equal(getPhysicalEspFlashCapacity(0x1640ef), 4 * 1024 ** 2)
  assert.equal(getPhysicalEspFlashCapacity(0x9740ef), null)
  assert.equal(getPhysicalEspFlashCapacity(0xffffff), null)
  assert.throws(() => getEspIdfFlashCapacity({ ...settings, flashFreq: 'bogus' }), /Flash 频率/)
})

test('imports IDF CLI aliases and enforces segment boundaries', async () => {
  const flash_files = { '0x0': 'boot.bin', '0x8000': 'table.bin', '0x10000': 'app.bin' }
  const manifest = {
    write_flash_args: ['--flash-mode', 'dio', '--flash-size=4MB', '--flash_freq', '80m'],
    extra_esptool_args: { chip: 'esp32s3', stub: true },
    bootloader: { offset: '0x0', file: 'boot.bin' },
    'partition-table': { offset: '0x8000', file: 'table.bin' },
    app: { offset: '0x10000', file: 'app.bin' }, flash_files,
  }
  const file = (name, value) => Object.assign(new Blob([value]), { webkitRelativePath: 'build/' + name })
  const images = Object.values(flash_files).map(name => file(name, new Uint8Array(64)))
  const input = [...images, file('flasher_args.json', JSON.stringify(manifest))]
  assert.equal((await readLocalEspIdfBuild(input)).flashSettings.flashSize, '4MB')
  input[0] = file('boot.bin', new Uint8Array(0x9000))
  await assert.rejects(readLocalEspIdfBuild(input), /重叠/)
})
