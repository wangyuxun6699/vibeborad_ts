import assert from 'node:assert/strict'
import test from 'node:test'
import { createMemoryStore } from '../src/adapters/memory.ts'
import { supportsPublishedRelease } from '../src/bootstrap.ts'
import { createPlatform } from '../src/application/platform.ts'

test('public and cached catalog, automatic selection and pinned installation honor the registered board installers', async () => {
  const appId = 'arcade'
  const boards = ['szpi_esp32s3', 'rv1126b-aura', 'extension-board']
  const examples = [
    ['s3-native', boards[0], 'native', '1.0.0'], ['s3-runtime', boards[0], 'runtime', '2.0.0'],
    ['aura-runtime', boards[1], 'runtime', '1.0.0'], ['aura-native', boards[1], 'native', '2.0.0'],
    ['ext-native', boards[2], 'native', '1.0.0'], ['ext-runtime', boards[2], 'runtime', '2.0.0'],
  ]
  const releases = examples.map(([id, boardId, kind, version]) => ({
    id, appId, boardId, kind, version, sha256: '0'.repeat(64), artifactUrl: 'https://cdn.example/' + id,
  }))
  const unavailable = { ...releases[1], id: 'only-unsupported', appId: 'unsupported-app' }
  const apps = [
    { id: appId, title: 'Arcade', summary: 'Games', releases },
    { id: unavailable.appId, title: 'Later', summary: 'Future installer', releases: [unavailable] },
  ]
  const store = createMemoryStore({ apps, devices: boards.map(id => ({ id, boardId: id, ownerId: 'player', name: id })) })
  let cacheHit = null
  const platform = createPlatform({
    store, supportsRelease: supportsPublishedRelease, clock: () => new Date().toISOString(), newId: () => crypto.randomUUID(),
    cache: { read: async () => cacheHit, write: async raw => { cacheHit = raw }, close: async () => {} },
  })
  for (let read = 0; read < 2; read++) {
    const visible = await platform.apps()
    assert.deepEqual(visible.map(app => app.id), [appId])
    assert.deepEqual(visible[0].releases.map(r => r.id), ['s3-native', 'aura-runtime', 'ext-native', 'ext-runtime'])
  }
  for (const [deviceId, releaseId] of [[boards[0], 's3-runtime'], [boards[1], 'aura-native']]) {
    await assert.rejects(platform.requestInstall('player', { deviceId, appId, releaseId, idempotencyKey: 'pin' }),
      { code: 'incompatible_release' })
  }
  for (const [deviceId, expected] of [[boards[0], 's3-native'], [boards[1], 'aura-runtime'], [boards[2], 'ext-runtime']]) {
    const { install } = await platform.requestInstall('player', { deviceId, appId, idempotencyKey: 'new' })
    assert.equal(install.releaseId, expected)
  }
})
