import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { createEspNvs, validateEspWifi } from '../src/fleet/espNvs.js'
import { createWifiScanParser, readWifiScan, verifyWifiConnection } from '../src/fleet/wifiScan.js'
import { flashStarter } from '../src/fleet/usb.js'
import { getEspIdfFlashCapacity, getPhysicalEspFlashCapacity, normalizeEspFlashSettings, readLocalEspIdfBuild } from '../src/utils/localEspIdfBuild.js'

const board = 'szpi_esp32s3'
const mac = '012345abcdef'
const prefix = 'VIBEBOARD_WIFI1 '
const line = payload => prefix + payload + '\r\n'
const hex = value => Buffer.from(value).toString('hex')

test('reads fragmented ESP scan frames, preserving UTF-8 and sorting deduplicated networks', () => {
  const parse = createWifiScanParser(board)
  assert.equal(parse(line('AP 41 -2') + 'boot log\r\nVIBEBOARD_WIFI1 BE'), undefined)
  assert.equal(parse(`GIN ${board} ${mac}\r\n` + line(`AP ${hex('办公室')} -72`).slice(0, -1)), undefined)
  assert.deepEqual(parse('\n' + line('AP 41 -66') + line(`AP ${hex('办公室')} -30`) +
    line('AP ff -10') + line('AP 20 -12') + line('END')), {
    hardwareId: mac, networks: [{ ssid: '办公室', rssi: -30 }, { ssid: 'A', rssi: -66 }],
  })
  assert.throws(() => createWifiScanParser(board)(line(`BEGIN esp32c3 ${mac}`)), /型号/)
  assert.deepEqual(createWifiScanParser(board)(line(`BEGIN ${board} ${mac}`) + line('END')),
    { hardwareId: mac, networks: [] })
})

function serialPort({ outcome = 'OK', model = board, scan = false, noResponse = false } = {}) {
  let stream
  const writes = []
  return {
    writes, closed: 0,
    async open() {
      this.readable = new ReadableStream({ start(controller) { stream = controller } })
      const output = value => stream.enqueue(new TextEncoder().encode(value))
      if (scan) output(line(`BEGIN ${board} ${mac}`) + line('AP 41 -20') + line('END'))
      this.writable = new WritableStream({ write(bytes) {
        const command = new TextDecoder().decode(bytes).trim()
        writes.push(command)
        if (noResponse) { stream.close(); return }
        const [kind, nonce] = command.split(' ')
        if (kind === 'VB_WIFI_PROBE') {
          output(line(`READY 0123456789abcdef ${model} ${mac}`) + prefix.slice(0, 6))
          output(prefix.slice(6) + `READY ${nonce} ${model} ${mac}\r\n`)
        } else {
          output(line(`RESULT 0123456789abcdef OK`) + line(`RESULT ${nonce} ${outcome}`))
        }
      } })
    },
    async close() {
      assert.equal(this.readable.locked, false)
      assert.equal(this.writable.locked, false)
      this.closed++
    },
  }
}

test('scan stops at a complete frame and an aborted scan releases the serial port', async () => {
  const scan = serialPort({ scan: true })
  const signal = new AbortController()
  assert.deepEqual(await readWifiScan(scan, board, signal.signal), {
    hardwareId: mac, networks: [{ ssid: 'A', rssi: -20 }],
  })
  assert.equal(scan.closed, 1)
  const idle = serialPort()
  const read = readWifiScan(idle, board, signal.signal)
  await Promise.resolve()
  signal.abort()
  await assert.rejects(read, { name: 'AbortError' })
  assert.equal(idle.closed, 1)
})

test('verifies the board before sending credentials and requires an IP result for that request', async () => {
  const signal = new AbortController().signal
  for (const [outcome, failure] of [['AUTH', /核对密码/], ['NO_AP', /找不到/], ['NO_IP', /DHCP/], ['TIMEOUT', /超时/]]) {
    const port = serialPort({ outcome })
    await assert.rejects(verifyWifiConnection(port, board, '办公室', 'test-password', signal), failure)
    assert.equal(port.closed, 1)
  }
  for (const options of [{ model: 'esp32c3' }, { noResponse: true }]) {
    const port = serialPort(options)
    await assert.rejects(verifyWifiConnection(port, board, '办公室', 'test-password', signal), /型号|没有响应/)
    assert.equal(port.writes.length, 1)
    assert.match(port.writes[0], /^VB_WIFI_PROBE [a-f0-9]{16}$/)
    assert.equal(port.closed, 1)
  }
  const port = serialPort()
  assert.equal(await verifyWifiConnection(port, board, '办公室', 'test-password', signal), mac)
  const nonce = port.writes[0].split(' ')[1]
  assert.equal(port.writes[1], `VB_WIFI_TEST ${nonce} ${hex('办公室')} ${hex('test-password')}`)
  assert.equal(port.closed, 1)
})

test('the starter refuses ESP writes before Wi-Fi has been verified', async () => {
  await assert.rejects(flashStarter({ board: { id: board, transport: 'wifi' } }), /请先验证/)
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
