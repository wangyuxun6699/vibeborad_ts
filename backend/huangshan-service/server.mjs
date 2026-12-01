import http from 'node:http'
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderHuangshanLvglPreview } from './lvglRender.mjs'
import { HUANGSHAN_QUICK_EXAMPLES } from '../../modules/huangshan/quickExamples.js'
import { createSifliOtaHandler } from './sifliOta.mjs'
import { copyPublicBuildProject, writePublicApp } from './publicBuild.mjs'

const DEFAULT_WORKSPACE = '/Users/wq/huangshan-pi-workspace/huangshan-pi-sf32-dev'
const DEFAULT_SDK = '/Users/wq/huangshan-pi-workspace/sifli-sdk'
const PORT = Number(process.env.HUANGSHAN_SERVICE_PORT || 8771)
const SERVICE_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(SERVICE_DIR, '../..')
const REPO_PARENT = resolve(REPO_ROOT, '..')
const PREVIEW_RUNNER_DIR = join(REPO_ROOT, 'backend/compiler-service/preview_runner')
const HUANGSHAN_FLASH_ARTIFACTS = [
  { name: 'main.bin', address: '0x12020000' },
]
const HUANGSHAN_READBACK_CHUNK_SIZE = 256 * 1024
const HUANGSHAN_READBACK_MAX_ATTEMPTS = 3
const EXAMPLE_BOARD = 'sf32lb52-lchspi-ulp'
const DEFAULT_FLASH_FILES = [
  { path: 'bootloader/bootloader.bin', address: '0x12010000' },
  { path: 'main.bin', address: '0x12020000' },
  { path: 'ftab/ftab.bin', address: '0x12000000' },
]
const exampleBuilds = new Map()
const busyExampleIds = new Set()
const flashingPorts = new Set()
let workspaceFirmware
const PUBLIC_WORKER = process.env.HUANGSHAN_PUBLIC_BUILD_WORKER === '1'
const publicArtifacts = new Map()
const PUBLIC_ARTIFACT_TTL = 30 * 60 * 1000
let publicBuildRunning = false

function json(res, status, payload) {
  res.writeHead(status, corsHeaders({ 'Content-Type': 'application/json' }))
  res.end(JSON.stringify(payload))
}

function sse(res, payload) {
  res.write(`data: ${JSON.stringify(payload)}\n\n`)
}

function corsHeaders(headers = {}) {
  return {
    ...headers,
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  }
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = ''
    req.on('data', chunk => {
      body += chunk
      if (body.length > 1024 * 1024) reject(new Error('Request body too large'))
    })
    req.on('end', () => {
      if (!body.trim()) {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(body))
      } catch (error) {
        reject(error)
      }
    })
    req.on('error', reject)
  })
}

function firstExistingPath(candidates) {
  return candidates.find(candidate => candidate && existsSync(candidate)) || candidates.find(Boolean)
}

function resolveSftoolPath({ env = process.env, platform = process.platform } = {}) {
  if (env.SIFLI_SFTOOL_PATH) return env.SIFLI_SFTOOL_PATH
  const executable = platform === 'win32' ? 'sftool.exe' : 'sftool'
  return firstExistingPath([
    join(homedir(), '.sifli/tools/sftool/0.1.16', executable),
    ...(env.PATH || env.Path || '').split(delimiter).filter(Boolean).map(dir => join(dir, executable)),
  ])
}

function resolveWorkspace({ env = process.env, platform = process.platform } = {}) {
  const home = homedir()
  const workspace = resolve(env.HUANGSHAN_WORKSPACE || firstExistingPath([
    join(REPO_PARENT, 'huangshan-pi-sf32-dev'),
    join(home, 'huangshan-pi-workspace', 'huangshan-pi-sf32-dev'),
    DEFAULT_WORKSPACE,
  ]))
  const sdk = resolve(env.SIFLI_SDK_PATH || firstExistingPath([
    join(REPO_PARENT, 'sifli-sdk'),
    join(home, 'huangshan-pi-workspace', 'sifli-sdk'),
    DEFAULT_SDK,
  ]))
  const isWindows = platform === 'win32'
  return {
    workspace,
    sdk,
    buildScript: join(workspace, isWindows ? 'scripts/build.ps1' : 'scripts/build.sh'),
    sdkExport: env.HUANGSHAN_SDK_EXPORT || join(sdk, isWindows ? 'export.ps1' : 'export.sh'),
    platform,
  }
}

