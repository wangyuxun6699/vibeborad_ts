import { workbenchUrl } from './workbenchUrl.js'
import { createBuildEvidence } from '../domain/evidence/buildEvidence'
import { WORKFLOW_STATUS } from '../domain/workflow/outcome'

/**
 * Cloud compiler client — SSE streaming version
 * POST /compile     -> ESP-IDF compiler (port 8760)
 *
 * SSE events:
 *   {log: "..."}                                    build output line
 *   {done: true, bin: "base64...", size: N}         success
 *   {done: true, error: "..."}                      failure
 */

export async function compileFirmware(code, projectFiles, onStatus, onLog, options = {}) {
  return compileSse({
    endpoint: '/compile',
    payload: { code, projectFiles, projectId: options.projectId },
    onStatus,
    onLog,
  })
}

export async function compileOfficialExample(exampleId, onStatus, onLog) {
  return compileSse({
    endpoint: '/compile-example',
    payload: { exampleId },
    onStatus,
    onLog,
  })
}

export function compileStoreApplication(projectFiles, version, onStatus, signal) {
  return compileSse({ endpoint: '/compile', onStatus, signal,
    payload: { profile: 'store-ota', boardId: 'szpi_esp32s3', projectFiles, version, code: '' } })
}

export async function compileOtaReceiver({ wifiSsid, wifiPassword, serverUrl, deviceId, deviceToken }, onStatus, onLog) {
  return compileSse({
    endpoint: '/compile-ota-receiver',
    payload: { wifiSsid, wifiPassword, serverUrl, deviceId, deviceToken },
    onStatus,
    onLog,
  })
}

export async function compileBleOtaReceiver(onStatus, onLog) {
  return compileSse({
    endpoint: '/compile-ble-ota-receiver',
    payload: {},
    onStatus,
    onLog,
  })
}

export async function loadOfficialExamples() {
  const res = await fetch(workbenchUrl('/examples'))
  if (!res.ok) throw new Error(`加载官方例程失败: HTTP ${res.status}`)
  const data = await res.json()
  return Array.isArray(data.examples) ? data.examples : []
}

async function compileSse({ endpoint, payload, onStatus, onLog, signal }) {
  onStatus?.('正在连接编译服务器...')
  const logLines = []
  const startedAt = Date.now()

  let reader
  try {
    const res = await fetch(workbenchUrl(endpoint), {
      method: 'POST', signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (!res.ok) {
      const error = await res.json().catch(() => ({}))
      throw new Error(error?.error || `编译服务请求失败 · HTTP ${res.status}`)
    }
    if (!res.headers.get('content-type')?.includes('text/event-stream') || !res.body) {
      throw new Error('编译服务未返回日志流，请检查编译接口和转发配置。')
    }
    reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buf = ''

    for (;;) {
      const { done, value } = await reader.read()
      buf += done ? decoder.decode() : decoder.decode(value, { stream: true })
      const lines = buf.split('\n')
      if (!done) buf = lines.pop()

      for (const line of lines) {
        if (!line.startsWith('data:')) continue
        let msg
        try { msg = JSON.parse(line.slice(5)) } catch { continue }
        if (typeof msg?.log === 'string') {
          logLines.push(msg.log)
          onLog?.(msg.log)
          const trimmed = msg.log.trim()
          if (trimmed && !trimmed.startsWith('--') && !trimmed.startsWith('[')) {
            onStatus?.(trimmed.slice(0, 90))
          }
        }
        if (!msg?.done) continue
        if (msg.error) throw new Error(msg.error)
        if (!msg.bin) throw new Error('编译服务未返回固件。')

        const blob = firmwareBlob(msg.bin)
        blob.firmwareFilename = msg.filename || null
        blob.agent = msg.agent || null
        blob.flashFiles = Array.isArray(msg.flashFiles)
          ? msg.flashFiles.map(({ bin, ...file }) => ({ ...file, blob: firmwareBlob(bin) }))
          : null
        blob.flashSettings = msg.flashSettings || null
        blob.flashError = msg.flashError || null
        blob.buildEvidence = createBuildEvidence({
          status: WORKFLOW_STATUS.SUCCESS,
          command: msg.command || '',
          buildId: msg.buildId || '',
          firmware: blob.firmwareFilename,
          size: msg.size || blob.size,
          logLines,
          elapsedMs: Date.now() - startedAt,
        })
        return blob
      }
      if (done) throw new Error('编译日志流已结束，但未收到编译结果。')
    }
  } catch (error) {
    error.buildEvidence = createBuildEvidence({
      status: WORKFLOW_STATUS.FAILURE,
      error: error.message || '连接编译服务器失败',
      logLines,
      elapsedMs: Date.now() - startedAt,
    })
    throw error
  } finally {
    if (reader) {
      void reader.cancel().catch(() => {})
      reader.releaseLock()
    }
  }
}

function firmwareBlob(base64) {
  const bytes = Uint8Array.from(atob(base64), character => character.charCodeAt(0))
  return new Blob([bytes], { type: 'application/octet-stream' })
}

export function downloadBin(blob, filename = null) {
  filename = filename || blob.firmwareFilename || 'firmware.bin'
  const url = URL.createObjectURL(blob)
  const a   = document.createElement('a')
  a.href     = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}
