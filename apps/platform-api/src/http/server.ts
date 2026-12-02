import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Platform } from '../application/platform.ts'
import type { AccountScope, Authenticate, Principal } from '../application/identity.ts'
import type { LimitWrite } from '../application/ports.ts'
import type { DeviceReport } from '../domain/installation.ts'
import { identifierPattern } from '../domain/installation.ts'
import { Problem } from '../domain/errors.ts'
import type { ProblemCode } from '../domain/errors.ts'
import type { Install } from '../domain/model.ts'
import type { FleetHandler } from './fleet.ts'
import { maxPackageBytes, packageIdPattern, packageCatalogApp } from '../application/projectPackages.ts'
import type { ProjectPackageStore, InspectPackage } from '../application/projectPackages.ts'

const statusFor: Record<ProblemCode, number> = {
  invalid_input: 400, payload_too_large: 413, unauthenticated: 401, permission_denied: 403, not_found: 404,
  incompatible_release: 409, device_busy: 409, idempotency_conflict: 409,
  invalid_transition: 409, evidence_mismatch: 409, unavailable: 503,
}

function json(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
  res.end(JSON.stringify(value))
}

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new Problem('invalid_input', 'Content-Type must be application/json.')
  }
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > 8192) {
      req.resume()
      throw new Problem('payload_too_large', 'Request body exceeds the size limit.')
    }
    chunks.push(chunk)
  }
  let value
  try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch {
    throw new Problem('invalid_input', 'Malformed JSON.')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Problem('invalid_input', 'Expected a JSON object.')
  return value
}

function id(value: unknown, field: string): string {
  if (typeof value !== 'string' || !identifierPattern.test(value)) throw new Problem('invalid_input', 'Invalid ' + field + '.')
  return value
}

function textField(value: unknown, field: string, max: number): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.length > max) throw new Problem('invalid_input', 'Invalid ' + field + '.')
  return value
}

function actor(req: IncomingMessage, authenticate: Authenticate): Principal {
  const header = req.headers.authorization
  const token = typeof header === 'string' ? /^Bearer ([^\s,]{1,512})$/i.exec(header)?.[1] : undefined
  const principal = token ? authenticate(token) : null
  if (!principal) throw new Problem('unauthenticated', 'A valid bearer credential is required.')
  return principal
}

function account(req: IncomingMessage, authenticate: Authenticate, scope: AccountScope) {
  const principal = actor(req, authenticate)
  if (principal.type !== 'account' || !principal.scopes.includes(scope)) throw new Problem('permission_denied', 'Missing account scope.')
  return principal.id
}

function device(req: IncomingMessage, authenticate: Authenticate) {
  const principal = actor(req, authenticate)
  if (principal.type !== 'device') throw new Problem('permission_denied', 'A device credential is required.')
  return principal.id
}

function publicInstall(job: Install) {
  const { id, deviceId, appId, releaseId, version, sha256, status, createdAt, updatedAt, error } = job
  return { id, deviceId, appId, releaseId, version, sha256, status, createdAt, updatedAt, error }
}

function deviceReport(fields: Record<string, unknown>): DeviceReport {
  const status = fields.status
  if (status !== 'downloading' && status !== 'starting' && status !== 'succeeded' && status !== 'failed' && status !== 'rolled_back') {
    throw new Problem('invalid_input', 'Unknown device report status.')
  }
  return {
    status,
    version: textField(fields.version, 'version', 128),
    sha256: textField(fields.sha256, 'sha256', 64),
    error: textField(fields.error, 'error', 500),
  }
}

async function zipBody(req: IncomingMessage) {
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/zip') throw new Problem('invalid_input', '请选择 ZIP 文件。')
  const tooLarge = () => new Problem('payload_too_large', '项目 ZIP 超过 128 MiB。')
  if (Number(req.headers['content-length']) > maxPackageBytes) throw tooLarge()
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > maxPackageBytes) { req.resume(); throw tooLarge() }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size)
}