function listHuangshanSerialPorts({ platform = process.platform, devices } = {}) {
  if (platform === 'win32') {
    try {
      const names = devices || execFileSync('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command',
        `Get-CimInstance Win32_PnPEntity -Filter "PNPClass = 'Ports' AND ConfigManagerErrorCode = 0" | ForEach-Object { if ($_.PNPDeviceID -like 'USB*' -and $_.Name -match '\\((COM[0-9]+)\\)') { $Matches[1] } }`,
      ], { encoding: 'utf8', timeout: 5000, windowsHide: true }).split(/\r?\n/)
      return [...new Set(names.filter(name => /^COM[1-9]\d*$/i.test(name)))].map(path => ({ path, recommended: false }))
    } catch {
      return []
    }
  }
  const names = devices || (() => {
    if (platform === 'darwin') {
      return readdirSync('/dev')
        .filter(name => name.startsWith('cu.'))
        .map(name => `/dev/${name}`)
    }
    if (platform === 'linux') {
      return readdirSync('/dev')
        .filter(name => /^tty(USB|ACM)\d+$/.test(name))
        .map(name => `/dev/${name}`)
    }
    return []
  })()

  return names
    .filter(path => /usbserial|ttyUSB|ttyACM/i.test(path))
    .sort()
    .map(path => ({ path, recommended: /usbserial|ttyUSB0|ttyACM0/i.test(path) }))
}

function assertSafeSerialPort(port, { allowWindows = false } = {}) {
  if (typeof port !== 'string' || (!/^\/dev\/(?:cu\.[A-Za-z0-9._-]+|ttyUSB\d+|ttyACM\d+)$/.test(port) &&
      !(allowWindows && /^COM[1-9]\d*$/i.test(port)))) {
    throw new Error(`Unsafe serial port: ${port || ''}`)
  }
}

function sanitizeHuangshanWorkspaceFilePath(path) {
  if (typeof path !== 'string' || path.startsWith('/') || path.includes('..')) {
    throw new Error(`Unsafe Huangshan file path: ${path || ''}`)
  }
  if (path === 'project/proj.conf') return path
  if (!/^src\/gui_apps\/[A-Za-z0-9_/-]+\/(?:main\.c|SConscript)$/.test(path)) {
    throw new Error(`Unsafe Huangshan file path: ${path}`)
  }
  return path
}

function mergeProjectConfig(existing, generated) {
  const lines = []
  const seen = new Set()
  for (const line of `${existing || ''}\n${generated || ''}`.split(/\r?\n/)) {
    if (!line.trim()) continue
    if (seen.has(line)) continue
    seen.add(line)
    lines.push(line)
  }
  return `${lines.join('\n')}\n`
}

function applyHuangshanWorkspaceFiles({ workspace, files = {} } = {}) {
  const written = []
  for (const [path, contents] of Object.entries(files || {})) {
    const safePath = sanitizeHuangshanWorkspaceFilePath(path)
    const absolutePath = join(workspace, safePath)
    mkdirSync(dirname(absolutePath), { recursive: true })
    if (safePath === 'project/proj.conf') {
      const existing = existsSync(absolutePath) ? readFileSync(absolutePath, 'utf8') : ''
      writeFileSync(absolutePath, mergeProjectConfig(existing, String(contents ?? '')))
    } else {
      writeFileSync(absolutePath, String(contents ?? ''))
    }
    written.push(safePath)
  }
  return { written }
}

const ARTIFACT_KINDS = {
  'main.bin': 'firmware',
  'bootloader.bin': 'bootloader',
  'ftab.bin': 'flash-table',
  'sftool_param.json': 'flash-manifest',
  'download.bat': 'download-script',
}

function createHuangshanArtifactSummary({ workspace }) {
  const buildDir = join(workspace, 'project/build_sf32lb52-lchspi-ulp_hcpu')
  const artifacts = Object.entries(ARTIFACT_KINDS)
    .map(([name, kind]) => {
      const absolutePath = join(buildDir, name)
      if (!existsSync(absolutePath)) return null
      const relativePath = `project/build_sf32lb52-lchspi-ulp_hcpu/${name}`
      return {
        name,
        kind,
        relativePath,
        size: statSync(absolutePath).size,
        sha256: createFileSha256(absolutePath),
      }
    })
    .filter(Boolean)

  return { buildDir, artifacts }
}

function createFileSha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function createHuangshanFlashCommand({ port, buildDir, files = DEFAULT_FLASH_FILES, platform = process.platform }) {
  assertSafeSerialPort(port, { allowWindows: platform === 'win32' })
  return {
    command: 'sftool',
    args: [
      '-p',
      port,
      '-c',
      'SF32LB52',
      '-m',
      'nor',
      'write_flash',
      ...files.map(file => `${file.path}@${file.address}`),
    ],
    cwd: buildDir,
  }
}

