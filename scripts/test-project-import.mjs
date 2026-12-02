import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readdir, readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { unzipSync, zipSync, strToU8 } from 'fflate'
import { collectProjectFiles, digest, recognizeProject, szpi } from '../src/store/importProject.js'
import { buildProjectZip, previewProjectZip } from '../src/store/projectZip.js'
import { groupProjects } from '../src/store/catalog.js'
import { inspectProjectArchive } from '../apps/platform-api/src/adapters/projectArchive.ts'
import { createMemoryStore } from '../apps/platform-api/src/adapters/memory.ts'
import { createPlatform } from '../apps/platform-api/src/application/platform.ts'
import { createPlatformServer } from '../apps/platform-api/src/http/server.ts'
import { supportsPublishedRelease } from '../apps/platform-api/src/bootstrap.ts'
import recipes from '../src/store/projectRecipes.json' with { type: 'json' }
import assets from '../src/store/otaAssets.json' with { type: 'json' }

function file(path, content) {
  const result = new File([content], path.split('/').pop())
  Object.defineProperty(result, 'webkitRelativePath', { value: 'renamed-folder/' + path })
  return result
}

async function sample(dir, prefix = '') {
  const files = []
  for (const row of await readdir(dir, { withFileTypes: true })) {
    const url = new URL(row.name + (row.isDirectory() ? '/' : ''), dir)
    const name = prefix + row.name
    if (row.isDirectory()) files.push(...await sample(url, name + '/'))
    else files.push(file(name, await readFile(url)))
  }
  return files
}

const boot = new URL('../backend/compiler-service/examples/01-boot_key/', import.meta.url)
const metadata = { title: '导入的按键', summary: '串口显示按键状态。', boardId: szpi, target: 'esp32s3' }
const release = assets['01-boot_key']
const binary = await readFile(new URL('../public/firmware/store/' + szpi + '/' + release.version + '/' + release.filename, import.meta.url))

test('recognizes every packaged reference from its inputs, including two projects named lvgl', async () => {
  for (const id of Object.keys(recipes)) {
    if (recipes[id].external) {
      const asset = assets[id]
      const bytes = await readFile(new URL('../public/firmware/store/' + szpi + '/' + asset.version + '/' + asset.filename, import.meta.url))
      assert.equal(await digest(bytes), asset.sha256)
      continue
    }
    const project = await recognizeProject(await sample(new URL('../backend/compiler-service/examples/' + id + '/', import.meta.url)))
    assert.equal(project.recipeId, id)
    assert.equal(project.release.sha256, assets[id].sha256)
  }
})

test('changed or custom inputs never inherit an official binary by project or folder name', async () => {
  const base = await sample(boot)
  const changed = [...base.filter(f => f.name !== 'main.c'), file('main/main.c', 'void app_main(void) {}')]
  assert.ok((await recognizeProject(changed)).canBuild)
  assert.equal((await recognizeProject(changed)).release, undefined)
  const custom = await recognizeProject([...changed, file('components/dsp/CMakeLists.txt', 'idf_component_register()')])
  assert.equal(custom.canBuild, false)
  const other = await recognizeProject([...changed, file('sdkconfig', 'CONFIG_IDF_TARGET="esp32c3"')])
  assert.equal(other.boardId, null)
  assert.equal(other.canBuild, false)
  await assert.rejects(recognizeProject([file('build/flasher_args.json', '{}')]), /根 CMakeLists/)
})

test('ZIP round trip preserves binary assets, strips configured credentials and omits local build outputs', async () => {
  const input = [...await sample(boot), file('main/sample.pcm', Uint8Array.of(1, 0, 13, 10, 255)),
    file('sdkconfig', 'CONFIG_WIFI_PASSWORD="private"\nCONFIG_BOARD_TYPE_LOCAL=y\n'),
    file('build/app.bin', 'build cache'), file('.git/config', 'private'), file('.env.local', 'private')]
  const { files } = collectProjectFiles(input)
  const { blob } = await buildProjectZip(files, metadata, binary)
  const preview = await previewProjectZip(blob)
  assert.equal(preview.manifest.ota.sha256, release.sha256)
  const bytes = Buffer.from(await blob.arrayBuffer())
  const { project, image } = await inspectProjectArchive(bytes)
  assert.equal(project.id, 'pkg-' + await digest(bytes))
  assert.deepEqual(image, binary)
  const entries = unzipSync(bytes)
  assert.equal(entries['project/build/app.bin'], undefined)
  assert.equal(entries['project/.env.local'], undefined)
  assert.deepEqual([...entries['project/main/sample.pcm']], [1, 0, 13, 10, 255])
  assert.equal(new TextDecoder().decode(entries['project/sdkconfig']), 'CONFIG_WIFI_PASSWORD=""\nCONFIG_BOARD_TYPE_LOCAL=y\n')
  assert.equal(await digest(await (await buildProjectZip(files, metadata, binary)).blob.arrayBuffer()), project.id.slice(4))
  const changedBoard = { ...preview.manifest, boardId: null }
  const tamper = extra => Buffer.from(zipSync({ ...entries, ...extra }))
  await assert.rejects(inspectProjectArchive(tamper({ 'manifest.json': strToU8(JSON.stringify(changedBoard)) })), /不匹配/)
  await assert.rejects(inspectProjectArchive(tamper({ 'firmware.bin': new Uint8Array(2048) })), /不匹配/)
  const damaged = Uint8Array.from(binary)
  damaged[6000] ^= 1
  const stale = { ...preview.manifest, ota: { ...preview.manifest.ota, sha256: await digest(damaged) } }
  await assert.rejects(inspectProjectArchive(tamper({ 'manifest.json': strToU8(JSON.stringify(stale)), 'firmware.bin': damaged })), /不匹配/)
  await assert.rejects(inspectProjectArchive(tamper({ 'project/../outside.c': strToU8('') })))
  await assert.rejects(inspectProjectArchive(Buffer.from('invalid')))
})

