import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'

const prefix = '/sifli-ota'
const solution = 'SF32LB52_ULP_NOR_TFT_CO5300'
const model = 'sf32lb52-lchspi-ulp'
const versionPattern = /^v\d{1,5}\.\d{1,5}(?:\.\d{1,5})?$/
const identityPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i
const mainAddress = '0x12218000'
const mainRegionSize = '0x00300000'

function respond(res, result, data) {
  const body = JSON.stringify({ result, data })
  res.writeHead(result, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

async function acceptRegistration(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > 4096) return 413
    chunks.push(chunk)
  }
  try {
    const input = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    return input?.model === model && input.solution === solution &&
      typeof input.chip_id === 'string' && identityPattern.test(input.chip_id) &&
      typeof input.mac === 'string' && /^[\da-f]{2}(?::[\da-f]{2}){5}$/i.test(input.mac) &&
      typeof input.version === 'string' && versionPattern.test(input.version.toLowerCase()) &&
      typeof input.ota_version === 'string' && versionPattern.test(input.ota_version.toLowerCase()) ? 200 : 400
  } catch {
    return 400
  }
}

async function readRelease(root, version) {
  if (!versionPattern.test(version)) return null
  const dir = join(root, version)
  const metadata = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'))
  const image = await stat(join(dir, 'main.bin'))
  const marker = await stat(join(dir, `${version}.bin`))
  if (metadata.version !== version || metadata.board !== model ||
      metadata.address !== mainAddress || metadata.regionSize !== mainRegionSize ||
      !image.isFile() || !marker.isFile() || marker.size !== 0 ||
      image.size !== metadata.size || image.size < 1 || image.size > Number(mainRegionSize) ||
      !/^0x[\da-f]{8}$/.test(metadata.crc32)) {
    throw new Error('Invalid SiFli PAN OTA release')
  }
  return { ...metadata, dir }
}

function formatRelease(release, origin) {
  const download = `${origin}${prefix}/firmware/${release.version}`
  return {
    name: release.version,
    zippath: `${download}/${release.version}.bin`,
    files: [
      { file_id: 1, file_name: 'main.bin', file_size: release.size, crc32: release.crc32,
        addr: release.address, region_size: release.regionSize, url: `${download}/main.bin` },
      { name: `${release.version}.bin`, url: `${download}/${release.version}.bin` },
    ],
  }
}

export function createSifliOtaHandler({ root, origin }) {
  if (!root) return () => false
  const base = new URL(origin)
  if (base.protocol !== 'https:' || base.href !== `${base.origin}/`) {
    throw new Error('SIFLI_OTA_ORIGIN must be an HTTPS origin')
  }

  async function handle(req, res) {
    const url = new URL(req.url, base)
    const versionCheck = `${prefix}/v2/example/pan_ota/${solution}/${model}`
    if (req.method === 'GET' && url.pathname === `${prefix}/health`) {
      respond(res, 200, { board: model })
      return
    }
    if (req.method === 'POST' && url.pathname === `${prefix}/register`) {
      respond(res, await acceptRegistration(req), null)
      return
    }
    if (req.method === 'GET' && url.pathname === versionCheck) {
      if (!identityPattern.test(url.searchParams.get('chip_id') || '') || url.searchParams.get('version') !== 'latest') {
        respond(res, 400, null)
        return
      }
      const version = await readFile(join(root, 'latest'), 'utf8').then(
        value => value.trim(),
        error => { if (error.code !== 'ENOENT') throw error; return '' },
      )
      const release = version ? await readRelease(root, version) : null
      respond(res, 200, release ? [formatRelease(release, base.origin)] : [])
      return
    }
    const download = /^\/sifli-ota\/firmware\/([^/]+)\/([^/]+)$/.exec(url.pathname)
    if (download && (req.method === 'GET' || req.method === 'HEAD')) {
      const [, version, name] = download
      if (versionPattern.test(version) && (name === 'main.bin' || name === `${version}.bin`)) {
        const release = await readRelease(root, version)
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': name === 'main.bin' ? release.size : 0,
          'Cache-Control': 'public, max-age=31536000, immutable',
        })
        if (req.method === 'HEAD' || name !== 'main.bin') res.end()
        else await pipeline(createReadStream(join(release.dir, name)), res)
        return
      }
    }
    respond(res, 404, null)
  }

  return (req, res) => {
    if (!req.url.startsWith(`${prefix}/`)) return false
    handle(req, res).catch(error => {
      if (res.headersSent || res.destroyed) {
        res.destroy()
        return
      }
      respond(res, error.code === 'ENOENT' ? 404 : 500, null)
    })
    return true
  }
}
