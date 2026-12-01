import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { readLocalEspIdfBuild } from '../src/utils/localEspIdfBuild.js'

const root = resolve(process.argv[2] || 'public', 'firmware/esp-idf')
async function readVerifiedBundle(example) {
  const folder = resolve(root, example)
  const manifest = JSON.parse(readFileSync(resolve(folder, 'integrity.json'), 'utf8'))
  assert.equal(manifest.boardId, 'szpi_esp32s3')
  const files = manifest.files.map(({ name, size, sha256 }) => {
    const data = readFileSync(resolve(folder, name))
    assert.equal(data.length, size)
    assert.equal(createHash('sha256').update(data).digest('hex'), sha256)
    return Object.assign(new Blob([data]), { webkitRelativePath: `${example}/${name}` })
  })
  return readLocalEspIdfBuild(files)
}
const firmware = await readVerifiedBundle('szpi-serial-demo')
assert.equal(firmware.flashSettings.flashSize, '16MB')
assert.deepEqual(firmware.flashFiles.map(item => item.offset), [0, 0x8000, 0x10000])
assert.ok(Buffer.from(await firmware.flashFiles[2].blob.arrayBuffer()).includes('Board running (%u)'))
for (const id of ['04-audio_es7210', '05-audio_es8311', '11-mp3_player', '12-speech_recognition']) {
  const example = await readVerifiedBundle(id)
  assert.ok(example.flashFiles.length >= 3, id)
  if (id.startsWith('11') || id.startsWith('12')) {
    assert.ok(example.flashFiles.some(file => /spiffs|storage/i.test(file.path)), 'Missing data partition: ' + id)
  }
  if (id.startsWith('12')) assert.ok(example.flashFiles.some(file => /srmodels/i.test(file.path)), 'Missing speech models')
}
console.log('Bundled serial and audio examples passed firmware hashes, ESP-IDF manifests and flash layout checks.')
