import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

// Run against an isolated PostgreSQL-backed platform API with Spark-built fixtures.
const [base, fixtureRoot] = process.argv.slice(2)
if (!base || !fixtureRoot) throw new Error('Usage: node test-fleet-live.mjs <isolated-api-origin> <fixture-folder>')
const prefix = '/api/v1/fleet'
const owner = 'vbw_' + randomBytes(32).toString('hex')
const stranger = 'vbw_' + randomBytes(32).toString('hex')
const digest = buffer => createHash('sha256').update(buffer).digest('hex')
const published = process.argv.includes('--published')
  ? JSON.parse(await readFile(new URL('../src/store/otaAssets.json', import.meta.url), 'utf8'))
  : null

async function request(path, { key = owner, method = 'GET', body, projectId, status = 200 } = {}) {
  const headers = key ? { Authorization: 'Bearer ' + key } : {}
  if (body !== undefined) headers['Content-Type'] = Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json'
  if (projectId !== undefined) headers['X-VibeBoard-Project'] = projectId
  const response = await fetch(base + prefix + path, {
    method, headers, body: body === undefined || Buffer.isBuffer(body) ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  })
  assert.equal(response.status, status, path + (response.status === status ? '' : ': ' + await response.text()))
  return response
}

async function pair(boardId, hardwareId) {
  const add = key => request('/pairings', { method: 'POST', key, body: { name: boardId, boardId }, status: 201 }).then(r => r.json())
  const mine = await add(owner)
  const other = await add(stranger)
  const check = (token, version, attempt = '', status = 200) => request('/board/check', {
    key: token, method: 'POST', status, body: { boardId, hardwareId, version, attempt },
  })
  assert.equal((await request('/pairings/' + mine.id).then(r => r.json())).deviceId, null)
  await request('/pairings/' + mine.id, { key: stranger, status: 404 })
  await check(mine.token, '1.0.0')
  assert.equal((await request('/pairings/' + mine.id).then(r => r.json())).deviceId, mine.id)
  await check(other.token, '1.0.0', '', 403)
  return { ...mine, check: (...args) => check(mine.token, ...args) }
}

async function publish(board, image, projectId) {
  const path = '/devices/' + board.id + '/releases'
  await request(path, { method: 'PUT', body: image, status: 400 })
  await request(path, { key: stranger, method: 'PUT', body: image, projectId, status: 404 })
  const options = { method: 'PUT', body: image, projectId, status: 201 }
  const first = await request(path, options).then(r => r.json())
  assert.equal(first.version, '1.0.1')
  assert.equal(first.sha256, digest(image))
  assert.deepEqual(await request(path, options).then(r => r.json()), first)
  await request(path, { ...options, projectId: 'different-project', status: 409 })
  const head = await request('/artifacts/' + first.id + '.bin', { key: '', method: 'HEAD' })
  assert.equal(Number(head.headers.get('content-length')), image.length)
  const binary = await request('/artifacts/' + first.id + '.bin', { key: '' }).then(r => r.arrayBuffer())
  assert.equal(digest(Buffer.from(binary)), first.sha256)
  return first
}

const devices = async key => (await request('/devices', { key }).then(r => r.json())).devices
const get = async id => (await devices(owner)).find(row => row.id === id)
await request('/devices', { key: '', status: 401 })
const espMac = randomBytes(6).toString('hex')
const esp = await pair('szpi_esp32s3', espMac)
const otherEsp = await pair('szpi_esp32s3', randomBytes(6).toString('hex'))
const pan = await pair('sf32lb52-lchspi-ulp', randomUUID())
assert.deepEqual(await devices(stranger), [])
assert.equal((await get(esp.id)).status, 'online')
assert.equal((await get(pan.id)).status, 'online')
assert.equal((await get(esp.id)).projectId, null)
assert.equal((await get(pan.id)).projectId, null)
assert.equal((await get(esp.id)).updateStage, null)

