import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer as mockServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const requireApi = createRequire(new URL('../apps/platform-api/package.json', import.meta.url))

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'vibeboard-http-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const tokens = {}
  const credentials = []
  function addToken(label, type, id, scopes) {
    tokens[label] = randomBytes(32).toString('hex')
    const sha256 = createHash('sha256').update(tokens[label]).digest('hex')
    credentials.push({ type, id, scopes, sha256 })
  }
  addToken('owner', 'account', 'player-one', ['read', 'install'])
  addToken('reader', 'account', 'player-one', ['read'])
  addToken('visitor', 'account', 'player-two', ['read', 'install'])
  addToken('device', 'device', 'desk')
  addToken('otherDevice', 'device', 'pocket')
  const devices = [
    { id: 'desk', name: '测试板卡', boardId: 'small-screen', ownerId: 'player-one' },
    { id: 'pocket', name: '随身板卡', boardId: 'linux-board', ownerId: 'player-two' },
  ]
  const releases = [
    { id: 'desk-v1', version: '1.0.0', boardId: 'small-screen', kind: 'runtime' },
    { id: 'desk-v2', version: '2.0.0', boardId: 'small-screen', kind: 'runtime' },
    { id: 'pocket-v2', version: '2.0.0', boardId: 'linux-board', kind: 'native' },
  ].map(release => ({ ...release, appId: 'music', sha256: createHash('sha256').update(release.id).digest('hex'),
    artifactUrl: 'https://artifacts.invalid/' + release.id }))
  const apps = [{ id: 'music', title: '音乐盒', summary: '浏览器验收用的合成作品', releases }]
  const config = join(dir, 'config.json')
  await writeFile(config, JSON.stringify({ apps, devices, credentials }), { mode: 0o600 })
  return { config, tokens, latest: releases[1] }
}

async function startApi(t, config, databaseUrl) {
  const child = spawn(process.execPath, ['apps/platform-api/src/main.ts'], {
    cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: {
      PLATFORM_API_HOST: '127.0.0.1', PLATFORM_API_PORT: '0', PLATFORM_CONFIG_FILE: config,
      PLATFORM_STORE: databaseUrl ? 'postgres' : 'memory', ...(databaseUrl ? { DATABASE_URL: databaseUrl } : {}),
    },
  })
  const closed = once(child, 'exit')
  async function stop() {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
    await closed
  }
  t.after(stop)
  const base = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Timed out waiting for platform API')), 20000)
    let output = ''
    let failure = ''
    child.stderr.on('data', chunk => { failure += chunk })
    child.stdout.on('data', chunk => {
      output += chunk
      const port = /listening on 127\.0\.0\.1:(\d+)/.exec(output)?.[1]
      if (port) { clearTimeout(timer); resolve('http://127.0.0.1:' + port) }
    })
    closed.then(([code]) => {
      clearTimeout(timer)
      reject(Error('Platform API exited with code ' + code + ': ' + failure))
    }, reject)
  })
  return { base, stop }
}

function client(base) {
  return async (path, { token, method = 'GET', body, key } = {}) => {
    const headers = { Accept: 'application/json' }
    if (token) headers.Authorization = 'Bearer ' + token
    if (key) headers['Idempotency-Key'] = key
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const response = await fetch(base + '/api/v1/' + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(5000),
    })
    return { status: response.status, value: await response.json(), headers: response.headers }
  }
}

