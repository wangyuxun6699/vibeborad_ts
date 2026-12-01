import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { readLocalEspIdfBuild } from '../src/utils/localEspIdfBuild.js'

const root = resolve(process.argv[2] || 'public', 'firmware/esp-idf/szpi-serial-demo')
const manifest = JSON.parse(readFileSync(resolve(root, 'integrity.json'), 'utf8'))
assert.equal(manifest.boardId, 'szpi_esp32s3')
const files = manifest.files.map(({ name, size, sha256 }) => {
  const data = readFileSync(resolve(root, name))
  assert.equal(data.length, size)
  assert.equal(createHash('sha256').update(data).digest('hex'), sha256)
  return Object.assign(new Blob([data]), { webkitRelativePath: `szpi-serial-demo/${name}` })
})
const firmware = await readLocalEspIdfBuild(files)
assert.equal(firmware.flashSettings.flashSize, '16MB')
assert.deepEqual(firmware.flashFiles.map(item => item.offset), [0, 0x8000, 0x10000])
assert.ok(Buffer.from(await firmware.flashFiles[2].blob.arrayBuffer()).includes('Board running (%u)'))
console.log('SZPI ESP32-S3 bundled demo files, hashes, release manifest and flash offsets passed.')