const espImage = await readFile(join(fixtureRoot, 'szpi-test-1.0.1/app-ota.bin'))
const panImage = await readFile(join(fixtureRoot, 'pan-test-1.0.1/main.bin'))
await request('/devices/' + esp.id + '/releases/1.0.1', { method: 'PUT', body: panImage, status: 409 })
const espRelease = await publish(esp, espImage, 'esp-ota-test')
assert.equal((await otherEsp.check('1.0.0').then(r => r.json())).job, null)
await request('/board/update/' + espRelease.id, {
  key: otherEsp.token, method: 'POST', body: { status: 'downloading' }, status: 404,
})
const panRelease = await publish(pan, panImage, 'sifli-ota-test')
assert.equal((await get(esp.id)).status, 'updating')
assert.equal((await get(pan.id)).status, 'updating')
assert.equal((await get(esp.id)).projectId, null)
assert.equal((await get(esp.id)).pendingProjectId, 'esp-ota-test')
assert.equal((await get(esp.id)).desiredReleaseId, espRelease.id)
assert.equal((await get(esp.id)).desiredProjectId, 'esp-ota-test')
assert.equal((await get(esp.id)).updateStage, 'queued')
assert.equal((await get(pan.id)).updateStage, 'queued')
const job = (await esp.check('1.0.0').then(r => r.json())).job
assert.equal(job.installId, espRelease.id)
assert.equal(job.sha256, espRelease.sha256)
assert.equal((await get(esp.id)).status, 'updating')
assert.equal((await get(esp.id)).updateStage, 'claimed')

async function checkpoint(release, status, httpStatus = 200) {
  return request('/board/update/' + release.id, { key: esp.token, method: 'POST', status: httpStatus, body: { status } })
}
await checkpoint(espRelease, 'downloading')
assert.equal((await get(esp.id)).updateStage, 'downloading')
await checkpoint(espRelease, 'starting')
await checkpoint(espRelease, 'downloading')
await esp.check('1.0.0')
assert.equal((await get(esp.id)).updateStage, 'starting')

const report = (sha256, status) => request('/board/update/' + espRelease.id, {
  key: esp.token, method: 'POST', status,
  body: { status: 'succeeded', sha256, version: '1.0.1' },
})
await report('0'.repeat(64), 409)
assert.equal((await get(esp.id)).status, 'updating')
assert.equal((await get(esp.id)).projectId, null)
await report(espRelease.sha256, 200)
assert.equal((await get(esp.id)).status, 'online')
assert.equal((await get(esp.id)).version, '1.0.1')
assert.equal((await get(esp.id)).projectId, 'esp-ota-test')
await checkpoint(espRelease, 'starting')
assert.equal((await get(esp.id)).updateStage, 'confirmed')
assert.equal((await get(esp.id)).pendingProjectId, null)
assert.equal((await esp.check('1.0.1').then(r => r.json())).job, null)

// A queued or failed newer update must preserve the previous running project.
const newer = Buffer.from(espImage)
newer.write('1.0.2', 48, 'ascii')
const next = await request('/devices/' + esp.id + '/releases', {
  method: 'PUT', body: newer, projectId: 'esp-serial', status: 201,
}).then(r => r.json())
assert.equal(next.version, '1.0.2')
assert.equal((await get(esp.id)).projectId, 'esp-ota-test')
assert.equal((await get(esp.id)).pendingProjectId, 'esp-serial')
assert.equal((await get(esp.id)).updateStage, 'queued')
await checkpoint(espRelease, 'starting', 404)
await checkpoint(next, 'starting')
await checkpoint(next, 'rolled_back')
await checkpoint(next, 'downloading')
assert.equal((await get(esp.id)).projectId, 'esp-ota-test')
assert.equal((await get(esp.id)).pendingProjectId, null)
assert.equal((await get(esp.id)).desiredProjectId, 'esp-serial')
assert.equal((await get(esp.id)).updateStage, 'starting')
assert.equal((await get(esp.id)).status, 'failed')

