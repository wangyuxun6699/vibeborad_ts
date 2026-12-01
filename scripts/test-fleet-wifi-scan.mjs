import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { test } from 'node:test'
import { createWifiScanner, parseWifiNames } from '../public/firmware/tools/windows-wifi-scanner.mjs'
import { createEspNvs, validateEspWifi } from '../src/fleet/espNvs.js'
import { getEspIdfFlashCapacity, getPhysicalEspFlashCapacity, normalizeEspFlashSettings, readLocalEspIdfBuild } from '../src/utils/localEspIdfBuild.js'

test('reads Windows SSIDs, deduplicates names and preserves UTF-8', () => {
  assert.deepEqual(parseWifiNames(`SSID 1 : 办公室
        频带 : 5 GHz
        频带 : 2.4 GHz
SSID 2 : WiFi 5G
        Band : 5 GHz
SSID 3 : Guest
SSID 4 : Guest
SSID 5 :`), ['办公室', 'WiFi 5G', 'Guest'])
})

test('the helper serves names only to the configured HTTPS workbench origins', async () => {
  const server = createWifiScanner(async () => ['Office'])
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const url = 'http://127.0.0.1:' + server.address().port + '/wifi/scan'
    const request = (origin, method = 'GET', host = '127.0.0.1:18762') => new Promise((resolve, reject) => {
      httpRequest(url, { method, headers: { origin, host } }, res => {
        res.setEncoding('utf8')
        let body = ''
        res.on('data', chunk => { body += chunk })
        res.on('end', () => resolve({ status: res.statusCode, origin: res.headers['access-control-allow-origin'], body }))
      }).on('error', reject).end()
    })
    for (const origin of ['https://ldcx.tech', 'https://vibeboard.ldcx.tech']) {
      const ok = await request(origin)
      assert.equal(ok.status, 200)
      assert.equal(ok.origin, origin)
      assert.deepEqual(JSON.parse(ok.body), { networks: ['Office'] })
      const preflight = await request(origin, 'OPTIONS')
      assert.equal(preflight.status, 204)
      assert.equal(preflight.origin, origin)
    }
    assert.equal((await request('https://invalid.example')).status, 403)
    assert.equal((await request('http://ldcx.tech')).status, 403)
    assert.equal((await request('https://vibeboard.ldcx.tech', 'GET', 'rebind.example')).status, 403)
  } finally { server.close() }
})

test('keeps the ESP-IDF NVS format and rejects invalid inputs', () => {
  const data = createEspNvs({ origin: 'https://vibeboard.ldcx.tech', ssid: 'Fixture WiFi',
    password: 'fixture-password', token: 'vbd_' + 'a'.repeat(64) })
  assert.equal(data.length, 0x6000)
  assert.equal(createHash('sha256').update(data.slice(4, 4096)).digest('hex'),
    '1ae5aa956921407fd7289604888ea1097eeb463d2c141cc38521c22d66c5c018')
  assert.throws(() => validateEspWifi('中文'.repeat(7), 'test-password'), /Wi-Fi/)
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
