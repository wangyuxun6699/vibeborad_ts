import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { parseArgs } from 'node:util'
import { parseProvisioning } from '../apps/platform-api/src/bootstrap.ts'

// Operator utility. Generate a new private directory; never rotate an active device implicitly.
const { values } = parseArgs({ options: {
  inventory: { type: 'string' }, out: { type: 'string' }, 'aura-site': { type: 'string' },
} })
if (!values.inventory || !values.out || !process.env.PLATFORM_PUBLIC_API_URL) {
  throw new Error('Set PLATFORM_PUBLIC_API_URL and pass --inventory FILE --out NEW_DIRECTORY [--aura-site HTTPS_SITE_ROOT].')
}
const api = new URL(process.env.PLATFORM_PUBLIC_API_URL)
if (api.protocol !== 'https:' || !/^\/api\/v1\/?$/.test(api.pathname) || api.username || api.password || api.search || api.hash) {
  throw new Error('Expected a public HTTPS URL ending in /api/v1/.')
}
const inventory = JSON.parse(await readFile(values.inventory, 'utf8'))
const { apps, devices, accounts } = inventory
if (!Array.isArray(accounts) || !accounts.length) throw new Error('Provide at least one account.')
if (new Set(accounts.map(a => a.id)).size !== accounts.length) throw new Error('Duplicate account ID.')
if (!devices.every(device => accounts.some(account => account.id === device.ownerId))) throw new Error('Unknown device owner.')
const digest = data => createHash('sha256').update(data).digest('hex')
if (values['aura-site']) {
  const site = new URL(values['aura-site'])
  if (site.protocol !== 'https:' || site.search || site.hash || site.username || site.password) throw new Error('Invalid artifact site URL.')
  if (!site.pathname.endsWith('/')) site.pathname += '/'
  const dist = new URL('../dist/', import.meta.url)
  const catalog = JSON.parse(await readFile(new URL('rv1126b/catalog.json', dist), 'utf8'))
  for (const item of catalog) {
    if (item.path !== 'rv1126b/' + item.sha256 + '.json' || digest(await readFile(new URL(item.path, dist))) !== item.sha256) {
      throw new Error('Catalog does not match the built artifact: ' + item.id)
    }
    const release = { id: item.id + '-' + item.sha256, appId: item.id, boardId: item.boardId, kind: 'runtime',
      version: item.version, artifactUrl: new URL(item.path, site).href, sha256: item.sha256 }
    const existing = apps.find(app => app.id === item.id)
    if (existing) existing.releases.push(release)
    else apps.push({ id: item.id, title: item.name, summary: item.description, releases: [release] })
  }
}
const credentials = []
const files = new Map()
for (const account of accounts) {
  const token = randomBytes(32).toString('base64url')
  credentials.push({ type: 'account', id: account.id, scopes: account.scopes, sha256: digest(token) })
  files.set('account-' + account.id + '.token', token + '\n')
}
for (const device of devices) {
  const token = randomBytes(32).toString('base64url')
  credentials.push({ type: 'device', id: device.id, sha256: digest(token) })
  const config = device.boardId === 'szpi_esp32s3' ? { origin: api.origin, bearer: token } :
    { platformUrl: api.origin + '/api/v1/', deviceToken: token }
  files.set('device-' + device.id + '.json', JSON.stringify(config, null, 2) + '\n')
}
const provisioning = parseProvisioning({ apps, devices, credentials })
const out = resolve(values.out)
await mkdir(out, { mode: 0o700 })
// The provision file has only token digests. The non-root container can read the bind-mounted file.
await writeFile(join(out, 'provisioning.json'), JSON.stringify(provisioning, null, 2) + '\n', { mode: 0o644, flag: 'wx' })
for (const [name, content] of files) await writeFile(join(out, name), content, { mode: 0o600, flag: 'wx' })
console.info('Created %s with %d apps and %d devices. Keep the token and device files private.', out, apps.length, devices.length)
