import type { CountWrites, LimitWrite } from '../application/ports.ts'

export function parseWriteLimit(value?: string): number {
  if (value === undefined) return 120
  const limit = Number(value)
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(limit) || limit < 1 || limit > 1_000_000) {
    throw new Error('PLATFORM_WRITE_LIMIT_PER_MINUTE must be an integer between 1 and 1000000.')
  }
  return limit
}

export function createWriteLimiter(limit: number, shared?: CountWrites, now = Date.now, capacity = 10_000): LimitWrite {
  const counts = new Map<string, number>()
  let window = -1
  let overflow = 0
  return async identity => {
    const time = now()
    const minute = Math.floor(time / 60_000)
    if (minute !== window) {
      counts.clear()
      window = minute
      overflow = 0
    }
    // Mirror local attempts during healthy operation, so a brief outage does not reset this node's budget.
    let used: number
    if (counts.has(identity) || counts.size < capacity) {
      used = Math.min((counts.get(identity) ?? 0) + 1, limit + 1)
      counts.set(identity, used)
    } else {
      // Keep active identities until the window ends; excess identities share a bounded fallback bucket.
      overflow = Math.min(overflow + 1, limit + 1)
      used = overflow
    }
    if (shared) {
      try { used = await shared(identity, minute) } catch { /* Use this process's count while Redis is unavailable. */ }
    }
    return used > limit ? Math.max(1, Math.ceil(((minute + 1) * 60_000 - time) / 1000)) : 0
  }
}