function createHuangshanReadbackVerifyCommand({ port, buildDir, outputDir, artifact }) {
  assertSafeSerialPort(port)
  if (!artifact?.name || !artifact?.address || !Number.isFinite(Number(artifact.size)) || Number(artifact.size) <= 0) {
    throw new Error('Invalid Huangshan readback artifact')
  }
  if (!/^[A-Za-z0-9._-]+$/.test(artifact.name)) {
    throw new Error(`Unsafe Huangshan readback artifact: ${artifact.name}`)
  }
  const outputPath = join(outputDir, artifact.name)
  return {
    command: 'sftool',
    args: [
      '-p',
      port,
      '-c',
      'SF32LB52',
      '-m',
      'nor',
      'read_flash',
      `${outputPath}@${artifact.address}:${Number(artifact.size)}`,
    ],
    cwd: buildDir,
    outputPath,
    expectedSha256: artifact.sha256,
    artifact,
  }
}

function createHuangshanReadbackChunks({ artifact, chunkSize = HUANGSHAN_READBACK_CHUNK_SIZE }) {
  if (!artifact?.name || !artifact?.address || !Number.isFinite(Number(artifact.size)) || Number(artifact.size) <= 0) {
    throw new Error('Invalid Huangshan readback artifact')
  }
  const baseAddress = Number.parseInt(String(artifact.address), 16)
  if (!Number.isFinite(baseAddress)) throw new Error(`Invalid Huangshan readback address: ${artifact.address}`)
  const chunks = []
  let offset = 0
  let index = 0
  const totalSize = Number(artifact.size)
  while (offset < totalSize) {
    const size = Math.min(chunkSize, totalSize - offset)
    chunks.push({
      ...artifact,
      name: `${artifact.name}.part${String(index).padStart(3, '0')}`,
      sourceName: artifact.name,
      address: `0x${(baseAddress + offset).toString(16)}`,
      size,
      offset,
    })
    offset += size
    index += 1
  }
  return chunks
}

function createHuangshanMonitorSetupCommand({ port, baud = 921600, platform = process.platform }) {
  assertSafeSerialPort(port)
  return {
    command: 'stty',
    args: [platform === 'darwin' ? '-f' : '-F', port, String(baud), 'raw', '-echo'],
  }
}

function createBridgeStatus({ checks }) {
  const issues = []
  if (!checks.buildScript || !checks.sdkExport) issues.push('missing-sdk')
  if (!checks.sftool) issues.push('missing-flasher')
  if (!checks.serialPort) issues.push('no-device')
  if (issues.includes('missing-sdk')) return { mode: 'local', status: 'missing-sdk', issues }
  if (issues.includes('missing-flasher')) return { mode: 'local', status: 'missing-flasher', issues }
  if (issues.includes('no-device')) return { mode: 'local', status: 'no-device', issues }
  return { mode: 'local', status: 'device-ready', issues }
}

function healthPayload({ env = process.env, platform = process.platform, devices } = {}) {
  const paths = resolveWorkspace({ env, platform })
  const serialPorts = listHuangshanSerialPorts({ platform, devices })
  const sftoolPath = resolveSftoolPath({ env, platform })
  const checks = {
    buildScript: existsSync(paths.buildScript),
    sdkExport: existsSync(paths.sdkExport),
    sftool: existsSync(sftoolPath),
    serialPort: serialPorts.length > 0,
  }
  return {
    service: 'huangshan-service',
    boardFamily: 'huangshan',
    workspace: paths.workspace,
    sdk: paths.sdk,
    ok: checks.buildScript && checks.sdkExport,
    bridge: createBridgeStatus({ checks }),
    checks,
    serialPorts,
    examples: HUANGSHAN_QUICK_EXAMPLES.map(example => ({
      id: example.id,
      available: checks.sdkExport && existsSync(join(quickExampleProject(example, paths, env), 'SConstruct')),
    })),
    tools: {
      sftool: {
        path: sftoolPath,
        ok: checks.sftool,
      },
    },
  }
}

