import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { loadPublishedFleetImages } from '../src/adapters/fleetPublished.ts'

test('loads only the approved, intact local artifact for an exact project and version', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'vb-published-test-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const root = join(folder, 'szpi_esp32s3', '1.0.2')
  await mkdir(root, { recursive: true })
  const path = join(root, 'serial-heartbeat.bin')
  const image = await readFile(new URL('../../../public/firmware/store/szpi_esp32s3/1.0.2/serial-heartbeat.bin', import.meta.url))
  await writeFile(path, image)
  const release = {
    boardId: 'szpi_esp32s3', version: '1.0.2', filename: 'serial-heartbeat.bin',
    size: image.length, sha256: createHash('sha256').update(image).digest('hex'),
  }
  await writeFile(join(folder, 'releases.json'), JSON.stringify({ 'esp-serial': release }))
  const read = await loadPublishedFleetImages(folder)
  assert.deepEqual(await read('esp-serial', '1.0.2'), image)
  await assert.rejects(read('esp-serial', '1.0.1'), { code: 'not_found' })
  await assert.rejects(read('../serial-heartbeat', '1.0.2'), { code: 'not_found' })
  const corrupted = Buffer.from(image)
  corrupted[corrupted.length - 1] ^= 1
  await writeFile(path, corrupted)
  await assert.rejects(read('esp-serial', '1.0.2'), { code: 'unavailable' })
  await writeFile(join(folder, 'releases.json'), JSON.stringify({ 'esp-serial': { ...release, filename: '../../out.bin' } }))
  await assert.rejects(loadPublishedFleetImages(folder), /Invalid fleet release catalog entry/)
})
