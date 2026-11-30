import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { HUANGSHAN_BUNDLED_EXAMPLES } from '../src/domain/huangshan/quickExamples.js'
import { flashHuangshanOverUsb, isHuangshanUsbPort, readHuangshanFirmwareFolder, validateHuangshanImages } from '../src/utils/huangshanUsbFlash.js'
import { init } from '../src/vendor/sifli/sftoolWeb.js'

const assetRoot = process.argv[2] || fileURLToPath(new URL('../public', import.meta.url))
const examples = new Map()
for (const example of HUANGSHAN_BUNDLED_EXAMPLES) {
  const directory = resolve(assetRoot, 'firmware', example.firmwareDirectory)
  const manifest = JSON.parse(readFileSync(resolve(directory, 'manifest.json')))
  assert.equal(manifest.chip, 'SF32LB52')
  assert.equal(manifest.memory, 'NOR')
  const images = validateHuangshanImages(manifest.write_flash.files.map(file => {
    assert.match(file.path, /^[\w.-]+\.bin$/i)
    const data = readFileSync(resolve(directory, file.path))
    assert.equal(data.length, file.size)
    assert.equal(createHash('sha256').update(data).digest('hex'), file.sha256)
    return { name: file.path, address: Number(file.address), data }
  }))
  examples.set(example.id, images)
}
assert.equal(examples.size, 3)
assert.equal(examples.get('xiaozhi').length, 6)
const localRoot = resolve(assetRoot, 'firmware/huangshan-hello-sdk-v2.5.2')
const localFiles = ['manifest.json', 'main.bin', 'ftab.bin', 'bootloader.bin'].map(name => {
  const data = readFileSync(resolve(localRoot, name))
  return Object.assign(new Blob([data]), { name, webkitRelativePath: `build/${name}` })
})
assert.equal((await readHuangshanFirmwareFolder(localFiles)).images.length, 3)
await assert.rejects(readHuangshanFirmwareFolder(localFiles.filter(file => file.name !== 'main.bin')), /缺少正确的烧录文件/)
for (const [id, marker] of [['hello', 'Hello world!'], ['rgb', 'start display color!']]) {
  assert.ok(examples.get(id).some(image => image.data.includes(Buffer.from(marker))), `${id} firmware is missing its startup message`)
}
const firstImage = examples.get('xiaozhi')[0]
assert.throws(() => validateHuangshanImages([firstImage, firstImage]), /重叠/)
assert.throws(() => validateHuangshanImages([{ ...firstImage, address: 0 }]), /地址无效/)
assert.equal(isHuangshanUsbPort({ getInfo: () => ({ usbVendorId: 0x303a, usbProductId: 0x1001 }) }), false)

const wasm = new URL('../src/vendor/sifli/sftool_web_bg.wasm', import.meta.url)
await init({ module_or_path: readFileSync(wasm) })

const debugReply = (code, ...data) => {
  const checksum = data.reduce((sum, byte) => sum ^ byte, code)
  return Uint8Array.from([0x7e, 0x79, data.length + 2, 0, 0x10, 0, code, ...data, checksum])
}

// Emulate responses through streams so the checks exercise the real WASM frame parser,
// two 128 KiB transfer blocks, the post-write CRC command, and serial cleanup.
const image = { name: 'test.bin', address: 0x12020000, data: new Uint8Array(128 * 1024 + 16).fill(0x35) }
const sent = []
const rts = []
const decoder = new TextDecoder()
const encoder = new TextEncoder()
let receive
let remaining = 0
let received = 0
let verified = false
const port = {
  getInfo: () => ({ usbVendorId: 0x1a86, usbProductId: 0x7523 }),
  async open(options) {
    assert.equal(options.baudRate, 1000000)
    this.readable = new ReadableStream({ start(controller) { receive = controller } })
    this.writable = new WritableStream({ write(bytes) {
      if (remaining) {
        assert.ok(bytes.every(value => value === 0x35))
        remaining -= bytes.length
        received += bytes.length
        if (remaining === 0) receive.enqueue(encoder.encode('OK'))
        else if (received % (128 * 1024) === 0) receive.enqueue(encoder.encode('RX_WAIT'))
        return
      }
      if (bytes[0] === 0x7e && bytes[1] === 0x79) {
        if (bytes[6] === 0x41 && bytes[12] === 5) receive.enqueue(debugReply(0xd1))
        if (bytes[7] === 0x72) receive.enqueue(debugReply(0xd2, 0, 0, 0, 0))
        if (bytes[7] === 0x77) receive.enqueue(debugReply(0xd3))
        return
      }
      const command = decoder.decode(bytes)
      sent.push(command)
      if (command === '\r\n') receive.enqueue(encoder.encode('msh >'))
      if (command.startsWith('burn_verify ')) {
        verified = received === image.data.length
        receive.enqueue(encoder.encode(verified ? 'OK' : 'Fail'))
      }
      if (command.startsWith('burn_erase_write ')) {
        remaining = image.data.length
        receive.enqueue(encoder.encode('RX_WAIT'))
      }
    } })
  },
  async setSignals({ requestToSend }) { rts.push(requestToSend) },
  async close() {
    assert.equal(this.readable.locked, false)
    assert.equal(this.writable.locked, false)
    this.closed = true
  },
}

const progress = []
await flashHuangshanOverUsb({ port, images: [image], onProgress: value => progress.push(value) })
assert.deepEqual(rts, [false, true, false])
assert.equal(received, image.data.length)
assert.equal(verified, true)
assert.equal(port.closed, true)
assert.equal(sent.filter(command => command.startsWith('burn_verify ')).length, 2)
assert.equal(sent.filter(command => command.startsWith('burn_erase_write ')).length, 1)
assert.equal(sent.at(-1), 'burn_reset\r')
assert.equal(progress.at(-1), 100)
assert.ok(progress.every((value, index) => index === 0 || value >= progress[index - 1]))
console.log('Huangshan bundled images, SiFli WASM, staged USB transfer, CRC and reset passed.')