function runMonitor(res, { port, baud }) {
  let setup
  try {
    setup = createHuangshanMonitorSetupCommand({ port, baud })
  } catch (error) {
    sse(res, { done: true, status: 'failure', error: error.message })
    res.end()
    return
  }

  const startedAt = Date.now()
  const setupChild = spawn(setup.command, setup.args)
  setupChild.on('close', code => {
    if (code !== 0) {
      sse(res, {
        done: true,
        status: 'failure',
        error: `${setup.command} ${setup.args.join(' ')} failed with exit code ${code}`,
        elapsedMs: Date.now() - startedAt,
      })
      res.end()
      return
    }

    sse(res, {
      status: 'connected',
      command: `${setup.command} ${setup.args.join(' ')}`,
      port,
      baud: Number(baud) || 921600,
    })

    const stream = createReadStream(port, { encoding: 'utf8' })
    let buffer = ''

    function closeStream() {
      stream.destroy()
    }

    res.on('close', closeStream)
    stream.on('data', chunk => {
      buffer += chunk
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() || ''
      for (const line of lines) {
        if (line) sse(res, { log: line })
      }
    })
    stream.on('error', error => {
      sse(res, { done: true, status: 'failure', error: error.message })
      res.end()
    })
    stream.on('close', () => {
      if (!res.destroyed) {
        sse(res, { done: true, status: 'closed' })
        res.end()
      }
    })
  })
}

function runChildAsSse(res, child, { startedAt, command, successPayload = {}, onComplete }) {
  child.stdout.on('data', chunk => {
    for (const line of String(chunk).split(/\r?\n/)) {
      if (line) sse(res, { log: line })
    }
  })
  child.stderr.on('data', chunk => {
    for (const line of String(chunk).split(/\r?\n/)) {
      if (line) sse(res, { log: line })
    }
  })
  let spawnError
  child.on('error', error => { spawnError = error })
  child.once('close', code => {
    const completion = { done: true, command, elapsedMs: Date.now() - startedAt }
    try {
      if (spawnError) throw spawnError
      if (code !== 0) throw new Error(`${command} failed with exit code ${code}`)
      sse(res, {
        ...completion,
        status: 'success',
        ...(typeof successPayload === 'function' ? successPayload() : successPayload),
      })
    } catch (error) {
      sse(res, { ...completion, status: 'failure', error: error.message })
    } finally {
      onComplete?.()
      res.end()
    }
  })
}

function quickExampleProject(example, paths, env = process.env) {
  if (example.sdkProject) return join(paths.sdk, example.sdkProject)
  const vendorRoot = resolve(env.HUANGSHAN_EXAMPLES_PATH || firstExistingPath([
    join(REPO_PARENT, 'lckfb-hspi-ulp_example'),
    join(homedir(), 'huangshan-pi-workspace', 'lckfb-hspi-ulp_example'),
  ]))
  const vendorProject = join(vendorRoot, example.vendorProject)
  if (example.sdkFallbackProject && !existsSync(join(vendorProject, 'SConstruct'))) {
    return join(paths.sdk, example.sdkFallbackProject)
  }
  return vendorProject
}

function collectFlashImages(buildDir) {
  const manifestPath = join(buildDir, 'sftool_param.json')
  const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : null
  if (manifest?.chip && String(manifest.chip).toUpperCase() !== 'SF32LB52' ||
      manifest?.memory && String(manifest.memory).toUpperCase() !== 'NOR') {
    throw new Error('烧录清单与黄山派 SF32LB52 NOR 不符。')
  }
  const files = manifest?.write_flash?.files ?? DEFAULT_FLASH_FILES
  if (!Array.isArray(files) || !files.length || files.length > 32) throw new Error('烧录文件清单无效。')
  const root = realpathSync(buildDir)
  return files.map(({ path, address }) => {
    const name = String(path).replaceAll('\\', '/')
    const offset = Number(address)
    if (!/^(?:[\w.-]+\/)*[\w.-]+\.bin$/i.test(name) || name.split('/').includes('..') ||
        !Number.isInteger(offset) || offset < 0x12000000 || offset >= 0x13000000 || offset % 4096) {
      throw new Error('烧录清单包含无效文件名或地址。')
    }
    const absolutePath = realpathSync(join(root, name))
    const stat = statSync(absolutePath)
    if (relative(root, absolutePath).startsWith('..') || !stat.isFile() || !stat.size || offset + stat.size > 0x13000000) {
      throw new Error(`烧录文件 ${name} 无效。`)
    }
    return { name, address: offset, size: stat.size, sha256: createFileSha256(absolutePath), absolutePath }
  })
}

function createFirmware(buildDir) {
  return { buildId: randomUUID(), buildDir, images: collectFlashImages(buildDir) }
}

function firmwareDelivery({ buildId, images }) {
  return { buildId, firmware: images.map(({ absolutePath, data, ...artifact }) => artifact) }
}