async function exercise(api, { tokens, latest }) {
  const read = token => api('devices', { token })
  const submit = (token, key, body = { appId: 'music', deviceId: 'desk' }) =>
    api('installations', { token, method: 'POST', key, body })
  const claim = token => api('device/jobs/claim', { token, method: 'POST' })
  const catalog = await api('apps')
  assert.equal(catalog.value.apps[0].title, '音乐盒')
  assert.equal((await read()).status, 401)
  assert.equal((await read(tokens.device)).status, 403)
  const devices = await read(tokens.owner)
  assert.equal(devices.headers.get('cache-control'), 'no-store')
  assert.deepEqual(devices.value.devices, [{ id: 'desk', name: '测试板卡', boardId: 'small-screen' }])
  assert.equal((await submit(tokens.reader, 'readonly')).status, 403)
  assert.equal((await submit(tokens.visitor, 'other-owner')).status, 404)
  assert.equal((await submit(tokens.owner, 'wrong-board', { deviceId: 'desk', releaseId: 'pocket-v2' })).value.error.code, 'incompatible_release')
  const simultaneous = await Promise.all(Array.from({ length: 8 }, () => submit(tokens.owner, 'same-intent')))
  assert.deepEqual(simultaneous.map(r => r.status).sort(), [200, 200, 200, 200, 200, 200, 200, 201])
  const job = simultaneous[0].value.install
  for (const r of simultaneous) assert.deepEqual(r.value.install, job)
  assert.equal(job.status, 'queued')
  assert.equal(job.releaseId, latest.id)
  assert.equal((await submit(tokens.owner, 'different-intent')).value.error.code, 'device_busy')
  assert.equal((await submit(tokens.owner, 'same-intent', { deviceId: 'desk', releaseId: latest.id })).value.error.code, 'idempotency_conflict')
  assert.equal((await api('installations/' + job.id, { token: tokens.visitor })).status, 404)
  assert.equal((await claim(tokens.owner)).status, 403)
  assert.equal((await claim(tokens.otherDevice)).value.job, null)
  const deviceJob = (await claim(tokens.device)).value.job
  assert.equal(deviceJob.installId, job.id)
  assert.equal(deviceJob.artifactUrl, latest.artifactUrl)
  assert.equal(deviceJob.sha256, latest.sha256)
  assert.deepEqual((await claim(tokens.device)).value.job, deviceJob)
  const report = (token, body) => api('device/jobs/' + job.id + '/report', { method: 'POST', token, body })
  assert.equal((await report(tokens.otherDevice, {status: 'downloading'})).status, 404)
  for (const status of ['downloading', 'starting']) {
    assert.equal((await report(tokens.device, {status})).value.install.status, status)
  }
  const receipt = {status: 'succeeded', version: latest.version, sha256: latest.sha256}
  assert.equal((await report(tokens.device, {...receipt, sha256: '0'.repeat(64)})).value.error.code, 'evidence_mismatch')
  const completed = (await report(tokens.device, receipt)).value.install
  assert.equal(completed.status, 'succeeded')
  assert.deepEqual((await report(tokens.device, receipt)).value.install, completed)
  assert.equal((await report(tokens.device, {status: 'failed'})).value.error.code, 'invalid_transition')
  assert.deepEqual((await api('installations/' + job.id, {token: tokens.reader})).value.install, completed)
  assert.equal((await claim(tokens.device)).value.job, null)
  return completed
}

test('public entry point accepts an installation and confirms matching simulated device evidence', async t => {
  const data = await fixture(t)
  const api = await startApi(t, data.config)
  await exercise(client(api.base), data)
})

const databaseUrl = process.env.PLATFORM_TEST_DATABASE_URL
test('HTTP service restart preserves the job and its idempotency key in PostgreSQL', { skip: !databaseUrl }, async t => {
  const pg = requireApi('pg')
  const db = new pg.Pool({ connectionString: databaseUrl })
  const schema = 'platform_http_' + randomUUID().replaceAll('-', '')
  await db.query('CREATE SCHEMA ' + schema)
  t.after(async () => {
    try { await db.query('DROP SCHEMA ' + schema + ' CASCADE') } finally { await db.end() }
  })
  const isolated = new URL(databaseUrl)
  isolated.searchParams.set('options', '-c search_path=' + schema)
  const data = await fixture(t)
  const first = await startApi(t, data.config, isolated.href)
  const completed = await exercise(client(first.base), data)
  await first.stop()
  const restarted = await startApi(t, data.config, isolated.href)
  const api = client(restarted.base)
  assert.deepEqual((await api('installations/' + completed.id, {token: data.tokens.reader})).value.install, completed)
  const replay = await api('installations', {method: 'POST', token: data.tokens.owner,
    key: 'same-intent', body: {appId: 'music', deviceId: 'desk'}})
  assert.equal(replay.status, 200)
  assert.deepEqual(replay.value.install, completed)
})