test('a local binary requires a matching flash manifest and the fleet partition table', async () => {
  const source = [...await sample(boot), file('main/local.h', '// custom')]
  const flash = { extra_esptool_args: { chip: 'esp32s3' }, flash_settings: { flash_size: '16MB' },
    app: { file: 'vb_native_v1.bin', offset: '0x10000' }, 'partition-table': { file: 'partition_table/partition-table.bin', offset: '0x8000' },
    flash_files: { '0x10000': 'vb_native_v1.bin', '0x8000': 'partition_table/partition-table.bin' } }
  const table = await readFile(new URL('../public/firmware/fleet/szpi_esp32s3/008000.bin', import.meta.url))
  const base = [...source, file('build/vb_native_v1.bin', binary), file('build/flasher_args.json', JSON.stringify(flash))]
  assert.equal((await recognizeProject(base)).localImage, null)
  const local = await recognizeProject([...base, file('build/partition_table/partition-table.bin', table)])
  assert.equal(local.localImage.version, release.version)
  table[5] ^= 1
  assert.equal((await recognizeProject([...base, file('build/partition_table/partition-table.bin', table)])).localImage, null)
})

test('publishes an immutable ZIP once and installs its verified image on two authorized devices', async t => {
  const devices = [{ id: 'desk', boardId: szpi }, { id: 'lab', boardId: szpi }, { id: 'other', boardId: 'esp32s3' }]
    .map(d => ({ ...d, name: d.id, ownerId: 'owner' }))
  const store = createMemoryStore({ devices, apps: [] })
  const platform = createPlatform({ store, clock: () => new Date().toISOString(), newId: randomUUID, supportsRelease: supportsPublishedRelease })
  const accounts = { owner: { type: 'account', id: 'owner', scopes: ['read', 'install'] },
    author: { type: 'account', id: 'author', scopes: ['publish'] } }
  const packages = { store: store.packages, inspect: inspectProjectArchive }
  const server = createPlatformServer(platform, token => accounts[token] ||
    (devices.some(d => d.id === token) ? { type: 'device', id: token } : null), undefined, undefined, packages)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const api = 'http://127.0.0.1:' + server.address().port + '/api/v1/'
  packages.api = api
  const { files } = collectProjectFiles(await sample(boot))
  const { blob } = await buildProjectZip(files, metadata, binary)
  const upload = (body, token) => fetch(api + 'project-packages', {
    method: 'POST', body, headers: { 'Content-Type': 'application/zip', ...(token && { Authorization: 'Bearer ' + token }) },
  })
  assert.equal((await upload(blob)).status, 401)
  assert.equal((await upload(blob, 'owner')).status, 403)
  assert.equal((await upload(new Blob(['bad archive']), 'author')).status, 400)
  const responses = await Promise.all([upload(blob, 'author'), upload(blob, 'author')])
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 201])
  const { project } = await responses[0].json()
  assert.deepEqual(await (await fetch(api + 'project-packages/' + project.id + '.zip')).arrayBuffer(), await blob.arrayBuffer())
  const sourceOnly = (await buildProjectZip(files, metadata, null)).blob
  assert.equal((await upload(sourceOnly, 'author')).status, 201)
  const { projects } = await (await fetch(api + 'project-packages')).json()
  assert.equal(projects.length, 2)
  const { apps } = await (await fetch(api + 'apps')).json()
  assert.deepEqual(apps.map(a => a.id), [project.id])
  const groups = groupProjects(apps.map(app => ({ ...app, boards: [szpi] })), projects)
  const group = groups.find(g => g.id === szpi)
  assert.equal(group.projects.filter(p => p.platformApp?.id === project.id).length, 1)
  assert.equal(group.projects.find(p => p.id === projects.find(row => !row.version).id).update, undefined)
  const post = (path, token, fields) => fetch(api + path, { method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Idempotency-Key': randomUUID(), 'Content-Type': 'application/json' },
    body: JSON.stringify(fields) })
  assert.equal((await post('installations', 'owner', { appId: project.id, deviceId: 'other' })).status, 409)
  for (const id of ['desk', 'lab']) {
    assert.equal((await post('installations', 'owner', { appId: project.id, deviceId: id })).status, 201)
    const { job } = await (await post('device/jobs/claim', id, {})).json()
    assert.equal(job.sha256, release.sha256)
    assert.deepEqual(Buffer.from(await (await fetch(job.artifactUrl)).arrayBuffer()), binary)
    for (const status of ['downloading', 'starting', 'succeeded']) {
      assert.equal((await post('device/jobs/' + job.installId + '/report', id,
        { status, version: job.version, sha256: job.sha256 })).status, 200)
    }
  }
})
