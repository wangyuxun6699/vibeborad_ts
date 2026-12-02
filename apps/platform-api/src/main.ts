import { randomUUID } from 'node:crypto'
import { readProvisioning, supportsPublishedRelease } from './bootstrap.ts'
import { createAuthenticator } from './adapters/credentials.ts'
import { createWriteLimiter, parseWriteLimit } from './adapters/write-limit.ts'
import { createPlatform } from './application/platform.ts'
import type { PlatformRedis } from './adapters/redis.ts'
import { createPlatformServer } from './http/server.ts'
import { createFleetHandler } from './http/fleet.ts'
import { loadPublishedFleetImages } from './adapters/fleetPublished.ts'
import { createEspLinkClient } from './adapters/esplink.ts'

const env = process.env
const launch = await readProvisioning(env.PLATFORM_CONFIG_FILE)
const seed = { apps: launch.apps, devices: launch.devices }
const mode = env.PLATFORM_STORE ?? 'postgres'
if (mode !== 'postgres' && mode !== 'memory') throw new Error('PLATFORM_STORE must be postgres or memory.')
if (mode === 'postgres' && !env.DATABASE_URL) throw new Error('DATABASE_URL is required for PostgreSQL.')
const port = Number(env.PLATFORM_API_PORT ?? 8080)
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid PLATFORM_API_PORT.')
const writeLimit = parseWriteLimit(env.PLATFORM_WRITE_LIMIT_PER_MINUTE)
const espLink = env.ESPLINK_URL ? createEspLinkClient(env.ESPLINK_URL, env.ESPLINK_SERVICE_TOKEN ?? '',
  env.PLATFORM_FLEET_ORIGIN ?? '') : undefined
const postgres = mode === 'postgres'
  ? await (await import('./adapters/postgres.ts')).createPostgresStore(env.DATABASE_URL!, seed, espLink?.fleet)
  : undefined
const store = postgres ?? (await import('./adapters/memory.ts')).createMemoryStore(seed)
let cache: PlatformRedis | undefined
if (env.REDIS_URL) {
  try {
    cache = await (await import('./adapters/redis.ts')).createRedisSupport(env.REDIS_URL)
  } catch {
    console.warn('Redis unavailable. Using the authoritative catalog and per-process rate limits.')
  }
}
const platform = createPlatform({ store, clock: () => new Date().toISOString(), newId: randomUUID, cache,
  supportsRelease: supportsPublishedRelease, authorizeRollout: espLink?.catalog })
const fleet = postgres && env.PLATFORM_FLEET_ORIGIN ? createFleetHandler(postgres.fleet, env.PLATFORM_FLEET_ORIGIN,
  env.PLATFORM_FLEET_FIRMWARE_DIR ? await loadPublishedFleetImages(env.PLATFORM_FLEET_FIRMWARE_DIR) : undefined) : undefined
const server = createPlatformServer(platform, createAuthenticator(launch.credentials), createWriteLimiter(writeLimit, cache?.countWrites), fleet)
const host = env.PLATFORM_API_HOST ?? '127.0.0.1'
server.listen(port, host, () => {
  const address = server.address()
  console.info('VibeBoard platform API listening on %s:%s (%s)', host, typeof address === 'object' ? address?.port : port, mode)
})
let stopping = false
function stop() {
  if (stopping) return
  stopping = true
  server.close(async () => {
    const results = await Promise.allSettled([store.close(), cache?.close()])
    if (results.some(result => result.status === 'rejected')) process.exitCode = 1
  })
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