test('development proxy routes the platform and legacy APIs to distinct services', async t => {
  const data = await fixture(t)
  const api = await startApi(t, data.config)
  const legacy = mockServer((req, res) => {
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ legacyPath: req.url }))
  })
  legacy.listen(0, '127.0.0.1')
  await once(legacy, 'listening')
  t.after(() => new Promise(resolve => legacy.close(resolve)))

  const { loadConfigFromFile, createServer } = await import('vite')
  const previous = process.env.PLATFORM_PUBLIC_API_URL
  process.env.PLATFORM_PUBLIC_API_URL = api.base + '/api/v1/'
  let viteConfig
  try {
    const loaded = await loadConfigFromFile({ command: 'serve', mode: 'test' }, join(root, 'vite.config.js'))
    viteConfig = loaded.config
  } finally {
    if (previous === undefined) delete process.env.PLATFORM_PUBLIC_API_URL
    else process.env.PLATFORM_PUBLIC_API_URL = previous
  }
  const proxy = viteConfig.server.proxy
  assert.equal(proxy['/api/v1/'].target, api.base)
  assert.equal(proxy['/api/'], proxy['/compile'])
  // Retain the match order and paths while isolating all legacy-service calls, including editor previews.
  for (const path of ['/api/', '/compile', '/examples', '/health', '/preview', '/huangshan', '/nordic']) {
    assert.ok(Object.hasOwn(proxy, path), 'Missing legacy development proxy ' + path)
    proxy[path] = 'http://127.0.0.1:' + legacy.address().port
  }
  const vite = await createServer({ ...viteConfig, configFile: false, root, logLevel: 'error',
    server: { ...viteConfig.server, port: 0, host: '127.0.0.1', hmr: false, open: false } })
  t.after(() => vite.close())
  await vite.listen()
  const base = 'http://127.0.0.1:' + vite.httpServer.address().port
  const proxied = client(base)
  assert.deepEqual((await proxied('health')).value, {status: 'ok'})
  const references = await (await fetch(base + '/workbench/references/szpi_esp32s3.json')).json()
  const names = ['esp32_s3_szp.h', 'esp32_s3_szp.c', 'CMakeLists.txt', 'idf_component.yml']
  assert.equal(Object.keys(references).length, names.length)
  for (const name of names) {
    const referencePath = 'components/esp32_s3_szp/' + name
    assert.equal(references[referencePath], await readFile(join(root, 'backend/compiler-service/template', referencePath), 'utf8'))
  }
  for (const path of ['/api/status', '/api/v10/sample', '/examples']) {
    assert.deepEqual(await (await fetch(base + path)).json(), { legacyPath: path })
  }
  if (process.env.PLATFORM_TEST_CHROMIUM && process.env.PLATFORM_TEST_PLAYWRIGHT_MODULE) {
    const { chromium } = await import(process.env.PLATFORM_TEST_PLAYWRIGHT_MODULE)
    const browser = await chromium.launch({ executablePath: process.env.PLATFORM_TEST_CHROMIUM, headless: true })
    try {
      const page = await browser.newPage()
      let libraryReads = 0
      page.on('request', request => { if (request.url().includes('/workbench/references/')) libraryReads++ })
      await page.goto(base)
      await page.getByLabel('账号访问令牌').fill(data.tokens.owner)
      await page.getByRole('button', {name: '连接账号'}).click()
      await page.getByRole('button', {name: '安装 音乐盒'}).click()
      await page.getByText('等待设备领取', {exact: true}).waitFor()
      const claimed = await proxied('device/jobs/claim', {method: 'POST', token: data.tokens.device})
      assert.equal(claimed.value.job.appId, 'music')
      const { installId, version, sha256 } = claimed.value.job
      const result = await proxied('device/jobs/' + installId + '/report', {
        method: 'POST', token: data.tokens.device, body: { status: 'succeeded', version, sha256 },
      })
      assert.equal(result.status, 200)
      await page.getByText('设备已确认启动', {exact: true}).waitFor()
      assert.equal(libraryReads, 0)
      await page.getByRole('link', {name: '硬件工作台'}).click()
      const flash = page.getByRole('button', {name: 'USB 烧录', exact: true})
      await flash.waitFor()
      await page.getByRole('button', {name: '工程与高级工具'}).click()
      await page.getByRole('button', {name: /esp32_s3_szp\.h/}).click()
      await page.getByText('板级库只读 · 编译时由后台模板自动加入').waitFor()
      assert.ok(libraryReads > 0)
      const board = page.getByLabel('开发板', {exact: true})
      await board.selectOption('huangshan_pi_sf32lb52')
      await page.getByRole('radio', {name: /Hello 黄山派/}).check()
      await flash.waitFor()
      await board.selectOption('seeed_xiao_nrf52840')
      await page.getByRole('radio', {name: /蓝牙广播/}).check()
      await flash.waitFor()
      const download = page.getByRole('link', {name: '下载 UF2'})
      assert.match(await download.getAttribute('href'), /seeed_xiao_nrf52840\/beacon\/app\.uf2$/)
      await page.getByRole('button', {name: 'Aura 本地体验'}).click()
      await page.getByRole('button', {name: '试玩应用'}).click()
      await page.getByTitle(/试玩/).waitFor()
      await page.goBack()
      await flash.waitFor()
    } finally { await browser.close() }
  }
})
