import { workbenchUrl } from './workbenchUrl.js'
import { createHuangshanBuildEvidence } from '../domain/huangshan/buildEvidence.js'
import { fetchHuangshanBinary } from './huangshanUsbFlash.js'

function huangshanUrl(path, baseUrl = '') {
  const cleanPath = path.startsWith('/') ? path : `/${path}`
  const base = String(baseUrl || '').trim().replace(/\/+$/, '')
  return base ? base + cleanPath : workbenchUrl(cleanPath)
}

export async function loadHuangshanHealth({ baseUrl, signal } = {}) {
  const res = await fetch(huangshanUrl('/huangshan/health', baseUrl), { signal })
  if (!res.ok) throw new Error(`Failed to load Huangshan service health: HTTP ${res.status}`)
  return res.json()
}

export async function loadHuangshanSerialPorts({ baseUrl } = {}) {
  const res = await fetch(huangshanUrl('/huangshan/serial-ports', baseUrl))
  if (!res.ok) throw new Error(`Failed to load Huangshan serial ports: HTTP ${res.status}`)
  return res.json()
}

export async function renderHuangshanLvglPreview({ displayName, description, files, tap, baseUrl } = {}) {
  const res = await fetch(huangshanUrl('/huangshan/render-lvgl', baseUrl), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ displayName, description, files, tap }),
  })
  if (!res.ok) throw new Error(`Huangshan LVGL render service failed: HTTP ${res.status}`)
  const payload = await res.json()
  if (payload.status !== 'success') {
    throw new Error(payload.error || 'Huangshan LVGL render failed')
  }
  return payload
}

async function runHuangshanStream({ url, baseUrl, method = 'POST', body, initialStatus, onStatus, onLog, signal }) {
  onStatus?.(initialStatus)
  const logLines = []
  const startedAt = Date.now()

  const res = await fetch(huangshanUrl(url, baseUrl), {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal,
  })
  if (!res.ok) throw new Error(`Huangshan service connection failed: HTTP ${res.status}`)

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  try {
    while (true) {
      const { done, value } = await reader.read()
      buffer += done ? `${decoder.decode()}\n` : decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop()
      for (const line of lines) {
        if (!line.startsWith('data: ')) continue
        const msg = JSON.parse(line.slice(6))
        if (msg.log !== undefined) {
          logLines.push(msg.log)
          onLog?.(msg.log)
        }
        if (!msg.done) continue
        const evidence = createHuangshanBuildEvidence({
          status: msg.status || (msg.error ? 'failure' : 'success'),
          command: msg.command || './scripts/build.sh',
          error: msg.error || '',
          logLines,
          elapsedMs: msg.elapsedMs || Date.now() - startedAt,
        })
        evidence.artifactSummary = msg.artifactSummary || { artifacts: [] }
        evidence.flashEvidence = msg.flashEvidence || null
        if (msg.error) {
          const error = new Error(msg.error)
          error.buildEvidence = evidence
          throw error
        }
        return { evidence, message: msg }
      }
      if (done) throw new Error('黄山派服务提前断开，未返回操作结果。')
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

export async function monitorHuangshanSerial({ port, baud = 1000000, signal, onStatus, onLog, baseUrl } = {}) {
  return runHuangshanStream({
    url: '/huangshan/monitor',
    baseUrl,
    body: { port, baud },
    signal,
    initialStatus: `Connecting serial port ${port}...`,
    onStatus,
    onLog,
  })
}

export async function buildHuangshanWorkspace({ files, exampleId, onStatus, onLog, baseUrl } = {}) {
  const result = await runHuangshanStream({
    url: '/huangshan/build',
    baseUrl,
    body: { files, exampleId },
    initialStatus: 'Connecting Huangshan build service...',
    onStatus,
    onLog,
  })
  const { buildId, firmware, firmwareError } = result.message
  return { ...result.evidence, buildId, firmware, firmwareError }
}

export function readHuangshanBuildFirmware(build, baseUrl) {
  if (!build?.buildId || !build.firmware?.length) throw new Error(build?.firmwareError || '请先编译当前工程。')
  return Promise.all(build.firmware.map((file, index) => fetchHuangshanBinary(
    huangshanUrl(`/huangshan/firmware/${encodeURIComponent(build.buildId)}/${index}`, baseUrl), file,
  )))
}

export async function flashHuangshanWorkspace({ port, exampleId, buildId, onStatus, onLog, baseUrl } = {}) {
  const result = await runHuangshanStream({
    url: '/huangshan/flash',
    baseUrl,
    body: { port, exampleId, buildId },
    initialStatus: 'Connecting Huangshan flash service...',
    onStatus,
    onLog,
  })
  return result.evidence
}

export async function verifyHuangshanReadback({ port, onStatus, onLog, baseUrl } = {}) {
  const result = await runHuangshanStream({
    url: '/huangshan/verify-readback',
    baseUrl,
    body: { port },
    initialStatus: 'Connecting Huangshan readback verifier...',
    onStatus,
    onLog,
  })
  return result.evidence.flashEvidence
}
