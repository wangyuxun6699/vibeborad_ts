import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { unzipSync } from 'fflate'
import { buildBoardPackages } from './board-base-packages.mjs'
import { readDkApplicationFolder, validateDkApplication, writeBoardUf2 } from '../src/utils/boardBasePackage.js'
import { readEspOtaApplication, readLocalEspIdfBuild } from '../src/utils/localEspIdfBuild.js'
import { decodeXiaoApplicationUf2 } from '../src/utils/nordicXiaoFlash.js'
import { readHuangshanFirmwareFolder } from '../src/utils/huangshanUsbFlash.js'

const hash = data => createHash('sha256').update(data).digest('hex')
const unpackJson = data => JSON.parse(new TextDecoder().decode(data))
const filesIn = (files, prefix = '') => Object.entries(files)
  .filter(([name]) => name.startsWith(prefix))
  .map(([name, data]) => Object.assign(new Blob([data]), {
    name: name.split('/').at(-1), webkitRelativePath: 'build/' + name.slice(prefix.length),
  }))
const { catalog, assets } = buildBoardPackages()
const deployed = process.argv[2]
const readAsset = path => deployed ? readFileSync(join(deployed, path)) : assets.get(path)
assert.equal(Object.keys(catalog).length, 6)
assert.equal(assets.size, 7)
const bundles = {}
for (const [id, meta] of Object.entries(catalog)) {
  const bytes = readAsset(meta.path)
  assert.equal(bytes.length, meta.size)
  assert.equal(hash(bytes), meta.sha256)
  assert.ok(meta.path.startsWith('firmware/base/' + id + '/'))
  const files = unzipSync(bytes)
  assert.equal(unpackJson(files['vibeboard-package.json']).id, id)
  assert.ok(files['INSTALL.txt'].length)
  for (const file of unpackJson(files['vibeboard-package.json']).files) {
    assert.equal(files[file.path].length, file.size)
    assert.equal(hash(files[file.path]), file.sha256)
  }
  assert.ok(!Object.keys(files).some(name => /(^|\/)(?:\._|nvs-private|device-.*\.json)/.test(name)))
  bundles[id] = files
}

const esp = bundles.szpi_esp32s3
for (const [prefix, name] of [['', 'vibeboard_ble_ota_receiver'], ['platform-v1/', 'vb_native_v1']]) {
  const firmware = await readLocalEspIdfBuild(filesIn(esp, prefix))
  assert.deepEqual(firmware.flashFiles.map(f => f.offset), [0, 0x8000, 0x10000, 0x610000])
  const app = await readEspOtaApplication(firmware.flashFiles[2].blob)
  assert.ok(Buffer.from(app, 80, 32).toString().startsWith(name + '\0'))
  if (!prefix) assert.ok(Buffer.from(app).includes('ESP32-Vibe-OTA'))
  await assert.rejects(readEspOtaApplication(firmware.flashFiles[0].blob), /应用镜像格式/)
}
const huangshan = await readHuangshanFirmwareFolder(filesIn(bundles.huangshan_pi_sf32lb52))
assert.equal(huangshan.images.length, 6)
assert.ok(huangshan.images.some(image => image.name === 'dfu_pan.bin' && image.address === 0x12008000))

for (const [id, target] of [['seeed_xiao_nrf52840', 'xiao_ble'], ['seeed_xiao_nrf52840_sense', 'xiao_ble/nrf52840/sense']]) {
  const files = bundles[id]
  assert.equal(unpackJson(files['hello/manifest.json']).boardTarget, target)
  assert.ok(decodeXiaoApplicationUf2(files['hello/app.uf2']).length)
  const boardId = catalog[id].uf2BoardId
  const updater = Object.keys(files).find(name => name.startsWith('bootloader/'))
  const recovery = Object.keys(files).find(name => name.startsWith('recovery/'))
  assert.ok(Buffer.from(files[updater]).includes(boardId), updater)
  assert.ok(recovery.endsWith('_s140_7.3.0.hex'))
  assert.equal(recovery.includes('_sense_'), target.endsWith('/sense'))
}

const dk = catalog.nrf52840dk_nrf52840
const dkFiles = bundles[dk.id]
const sample = readAsset(dk.application.path)
assert.equal(hash(sample), dk.application.sha256)
const folder = filesIn(dkFiles, 'application/')
assert.equal((await readDkApplicationFolder(folder)).name, dk.application.filename)
assert.equal(sample.length, dkFiles['application/' + dk.application.filename].length)
validateDkApplication(sample)
assert.throws(() => validateDkApplication(bundles.seeed_xiao_nrf52840['hello/app.uf2']), /0x26000/)
const badFolder = folder.map(file => file.name.endsWith('.json') ? Object.assign(new Blob([JSON.stringify({
  ...unpackJson(dkFiles['application/manifest.json']), boardTarget: 'xiao_ble',
})]), { name: file.name, webkitRelativePath: file.webkitRelativePath }) : file)
await assert.rejects(readDkApplicationFolder(badFolder), /板型不符/)

const writes = []
let boardId = catalog.seeed_xiao_nrf52840.uf2BoardId
const directory = { async getFileHandle(name, options) {
  if (name === 'INFO_UF2.TXT') return { getFile: async () => new Blob(['Board-ID: ' + boardId + '\r\n']) }
  assert.deepEqual([name, options], ['app.uf2', {create: true}])
  return { createWritable: async () => ({ write: data => writes.push(hash(data)), close() {} }) }
} }
const { signal } = new AbortController()
await assert.rejects(writeBoardUf2(directory, dk, () => assert.fail('wrong drive'), signal), /板型不符/)
boardId = dk.uf2BoardId
await assert.rejects(writeBoardUf2(directory, dk, () => sample, AbortSignal.abort()), { name: 'AbortError' })
assert.deepEqual(writes, [])
await writeBoardUf2(directory, dk, () => sample, signal)
assert.deepEqual(writes, [dk.application.sha256])
assert.ok(bundles['rv1126b-aura']['runtime/install.sh'])
assert.ok(bundles['rv1126b-aura']['runtime/platform_device.py'])
console.log('Six board packages, first-flash images, OTA application layouts, wrong-board refusal and retry passed.')