const panCheck = await pan.check('1.0.0')
assert.ok(Number(panCheck.headers.get('content-length')) > 0)
assert.equal((await panCheck.json()).pan, panRelease.id)
assert.equal((await get(pan.id)).updateStage, 'claimed')
const manifest = await request('/pan/' + panRelease.id + '/manifest', { key: '' }).then(r => r.json())
assert.equal(manifest.data[0].name, '1.0.1')
assert.equal(manifest.data[0].files[0].addr, '0x12218000')
assert.equal(manifest.data[0].files[0].file_size, panImage.length)
assert.equal((await pan.check('1.0.0', panRelease.id).then(r => r.json())).pan, null)
assert.equal((await get(pan.id)).status, 'failed')
assert.equal((await get(pan.id)).projectId, null)
await pan.check('1.0.1', panRelease.id)
assert.equal((await get(pan.id)).status, 'online')
assert.equal((await get(pan.id)).version, '1.0.1')
assert.equal((await get(pan.id)).projectId, 'sifli-ota-test')
assert.equal((await get(pan.id)).updateStage, 'confirmed')
if (published) {
  const demo = await pair('szpi_esp32s3', randomBytes(6).toString('hex'))
  const path = '/devices/' + demo.id + '/releases/published'
  const queue = projectId => request(path, {
    method: 'PUT', body: { projectId, version: published[projectId].version }, status: 201,
  }).then(r => r.json())
  async function finish(release, previousVersion, projectId) {
    assert.equal((await demo.check(previousVersion).then(r => r.json())).job.installId, release.id)
    await request('/board/update/' + release.id, { key: demo.token, method: 'POST', body: {
      status: 'succeeded', sha256: release.sha256, version: release.version,
    } })
    assert.equal((await get(demo.id)).projectId, projectId)
  }
  const boot = await queue('01-boot_key')
  await finish(boot, '1.0.0', '01-boot_key')
  const stock = published['esp-serial']
  const serialImage = await readFile(new URL('../public/firmware/store/' + [stock.boardId, stock.version, stock.filename].join('/'), import.meta.url))
  await request('/devices/' + demo.id + '/releases', { method: 'PUT', body: serialImage, projectId: 'esp-serial', status: 409 })
  const serial = await queue('esp-serial')
  await finish(serial, boot.version, 'esp-serial')
  assert.deepEqual(await queue('01-boot_key'), boot)
  assert.equal((await get(demo.id)).updateStage, 'queued')
  await finish(boot, serial.version, '01-boot_key')
  console.log('Server-side publishing uses only a project/version request and allows switching verified ESP examples.')
}
console.log('ESP and SiFli inferred BIN versions, tracked pending and running projects, and preserved confirmed projects after rollback.')

const matchUsb = (key, hardwareId) => request('/usb-device-match', {
  method: 'POST', key, body: { boardId: 'szpi_esp32s3', hardwareId },
}).then(r => r.json())
const recordUsb = (body, key = owner, status = 200) => request('/usb-flash', { method: 'PUT', body, key, status })
const { device: usbEsp } = await matchUsb(owner, espMac)
assert.equal(usbEsp.id, esp.id)
assert.equal((await matchUsb(stranger, espMac)).device, null)
assert.equal((await matchUsb(owner, randomBytes(6).toString('hex'))).device, null)

const espFlash = { boardId: 'szpi_esp32s3', deviceId: esp.id, hardwareId: espMac,
  projectId: '12-speech_recognition', revision: usbEsp.projectRevision, flashId: randomUUID() }
await recordUsb(espFlash, stranger, 404)
await recordUsb({ ...espFlash, hardwareId: randomBytes(6).toString('hex') }, owner, 404)
await recordUsb({ ...espFlash, projectId: 'sifli-hello' }, owner, 400)
assert.equal((await get(esp.id)).projectSource, 'ota')
assert.equal((await get(esp.id)).projectId, 'esp-ota-test')
const saved = await recordUsb(espFlash).then(r => r.json())
assert.deepEqual(await recordUsb(espFlash).then(r => r.json()), saved)
assert.equal((await get(esp.id)).projectId, '12-speech_recognition')
assert.equal((await get(esp.id)).projectSource, 'usb')
assert.equal((await get(esp.id)).status, 'offline')
assert.equal((await get(esp.id)).desiredReleaseId, null)
assert.equal((await esp.check('1.0.1').then(r => r.json())).job, null)
await checkpoint(next, 'starting', 404)
const secondFlash = { ...espFlash, projectId: '01-boot_key', revision: saved.device.projectRevision, flashId: randomUUID() }
await recordUsb(secondFlash)
await recordUsb(espFlash, owner, 409)
assert.equal((await get(esp.id)).projectId, '01-boot_key')

const panFlash = { boardId: 'sf32lb52-lchspi-ulp', deviceId: pan.id, hardwareId: null,
  projectId: 'sifli-xiaozhi', revision: (await get(pan.id)).projectRevision, flashId: randomUUID() }
