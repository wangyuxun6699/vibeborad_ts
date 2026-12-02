import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { unzipSync } from 'fflate'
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

const retiredHost = Buffer.from('vibeboard.' + 'ldcx.tech')
const mainOrigin = Buffer.from('https://ldcx.tech')

test('published Huangshan application images and MP3 tracks use the main domain', async () => {
  for (const [project, release] of Object.entries(assets)) {
    if (release.boardId !== 'sf32lb52-lchspi-ulp' && project !== '11-mp3_player') continue
    const folder = new URL(`../public/firmware/store/${release.boardId}/${release.version}/`, import.meta.url)
    const app = await readFile(new URL(release.filename, folder))
    assert.equal(app.length, release.size)
    assert.equal(createHash('sha256').update(app).digest('hex'), release.sha256)
    assert.equal(app.includes(retiredHost), false)
    if (project === '11-mp3_player') {
      for (const name of ['Canon.mp3', 'For_Elise.mp3', 'new_epic.mp3']) {
        const track = await readFile(new URL(`assets/${name}`, folder))
        assert.ok(app.includes(Buffer.from(`https://ldcx.tech/Vibeboard/firmware/store/${release.boardId}/${release.version}/assets/${name}`)))
        assert.ok(app.includes(Buffer.from(createHash('sha256').update(track).digest('hex'))))
      }
    } else {
      assert.ok(app.includes(mainOrigin))
      assert.ok(app.includes(Buffer.from(`VIBEBOARD-FLEET/1/${release.boardId}|${release.version}|`)))
    }
  }
})

test('ESP first flash includes Wi-Fi verification and preserves the existing boot layout', async () => {
  const root = new URL('../public/firmware/fleet/szpi_esp32s3/', import.meta.url)
  const manifest = JSON.parse(await readFile(new URL('manifest.json', root), 'utf8'))
  assert.equal(manifest.version, '1.0.0')
  assert.equal(manifest.wifiSetup, 'factory-blufi-v1')
  assert.deepEqual(manifest.files.map(entry => entry.offset), [0, 0x8000, 0x10000, 0x610000])
  for (const entry of manifest.files) {
    const bytes = await readFile(new URL(entry.name, root))
    assert.equal(bytes.length, entry.size)
    assert.equal(createHash('sha256').update(bytes).digest('hex'), entry.sha256)
    if (entry.offset === 0x10000) {
      assert.ok(bytes.length <= 0x200000)
      assert.ok(bytes.includes(Buffer.from('Device-%02X%02X%02X')))
      assert.ok(bytes.includes(Buffer.from('BluFi setup: %s')))
      assert.ok(bytes.includes(Buffer.from('62cf76db70ee5e9bd447f5d0b0a7985e', 'hex')))
      assert.ok(bytes.includes(Buffer.from('ble_pin')))
      assert.equal(bytes.includes(Buffer.from('setup_psk')), false)
      assert.ok(bytes.includes(Buffer.from('Flash prepared in ')))
      assert.ok(bytes.includes(Buffer.from('VIBEBOARD_WIFI1 BEGIN')))
      assert.ok(bytes.includes(Buffer.from('VB_WIFI_PROBE ')))
      assert.ok(bytes.includes(Buffer.from('VB_WIFI_TEST ')))
    }
  }
})

test('Huangshan USB OTA writes only the PAN app address with all supported boot layouts', () => {
  const { images, otaLayouts } = panUsbOtaPlan('demo.bin', new Uint8Array(32))
  assert.deepEqual(images.map(image => image.address), [0x12218000])
  assert.equal(otaLayouts.length, 3)
  for (const layout of otaLayouts) {
    assert.deepEqual(layout.map(part => part.address), [0x12208000, 0x12008000, 0x12000000])
  }
})

test('Huangshan first-flash assets for the main domain match the app-only USB layout checks', async () => {
  const root = new URL('../public/firmware/fleet/sf32lb52-lchspi-ulp/', import.meta.url)
  const manifest = JSON.parse(await readFile(new URL('manifest.json', root), 'utf8'))
  assert.equal(manifest.version, '1.0.0')
  const { init, Sf32Protocol } = await import('../src/vendor/sifli/sftoolWeb.js')
  const wasm = await readFile(new URL('../src/vendor/sifli/sftool_web_bg.wasm', import.meta.url))
  await init({ module_or_path: wasm })
  const protocol = new Sf32Protocol()
  try {
    const { otaLayouts: [currentLayout] } = panUsbOtaPlan('demo.bin', new Uint8Array(32))
    for (const part of currentLayout) {
      const entry = manifest.files.find(file => file.address === part.address)
      const image = await readFile(new URL(entry.name, root))
      assert.equal(image.length, part.size)
      assert.equal(createHash('sha256').update(image).digest('hex'), entry.sha256)
      assert.equal(protocol.crc32(image) >>> 0, part.crc)
    }
    for (const entry of manifest.files) {
      const image = await readFile(new URL(entry.name, root))
      assert.equal(image.includes(retiredHost), false)
      if (/\/(main|dfu)\.bin$/.test(entry.name)) assert.ok(image.includes(mainOrigin))
    }
  } finally {
    protocol.free()
  }
})

test('LCD, Nano and standalone PAN starter packages carry main-domain application and DFU images', async () => {
  const firmware = new URL('../public/firmware/', import.meta.url)
  for (const board of ['sf32lb52-lcd_n16r8', 'sf32lb52-nano_a128r16']) {
    const root = new URL(`fleet/${board}/`, firmware)
    const manifest = JSON.parse(await readFile(new URL('manifest.json', root), 'utf8'))
    assert.equal(manifest.boardId, board)
    for (const entry of manifest.files) {
      const image = await readFile(new URL(entry.name, root))
      assert.equal(image.length, entry.size)
      assert.equal(createHash('sha256').update(image).digest('hex'), entry.sha256)
      assert.equal(image.includes(retiredHost), false)
      if (/\/(main|dfu)\.bin$/.test(entry.name)) assert.ok(image.includes(mainOrigin))
    }
  }
  const packages = ['huangshan-pan-ota-v1.0.zip', 'fleet/sf32lb52-nano_a128r16/vendor-first-flash.zip']
  for (const path of packages) {
    const archive = await readFile(new URL(path, firmware))
    const entries = unzipSync(archive, { filter: ({ name }) => /\/(main|dfu)\.bin$/.test(name) })
    assert.equal(Object.keys(entries).length, 2)
    for (const image of Object.values(entries).map(bytes => Buffer.from(bytes))) {
      assert.equal(image.includes(retiredHost), false)
      assert.ok(image.includes(mainOrigin) || image.includes(Buffer.from('ldcx.tech\0')))
    }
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
