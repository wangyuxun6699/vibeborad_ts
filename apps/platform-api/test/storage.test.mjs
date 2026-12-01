import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { createMemoryStore } from '../src/adapters/memory.ts'

const release = { id: 'music-aura-v1', appId: 'music', version: '1.0.0', boardId: 'aura',
  kind: 'runtime', artifactUrl: 'https://example.org/music.pkg', sha256: 'a'.repeat(64) }
const seed = {
  apps: [{ id: 'music', title: 'Music', summary: 'Player', releases: [release] }],
  devices: [
    { id: 'device-one', boardId: 'aura', ownerId: 'alice', name: 'Desk' },
    { id: 'device-two', boardId: 'aura', ownerId: 'bob', name: 'Pocket' },
  ],
}

function install(overrides = {}) {
  const time = new Date().toISOString()
  return { id: randomUUID(), deviceId: 'device-one', ownerId: 'alice', idempotencyKey: 'first', appId: release.appId,
    requestedReleaseId: null, releaseId: release.id, sha256: release.sha256, version: release.version,
    status: 'queued', error: null, createdAt: time, updatedAt: time, ...overrides }
}

async function checkStore(store, peer) {
  assert.deepEqual(await store.listApps(), seed.apps)
  assert.deepEqual(await peer.listDevices('alice'), [seed.devices[0]])
  const job = install()
  async function installOnce(instance) {
    return instance.withDevice(job.deviceId, async tx => {
      const replay = await tx.findByKey(job.idempotencyKey)
      if (replay) return replay.id
      assert.equal(await tx.active(), null)
      await tx.save(job)
      return job.id
    })
  }
  assert.deepEqual(await Promise.all([installOnce(store), installOnce(peer)]), [job.id, job.id])
  await assert.rejects(peer.withDevice(job.deviceId, tx => tx.save(install({ idempotencyKey: 'second' }))))
  await assert.rejects(store.withDevice(job.deviceId, async tx => {
    await tx.save({ ...job, status: 'failed' })
    throw new Error('simulated failure before commit')
  }), /before commit/)
  assert.equal((await peer.getInstall(job.id)).status, 'queued')
  await store.withDevice('device-two', async tx => {
    assert.equal(await tx.get(job.id), null)
    assert.equal(await tx.findByKey(job.idempotencyKey), null)
    assert.equal(await tx.active(), null)
  })
  await assert.rejects(store.withDevice('device-two', tx => tx.save(job)))
  await assert.rejects(store.withDevice('device-two', tx => tx.save({ ...job, deviceId: 'device-two', ownerId: 'bob' })))
  await assert.rejects(store.withDevice(job.deviceId, tx => tx.save({ ...job, sha256: 'b'.repeat(64) })))
  await store.withDevice(job.deviceId, tx => tx.save({ ...job, status: 'succeeded' }))
  const next = install({ idempotencyKey: 'next' })
  await peer.withDevice(job.deviceId, tx => tx.save(next))
  assert.deepEqual(await store.getInstall(next.id), next)
  return next
}

test('memory storage serializes installs and rolls back failed device operations', async () => {
  const store = createMemoryStore(seed)
  await checkStore(store, store)
})

const testUrl = process.env.PLATFORM_TEST_DATABASE_URL
test('PostgreSQL persists across restarts, serializes two pools, and migrates concurrently', { skip: !testUrl }, async t => {
  const { default: pg } = await import('pg')
  const { createPostgresStore } = await import('../src/adapters/postgres.ts')
  const admin = new pg.Pool({ connectionString: testUrl })
  const schema = 'platform_test_' + randomUUID().replaceAll('-', '')
  await admin.query('CREATE SCHEMA ' + schema)
  t.after(async () => {
    try { await admin.query('DROP SCHEMA ' + schema + ' CASCADE') } finally { await admin.end() }
  })
  const url = new URL(testUrl)
  url.searchParams.set('options', '-c search_path=' + schema)
  const openStore = bootstrap => createPostgresStore(url.href, bootstrap)
  const [one, two] = await Promise.all([openStore(seed), openStore(seed)])
  let next
  try {
    next = await checkStore(one, two)
  } finally {
    await Promise.all([one.close(), two.close()])
  }
  const restarted = await openStore({ apps: [], devices: [] })
  try {
    assert.deepEqual(await restarted.getInstall(next.id), next)
    assert.deepEqual(await restarted.getRelease(release.id), release)
    assert.deepEqual(await restarted.listDevices('bob'), [seed.devices[1]])
  } finally { await restarted.close() }
  const modified = structuredClone(seed)
  modified.apps[0].releases[0].sha256 = 'b'.repeat(64)
  await assert.rejects(openStore(modified), /different artifact/)
  const conflictingDevice = { ...seed.devices[0], ownerId: 'bob' }
  await assert.rejects(openStore({ apps: [], devices: [conflictingDevice] }), /different owner or board/)
})