await recordUsb({ ...panFlash, deviceId: esp.id }, owner, 404)
await recordUsb(panFlash)
assert.equal((await get(pan.id)).projectId, 'sifli-xiaozhi')
assert.equal((await get(pan.id)).projectSource, 'usb')

const reenrollment = await request('/pairings', {
  method: 'POST', body: { name: '重新添加 ESP', boardId: espFlash.boardId }, status: 201,
}).then(r => r.json())
await request('/board/check', { method: 'POST', key: reenrollment.token,
  body: { boardId: espFlash.boardId, hardwareId: espMac, version: '1.0.0' } })
assert.equal((await get(esp.id)).projectId, null)
assert.equal((await get(esp.id)).projectSource, null)
await recordUsb(secondFlash, owner, 409)
console.log('USB records matched hardware and ownership, supported USB-only projects, ignored stale retries, and cleared on re-enrollment.')

if (published) {
  const mac = randomBytes(6).toString('hex')
  const installed = await pair('szpi_esp32s3', mac)
  const usb = { boardId: 'szpi_esp32s3', deviceId: installed.id, hardwareId: mac,
    projectId: 'esp-serial', revision: (await get(installed.id)).projectRevision, flashId: randomUUID() }
  await recordUsb({ ...usb, otaVersion: '9.9.9' }, owner, 404)
  const serialVersion = published['esp-serial'].version
  const helloVersion = published['sifli-hello'].version
  await recordUsb({ ...usb, otaVersion: serialVersion })
  const queue = (device, projectId) => request('/devices/' + device.id + '/releases/published', {
    method: 'PUT', body: { projectId, version: published[projectId].version }, status: 201,
  }).then(r => r.json())
  const later = await queue(installed, '01-boot_key')
  assert.equal((await get(installed.id)).usbBootConfirmed, false)
  assert.equal((await installed.check('1.0.0').then(r => r.json())).job, null)
  assert.equal((await installed.check(serialVersion).then(r => r.json())).job.installId, later.id)
  assert.equal((await get(installed.id)).usbBootConfirmed, true)
  await request('/board/update/' + later.id, { key: installed.token, method: 'POST', body: {
    status: 'succeeded', version: later.version, sha256: later.sha256,
  } })
  assert.equal((await get(installed.id)).projectId, '01-boot_key')
  assert.equal((await get(installed.id)).projectSource, 'ota')

  const huangshan = await pair('sf32lb52-lchspi-ulp', randomUUID())
  const queuedPan = await queue(huangshan, 'sifli-rgb')
  await recordUsb({ boardId: 'sf32lb52-lchspi-ulp', deviceId: huangshan.id, hardwareId: null, projectId: 'sifli-hello',
    revision: (await get(huangshan.id)).projectRevision, flashId: randomUUID(), otaVersion: helloVersion })
  assert.equal((await queue(huangshan, 'sifli-rgb')).id, queuedPan.id)
  assert.equal((await huangshan.check('1.0.0').then(r => r.json())).pan, null)
  assert.equal((await huangshan.check(helloVersion).then(r => r.json())).pan, queuedPan.id)
  assert.equal((await get(huangshan.id)).usbBootConfirmed, true)
  await huangshan.check(queuedPan.version, queuedPan.id)
  assert.equal((await get(huangshan.id)).projectId, 'sifli-rgb')
  assert.equal((await get(huangshan.id)).projectSource, 'ota')
  console.log('ESP and Huangshan confirmed USB applications at boot and accepted a subsequent OTA release.')
}

