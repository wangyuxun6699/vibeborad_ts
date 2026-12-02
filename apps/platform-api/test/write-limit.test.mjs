import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import test from 'node:test'
import { createWriteLimiter, parseWriteLimit } from '../src/adapters/write-limit.ts'
import { createPlatformServer } from '../src/http/server.ts'

test('per-minute fallback bounds memory, accepts windows independently and recovers after errors', async () => {
  let clock = 120_000
  const limiter = createWriteLimiter(1, async () => { throw new Error('offline') }, () => clock, 1)
  assert.equal(await limiter('account:one'), 0)
  assert.equal(await limiter('account:two'), 0)
  clock = 179_990
  assert.equal(await limiter('account:one'), 1)
  assert.equal(await limiter('account:three'), 1)
  clock = 180_000
  assert.equal(await limiter('account:one'), 0)
  assert.equal(await limiter('account:one'), 60)
  assert.equal(parseWriteLimit(), 120)
  assert.equal(parseWriteLimit('42'), 42)
  for (const bad of ['', '-1', '0', '2.5', '1000001', 'Infinity']) assert.throws(() => parseWriteLimit(bad))
})

function request(server, method, url, bearer, payload) {
  const req = Readable.from(payload ? [Buffer.from(JSON.stringify(payload))] : [])
  Object.assign(req, { method, url, headers: { authorization: 'Bearer ' + bearer,
    'content-type': 'application/json', 'idempotency-key': 'example' } })
  return new Promise(resolve => {
    const headers = {}
    const res = {
      setHeader(name, value) { headers[name.toLowerCase()] = value },
      writeHead(status) { this.status = status },
      end(body) { resolve({ status: this.status, body: JSON.parse(body), headers }) },
    }
    server.emit('request', req, res)
  })
}

test('authenticated write routes return 429 with Retry-After, independent of reads and other identities', async () => {
  const platform = { apps: async () => [], devices: async () => [], claim: async () => null,
    requestInstall: async () => ({ install: {}, created: true }), report: () => assert.fail('denied report ran') }
  const tokens = { one: { type: 'device', id: 'same' }, other: { type: 'device', id: 'other' },
    user: { type: 'account', id: 'same', scopes: ['install','read'] } }
  const server = createPlatformServer(platform, token => tokens[token] ?? null, createWriteLimiter(1, undefined, () => 15_000))
  const claim = '/api/v1/device/jobs/claim'
  assert.equal((await request(server, 'POST', claim, 'invalid')).status, 401)
  assert.equal((await request(server, 'POST', claim, 'user')).status, 403)
  assert.equal((await request(server, 'POST', claim, 'one')).status, 200)
  const denied = await request(server, 'POST', '/api/v1/device/jobs/test/report', 'one', { status: 'starting' })
  assert.equal(denied.status, 429)
  assert.equal(denied.headers['retry-after'], '45')
  assert.equal(denied.body.error.code, 'rate_limited')
  assert.equal((await request(server, 'POST', claim, 'other')).status, 200)
  const job = () => request(server, 'POST', '/api/v1/installations', 'user', { deviceId: 'a', appId: 'b' })
  assert.equal((await job()).status, 201)
  assert.equal((await job()).status, 429)
  assert.equal((await request(server, 'GET', '/api/v1/devices', 'user')).status, 200)
  assert.equal((await request(server, 'GET', '/api/v1/apps', '')).status, 200)
})

// Optional real Redis integration. Start only a disposable, password-protected loopback process.
const redisBinary = process.env.PLATFORM_TEST_REDIS_SERVER
test('two API instances share atomic Redis counters, degrade during an outage, and reconnect', { skip: !redisBinary, timeout: 15_000 }, async t => {
  const { createRedisSupport } = await import('../src/adapters/redis.ts')
  const directory = await mkdtemp(join(os.tmpdir(), 'vibeboard-rate-test-'))
  const reservation = net.createServer()
  reservation.listen(0, '127.0.0.1')
  await once(reservation, 'listening')
  const { port } = reservation.address()
  await new Promise(resolve => reservation.close(resolve))
  const password = randomBytes(24).toString('hex')
  const url = 'redis://:' + password + '@127.0.0.1:' + port
  let child, first, second
  async function start() {
    child = spawn(redisBinary, ['-'], { cwd: directory, stdio: ['pipe','pipe','ignore'] })
    const ready = new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('exit', () => reject(new Error('Redis exited before readiness')))
      child.stdout.on('data', bytes => { if (bytes.toString().includes('Ready to accept connections')) resolve() })
    })
    child.stdin.end(['bind 127.0.0.1', 'port ' + port, 'requirepass ' + password, 'save ""', 'appendonly no'].join('\n') + '\n')
    await ready
  }
  async function stop() {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit')
      child.kill('SIGTERM')
      await exited
    }
  }
  t.after(async () => {
    try { await Promise.all([first?.close(), second?.close()]) }
    finally { await stop(); await rm(directory, { recursive: true, force: true }) }
  })
  await start()
  first = await createRedisSupport(url)
  second = await createRedisSupport(url)
  const clock = () => 30_000
  const replicas = [first, second].map(adapter => createWriteLimiter(5, adapter.countWrites, clock))
  const results = await Promise.all(Array.from({ length: 40 }, (_, i) => replicas[i % 2]('device:shared')))
  assert.equal(results.filter(n => n === 0).length, 5)
  assert.equal(results.filter(n => n === 30).length, 35)
  await first.write([{ id: 'cached', releases: [] }])
  assert.equal((await second.read())[0].id, 'cached')
  await first.clearCatalog()
  assert.equal(await second.read(), null)
  await stop()
  const fallback = createWriteLimiter(1, first.countWrites, clock)
  assert.equal(await fallback('device:offline'), 0)
  assert.equal(await fallback('device:offline'), 30)
  await start()
  const deadline = Date.now() + 7000
  while (true) {
    try { assert.equal(await first.countWrites('check', 0), 1); break }
    catch (error) { if (Date.now() >= deadline) throw error; await sleep(100) }
  }
  assert.equal(await first.countWrites('check', 0), 2)
})
