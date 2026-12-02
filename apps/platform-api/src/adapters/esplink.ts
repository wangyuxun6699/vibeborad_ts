import { createHash } from 'node:crypto'
import { Problem } from '../domain/errors.ts'
import type { FleetRelease } from '../application/fleet.ts'
import type { Release } from '../domain/model.ts'

// A retry after an interrupted cross-service publish must address the same immutable release.
export function deviceReleaseId(deviceId: string, version: string) {
  const bytes = createHash('sha256').update('vibeboard/fleet/' + deviceId + '/' + version).digest()
  bytes[6] = (bytes[6] & 15) | 80
  bytes[8] = (bytes[8] & 63) | 128
  return bytes.toString('hex', 0, 16).replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5')
}

export function createEspLinkClient(endpoint: string, token: string, publicOrigin: string) {
  const url = new URL('/fleet/release', endpoint)
  if (!token || token.length < 32) throw new Error('ESPLINK_SERVICE_TOKEN requires at least 32 characters.')
  async function request(body: { deviceId: string, release: { id: string }, artifact: string, runningVersion: string,
    operation: 'publish' | 'check', source: 'fleet' | 'catalog' }) {
    try {
      const response = await fetch(url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(4000),
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (response.status === 409) throw new Problem('idempotency_conflict', 'EspLink 已为该设备和版本登记其他固件。')
      if (!response.ok) throw new Error('EspLink unavailable')
      const result = await response.json()
      if (typeof result.available !== 'boolean' || result.releaseId !== body.release.id) throw new Error('Invalid EspLink response')
      if (body.operation === 'publish' && !result.available) {
        throw new Problem('incompatible_release', 'EspLink 已停用这台设备的发布版本。')
      }
      return result.available
    } catch (error) {
      if (error instanceof Problem) throw error
      throw new Problem('unavailable', 'EspLink OTA 服务暂不可用，请重试。')
    }
  }
  return {
    fleet(deviceId: string, release: FleetRelease, runningVersion: string, operation: 'publish' | 'check') {
      return request({ deviceId, release, runningVersion, operation, source: 'fleet',
        artifact: new URL('/api/v1/fleet/artifacts/' + release.id + '.bin', publicOrigin).href })
    },
    catalog(deviceId: string, installId: string, item: Release, operation: 'publish' | 'check') {
      const release = { id: installId, board_id: item.boardId, version: item.version, sha256: item.sha256, size: null }
      return request({ deviceId, release, artifact: item.artifactUrl, runningVersion: '0.0.0', operation, source: 'catalog' })
    },
  }
}

export type EspLinkClient = ReturnType<typeof createEspLinkClient>['fleet']
