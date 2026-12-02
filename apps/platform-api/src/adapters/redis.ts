import { createClient } from 'redis'
import type { CatalogCache, CountWrites } from '../application/ports.ts'
import type { CatalogApp } from '../domain/model.ts'

export interface PlatformRedis extends CatalogCache {
  countWrites: CountWrites
  clearCatalog(): Promise<void>
}

const prefix = 'vibeboard:platform:v1:'
const incrementMinute = `local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('EXPIRE', KEYS[1], 65) end
return n`

export async function createRedisSupport(url: string): Promise<PlatformRedis> {
  const client = createClient({ url, disableOfflineQueue: true, commandsQueueMaxLength: 1024,
    commandOptions: { timeout: 500 }, socket: { connectTimeout: 600, reconnectStrategy: false } })
  client.on('error', () => { /* The caller has a local fallback for each operation. */ })
  let retryAfter = 0
  let closed = false
  let connecting: Promise<void> | undefined
  function connect() {
    connecting = client.connect().then(() => {}).catch(() => {
      retryAfter = Date.now() + 3000
    }).finally(() => { connecting = undefined })
    return connecting
  }
  await connect()
  function ready() {
    if (client.isReady) return client
    if (!closed && !client.isOpen && !connecting && Date.now() >= retryAfter) void connect()
    throw new Error('Redis unavailable')
  }
  const key = prefix + 'public-catalog'
  return {
    async read() {
      const raw = await ready().get(key)
      return raw === null ? null : JSON.parse(raw) as CatalogApp[]
    },
    async write(apps) {
      await ready().set(key, JSON.stringify(apps), { EX: 15 })
    },
    async clearCatalog() { await ready().del(key) },
    async countWrites(identity, minute) {
      const hits = await ready().eval(incrementMinute, { keys: [prefix + 'writes:' + minute + ':' + identity] })
      if (typeof hits !== 'number' || !Number.isSafeInteger(hits) || hits < 1) throw new Error('Invalid Redis write count')
      return hits
    },
    async close() {
      closed = true
      await connecting
      if (client.isOpen) await client.close()
    },
  }
}

export async function createRedisCatalogCache(url: string): Promise<CatalogCache> {
  return createRedisSupport(url)
}
