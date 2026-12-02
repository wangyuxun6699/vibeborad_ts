import { Problem } from '../domain/errors.ts'
import { applyReport, latestCompatible } from '../domain/installation.ts'
import type { DeviceReport } from '../domain/installation.ts'
import type { CatalogApp, Install, Release } from '../domain/model.ts'
import type { CatalogCache, PlatformStore } from './ports.ts'

export interface InstallationInput {
  deviceId: string
  appId?: string
  releaseId?: string
  idempotencyKey: string
}

interface Dependencies {
  store: PlatformStore
  clock: () => string
  newId: () => string
  cache?: CatalogCache
  supportsRelease: (release: Release) => boolean
  authorizeRollout?: (deviceId: string, installId: string, release: Release, operation: 'publish' | 'check') => Promise<boolean>
}

export function createPlatform({ store, clock, newId, cache, supportsRelease, authorizeRollout }: Dependencies) {
  function publishedCatalog(apps: CatalogApp[]) {
    return apps.map(app => ({ ...app, releases: app.releases.filter(supportsRelease) }))
      .filter(app => app.releases.length > 0)
  }
  return {
    async apps() {
      const cached = await cache?.read().catch(() => null)
      if (cached) return publishedCatalog(cached)
      const apps = await store.listApps()
      await cache?.write(apps).catch(() => undefined)
      return publishedCatalog(apps)
    },
    async devices(ownerId: string) {
      return store.listDevices(ownerId)
    },
    async installation(ownerId: string, id: string) {
      const job = await store.getInstall(id)
      if (!job || job.ownerId !== ownerId || (await store.getDevice(job.deviceId))?.ownerId !== ownerId) {
        throw new Problem('not_found', 'Installation not found.')
      }
      return job
    },
    async requestInstall(ownerId: string, input: InstallationInput) {
      // Resolve catalog candidates before acquiring the transaction's device lock.
      // Installed jobs pin immutable release IDs and digests. Cached listings never authorize a write.
      const pinned = input.releaseId ? await store.getRelease(input.releaseId) : null
      const app = input.releaseId ? null : (await store.listApps()).find(a => a.id === input.appId)
      return store.withDevice(input.deviceId, async locked => {
        if (!locked.device || locked.device.ownerId !== ownerId) throw new Problem('not_found', 'Device not found.')
        const previous = await locked.findByKey(input.idempotencyKey)
        if (previous) {
          if (previous.ownerId !== ownerId || (input.appId && previous.appId !== input.appId)
            || previous.requestedReleaseId !== (input.releaseId ?? null)) {
            throw new Problem('idempotency_conflict', 'This idempotency key belongs to another request.')
          }
          return { install: previous, created: false }
        }
        if ((input.releaseId && !pinned) || (!input.releaseId && !app)) throw new Problem('not_found', 'Published release not found.')
        const release = pinned ?? latestCompatible(app!.releases.filter(supportsRelease), locked.device.boardId)
        if (!release || !supportsRelease(release) || release.boardId !== locked.device.boardId || (input.appId && release.appId !== input.appId)) {
          throw new Problem('incompatible_release', 'No compatible release for this app and device.')
        }
        if (await locked.active()) throw new Problem('device_busy', 'This device already has an active installation.')
        const now = clock()
        const install: Install = {
          id: newId(), deviceId: input.deviceId, ownerId, idempotencyKey: input.idempotencyKey,
          requestedReleaseId: input.releaseId ?? null, releaseId: release.id, appId: release.appId,
          version: release.version, sha256: release.sha256, status: 'queued', createdAt: now, updatedAt: now, error: null,
        }
        if (authorizeRollout) await authorizeRollout(input.deviceId, install.id, release, 'publish')
        await locked.save(install)
        return { install, created: true }
      })
    },
    async claim(deviceId: string) {
      const pinned = await store.withDevice(deviceId, async locked => {
        if (!locked.device) throw new Problem('not_found', 'Device not found.')
        const job = await locked.active()
        if (!job || job.ownerId !== locked.device.ownerId) return null
        const release = await locked.getRelease(job.releaseId)
        if (!release || release.version !== job.version || release.sha256 !== job.sha256) {
          throw new Problem('unavailable', 'The pinned installation artifact is unavailable.')
        }
        if (authorizeRollout && !await authorizeRollout(deviceId, job.id, release, 'check')) return null
        const install = job.status === 'queued' ? { ...job, status: 'claimed' as const, updatedAt: clock() } : job
        if (install !== job) await locked.save(install)
        return { install, release }
      })
      if (!pinned) return null
      const { install, release } = pinned
      return {
        installId: install.id, releaseId: release.id, appId: release.appId, version: release.version, sha256: release.sha256,
        boardId: release.boardId, kind: release.kind, artifactUrl: release.artifactUrl, status: install.status,
      }
    },
    async report(deviceId: string, id: string, report: DeviceReport) {
      return store.withDevice(deviceId, async locked => {
        const job = await locked.get(id)
        if (!locked.device || !job || job.deviceId !== deviceId || job.ownerId !== locked.device.ownerId) {
          throw new Problem('not_found', 'Installation not found.')
        }
        const updated = applyReport(job, report, clock())
        if (job !== updated) await locked.save(updated)
        return updated
      })
    },
  }
}

export type Platform = ReturnType<typeof createPlatform>
