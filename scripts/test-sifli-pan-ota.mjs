import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { crc32 } from 'node:zlib'
import { createSifliOtaHandler } from '../backend/huangshan-service/sifliOta.mjs'

test('SiFli PAN registration, board-specific release lookup and image delivery', async t => {
  const root = await mkdtemp(join(tmpdir(), 'vibeboard-sifli-ota-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const publicOrigin = 'https://vibeboard.example.com'
  const handler = createSifliOtaHandler({ root, origin: publicOrigin })
  const server = createServer((req, res) => {
    if (!handler(req, res)) res.writeHead(404).end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const local = `http://127.0.0.1:${server.address().port}`
  const model = 'sf32lb52-lchspi-ulp'
  const solution = 'SF32LB52_ULP_NOR_TFT_CO5300'
  const chipId = '01234567-89ab-cdef-0123-456789abcdef'
  const register = body => fetch(`${local}/sifli-ota/register`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
  const registration = { model, solution, chip_id: chipId, mac: '00:11:22:33:44:55', version: 'v1.0', ota_version: 'v1.0' }
  assert.equal((await register(registration)).status, 200)
  assert.equal((await register({ ...registration, model: 'other-board' })).status, 400)
  assert.equal((await register('x'.repeat(4100))).status, 413)

  const endpoint = `${local}/sifli-ota/v2/example/pan_ota/${solution}/${model}`
  const query = () => fetch(`${endpoint}?chip_id=${chipId}&version=latest`)
  assert.deepEqual(await (await query()).json(), { result: 200, data: [] })
  assert.equal((await fetch(`${endpoint}?chip_id=invalid&version=latest`)).status, 400)

  const version = 'v1.1'
  const payload = Buffer.from('firmware fixture')
  const crc = `0x${crc32(payload, 0xffffffff).toString(16).padStart(8, '0')}`
  const address = '0x12218000'
  const regionSize = '0x00300000'
  const folder = join(root, version)
  await mkdir(folder)
  await writeFile(join(folder, 'main.bin'), payload)
  await writeFile(join(folder, `${version}.bin`), '')
  await writeFile(join(folder, 'manifest.json'), JSON.stringify({
    board: model, version, address, regionSize, size: payload.length, crc32: crc,
  }))
  await writeFile(join(root, 'latest'), version)

  const { data: [release] } = await (await query()).json()
  assert.equal(release.name, version)
  assert.deepEqual(release.files[0], {
    file_id: 1, file_name: 'main.bin', file_size: payload.length, crc32: crc, addr: address,
    region_size: regionSize, url: `${publicOrigin}/sifli-ota/firmware/${version}/main.bin`,
  })
  assert.equal(release.files[1].file_id, undefined)
  const url = release.files[0].url.replace(publicOrigin, local)
  const head = await fetch(url, { method: 'HEAD' })
  assert.equal(head.headers.get('content-length'), String(payload.length))
  assert.deepEqual(Buffer.from(await (await fetch(url)).arrayBuffer()), payload)
  assert.equal((await fetch(url.replace('main.bin', 'manifest.json'))).status, 404)
  assert.equal((await fetch(url.replace(version, 'v0.0'))).status, 404)
  await writeFile(join(folder, 'main.bin'), '')
  assert.equal((await query()).status, 500)
})
