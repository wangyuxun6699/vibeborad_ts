import type { IncomingMessage, ServerResponse } from 'node:http'
import type { FleetStore, PublishedFleetImage } from '../application/fleet.ts'
import { Problem } from '../domain/errors.ts'
import { boards, imageVersion, isPan, knownBoard, projectPattern, supportsUsbProject, uuidPattern, versionPattern } from '../domain/fleetFirmware.ts'

const prefix = '/api/v1/fleet'
const ownerPattern = /^Bearer (vbw_[a-f0-9]{64})$/
const devicePattern = /^Bearer (vbd_[a-f0-9]{64})$/
const validVersion = (value: unknown): value is string => typeof value === 'string' && versionPattern.test(value)
const validUuid = (value: unknown): value is string => typeof value === 'string' && uuidPattern.test(value)
const espHardwareId = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{12}$/.test(value)

function permission(req: IncomingMessage, pattern: RegExp) {
  const token = pattern.exec(req.headers.authorization ?? '')?.[1]
  if (!token) throw new Problem('unauthenticated', '需要有效的设备管理凭据。')
  return token
}

function id(value: string) {
  if (!uuidPattern.test(value)) throw new Problem('invalid_input', '无效的 ID。')
  return value
}

function owner(req: IncomingMessage) {
  return permission(req, ownerPattern)
}

async function read(req: IncomingMessage, max: number, type: string) {
  if (req.headers['content-type']?.split(';')[0].trim() !== type) {
    throw new Problem('invalid_input', '无效的文件或请求格式。')
  }
  if (Number(req.headers['content-length']) > max) throw new Problem('payload_too_large', '请求超过最大尺寸。')
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > max) {
      req.resume()
      throw new Problem('payload_too_large', '请求超过最大尺寸。')
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size)
}

async function fields(req: IncomingMessage, max = 2048): Promise<Record<string, unknown>> {
  const data = await read(req, max, 'application/json')
  try {
    const parsed = JSON.parse(data.toString('utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
  } catch {}
  throw new Problem('invalid_input', '无效的配置。')
}

function reply(res: ServerResponse, status: number, value: unknown) {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  })
  res.end(body)
}

const hex = (n: number) => '0x' + n.toString(16).padStart(8, '0')

function consoleMessage(value: unknown) {
  if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > 1024) {
    throw new Problem('invalid_input', '远程串口数据格式无效。')
  }
  return value.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').replace(/vb[wd]_[a-f0-9]{64}/g, '[设备凭据]')
}

