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
const serialVersion = JSON.parse(await readFile(new URL('../src/store/otaAssets.json', import.meta.url), 'utf8'))['esp-serial'].version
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
      async function assertMainNavigation(active) {
        const navigation = page.getByRole('navigation', { name: '主导航' })
        const current = navigation.locator('[aria-current="page"]')
        await current.waitFor()
        assert.deepEqual(await navigation.getByRole('link').allTextContents(), ['应用商店', '硬件工作台', '高级工具'])
        assert.equal(await current.textContent(), active)
      }
      let libraryReads = 0
      page.on('request', request => { if (request.url().includes('/workbench/references/')) libraryReads++ })
      await page.goto(base + '/?view=store')
      await page.getByRole('link', {name: /^摄像头预览/}).waitFor()
      await assertMainNavigation('应用商店')
      assert.equal(await page.getByLabel('账号访问令牌').count(), 0)
      await page.getByRole('link', {name: /^立创黄山派 ULP/}).click()
      await page.getByRole('link', {name: /^Hello 黄山派/}).click()
      await page.getByRole('heading', {name: 'Hello 黄山派', exact: true}).waitFor()
      await page.getByRole('button', {name: 'USB 烧录', exact: true}).waitFor()
      await page.getByRole('heading', {name: 'OTA 更新'}).waitFor()
      await page.getByRole('link', {name: /^← 返回/}).click()
      await page.getByRole('link', {name: /^黄山派 PAN OTA 连通性测试/}).click()
      await page.getByRole('link', {name: 'USB 首刷并添加设备'}).waitFor()
      assert.match(await page.getByRole('link', {name: 'USB 首刷并添加设备'}).getAttribute('href'), /add=sf32lb52-lchspi-ulp$/)
      await page.addInitScript(() => {
        localStorage.setItem('vibeboard.fleet.owner.v1', 'vbw_' + 'a'.repeat(64))
        const serial = new EventTarget()
        serial.getPorts = async () => []
        let requests = 0
        serial.requestPort = async options => {
          if (++requests === 1 && location.search.includes('project=esp-serial')) {
            throw new DOMException('Cancelled by test', 'NotFoundError')
          }
          return { getInfo: () => options?.filters[0] ?? { usbVendorId: 0x303a, usbProductId: 0x1001 } }
        }
        Object.defineProperty(navigator, 'serial', { value: serial })
      })
      let serviceStage = null
      let usbRecord = null
      let usbAttempts = 0
      const starter = process.env.VIBEBOARD_TEST_ESP_STARTER
      const revision = '23a440a1-cbce-4c24-86b5-1e65371f136b'
      await page.route('**/api/v1/fleet/devices', route => route.fulfill({ json: { devices: [
        { id: 'esp-fixture', name: '工作台 ESP', boardId: 'szpi_esp32s3', version: serviceStage === 'confirmed' ? serialVersion : '1.0.0',
          projectId: usbRecord?.projectId ?? (serviceStage === 'confirmed' ? 'esp-serial' : null),
          desiredReleaseId: !usbRecord && serviceStage ? 'release-fixture' : null,
          desiredVersion: !usbRecord && serviceStage ? serialVersion : null,
          desiredProjectId: !usbRecord && serviceStage ? 'esp-serial' : null,
          projectSource: usbRecord ? 'usb' : null, projectRevision: revision, updateStage: usbRecord ? null : serviceStage,
          usbOtaVersion: usbRecord?.otaVersion,
          status: usbRecord || serviceStage === 'queued' ? 'offline' : 'online' },
        { id: 'pan-fixture', name: '不匹配的黄山派', boardId: 'sf32lb52-lchspi-ulp', version: '1.0.0',
          projectRevision: revision, status: 'online' },
      ] } }))
      if (starter) {
        for (const name of ['000000.bin', '008000.bin']) {
          await page.route('**/test-fleet-starter/' + name, route => route.fulfill({ path: join(starter, name) }))
        }
      }
      await page.route('**/esptool-js.js*', route => route.fulfill({ contentType: 'text/javascript', body: `
        export class Transport {
          async connect() {}
          async disconnect() {}
          async setDTR() {}
        }
        export class ESPLoader {
          constructor({ terminal }) { this.terminal = terminal }
          chip = { CHIP_NAME: 'ESP32-S3', readMac: async () => '12:34:ab:cd:56:78' }
          async main() { return this.chip.CHIP_NAME }
          async readFlashId() { return 0x1840ef }
          async readFlash(address, size) {
            if (this.selector && address === 0x610000) return this.selector.slice(0, size)
            if (address === 0x610000) return new Uint8Array(size).fill(0xff)
            const name = address.toString(16).padStart(6, '0') + '.bin'
            const response = await fetch('/test-fleet-starter/' + name)
            return new Uint8Array(await response.arrayBuffer())
          }
          async flashMd5sum() { return 'b388ddc8f732aa08d3d775ace71d8493' }
          async writeFlash({ fileArray, reportProgress }) {
            if (fileArray.length === 1) {
              const [file] = fileArray
              window.testManagedWrites = [...(window.testManagedWrites ?? []), file.address]
              if (file.address === 0x610000) this.selector = file.data
              reportProgress?.(0, file.data.length, file.data.length)
              return
            }
            window.testUsbWrites = (window.testUsbWrites || 0) + 1
            for (let i = 1; i <= 50; i++) this.terminal.writeLine('写入日志 ' + i)
            await new Promise(resolve => {
              window.testUsbLog = text => this.terminal.writeLine(text)
              window.testFinishUsbWrite = resolve
            })
            fileArray.forEach((file, index) => reportProgress(index, file.data.length, file.data.length))
          }
          async after() { if (this.selector) window.testManagedReset = true }
        }
      ` }))
      await page.route('**/api/v1/fleet/usb-device-match', route => {
        assert.deepEqual(route.request().postDataJSON(), { boardId: 'szpi_esp32s3', hardwareId: '1234abcd5678' })
        return route.fulfill({ json: { device: { id: 'esp-fixture', name: '工作台 ESP', projectRevision: revision } } })
      })
      await page.route('**/api/v1/fleet/usb-flash', async route => {
        assert.equal(route.request().method(), 'PUT')
        const body = route.request().postDataJSON()
        if (body.otaVersion) {
          assert.equal(body.otaVersion, serialVersion)
          assert.equal(body.projectId, 'esp-serial')
          assert.deepEqual(await page.evaluate(() => window.testManagedWrites), [0x210000, 0x610000])
          assert.equal(await page.evaluate(() => window.testManagedReset), undefined)
          usbRecord = body
          return route.fulfill({ json: { device: { id: 'esp-fixture', name: '工作台 ESP', projectRevision: body.flashId } } })
        }
        assert.deepEqual({ ...body, flashId: 'new-id' }, { boardId: 'szpi_esp32s3', deviceId: 'esp-fixture',
          hardwareId: '1234abcd5678', revision, flashId: 'new-id', projectId: 'esp-ble-receiver' })
        if (++usbAttempts === 1) {
          usbRecord = body
          return route.abort('connectionreset')
        }
        assert.deepEqual(body, usbRecord)
        return route.fulfill({ json: { device: { id: 'esp-fixture', name: '工作台 ESP', projectRevision: body.flashId } } })
      })
      let uploadedFirmware = false
      page.on('request', request => { if (request.url().includes('/firmware/store/')) uploadedFirmware = true })
      let finishPublish
      const pendingPublish = new Promise(resolve => { finishPublish = resolve })
      await page.route('**/api/v1/fleet/devices/esp-fixture/releases/published', async route => {
        assert.equal(route.request().method(), 'PUT')
        assert.deepEqual(route.request().postDataJSON(), { projectId: 'esp-serial', version: serialVersion })
        await pendingPublish
        serviceStage = 'queued'
        return route.abort('connectionreset') // The lightweight request was committed, but the response was lost.
      })
      await page.goto(base + '/?view=workbench')
      const fleetDevice = page.getByRole('listitem').filter({ hasText: '工作台 ESP' })
      await fleetDevice.getByText('当前项目 · 未识别').waitFor()
      await assertMainNavigation('硬件工作台')
      assert.equal(await fleetDevice.getByRole('button', { name: '发布更新' }).count(), 0)
      await page.goto(base + '/?view=store&model=szpi_esp32s3&project=esp-serial')
      let preparationRequests = 0
      await page.route('**/firmware/esp-idf/szpi-serial-demo/integrity.json', route => {
        preparationRequests++
        return route.fulfill({ status: 404 })
      })
      await page.getByRole('button', {name: 'USB 烧录', exact: true}).click()
      const dialog = page.getByRole('dialog', { name: 'USB 烧录接口' })
      await dialog.getByText('尚未选择').waitFor()
      assert.equal(await dialog.getByLabel('烧录方式').inputValue(), 'ota')
      await dialog.getByLabel('烧录方式').selectOption('standalone')
      const pick = dialog.getByRole('button', { name: '选择串口', exact: true })
      await pick.click()
      await dialog.getByText('已取消选择，可以重新选择接口。', {exact: true}).waitFor()
      assert.equal(await dialog.getByRole('button', { name: '开始烧录' }).count(), 0)
      await pick.click()
      await dialog.getByText('0x303A', { exact: true }).waitFor()
      await dialog.getByText('0x1001', { exact: true }).waitFor()
      assert.equal(preparationRequests, 0)
      await dialog.getByRole('button', { name: '开始烧录' }).click()
      await dialog.getByRole('alert').filter({ hasText: /无法读取内置 ESP-IDF 例程/ }).waitFor()
      assert.equal(preparationRequests, 1)
      assert.equal(usbAttempts, 0)
      await dialog.getByRole('button', { name: '关闭烧录窗口' }).click()
      await dialog.waitFor({ state: 'hidden' })
      const fleetPicker = page.getByLabel('OTA 目标设备')
      await fleetPicker.waitFor()
      assert.deepEqual(await fleetPicker.locator('option').allTextContents(), ['选择设备', '工作台 ESP · 1.0.0 · 在线'])
      assert.equal(await page.getByLabel('固件版本').count(), 0)
      assert.equal(await page.locator('input[type=file]').count(), 0)
      await page.getByRole('button', {name: '发布 OTA 更新'}).click()
      await page.getByText('Spark 正在校验固件并创建更新任务…', { exact: true }).waitFor()
      finishPublish()
      await page.getByText('Spark 已发布固件，等待设备联网领取。', { exact: true }).waitFor()
      await page.locator('.store-ota-steps [aria-current=step]').filter({ hasText: '设备领取' }).waitFor()
      serviceStage = 'downloading'
      await page.getByText('设备正在下载并写入固件。', { exact: true }).waitFor()
      await page.reload()
      await page.locator('.store-ota-steps [aria-current=step]').filter({ hasText: '下载并写入' }).waitFor()
      serviceStage = 'starting'
      await page.getByText('固件已写入，等待设备重启并通过启动检查。', { exact: true }).waitFor()
      serviceStage = 'confirmed'
      await page.getByText('设备已启动并确认版本 ' + serialVersion, {exact: true}).waitFor()
      assert.equal(await page.locator('.store-ota-steps [data-state=complete]').count(), 4)
      assert.equal(uploadedFirmware, false)
      await page.getByRole('link', { name: '到硬件工作台查看设备' }).click()
      await fleetDevice.getByRole('link', { name: '串口心跳' }).waitFor()
      await page.goto(base + '/?view=store&model=szpi_esp32s3&project=esp-ble-receiver')
      await page.getByText('此例程目前通过 USB 烧录。', { exact: true }).waitFor()
      assert.equal(await page.locator('input[type=file]').count(), 0)
      await page.getByRole('button', { name: 'USB 烧录', exact: true }).click()
      await dialog.getByRole('button', { name: '选择串口', exact: true }).click()
      await dialog.getByRole('button', { name: '开始烧录', exact: true }).click()
      const log = dialog.getByRole('region', { name: '烧录日志' }).locator('pre')
      await log.filter({ hasText: '写入日志 50' }).waitFor()
      assert.equal(await dialog.locator('.store-usb-progress > p').count(), 0)
      assert.ok(await log.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop <= 1))
      await log.hover()
      await page.mouse.wheel(0, -160)
      await page.waitForFunction(() => {
        const element = document.querySelector('.store-usb-log pre')
        return element.scrollHeight - element.clientHeight - element.scrollTop > 100
      })
      const readingPosition = await log.evaluate(element => element.scrollTop)
      await page.evaluate(() => {
        for (let i = 51; i <= 85; i++) window.testUsbLog('写入日志 ' + i)
      })
      await log.filter({ hasText: '写入日志 85' }).waitFor()
      assert.equal(await log.evaluate(element => element.scrollTop), readingPosition)
      assert.match(await log.textContent(), /写入日志 1\n/)
      await page.mouse.wheel(0, 2000)
      await page.waitForFunction(() => {
        const element = document.querySelector('.store-usb-log pre')
        return element.scrollHeight - element.clientHeight - element.scrollTop <= 1
      })
      await page.evaluate(() => window.testUsbLog('写入日志 86'))
      await log.filter({ hasText: '写入日志 86' }).waitFor()
      assert.ok(await log.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop <= 1))
      await page.evaluate(() => window.testFinishUsbWrite())
      await dialog.getByRole('alert').filter({ hasText: '当前项目同步失败' }).waitFor()
      await dialog.getByRole('button', { name: '重试同步项目' }).click()
      await dialog.getByText('烧录完成。已将「蓝牙 OTA 接收器」记为「工作台 ESP」的当前项目。').waitFor()
      assert.equal(await page.evaluate(() => window.testUsbWrites), 1)
      await dialog.getByRole('link', { name: '到硬件工作台查看设备' }).click()
      await fleetDevice.getByRole('link', { name: '蓝牙 OTA 接收器' }).waitFor()
      await fleetDevice.getByText(/USB 已写入/).waitFor()

      if (starter) {
        await page.unroute('**/firmware/esp-idf/szpi-serial-demo/integrity.json')
        await page.goto(base + '/?view=store&model=szpi_esp32s3&project=esp-serial')
        await page.getByRole('button', { name: 'USB 烧录', exact: true }).click()
        await dialog.getByRole('button', { name: '选择串口', exact: true }).click()
        await dialog.getByText('已取消选择，可以重新选择接口。').waitFor()
        await dialog.getByRole('button', { name: '选择串口', exact: true }).click()
        await dialog.getByRole('button', { name: '开始烧录', exact: true }).click()
        await dialog.getByText('已写入「串口心跳」。等待「工作台 ESP」重启联网并回报 ' + serialVersion + '。').waitFor({ timeout: 8000 })
          .catch(async error => { throw new Error(await dialog.innerText(), { cause: error }) })
        await dialog.getByRole('button', { name: '完成' }).waitFor()
        assert.equal(await page.evaluate(() => window.testManagedReset), true)
        await dialog.getByRole('link', { name: '到硬件工作台查看设备' }).click()
        await fleetDevice.getByText('等待设备重启联网并回报 ' + serialVersion).waitFor()
      }

      await page.goto(base + '/?view=store&model=huangshan_pi_sf32lb52&project=sifli-hello')
      await page.getByRole('button', { name: 'USB 烧录', exact: true }).click()
      await dialog.getByRole('button', { name: '选择串口', exact: true }).click()
      const panDevice = dialog.getByLabel('关联到我的设备')
      await panDevice.waitFor()
      assert.deepEqual(await panDevice.locator('option').allTextContents(), [
        '请选择正在连接的黄山派', '不匹配的黄山派',
      ])
      assert.equal(await dialog.getByRole('button', { name: '开始烧录' }).isDisabled(), true)
      await panDevice.selectOption('pan-fixture')
      assert.equal(await dialog.getByRole('button', { name: '开始烧录' }).isEnabled(), true)

      await page.goto(base + '/?view=store&model=small-screen')
      await page.getByRole('link', {name: /^音乐盒/}).click()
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
      await page.setViewportSize({ width: 390, height: 844 })
      await page.getByRole('link', {name: '硬件工作台'}).click()
      await page.getByRole('heading', {name: '我的设备'}).waitFor()
      await page.getByRole('link', {name: '高级工具'}).click()
      const flash = page.getByRole('button', {name: 'USB 烧录', exact: true})
      await flash.waitFor()
      await assertMainNavigation('高级工具')
      assert.equal(await page.locator('.device-workbench').evaluate(async element => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        return element.scrollTop
      }), 0, 'Opening device logs must leave the workbench at the top')
      await page.setViewportSize({ width: 1280, height: 900 })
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
      await page.getByRole('heading', { name: 'Aura 本地体验' }).waitFor()
      await assertMainNavigation('高级工具')
      await page.getByRole('button', {name: '试玩应用'}).click()
      await page.getByTitle(/试玩/).waitFor()
      await page.goBack()
      await flash.waitFor()
    } finally { await browser.close() }
  }
})
