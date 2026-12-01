import type { Installation, InstallStatus, PlayerDevice, Storefront } from '../application/storefront.ts'

type JsonObject = Record<string, unknown>

function object(value: unknown): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidResponse()
  return value as JsonObject
}

function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw invalidResponse()
  return value
}

function string(value: unknown): string {
  if (typeof value !== 'string') throw invalidResponse()
  return value
}

function invalidResponse() {
  return new Error('平台返回的数据格式异常，请检查平台 API 服务是否可用。')
}

const statuses = new Set<InstallStatus>(['queued', 'claimed', 'downloading', 'starting', 'succeeded', 'failed', 'rolled_back'])

function readInstall(value: unknown): Installation {
  const row = object(value)
  const status = string(row.status) as InstallStatus
  if (!statuses.has(status)) throw invalidResponse()
  return {
    id: string(row.id), deviceId: string(row.deviceId), appId: string(row.appId),
    version: string(row.version), status, error: row.error == null ? null : string(row.error),
  }
}

function apiError(status: number, body: JsonObject): Error {
  if (status === 401) return new Error('访问令牌无效或已过期，请重新连接账号。')
  if (status === 403) return new Error('此账号或令牌没有执行这项操作的权限。')
  if (status === 404) return new Error('找不到这项资源，请确认账号、设备或安装记录。')
  if (status === 429) return new Error('请求过于频繁，请稍后重试。')
  if (status >= 500) return new Error('平台服务暂时无法处理请求，请稍后重试。')
  const detail = body.error && typeof body.error === 'object' ? body.error as JsonObject : {}
  if (detail.code === 'device_busy') return new Error('这台设备正在处理另一项安装，请等当前任务结束后再试。')
  if (detail.code === 'incompatible_release') return new Error('当前设备没有可安装的兼容版本，请更换设备或应用。')
  return new Error('平台未接受这次请求，请刷新后重试。')
}

export function createStorefrontHttp(send: typeof fetch, mountPath = '/'): Storefront {
  async function request(path: string, signal: AbortSignal, token?: string, options: RequestInit = {}) {
    const headers = new Headers(options.headers)
    headers.set('Accept', 'application/json')
    if (token) headers.set('Authorization', 'Bearer ' + token)
    let response: Response
    try {
      response = await send(mountPath + 'api/v1/' + path, {
        ...options, headers, signal, cache: 'no-store', redirect: 'error', credentials: 'omit',
      })
    } catch (error) {
      if (signal.aborted) throw error
      throw new Error('无法连接平台，请检查网络后重试。')
    }
    const body: unknown = await response.json().catch(() => null)
    if (!response.ok) throw apiError(response.status, body && typeof body === 'object' ? body as JsonObject : {})
    return object(body)
  }

  return {
    async listApps(signal) {
      const body = await request('apps', signal)
      return list(body.apps).map(item => {
        const row = object(item)
        const boards = list(row.releases).map(release => string(object(release).boardId))
        return { id: string(row.id), title: string(row.title), summary: string(row.summary), boards: [...new Set(boards)] }
      })
    },
    async connect(token, signal) {
      const body = await request('devices', signal, token)
      const devices: PlayerDevice[] = list(body.devices).map(item => {
        const row = object(item)
        return { id: string(row.id), name: string(row.name), boardId: string(row.boardId) }
      })
      return {
        devices,
        async install(appId, deviceId, requestId, signal) {
          const result = await request('installations', signal, token, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Idempotency-Key': requestId },
            body: JSON.stringify({ appId, deviceId }),
          })
          const installation = readInstall(result.install)
          if (installation.appId !== appId || installation.deviceId !== deviceId) throw invalidResponse()
          return installation
        },
        async readInstallation(id, signal) {
          const result = await request('installations/' + encodeURIComponent(id), signal, token)
          const installation = readInstall(result.install)
          if (installation.id !== id) throw invalidResponse()
          return installation
        },
      }
    },
  }
}