export function createPlatformServer(platform: Platform, authenticate: Authenticate, limitWrite?: LimitWrite, fleet?: FleetHandler,
  packages?: { store: ProjectPackageStore, inspect: InspectPackage, api?: string, clearCatalog?: () => Promise<void> }) {
  async function limited(req: IncomingMessage, res: ServerResponse, identity: string) {
    const seconds = limitWrite ? await limitWrite(identity) : 0
    if (!seconds) return false
    req.resume()
    res.setHeader('Retry-After', String(seconds))
    json(res, 429, { error: { code: 'rate_limited', message: 'Too many write requests. Try again after this window.' } })
    return true
  }
  return createServer(async (req, res) => {
    try {
      const path = (req.url ?? '').split('?')[0]
      const method = req.method
      if (packages && path === '/api/v1/project-packages') {
        if (method === 'GET') return json(res, 200, { projects: await packages.store.list() })
        if (method === 'POST') {
          const publisher = account(req, authenticate, 'publish')
          if (await limited(req, res, 'account:' + publisher)) return
          const archive = await zipBody(req)
          const { project, image } = await packages.inspect(archive)
          const app = packageCatalogApp(project, packages.api)
          const created = await packages.store.save(project, archive, image, app)
          if (app) await packages.clearCatalog?.().catch(() => undefined)
          return json(res, created ? 201 : 200, { project })
        }
      }
      const artifact = /^\/api\/v1\/project-packages\/(pkg-[a-f0-9]{64})\/([0-9.]{5,20})\.bin$/.exec(path)
      if (artifact && packages && (method === 'GET' || method === 'HEAD')) {
        const image = await packages.store.image(artifact[1], artifact[2])
        if (!image) throw new Problem('not_found', '未找到该版本的应用镜像。')
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': image.length,
          'Cache-Control': 'public, immutable, max-age=31536000', 'X-Content-Type-Options': 'nosniff' })
        return res.end(method === 'GET' ? image : undefined)
      }
      if (packages && method === 'GET' && path.startsWith('/api/v1/project-packages/') && path.endsWith('.zip')) {
        const id = path.slice('/api/v1/project-packages/'.length, -4)
        const archive = packageIdPattern.test(id) && await packages.store.archive(id)
        if (!archive) throw new Problem('not_found', '找不到这个项目包。')
        res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': archive.length,
          'Content-Disposition': 'attachment; filename="' + id + '.zip"', 'X-Content-Type-Options': 'nosniff' })
        return res.end(archive)
      }
      if (fleet && path.startsWith('/api/v1/fleet/')) {
        await fleet(req, res, path)
        return
      }
      if (method === 'GET' && path === '/api/v1/health') return json(res, 200, { status: 'ok' })
      if (method === 'GET' && path === '/api/v1/apps') return json(res, 200, { apps: await platform.apps() })
      if (method === 'GET' && path === '/api/v1/devices') {
        const rows = await platform.devices(account(req, authenticate, 'read'))
        return json(res, 200, { devices: rows.map(({ id, name, boardId }) => ({ id, name, boardId })) })
      }
      if (method === 'POST' && path === '/api/v1/installations') {
        const ownerId = account(req, authenticate, 'install')
        if (await limited(req, res, 'account:' + ownerId)) return
        const fields = await body(req)
        const appId = fields.appId === undefined ? undefined : id(fields.appId, 'appId')
        const releaseId = fields.releaseId === undefined ? undefined : id(fields.releaseId, 'releaseId')
        if (!appId && !releaseId) throw new Problem('invalid_input', 'An appId or releaseId is required.')
        const result = await platform.requestInstall(ownerId, {
          deviceId: id(fields.deviceId, 'deviceId'), appId, releaseId,
          idempotencyKey: id(req.headers['idempotency-key'], 'Idempotency-Key'),
        })
        return json(res, result.created ? 201 : 200, { install: publicInstall(result.install) })
      }
      const installation = /^\/api\/v1\/installations\/([^/]+)$/.exec(path)
      if (method === 'GET' && installation) {
        const result = await platform.installation(account(req, authenticate, 'read'), id(installation[1], 'installation ID'))
        return json(res, 200, { install: publicInstall(result) })
      }
      if (method === 'POST' && path === '/api/v1/device/jobs/claim') {
        const deviceId = device(req, authenticate)
        if (await limited(req, res, 'device:' + deviceId)) return
        const job = await platform.claim(deviceId)
        return json(res, 200, { job })
      }
      const report = /^\/api\/v1\/device\/jobs\/([^/]+)\/report$/.exec(path)
      if (method === 'POST' && report) {
        const deviceId = device(req, authenticate)
        if (await limited(req, res, 'device:' + deviceId)) return
        const result = await platform.report(deviceId, id(report[1], 'installation ID'), deviceReport(await body(req)))
        return json(res, 200, { install: publicInstall(result) })
      }
      throw new Problem('not_found', 'Endpoint not found.')
    } catch (error) {
      if (error instanceof Problem) {
        if (error.code === 'unauthenticated') res.setHeader('WWW-Authenticate', 'Bearer')
        return json(res, statusFor[error.code], { error: { code: error.code, message: error.message } })
      }
      console.error('Platform API request failed:', error instanceof Error ? error.name : 'Unexpected error')
      return json(res, 500, { error: { code: 'internal_error', message: 'The request could not be completed.' } })
    }
  })
}