function serveFirmwareImage(res, { buildId, index }) {
  const build = PUBLIC_WORKER
    ? publicArtifacts.get(buildId)
    : [workspaceFirmware, ...exampleBuilds.values()].find(item => item?.buildId === buildId)
  if (build?.expires <= Date.now()) {
    publicArtifacts.delete(buildId)
    return json(res, 404, { error: '编译产物已过期，请重新编译。' })
  }
  const image = build?.images[index]
  if (!image) return json(res, 404, { error: '未找到该版本固件，请重新编译。' })
  try {
    const data = image.data || readFileSync(image.absolutePath)
    if (data.length !== image.size || createHash('sha256').update(data).digest('hex') !== image.sha256) throw new Error('固件已变更。')
    res.writeHead(200, corsHeaders({ 'Content-Type': 'application/octet-stream', 'Content-Length': data.length, 'Cache-Control': 'no-store' }))
    res.end(data)
  } catch (error) {
    json(res, 409, { error: error.message })
  }
}

function runPublicBuild(res, { exampleId, files }) {
  if (publicBuildRunning) throw new Error('黄山派编译器正忙，请稍后重试。')
  const paths = resolveWorkspace()
  const example = HUANGSHAN_QUICK_EXAMPLES.find(item => item.id === exampleId)
  if (exampleId && !example) throw new Error('未知的黄山派例程。')
  const job = mkdtempSync(join(tmpdir(), 'huangshan-build-'))
  const workspace = join(job, 'workspace')
  const project = join(workspace, 'project')
  const source = example ? dirname(quickExampleProject(example, paths)) : paths.workspace
  const command = `scons --board=${EXAMPLE_BOARD} -j4`
  publicBuildRunning = true
  function cleanup() {
    publicBuildRunning = false
    rmSync(job, { recursive: true, force: true })
  }
  try {
    copyPublicBuildProject(source, workspace)
    if (!example) writePublicApp(workspace, files)
    const child = spawn('/usr/bin/timeout', ['--kill-after=5s', '180s', 'bash', '-c',
      '. "$VIBEBOARD_SDK_EXPORT" && exec scons --board=sf32lb52-lchspi-ulp -j4'], {
      cwd: project,
      env: { ...process.env, HOME: job, VIBEBOARD_SDK_EXPORT: paths.sdkExport, SIFLI_SDK_PATH: paths.sdk },
    })
    runChildAsSse(res, child, {
      startedAt: Date.now(),
      command,
      successPayload: () => {
        const result = createFirmware(join(project, `build_${EXAMPLE_BOARD}_hcpu`))
        const images = result.images.map(image => ({ ...image, data: readFileSync(image.absolutePath) }))
        const now = Date.now()
        for (const [id, build] of publicArtifacts) {
          if (build.expires <= now) publicArtifacts.delete(id)
        }
        if (publicArtifacts.size >= 8) publicArtifacts.delete(publicArtifacts.keys().next().value)
        publicArtifacts.set(result.buildId, { images, expires: now + PUBLIC_ARTIFACT_TTL })
        const delivery = firmwareDelivery(result)
        return { ...delivery, artifactSummary: { artifacts: delivery.firmware } }
      },
      onComplete: cleanup,
    })
  } catch (error) {
    cleanup()
    throw error
  }
}

function runQuickExampleBuild(res, { exampleId }) {
  const example = HUANGSHAN_QUICK_EXAMPLES.find(item => item.id === exampleId)
  if (!example) throw new Error('未知的黄山派例程。')
  if (busyExampleIds.has(exampleId)) throw new Error('该例程正在编译，请稍候。')
  const paths = resolveWorkspace()
  const project = quickExampleProject(example, paths)
  if (!existsSync(paths.sdkExport) || !existsSync(join(project, 'SConstruct'))) {
    throw new Error(example.sdkProject || example.sdkFallbackProject
      ? '请配置包含此例程的 SiFli SDK。'
      : '请配置 SiFli SDK 和 OpenSiFli 黄山派例程仓库。')
  }

  const buildDir = join(project, `build_${EXAMPLE_BOARD}_hcpu`)
  const windows = paths.platform === 'win32'
  const shell = windows ? 'powershell.exe' : 'bash'
  const args = windows
    ? ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
      `$ErrorActionPreference = 'Stop'; Set-Location -LiteralPath $env:SIFLI_SDK_PATH; . $env:VIBEBOARD_SDK_EXPORT; Set-Location -LiteralPath $env:VIBEBOARD_EXAMPLE_DIR; scons --board=${EXAMPLE_BOARD} -j4; exit $LASTEXITCODE`]
    : ['-c', `cd "$SIFLI_SDK_PATH" && . "$VIBEBOARD_SDK_EXPORT" && cd "$VIBEBOARD_EXAMPLE_DIR" && exec scons --board=${EXAMPLE_BOARD} -j4`]
  exampleBuilds.delete(exampleId)
  busyExampleIds.add(exampleId)
  const child = spawn(shell, args, {
    windowsHide: true,
    cwd: project,
    env: { ...process.env, SIFLI_SDK_PATH: paths.sdk, VIBEBOARD_SDK_EXPORT: paths.sdkExport, VIBEBOARD_EXAMPLE_DIR: project },
  })
  runChildAsSse(res, child, {
    startedAt: Date.now(),
    command: `scons --board=${EXAMPLE_BOARD} -j4`,
    successPayload: () => {
      const firmware = createFirmware(buildDir)
      exampleBuilds.set(exampleId, firmware)
      const delivery = firmwareDelivery(firmware)
      return { ...delivery, artifactSummary: { artifacts: delivery.firmware } }
    },
    onComplete: () => busyExampleIds.delete(exampleId),
  })
}

