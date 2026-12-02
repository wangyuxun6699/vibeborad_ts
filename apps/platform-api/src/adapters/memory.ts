import type { PlatformSeed, PlatformStore } from '../application/ports.ts'
import type { Install } from '../domain/model.ts'
import { packageStorageBytes } from '../application/projectPackages.ts'
import type { ProjectPackage, ProjectPackageStore } from '../application/projectPackages.ts'
import { Problem } from '../domain/errors.ts'

function active(install: Install) {
  return ['queued', 'claimed', 'downloading', 'starting'].includes(install.status)
}

function sameIdentity(prior: Install, next: Install) {
  return prior.deviceId === next.deviceId && prior.ownerId === next.ownerId &&
    prior.idempotencyKey === next.idempotencyKey && prior.requestedReleaseId === next.requestedReleaseId &&
    prior.appId === next.appId && prior.releaseId === next.releaseId &&
    prior.version === next.version && prior.sha256 === next.sha256 && prior.createdAt === next.createdAt
}

export function createMemoryStore(seed: PlatformSeed): PlatformStore & { packages: ProjectPackageStore } {
  const { apps, devices } = structuredClone(seed)
  const releases = new Map(apps.flatMap(app => app.releases.map(r => [r.id, r] as const)))
  const installations = new Map<string, Install>()
  const locks = new Map<string, Promise<void>>()
  const packages = new Map<string, { project: ProjectPackage, archive: Buffer, image: Buffer | null }>()
  let packageBytes = 0
  return {
    packages: {
      list: async () => [...packages.values()].map(row => row.project).reverse(),
      archive: async id => packages.get(id)?.archive ?? null,
      image: async (id, version) => {
        const row = packages.get(id)
        return row?.project.version === version ? row.image : null
      },
      async save(project, archive, image, app) {
        const exists = packages.has(project.id)
        const bytes = archive.length + (image?.length ?? 0)
        if (!exists && packageBytes + bytes > packageStorageBytes) throw new Problem('unavailable', '项目存储空间已满。')
        if (app) {
          const [release] = app.releases
          const prior = releases.get(release.id)
          if (prior && (prior.sha256 !== release.sha256 || prior.artifactUrl !== release.artifactUrl || prior.appId !== app.id)) {
            throw new Problem('idempotency_conflict', '此发布标识已关联其他固件。')
          }
          if (!prior) { apps.push(app); releases.set(release.id, release) }
        }
        if (exists) return false
        packages.set(project.id, { project, archive, image })
        packageBytes += bytes
        return true
      },
    },
    listApps: async () => structuredClone(apps),
    listDevices: async ownerId => structuredClone(devices.filter(d => d.ownerId === ownerId)),
    getDevice: async id => structuredClone(devices.find(d => d.id === id) ?? null),
    getRelease: async id => structuredClone(releases.get(id) ?? null),
    getInstall: async id => structuredClone(installations.get(id) ?? null),
    async withDevice(id, work) {
      const previous = locks.get(id)
      let unlock!: () => void
      const current = new Promise<void>(resolve => { unlock = resolve })
      locks.set(id, current)
      if (previous) await previous
      try {
        const device = devices.find(d => d.id === id) ?? null
        const staged = new Map([...installations].filter(([, job]) => job.deviceId === id))
        function find(matches: (job: Install) => boolean) {
          for (const job of staged.values()) if (matches(job)) return structuredClone(job)
          return null
        }
        const result = await work({
          device: structuredClone(device),
          active: async () => find(active),
          getRelease: async releaseId => structuredClone(releases.get(releaseId) ?? null),
          get: async jobId => structuredClone(staged.get(jobId) ?? null),
          findByKey: async key => find(job => job.idempotencyKey === key),
          async save(job) {
            if (!device || job.deviceId !== id || job.ownerId !== device.ownerId) {
              throw new Error('Installation does not belong to locked device')
            }
            const release = releases.get(job.releaseId)
            if (!release || release.boardId !== device.boardId || release.appId !== job.appId ||
              release.version !== job.version || release.sha256 !== job.sha256 ||
              (job.requestedReleaseId !== null && job.requestedReleaseId !== release.id)) {
              throw new Error('Invalid installation release')
            }
            const prior = staged.get(job.id)
            if (prior && !sameIdentity(prior, job)) throw new Error('Installation identity cannot change')
            const conflict = find(other => other.id !== job.id &&
              (other.idempotencyKey === job.idempotencyKey || (active(other) && active(job))))
            if (!job.idempotencyKey || conflict) throw new Error('Conflicting device installation')
            staged.set(job.id, structuredClone(job))
          },
        })
        for (const key of staged.keys()) {
          const existing = installations.get(key)
          if (existing && existing.deviceId !== id) throw new Error('Installation identity cannot change')
        }
        for (const [key, job] of staged) installations.set(key, job)
        return result
      } finally {
        if (locks.get(id) === current) locks.delete(id)
        unlock()
      }
    },
    close: async () => {},
  }
}
