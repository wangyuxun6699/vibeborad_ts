import { randomBytes } from 'node:crypto'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

const [mode, directory, runtimePath] = process.argv.slice(2)
if (!['local', 'spark'].includes(mode) || !directory || !runtimePath) {
  throw new Error('Usage: node config.mjs local|spark <private-directory> <built-runtime>')
}
const runtime = path.resolve(runtimePath).replaceAll('\\', '/')
const engines = (await readdir(runtime)).filter(name => /^libquery_engine-.*\.so\.node$/.test(name))
if (engines.length !== 1) throw new Error('Expected one Linux Prisma runtime engine.')
const secret = () => randomBytes(32).toString('hex')
const entries = {
  MANAGEMENT_RUNTIME: runtime, MANAGEMENT_ENGINE: engines[0],
  MANAGEMENT_ENV: mode === 'spark' ? 'production' : 'development',
  PLATFORM_FLEET_ORIGIN: mode === 'spark' ? 'https://ldcx.tech' : 'http://localhost:5173',
  MGMT_OTA_PASSWORD: secret(), MGMT_READER_PASSWORD: secret(), MGMT_STAFF_PASSWORD: secret(),
  MGMT_JWT_SECRET: secret(), ESPLINK_SERVICE_TOKEN: secret(),
  ...(mode === 'local' && { POSTGRES_PASSWORD: secret() }),
}
await mkdir(directory, { recursive: true, mode: 0o700 })
await writeFile(path.join(directory, 'management.env'), Object.entries(entries)
  .map(([key, value]) => key + '=' + value).join('\n') + '\n', { flag: 'wx', mode: 0o600 })
await writeFile(path.join(directory, 'first-admin.json'), JSON.stringify({
  username: 'vb-admin', display_name: 'VibeBoard 管理员', password: secret(),
}) + '\n', { flag: 'wx', mode: 0o600 })