function runQuickExampleFlash(res, { exampleId, buildId, port }) {
  const build = exampleBuilds.get(exampleId)
  if (!build || build.buildId !== buildId || busyExampleIds.has(exampleId)) throw new Error('请重新编译当前选中的例程。')
  if (!listHuangshanSerialPorts().some(item => item.path === port)) throw new Error('所选设备串口不可用，请刷新并重新选择。')
  if (flashingPorts.has(port)) throw new Error('所选串口正在烧录。')
  const current = collectFlashImages(build.buildDir)
  if (current.length !== build.images.length || current.some((artifact, index) => {
    const previous = build.images[index]
    return artifact.name !== previous.name || artifact.address !== previous.address || artifact.sha256 !== previous.sha256
  })) {
    throw new Error('烧录产物已变更，请重新编译当前例程。')
  }
  const sftool = resolveSftoolPath()
  if (!existsSync(sftool)) throw new Error('未找到 SiFli sftool。')
  const flash = createHuangshanFlashCommand({
    port, buildDir: build.buildDir,
    files: build.images.map(image => ({ path: image.name, address: `0x${image.address.toString(16)}` })),
  })
  flashingPorts.add(port)
  busyExampleIds.add(exampleId)
  const child = spawn(sftool, flash.args, { cwd: flash.cwd, windowsHide: true })
  runChildAsSse(res, child, {
    startedAt: Date.now(),
    command: [flash.command, ...flash.args].join(' '),
    onComplete: () => { flashingPorts.delete(port); busyExampleIds.delete(exampleId) },
  })
}

function createHuangshanBuildCommand(paths) {
  if (paths.platform === 'win32') {
    return {
      command: 'powershell.exe',
      args: [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        paths.buildScript,
        '-SdkPath',
        paths.sdk,
      ],
      cwd: paths.workspace,
      label: '.\\scripts\\build.ps1',
    }
  }
  return {
    command: paths.buildScript,
    args: [],
    cwd: paths.workspace,
    label: './scripts/build.sh',
  }
}

function runBuild(res, { files } = {}) {
  const paths = resolveWorkspace()
  if (!existsSync(paths.buildScript) || !existsSync(paths.sdkExport)) {
    sse(res, { done: true, error: 'Huangshan workspace or SiFli SDK missing', health: healthPayload() })
    res.end()
    return
  }

  let fileResult = { written: [] }
  try {
    fileResult = applyHuangshanWorkspaceFiles({ workspace: paths.workspace, files })
  } catch (error) {
    sse(res, { done: true, status: 'failure', error: error.message })
    res.end()
    return
  }

  const startedAt = Date.now()
  const build = createHuangshanBuildCommand(paths)
  workspaceFirmware = undefined
  const child = spawn(build.command, build.args, {
    cwd: build.cwd,
    env: {
      ...process.env,
      SIFLI_SDK_PATH: paths.sdk,
    },
  })

  runChildAsSse(res, child, {
    startedAt,
    command: build.label,
    successPayload: () => {
      const artifactSummary = createHuangshanArtifactSummary(paths)
      try {
        workspaceFirmware = createFirmware(artifactSummary.buildDir)
        return { artifactSummary, workspaceFiles: fileResult, ...firmwareDelivery(workspaceFirmware) }
      } catch (error) {
        return { artifactSummary, workspaceFiles: fileResult, firmwareError: error.message }
      }
    },
  })
}

function runFlash(res, { port }) {
  const paths = resolveWorkspace()
  const artifactSummary = createHuangshanArtifactSummary(paths)
  const buildDir = artifactSummary.buildDir
  const required = ['main.bin', 'sftool_param.json']
  const present = new Set(artifactSummary.artifacts.map(item => item.name))
  const missing = required.filter(name => !present.has(name))

  if (missing.length > 0) {
    sse(res, { done: true, status: 'failure', error: `Missing build artifacts: ${missing.join(', ')}` })
    res.end()
    return
  }

  let flash
  try {
    flash = createHuangshanFlashCommand({ port, buildDir })
  } catch (error) {
    sse(res, { done: true, status: 'failure', error: error.message })
    res.end()
    return
  }

  const child = spawn(flash.command, flash.args, {
    cwd: flash.cwd,
    env: {
      ...process.env,
      SIFLI_SDK_PATH: paths.sdk,
      PATH: [
        join(process.env.HOME || '', '.sifli/tools/sftool/0.1.16'),
        process.env.PATH || '',
      ].filter(Boolean).join(':'),
    },
  })

  runChildAsSse(res, child, {
    startedAt: Date.now(),
    command: [flash.command, ...flash.args].join(' '),
  })
}

