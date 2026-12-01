import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createStorefrontHttp } from '../src/platform/adapters/storefrontHttp.ts'
import { createInstallAction, isFinalStatus } from '../src/platform/application/storefront.ts'

const app = { id: 'game', title: '游戏', summary: '棋盘游戏', releases: [{ boardId: 'board-a' }, { boardId: 'board-a' }] }
const device = { id: 'device1', name: '书桌', boardId: 'board-a' }
const job = { id: 'job1', deviceId: device.id, appId: app.id, version: '1.0', status: 'queued', error: null }
const signal = new AbortController().signal
const json = (data, status = 200) => Response.json(data, { status })

test('catalog and device authorization both use the storefront deployment path', async () => {
  const paths = []
  const api = createStorefrontHttp(async path => {
    paths.push(path)
    return json({ apps: [], devices: [] })
  }, '/vibeboard-ota/')
  await api.listApps(signal)
  await api.connect('test-token', signal)
  assert.deepEqual(paths, ['/vibeboard-ota/api/v1/apps', '/vibeboard-ota/api/v1/devices'])
})

test('public catalog and private session use the same origin with separate credentials', async () => {
  const calls = []
  const queue = [json({ apps: [app] }), json({ devices: [device] }), json({ install: job }, 201),
    json({ install: { ...job, status: 'succeeded' } })]
  const api = createStorefrontHttp(async (path, options) => {
    calls.push({ path, options })
    return queue.shift()
  })
  assert.deepEqual(await api.listApps(signal), [{ id: 'game', title: '游戏', summary: '棋盘游戏', boards: ['board-a'] }])
  const session = await api.connect('session-token', signal)
  assert.deepEqual(session.devices, [device])
  const queued = await session.install(app.id, device.id, 'intent-1', signal)
  assert.equal(isFinalStatus(queued.status), false)
  assert.equal((await session.readInstallation(job.id, signal)).status, 'succeeded')
  assert.deepEqual(calls.map(call => call.path), ['/api/v1/apps', '/api/v1/devices', '/api/v1/installations', '/api/v1/installations/job1'])
  assert.equal(calls[0].options.headers.get('Authorization'), null)
  for (const { options } of calls.slice(1)) {
    assert.equal(options.headers.get('Authorization'), 'Bearer session-token')
    assert.equal(options.credentials, 'omit')
    assert.equal(options.cache, 'no-store')
    assert.equal(options.redirect, 'error')
  }
  assert.equal(calls[2].options.headers.get('Idempotency-Key'), 'intent-1')
  assert.deepEqual(JSON.parse(calls[2].options.body), { appId: app.id, deviceId: device.id })
})

test('a lost response keeps the same install intent until a successful retry', async () => {
  const attempts = []
  let nextId = 0
  const submit = createInstallAction({ async install(appId, deviceId, requestId) {
    attempts.push(requestId)
    if (attempts.length === 1) throw Error('network interrupted')
    return job
  } }, () => String(++nextId))
  await assert.rejects(submit(app.id, device.id, signal))
  await submit(app.id, device.id, signal)
  await submit(app.id, device.id, signal)
  assert.deepEqual(attempts, ['1', '1', '2'])
})

test('unavailable service, denied access and invalid receipts never appear successful', async () => {
  const queue = [new Response('<html></html>'), json({}, 503), json({}, 401), json({ devices: [] }), json({}, 403),
    json({ install: { ...job, appId: 'another-app' } }), json({ install: { ...job, id: 'other-job' } }),
    json({ install: { ...job, status: 'device_online' } })]
  const api = createStorefrontHttp(async () => queue.shift())
  await assert.rejects(api.listApps(signal), /数据格式/)
  await assert.rejects(api.listApps(signal), /稍后重试/)
  await assert.rejects(api.connect('invalid', signal), /令牌/)
  const session = await api.connect('read-only', signal)
  await assert.rejects(session.install(app.id, device.id, 'a', signal), /权限/)
  await assert.rejects(session.install(app.id, device.id, 'b', signal), /数据格式/)
  await assert.rejects(session.readInstallation(job.id, signal), /数据格式/)
  await assert.rejects(session.readInstallation(job.id, signal), /数据格式/)
  assert.deepEqual(['queued','claimed','downloading','starting','succeeded','failed','rolled_back'].map(isFinalStatus),
    [false, false, false, false, true, true, true])
})