const consoleMac = randomBytes(6).toString('hex')
const monitored = await pair('szpi_esp32s3', consoleMac)
const consolePath = '/devices/' + monitored.id + '/console'
await request(consolePath, { method: 'PUT', key: stranger, status: 404 })
const openConsole = () => request(consolePath, { method: 'PUT' }).then(r => r.json()).then(r => r.console)
const { session } = await openConsole()
assert.equal((await openConsole()).session, session)
const readConsole = (after = '0', options) => request(consolePath + '/' + session + '?after=' + after, options).then(r => r.json())
const pushConsole = (key, session, message) => request('/board/console', {
  method: 'POST', key, body: { session, message },
}).then(r => r.json())
await readConsole('0', { key: stranger, status: 404 })
await readConsole('0', { key: monitored.token, status: 401 })
assert.equal((await readConsole()).console.connected, false)
assert.deepEqual(await pushConsole(reenrollment.token, session, 'foreign data'), { session: null })
assert.deepEqual((await readConsole()).chunks, [])
const checkWithConsole = version => request('/board/check', {
  method: 'POST', key: monitored.token, body: { boardId: 'szpi_esp32s3', hardwareId: consoleMac, version, console: true },
}).then(r => r.json())
assert.equal((await checkWithConsole('1.0.0')).console, session)
assert.deepEqual(await pushConsole(monitored.token, session, '\x1b[32mserial line\x1b[0m\r\n'), { session })
const firstOutput = await readConsole()
assert.equal(firstOutput.console.connected, true)
assert.deepEqual(firstOutput.chunks.map(chunk => chunk.message), ['serial line\n'])
const update = await publish(monitored, espImage, 'esp-ota-test')
assert.equal((await checkWithConsole('1.0.0')).job.installId, update.id)
const reportConsole = (status, consoleText, extra = {}) => request('/board/update/' + update.id, {
  method: 'POST', key: monitored.token, body: { status, consoleSession: session, consoleText, ...extra },
})
await reportConsole('starting', 'Flash complete\n')
assert.equal((await checkWithConsole('1.0.1')).console, session)
await reportConsole('succeeded', 'Boot confirmed: ' + monitored.token + '\n', { version: update.version, sha256: update.sha256 })
assert.deepEqual((await readConsole(firstOutput.chunks[0].seq)).chunks.map(chunk => chunk.message),
  ['Flash complete\n', 'Boot confirmed: [设备凭据]\n'])
await request(consolePath + '/' + session, { method: 'DELETE', key: stranger, status: 404 })
await request(consolePath + '/' + session, { method: 'DELETE' })
assert.deepEqual(await readConsole(), { console: null, chunks: [] })
assert.deepEqual(await pushConsole(monitored.token, session, 'closed session'), { session: null })
assert.notEqual((await openConsole()).session, session)
console.log('Remote console isolated device streams, read only new output across OTA reboot, and rejected a closed session.')

const panMac = randomUUID()
const panConsoleBoard = await pair('sf32lb52-lchspi-ulp', panMac)
const panConsolePath = '/devices/' + panConsoleBoard.id + '/console'
const { console: panConsole } = await request(panConsolePath, { method: 'PUT' }).then(r => r.json())
const checkPanConsole = (version, attempt = '') => request('/board/check', {
  method: 'POST', key: panConsoleBoard.token,
  body: { boardId: 'sf32lb52-lchspi-ulp', hardwareId: panMac, version, attempt, console: true },
}).then(r => r.json())
const verifiedPan = await publish(panConsoleBoard, panImage, 'sifli-ota-test')
assert.deepEqual(await checkPanConsole('1.0.0'), { pan: verifiedPan.id, console: panConsole.session })
assert.deepEqual(await pushConsole(panConsoleBoard.token, null, ''), { session: panConsole.session })
await pushConsole(panConsoleBoard.token, panConsole.session, 'PAN launcher connected\n')
const panReport = (status, consoleText, expected = 200) => request('/board/update/' + verifiedPan.id, {
  method: 'POST', key: panConsoleBoard.token, status: expected,
  body: { status, consoleSession: panConsole.session, consoleText },
})
await panReport('downloading', 'DFU downloading\n')
assert.equal((await get(panConsoleBoard.id)).updateStage, 'downloading')
await panReport('starting', 'DFU CRC verified; restarting\n')
assert.equal((await get(panConsoleBoard.id)).updateStage, 'starting')
await panReport('succeeded', '', 404)
assert.equal((await get(panConsoleBoard.id)).updateStage, 'starting')
assert.deepEqual(await checkPanConsole('1.0.1', verifiedPan.id), { pan: null, console: panConsole.session })
assert.equal((await get(panConsoleBoard.id)).updateStage, 'confirmed')
const afterPan = await request(panConsolePath + '/' + panConsole.session + '?after=0').then(r => r.json())
assert.deepEqual(afterPan.chunks.map(chunk => chunk.message),
  ['PAN launcher connected\n', 'DFU downloading\n', 'DFU CRC verified; restarting\n'])
console.log('Huangshan PAN kept one console through DFU and app restart, and only the running application confirmed OTA.')
