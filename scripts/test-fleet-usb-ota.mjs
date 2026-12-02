import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { panUsbOtaPlan, selectEspUsbSlot, writeEspUsbOta } from '../src/fleet/usbOta.js'
import assets from '../src/store/otaAssets.json' with { type: 'json' }

const sector = 4096
const blank = () => new Uint8Array(sector * 2).fill(0xff)
const choice = (plan, data) => data.set(plan.selector, plan.selectorOffset - 0x610000)

test('USB selects only the inactive ESP partition and keeps the active boot sector', () => {
  const data = blank()
  const first = selectEspUsbSlot(data)
  assert.equal(first.slot, 0x210000)
  assert.equal(first.selectorOffset, 0x610000)
  assert.equal(new DataView(first.selector.buffer).getUint32(28, true), 0x4743989a)
  choice(first, data)
  const second = selectEspUsbSlot(data)
  assert.equal(second.slot, 0x410000)
  assert.equal(second.selectorOffset, 0x611000)
  assert.equal(new DataView(second.selector.buffer).getUint32(28, true), 0x55f63774)
  choice(second, data)
  const third = selectEspUsbSlot(data)
  assert.equal(third.slot, first.slot)
  assert.equal(third.selectorOffset, first.selectorOffset)
  new DataView(data.buffer).setUint32(sector + 24, 1, true)
  assert.throws(() => selectEspUsbSlot(data), /尚未稳定/)
  new DataView(data.buffer).setUint32(sector + 24, 4, true)
  assert.equal(selectEspUsbSlot(data).slot, second.slot)
})

test('all ESP OTA artifacts contain the shared OTA downloader and match the USB readback digest', async () => {
  for (const item of Object.values(assets).filter(item => item.boardId === 'szpi_esp32s3')) {
    const file = new URL(`../public/firmware/store/${item.boardId}/${item.version}/${item.filename}`, import.meta.url)
    const bytes = await readFile(file)
    assert.equal(bytes.length % 4, 0)
    assert.equal(createHash('sha256').update(bytes).digest('hex'), item.sha256)
    assert.equal(createHash('md5').update(bytes).digest('hex'), item.usbMd5)
    assert.ok(bytes.includes(Buffer.from('Flash prepared in ')), `${item.filename} lacks the timed OTA downloader`)
    assert.ok(bytes.includes(Buffer.from('/api/v1/fleet/board/console')), `${item.filename} lacks the remote console`)
  }
})

test('ESP first flash includes Wi-Fi verification and preserves the existing boot layout', async () => {
  const root = new URL('../public/firmware/fleet/szpi_esp32s3/', import.meta.url)
  const manifest = JSON.parse(await readFile(new URL('manifest.json', root), 'utf8'))
  assert.equal(manifest.version, '1.0.0')
  assert.equal(manifest.wifiSetup, 'usb-verify-v1')
  assert.deepEqual(manifest.files.map(entry => entry.offset), [0, 0x8000, 0x10000, 0x610000])
  for (const entry of manifest.files) {
    const bytes = await readFile(new URL(entry.name, root))
    assert.equal(bytes.length, entry.size)
    assert.equal(createHash('sha256').update(bytes).digest('hex'), entry.sha256)
    if (entry.offset === 0x10000) {
      assert.ok(bytes.includes(Buffer.from('Flash prepared in ')))
      assert.ok(bytes.includes(Buffer.from('VIBEBOARD_WIFI1 BEGIN')))
      assert.ok(bytes.includes(Buffer.from('VB_WIFI_PROBE ')))
      assert.ok(bytes.includes(Buffer.from('VB_WIFI_TEST ')))
    }
  }
})

test('Huangshan USB OTA writes only the PAN app address', () => {
  const { images, requiredLayout, fallbackLayout } = panUsbOtaPlan('demo.bin', new Uint8Array(32))
  assert.deepEqual(images.map(image => image.address), [0x12218000])
  assert.deepEqual(requiredLayout.map(part => part.address), [0x12208000, 0x12008000, 0x12000000])
  assert.deepEqual(fallbackLayout.map(part => part.address), requiredLayout.map(part => part.address))
})

test('Huangshan remote-console first-flash assets match the app-only USB layout checks', async () => {
  const root = new URL('../public/firmware/fleet/sf32lb52-lchspi-ulp/', import.meta.url)
  const manifest = JSON.parse(await readFile(new URL('manifest.json', root), 'utf8'))
  assert.equal(manifest.version, '1.0.0')
  const { init, Sf32Protocol } = await import('../src/vendor/sifli/sftoolWeb.js')
  const wasm = await readFile(new URL('../src/vendor/sifli/sftool_web_bg.wasm', import.meta.url))
  await init({ module_or_path: wasm })
  const protocol = new Sf32Protocol()
  try {
    const { fallbackLayout } = panUsbOtaPlan('demo.bin', new Uint8Array(32))
    for (const part of fallbackLayout) {
      const entry = manifest.files.find(file => file.address === part.address)
      const image = await readFile(new URL(entry.name, root))
      assert.equal(image.length, part.size)
      assert.equal(createHash('sha256').update(image).digest('hex'), entry.sha256)
      assert.equal(protocol.crc32(image) >>> 0, part.crc)
    }
  } finally {
    protocol.free()
  }
})

test('ESP protects unrelated regions and selects the new image only after flash verification', {
  skip: !process.env.VIBEBOARD_TEST_ESP_STARTER,
}, async () => {
  const folder = process.env.VIBEBOARD_TEST_ESP_STARTER
  const parts = new Map([
    [0, await readFile(join(folder, '000000.bin'))],
    [0x8000, await readFile(join(folder, '008000.bin'))],
    [0x610000, blank()],
  ])
  const written = []
  const image = new Uint8Array([1, 2, 3, 4])
  const md5 = createHash('md5').update(image).digest('hex')
  let corrupt = false
  const loader = {
    readFlash: async (address, size) => parts.get(address).subarray(0, size),
    async writeFlash(options) {
      assert.equal(options.eraseAll, false)
      const [file] = options.fileArray
      written.push(file.address)
      parts.set(file.address, file.data)
    },
    async flashMd5sum(address) { return corrupt ? 'bad' : createHash('md5').update(parts.get(address)).digest('hex') },
  }
  corrupt = true
  await assert.rejects(writeEspUsbOta(loader, image, md5, () => {}), /应用分区写入校验失败/)
  assert.deepEqual(written.splice(0), [0x210000])
  corrupt = false
  await writeEspUsbOta(loader, image, md5, () => {})
  assert.deepEqual(written.splice(0), [0x210000, 0x610000])
  parts.set(0x8000, Buffer.alloc(3072))
  await assert.rejects(writeEspUsbOta(loader, image, md5, () => {}), /未检测到兼容/)
  assert.deepEqual(written, [])
})