function runReadbackVerify(res, { port }) {
  const paths = resolveWorkspace()
  const artifactSummary = createHuangshanArtifactSummary(paths)
  const buildDir = artifactSummary.buildDir
  const artifactsByName = new Map(artifactSummary.artifacts.map(item => [item.name, item]))
  const targets = HUANGSHAN_FLASH_ARTIFACTS
    .map(target => {
      const artifact = artifactsByName.get(target.name)
      return artifact ? { ...artifact, address: target.address } : null
    })
    .filter(Boolean)

  if (targets.length === 0) {
    sse(res, { done: true, status: 'failure', error: 'Missing build artifacts for readback verification' })
    res.end()
    return
  }

  let index = 0
  const startedAt = Date.now()
  const outputDir = join(buildDir, '.vibeboard-readback')
  mkdirSync(outputDir, { recursive: true })
  const results = []
  let chunkQueue = []
  let activeArtifact = null
  let activeHash = null

  function runNext() {
    if (chunkQueue.length === 0) {
      if (activeArtifact && activeHash) {
        const actualSha256 = activeHash.digest('hex')
        const matched = actualSha256 === activeArtifact.sha256
        results.push({
          name: activeArtifact.name,
          address: activeArtifact.address,
          size: activeArtifact.size,
          expectedSha256: activeArtifact.sha256,
          actualSha256,
          matched,
        })
        sse(res, { log: `${activeArtifact.name} ${matched ? 'verified' : 'mismatch'} ${actualSha256}` })
        activeArtifact = null
        activeHash = null
      }
      const nextArtifact = targets[index]
      if (nextArtifact) {
        activeArtifact = nextArtifact
        activeHash = createHash('sha256')
        chunkQueue = createHuangshanReadbackChunks({ artifact: nextArtifact })
        index += 1
      }
    }

    const artifact = chunkQueue.shift()
    if (!artifact) {
      const matched = results.every(item => item.matched)
      sse(res, {
        done: true,
        status: matched ? 'success' : 'failure',
        error: matched ? '' : 'Readback hash mismatch',
        command: 'sftool read_flash',
        elapsedMs: Date.now() - startedAt,
        flashEvidence: {
          status: matched ? 'verified' : 'mismatch',
          port,
          chip: 'SF32LB52',
          memory: 'nor',
          artifacts: results,
        },
        artifactSummary,
      })
      res.end()
      return
    }
    const attempt = artifact.attempt || 1

    let command
    try {
      command = createHuangshanReadbackVerifyCommand({ port, buildDir, outputDir, artifact })
    } catch (error) {
      sse(res, { done: true, status: 'failure', error: error.message })
      res.end()
      return
    }

    sse(res, { log: `Reading ${artifact.sourceName || artifact.name} from ${artifact.address} (${artifact.size} bytes), attempt ${attempt}` })
    const child = spawn(command.command, command.args, {
      cwd: command.cwd,
      env: {
        ...process.env,
        SIFLI_SDK_PATH: paths.sdk,
        PATH: [
          join(process.env.HOME || '', '.sifli/tools/sftool/0.1.16'),
          process.env.PATH || '',
        ].filter(Boolean).join(':'),
      },
    })
    child.stdout.on('data', chunk => {
      for (const line of String(chunk).split(/\r?\n/)) {
        if (line) sse(res, { log: line })
      }
    })
    child.stderr.on('data', chunk => {
      for (const line of String(chunk).split(/\r?\n/)) {
        if (line) sse(res, { log: line })
      }
    })
    child.on('close', code => {
      if (code !== 0) {
        if (attempt < HUANGSHAN_READBACK_MAX_ATTEMPTS) {
          sse(res, { log: `${artifact.name} read failed, retrying (${attempt + 1}/${HUANGSHAN_READBACK_MAX_ATTEMPTS})` })
          chunkQueue.unshift({ ...artifact, attempt: attempt + 1 })
          runNext()
          return
        }
        sse(res, {
          done: true,
          status: 'failure',
          error: `${command.command} ${command.args.join(' ')} failed with exit code ${code}`,
          command: [command.command, ...command.args].join(' '),
          elapsedMs: Date.now() - startedAt,
        })
        res.end()
        return
      }
      activeHash.update(readFileSync(command.outputPath))
      runNext()
    })
  }

  runNext()
}

