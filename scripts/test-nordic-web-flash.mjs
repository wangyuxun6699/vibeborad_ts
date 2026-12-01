import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { NORDIC_BOARD_PROFILES } from '../src/domain/nordic/boardProfile.js'
import { NORDIC_QUICK_EXAMPLES } from '../src/domain/nordic/quickExamples.js'
import { crc16Itu } from '../src/utils/nordicDfuProtocol.js'
import { readNordicUf2Folder } from '../src/utils/nordicFirmware.js'
import { decodeXiaoApplicationUf2, flashXiaoApplication } from '../src/utils/nordicXiaoFlash.js'

const root = resolve(process.argv[2] || 'public', 'firmware/nordic')
const assets = []
for (const board of NORDIC_BOARD_PROFILES.filter(item => item.boardTarget.startsWith('xiao_ble'))) {
  for (const example of NORDIC_QUICK_EXAMPLES) {
    const directory = resolve(root, board.id, example.id)
    const manifest = JSON.parse(readFileSync(resolve(directory, 'manifest.json'), 'utf8'))
    const uf2 = readFileSync(resolve(directory, 'app.uf2'))
    assert.equal(manifest.boardTarget, board.boardTarget)
    assert.equal(manifest.exampleId, example.id)
    assert.equal(manifest.sha256, createHash('sha256').update(uf2).digest('hex'))
    assert.equal(manifest.size, uf2.length)
    const data = decodeXiaoApplicationUf2(uf2)
    const marker = { hello: 'Hello from VibeBoard:', beacon: 'VibeBoard Beacon' }[example.id]
    if (marker) assert.ok(Buffer.from(data).includes(marker))
    assets.push({ uf2, board, data })
  }
}
assert.equal(assets.length, 6)
const { uf2, board, data } = assets[0]
const corrupt = Buffer.from(uf2)
corrupt.writeUInt32LE(0xc000, 12)
assert.throws(() => decodeXiaoApplicationUf2(corrupt), /原厂引导程序/)

const source = { name: 'zephyr.uf2', webkitRelativePath: 'build/zephyr/zephyr.uf2', size: uf2.length, arrayBuffer: async () => uf2 }
await assert.rejects(readNordicUf2Folder([source, source], board.boardTarget), /一个应用 UF2/)
assert.equal((await readNordicUf2Folder([source], board.boardTarget)).name, 'zephyr.uf2')

let incoming
const operations = []
let sent = 0
const port = {
  getInfo: () => ({ usbVendorId: 0x2886, usbProductId: 0x0044 }),
  async open({ baudRate }) {
    assert.equal(baudRate, 115200)
    this.readable = new ReadableStream({ start(controller) { incoming = controller } })
    this.writable = new WritableStream({ write(encoded) {
      const bytes = []
      for (let index = 1; index < encoded.length - 1; index += 1) {
        bytes.push(encoded[index] === 0xdb ? (encoded[++index] === 0xdc ? 0xc0 : 0xdb) : encoded[index])
      }
      const view = new DataView(Uint8Array.from(bytes).buffer)
      const opcode = view.getUint32(4, true)
      operations.push(opcode)
      assert.equal(view.getUint16(bytes.length - 2, true), crc16Itu(bytes.slice(0, -2), 0xffff))
      if (opcode === 3) {
        assert.equal(view.getUint32(8, true), 4, 'application-only opcode')
        assert.equal(view.getUint32(12, true), 0, 'no SoftDevice image')
        assert.equal(view.getUint32(16, true), 0, 'no bootloader image')
        assert.equal(view.getUint32(20, true), data.length)
      }
      if (opcode === 1) {
        assert.equal(view.getUint16(8, true), 0x52)
        assert.equal(view.getUint16(16, true), 2)
        assert.equal(view.getUint16(18, true), 0x0100)
        assert.equal(view.getUint16(20, true), 0x0123)
        assert.equal(view.getUint16(22, true), crc16Itu(data, 0xffff))
      }
      if (opcode === 4) {
        const chunk = bytes.slice(8, -2)
        assert.deepEqual(chunk, Array.from(data.subarray(sent, sent + chunk.length)))
        sent += chunk.length
      }
      const ack = ((bytes[0] + 1) & 7) << 3
      incoming.enqueue(Uint8Array.from([0xc0, ack]))
      incoming.enqueue(Uint8Array.from([0, 0, (-ack) & 255, 0xc0]))
    } })
  },
  async setSignals({ dataTerminalReady }) { assert.equal(dataTerminalReady, true) },
  async close() {
    assert.equal(this.readable.locked, false)
    assert.equal(this.writable.locked, false)
    this.closed = true
  },
}

await assert.rejects(flashXiaoApplication({ port, boardTarget: 'xiao_ble/nrf52840/sense', uf2 }), /板型不匹配/)
let progress = 0
await flashXiaoApplication({ port, boardTarget: board.boardTarget, uf2, onProgress: value => { progress = value } })
assert.deepEqual(operations.slice(0, 2), [3, 1])
assert.equal(operations.at(-1), 5)
assert.equal(sent, data.length)
assert.equal(port.closed, true)
assert.equal(progress, 100)
console.log('Six XIAO firmware assets, stock UF2 address range, USB target checks, Legacy DFU frames and ACKs passed.')
