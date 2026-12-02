import { readFile } from 'node:fs/promises'
import type { PlatformSeed } from './application/ports.ts'
import type { AccountScope } from './application/identity.ts'
import type { Credential } from './adapters/credentials.ts'
import type { Release, ReleaseKind } from './domain/model.ts'
import { identifierPattern, sha256Pattern, versionPattern } from './domain/installation.ts'

// Register capabilities when a shipping device agent gains a new package installer.
// Additional board profiles may publish both kinds using the standard board-match contract.
const deviceInstallers = new Map<string, readonly ReleaseKind[]>([
  ['szpi_esp32s3', ['native']],
  ['rv1126b-aura', ['runtime']],
])

export function supportsPublishedRelease(release: Release): boolean {
  return deviceInstallers.get(release.boardId)?.includes(release.kind) ?? true
}

export interface Provisioning extends PlatformSeed {
  credentials: Credential[]
}

export function packageApiUrl(publicApi?: string, fleetOrigin?: string) {
  const value = publicApi || (fleetOrigin && new URL('/api/v1/', fleetOrigin).href)
  if (!value) return undefined
  const url = new URL(value)
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (!(url.protocol === 'https:' || loopback && url.protocol === 'http:') || url.username || url.password ||
      url.search || url.hash || !url.pathname.match(/\/api\/v1\/?$/)) throw new Error('Invalid public platform API URL.')
  return url.href.replace(/\/?$/, '/')
}

function record(value: unknown, at: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid object at ' + at)
  return value as Record<string, unknown>
}

function array(value: unknown, at: string): unknown[] {
  if (!Array.isArray(value)) throw new Error('Expected an array at ' + at)
  return value
}

function field(value: unknown, at: string, pattern?: RegExp): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 4096 || (pattern && !pattern.test(value))) {
    throw new Error('Invalid value at ' + at)
  }
  return value
}

function unique(value: string, existing: Set<string>, at: string): string {
  if (existing.has(value)) throw new Error('Duplicate ' + at)
  existing.add(value)
  return value
}

function artifact(value: unknown) {
  const url = new URL(field(value, 'release.artifactUrl'))
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) {
    throw new Error('release.artifactUrl requires an absolute HTTPS URL without embedded credentials or fragment.')
  }
  return url.toString()
}

export function parseProvisioning(value: unknown): Provisioning {
  const source = record(value, 'config')
  const devicesSeen = new Set<string>()
  const appsSeen = new Set<string>()
  const releasesSeen = new Set<string>()
  const credentialsSeen = new Set<string>()
  const devices = array(source.devices, 'devices').map(value => {
    const row = record(value, 'devices[]')
    return {
      id: unique(field(row.id, 'device.id', identifierPattern), devicesSeen, 'device ID'),
      name: field(row.name, 'device.name'), ownerId: field(row.ownerId, 'device.ownerId', identifierPattern),
      boardId: field(row.boardId, 'device.boardId', identifierPattern),
    }
  })
  const apps = array(source.apps, 'apps').map(value => {
    const row = record(value, 'apps[]')
    const appId = unique(field(row.id, 'app.id', identifierPattern), appsSeen, 'app ID')
    const releases = array(row.releases, 'app.releases').map(value => {
      const release = record(value, 'releases[]')
      const kind = release.kind
      if (kind !== 'runtime' && kind !== 'native') throw new Error('Invalid release.kind')
      if (release.appId !== appId) throw new Error('release.appId must match its catalog app.')
      return {
        id: unique(field(release.id, 'release.id', identifierPattern), releasesSeen, 'release ID'),
        appId, boardId: field(release.boardId, 'release.boardId', identifierPattern), kind: kind as 'runtime' | 'native',
        version: field(release.version, 'release.version', versionPattern), artifactUrl: artifact(release.artifactUrl),
        sha256: field(release.sha256, 'release.sha256', sha256Pattern),
      }
    })
    return { id: appId, title: field(row.title, 'app.title'), summary: field(row.summary, 'app.summary'), releases }
  })
  const credentials = array(source.credentials, 'credentials').map((value): Credential => {
    const row = record(value, 'credentials[]')
    const id = field(row.id, 'credential.id', identifierPattern)
    const sha256 = unique(field(row.sha256, 'credential.sha256', sha256Pattern), credentialsSeen, 'credential digest')
    if (row.type === 'device') {
      if (!devicesSeen.has(id)) throw new Error('Device credential must reference a provisioned device.')
      return { type: 'device', id, sha256 }
    }
    if (row.type !== 'account') throw new Error('Invalid credential.type')
    const scopes = array(row.scopes, 'credential.scopes').map((scope): AccountScope => {
      if (scope !== 'read' && scope !== 'install' && scope !== 'publish') throw new Error('Unknown account scope.')
      return scope
    })
    return { type: 'account', id, sha256, scopes }
  })
  return { apps, devices, credentials }
}

export async function readProvisioning(file: string | undefined): Promise<Provisioning> {
  if (!file) return { apps: [], devices: [], credentials: [] }
  return parseProvisioning(JSON.parse(await readFile(file, 'utf8')))
}