function runLvglRender(body) {
  const paths = resolveWorkspace()
  const startedAt = Date.now()
  const result = renderHuangshanLvglPreview({
    sdk: paths.sdk,
    runnerDir: PREVIEW_RUNNER_DIR,
    displayName: body.displayName,
    description: body.description,
    files: body.files,
    tap: body.tap,
  })
  return {
    ...result,
    elapsedMs: Date.now() - startedAt,
  }
}

function createServer() {
  const sifliOta = createSifliOtaHandler({
    root: process.env.SIFLI_OTA_ROOT,
    origin: process.env.SIFLI_OTA_ORIGIN,
  })
  return http.createServer((req, res) => {
    if (sifliOta(req, res)) return
    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders())
      res.end()
      return
    }
    if (req.method === 'GET' && req.url === '/huangshan/health') {
      json(res, 200, healthPayload())
      return
    }
    if (req.method === 'GET' && req.url === '/huangshan/serial-ports') {
      json(res, 200, { ports: listHuangshanSerialPorts() })
      return
    }
    const image = req.method === 'GET' && /^\/huangshan\/firmware\/([\da-f-]{36})\/(\d{1,2})$/.exec(req.url)
    if (image) return serveFirmwareImage(res, { buildId: image[1], index: Number(image[2]) })
    if (req.method === 'POST' && req.url === '/huangshan/build') {
      res.writeHead(200, corsHeaders({
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      }))
      readJson(req)
        .then(body => {
          if (PUBLIC_WORKER) return runPublicBuild(res, body)
          return body.exampleId ? runQuickExampleBuild(res, body) : runBuild(res, { files: body.files })
        })
        .catch(error => {
          sse(res, { done: true, status: 'failure', error: error.message })
          res.end()
        })
      return
    }
    if (PUBLIC_WORKER) return json(res, 404, { error: '该操作在本地桥使用。' })
    if (req.method === 'POST' && req.url === '/huangshan/flash') {
      res.writeHead(200, corsHeaders({
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      }))
      readJson(req)
        .then(body => body.exampleId ? runQuickExampleFlash(res, body) : runFlash(res, { port: body.port }))
        .catch(error => {
          sse(res, { done: true, status: 'failure', error: error.message })
          res.end()
        })
      return
    }
    if (req.method === 'POST' && req.url === '/huangshan/monitor') {
      res.writeHead(200, corsHeaders({
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      }))
      readJson(req)
        .then(body => runMonitor(res, {
          port: body.port,
          baud: body.baud || 921600,
        }))
        .catch(error => {
          sse(res, { done: true, status: 'failure', error: error.message })
          res.end()
        })
      return
    }
    if (req.method === 'POST' && req.url === '/huangshan/verify-readback') {
      res.writeHead(200, corsHeaders({
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      }))
      readJson(req)
        .then(body => runReadbackVerify(res, { port: body.port }))
        .catch(error => {
          sse(res, { done: true, status: 'failure', error: error.message })
          res.end()
        })
      return
    }
    if (req.method === 'POST' && req.url === '/huangshan/render-lvgl') {
      readJson(req)
        .then(body => json(res, 200, runLvglRender(body)))
        .catch(error => json(res, 200, {
          status: 'failure',
          renderer: 'real-lvgl-v8-headless',
          error: error.message,
        }))
      return
    }
    json(res, 404, { error: 'not found' })
  })
}

if (process.argv.includes('--self-test')) {
  const payload = healthPayload()
  if (!payload.checks.buildScript || !payload.checks.sdkExport) {
    console.error(JSON.stringify(payload, null, 2))
    process.exit(1)
  }
  console.log(JSON.stringify(payload, null, 2))
  process.exit(0)
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url)
if (isMain) {
  const host = process.env.HUANGSHAN_SERVICE_HOST || '127.0.0.1'
  createServer().listen(PORT, host, () => {
    console.log(`huangshan-service listening on http://${host}:${PORT}`)
  })
}

export {
  applyHuangshanWorkspaceFiles,
  createHuangshanArtifactSummary,
  createHuangshanBuildCommand,
  createHuangshanFlashCommand,
  createHuangshanMonitorSetupCommand,
  createHuangshanReadbackChunks,
  createHuangshanReadbackVerifyCommand,
  createServer,
  healthPayload,
  listHuangshanSerialPorts,
  resolveWorkspace,
  sanitizeHuangshanWorkspaceFilePath,
}