export function createFleetHandler(store: FleetStore, publicUrl: string, publishedImage?: PublishedFleetImage) {
  const url = new URL(publicUrl)
  const local = process.env.NODE_ENV !== 'production' && url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)
  if ((!local && url.protocol !== 'https:') || url.href !== url.origin + '/') throw new Error('PLATFORM_FLEET_ORIGIN requires an HTTPS origin (or local development loopback).')
  const origin = url.origin
  return async (req: IncomingMessage, res: ServerResponse, path: string) => {
    const route = path.slice(prefix.length)
    const method = req.method
    if (req.headers.origin && req.headers.origin !== origin) throw new Problem('permission_denied', '请从工作台访问设备服务。')
    if (method === 'GET' && route === '/devices') return reply(res, 200, { devices: await store.list(owner(req)) })
    const consoleRoute = /^\/devices\/([^/]+)\/console(?:\/([^/]+))?$/.exec(route)
    if (consoleRoute) {
      const key = owner(req)
      const device = id(consoleRoute[1])
      const session = consoleRoute[2] ? id(consoleRoute[2]) : null
      if (method === 'PUT' && !session) return reply(res, 200, { console: await store.openConsole(key, device) })
      if (method === 'DELETE' && session) {
        await store.closeConsole(key, device, session)
        return reply(res, 200, { closed: true })
      }
      if (method === 'GET' && session) {
        const after = new URLSearchParams(req.url?.split('?', 2)[1]).get('after') ?? '0'
        if (!/^\d{1,18}$/.test(after)) throw new Problem('invalid_input', '无效的日志位置。')
        return reply(res, 200, await store.readConsole(key, device, session, after))
      }
    }
    if (method === 'POST' && route === '/board/console') {
      const token = permission(req, devicePattern)
      const { session = null, message = '' } = await fields(req, 8192)
      if ((session !== null && !validUuid(session)) || (session === null && message !== '')) {
        throw new Problem('invalid_input', '无效的远程串口会话。')
      }
      return reply(res, 200, { session: await store.writeConsole(token, session, consoleMessage(message)) })
    }
    if (method === 'POST' && route === '/usb-device-match') {
      const actor = owner(req)
      const { boardId, hardwareId } = await fields(req)
      if (boardId !== 'szpi_esp32s3' || !espHardwareId(hardwareId)) {
        throw new Problem('invalid_input', '无效的 USB 设备标识。')
      }
      return reply(res, 200, { device: await store.findUsbDevice(actor, boardId, hardwareId) })
    }
    if (method === 'PUT' && route === '/usb-flash') {
      const actor = owner(req)
      const { boardId, deviceId, projectId, revision, flashId, hardwareId, otaVersion = null } = await fields(req)
      const identity = espHardwareId(hardwareId) ? hardwareId : null
      if (!knownBoard(boardId) || typeof projectId !== 'string' || !supportsUsbProject(boardId, projectId) ||
          !validUuid(deviceId) || !validUuid(revision) || !validUuid(flashId) || revision === flashId ||
          (isPan(boardId) ? hardwareId !== null : identity === null) || (otaVersion !== null && !validVersion(otaVersion))) {
        throw new Problem('invalid_input', 'USB 烧录记录的板型、项目或设备标识无效。')
      }
      if (otaVersion !== null) {
        if (!publishedImage) throw new Problem('unavailable', '内置固件服务暂不可用。')
        const image = await publishedImage(projectId, otaVersion)
        if (imageVersion(image, boardId) !== otaVersion) {
          throw new Problem('incompatible_release', 'USB 例程镜像和设备型号不匹配。')
        }
      }
      const device = await store.recordUsbFlash(actor, { boardId, deviceId, projectId, revision, flashId, hardwareId: identity, otaVersion })
      return reply(res, 200, { device })
    }
    if (method === 'POST' && route === '/pairings') {
      const actor = owner(req)
      const { boardId, name } = await fields(req)
      if (!knownBoard(boardId) || typeof name !== 'string' || !name.trim() || name.trim().length > 48 || /[\x00-\x1f\x7f]/.test(name)) {
        throw new Problem('invalid_input', '请选择板型并输入 48 字以内的设备名称。')
      }
      return reply(res, 201, await store.start(actor, boardId, name.trim()))
    }
    const pending = /^\/pairings\/([^/]+)$/.exec(route)
    if (method === 'GET' && pending) return reply(res, 200, await store.status(owner(req), id(pending[1])))
    const builtIn = /^\/devices\/([^/]+)\/releases\/published$/.exec(route)
    if (method === 'PUT' && builtIn) {
      const actor = owner(req)
      const device = id(builtIn[1])
      const { projectId, version } = await fields(req)
      if (typeof projectId !== 'string' || !projectPattern.test(projectId) || !validVersion(version)) {
        throw new Problem('invalid_input', '请选择有效的内置例程版本。')
      }
      if (!publishedImage) throw new Problem('unavailable', '内置固件服务暂不可用。')
      const image = await publishedImage(projectId, version)
      return reply(res, 201, await store.publish(actor, device, image, projectId, version, true))
    }
    const publish = /^\/devices\/([^/]+)\/releases(?:\/([^/]+))?$/.exec(route)
    if (method === 'PUT' && publish) {
      const actor = owner(req)
      const device = id(publish[1])
      const version = publish[2]
      if (version !== undefined && !validVersion(version)) throw new Problem('invalid_input', '请填写 1.0.1 格式的版本。')
      const project = req.headers['x-vibeboard-project']
      if ((project !== undefined || version === undefined) &&
          (typeof project !== 'string' || !projectPattern.test(project))) {
        throw new Problem('invalid_input', '请从应用商店的项目详情发布更新。')
      }
      const image = await read(req, 0x400000, 'application/octet-stream')
      return reply(res, 201, await store.publish(actor, device, image, typeof project === 'string' ? project : null, version))
    }
    if (method === 'POST' && route === '/board/check') {
      const token = permission(req, devicePattern)
      const { boardId, hardwareId, version, attempt = '', console: useConsole = false } = await fields(req)
      if (!knownBoard(boardId) || !validVersion(version) || typeof hardwareId !== 'string' ||
          !(isPan(boardId) ? uuidPattern.test(hardwareId) : espHardwareId(hardwareId)) ||
          typeof useConsole !== 'boolean' || typeof attempt !== 'string' || (attempt !== '' && !uuidPattern.test(attempt))) {
        throw new Problem('invalid_input', '设备身份或版本无效。')
      }
      const { release, console } = await store.check(token, { boardId, hardwareId, version, attempt, console: useConsole })
      if (isPan(boardId)) return reply(res, 200, { pan: release?.id ?? null, ...(useConsole && { console }) })
      return reply(res, 200, { job: release ? {
        installId: release.id, boardId, kind: 'native', version: release.version, sha256: release.sha256,
        artifactUrl: origin + prefix + '/artifacts/' + release.id + '.bin',
      } : null, ...(useConsole && { console }) })
    }
    const update = /^\/board\/update\/([^/]+)$/.exec(route)
    if (method === 'POST' && update) {
      const token = permission(req, devicePattern)
      const { status, version, sha256, error, consoleSession, consoleText } = await fields(req, 8192)
      if (typeof status !== 'string' || !['downloading', 'starting', 'succeeded', 'rolled_back', 'failed'].includes(status) ||
          (version !== undefined && !validVersion(version)) ||
          (sha256 !== undefined && (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256))) ||
          (error !== undefined && (typeof error !== 'string' || error.length > 120))) {
        throw new Problem('invalid_input', '无效的更新回报。')
      }
      let console
      if (consoleSession !== undefined || consoleText !== undefined) {
        if (!validUuid(consoleSession)) throw new Problem('invalid_input', '无效的远程串口会话。')
        console = { session: consoleSession, message: consoleMessage(consoleText) }
      }
      await store.report(token, id(update[1]), status, version, sha256, error, console)
      return reply(res, 200, { received: true })
    }
    const manifest = /^\/pan\/([^/]+)\/manifest$/.exec(route)
    if (method === 'GET' && manifest) {
      const release = await store.release(id(manifest[1]))
      const board = boards[release.board_id]
      if (!('address' in board)) throw new Problem('not_found', '该固件没有 PAN 清单。')
      const artifact = origin + prefix + '/artifacts/' + release.id + '.bin'
      const marker = origin + prefix + '/pan/' + release.id + '/' + release.version + '.bin'
      return reply(res, 200, { result: 200, data: [{
        name: release.version, zippath: marker, files: [
          { file_id: 1, file_name: 'main.bin', file_size: release.size, crc32: release.crc32,
            addr: hex(board.address), region_size: hex(board.maxSize), url: artifact },
          { name: release.version + '.bin', url: marker },
        ],
      }] })
    }
    const artifact = /^\/artifacts\/([^/]+)\.bin$/.exec(route)
    if ((method === 'GET' || method === 'HEAD') && artifact) {
      const release = await store.release(id(artifact[1]), method === 'GET')
      res.writeHead(200, {
        'Content-Length': release.size, 'Content-Type': 'application/octet-stream',
        'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff',
      })
      return res.end(release.image)
    }
    const marker = /^\/pan\/([^/]+)\/([^/]+)\.bin$/.exec(route)
    if ((method === 'GET' || method === 'HEAD') && marker) {
      const release = await store.release(id(marker[1]))
      if (!isPan(release.board_id) || release.version !== marker[2]) throw new Problem('not_found', '未找到 PAN 版本标记。')
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': 0 })
      return res.end()
    }
    throw new Problem('not_found', '未找到设备接口。')
  }
}

export type FleetHandler = ReturnType<typeof createFleetHandler>
