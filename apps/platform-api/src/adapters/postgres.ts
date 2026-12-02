import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import pg from 'pg'
import type { Pool, PoolClient } from 'pg'
import type { DeviceInstalls, PlatformSeed, PlatformStore } from '../application/ports.ts'
import type { FleetRelease } from '../application/fleet.ts'
import { packageStorageBytes } from '../application/projectPackages.ts'
import type { ProjectPackage, ProjectPackageStore } from '../application/projectPackages.ts'
import { Problem } from '../domain/errors.ts'
import type { CatalogApp, Device, Install, Release } from '../domain/model.ts'
import { createFleetStore } from './fleetPostgres.ts'
import type { createEspLinkClient, EspLinkClient } from './esplink.ts'

const migrations = new URL('../../migrations/', import.meta.url)
const releaseColumns = 'id, app_id AS "appId", version, board_id AS "boardId", kind, artifact_url AS "artifactUrl", sha256'
const deviceColumns = 'id, name, board_id AS "boardId", owner_id AS "ownerId"'
const installColumns = `id, device_id AS "deviceId", owner_id AS "ownerId", idempotency_key AS "idempotencyKey",
  requested_release_id AS "requestedReleaseId", app_id AS "appId", release_id AS "releaseId", version, sha256, status,
  created_at AS "createdAt", updated_at AS "updatedAt", error`
const activeCondition = "status IN ('queued','claimed','downloading','starting')"
type InstallRow = Omit<Install, 'createdAt' | 'updatedAt'> & { createdAt: Date; updatedAt: Date }

async function inTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect()
  let broken = false
  try {
    await client.query('BEGIN')
    const result = await work(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    try { await client.query('ROLLBACK') } catch { broken = true }
    throw error
  } finally {
    client.release(broken)
  }
}

async function migrate(client: PoolClient, managementEnabled: boolean) {
  // Two service replicas may start at the same time, before the ledger exists.
  await client.query('SELECT pg_advisory_xact_lock(184827975, 1)')
  await client.query(`CREATE TABLE IF NOT EXISTS platform_migrations
    (name text PRIMARY KEY, sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`)
  const files = (await readdir(migrations)).filter(name => /^\d+_[a-z0-9_]+\.sql$/.test(name)).sort()
  for (const name of files) {
    // The optional staff and OTA schemas are shared only by deployments which run the two services.
    if (name === '008_esplink_management.sql' && !managementEnabled) continue
    const sql = await readFile(new URL(name, migrations), 'utf8')
    const digest = createHash('sha256').update(sql).digest('hex')
    const { rows } = await client.query<{ sha256: string }>('SELECT sha256 FROM platform_migrations WHERE name = $1', [name])
    if (rows.length) {
      if (rows[0].sha256 !== digest) throw new Error('Applied platform migration has changed: ' + name)
      continue
    }
    await client.query(sql)
    await client.query('INSERT INTO platform_migrations (name, sha256) VALUES ($1, $2)', [name, digest])
  }
}

async function bootstrap(client: PoolClient, seed: PlatformSeed) {
  for (const app of seed.apps) {
    await client.query('INSERT INTO platform_apps (id, title, summary) VALUES ($1,$2,$3) ON CONFLICT (id) DO NOTHING',
      [app.id, app.title, app.summary])
    for (const release of app.releases) {
      if (release.appId !== app.id) throw new Error('Release belongs to another application: ' + release.id)
      const { rowCount } = await client.query(`INSERT INTO platform_releases (id, app_id, version, board_id, kind, artifact_url, sha256)
        VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (id) DO NOTHING`,
      [release.id, app.id, release.version, release.boardId, release.kind, release.artifactUrl, release.sha256])
      if (!rowCount) {
        const { rows: [saved] } = await client.query<Release>(`SELECT ${releaseColumns} FROM platform_releases WHERE id = $1`, [release.id])
        if (saved.appId !== app.id || saved.version !== release.version || saved.boardId !== release.boardId ||
          saved.kind !== release.kind || saved.artifactUrl !== release.artifactUrl || saved.sha256 !== release.sha256) {
          throw new Error('Release ID already identifies a different artifact: ' + release.id)
        }
      }
    }
  }
  for (const device of seed.devices) {
    // Bootstrapping must never transfer ownership or change an existing board's identity.
    const { rowCount } = await client.query(`INSERT INTO platform_devices AS saved (id, name, owner_id, board_id)
      VALUES ($1,$2,$3,$4) ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name
      WHERE (saved.owner_id, saved.board_id) = (EXCLUDED.owner_id, EXCLUDED.board_id)`,
      [device.id, device.name, device.ownerId, device.boardId])
    if (!rowCount) throw new Error('Device ID already belongs to a different owner or board: ' + device.id)
  }
}

async function readInstall(db: Pool | PoolClient, where: string, values: string[]): Promise<Install | null> {
  const { rows: [row] } = await db.query<InstallRow>(`SELECT ${installColumns} FROM platform_installations WHERE ${where}`, values)
  return row ? { ...row, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() } : null
}

function deviceInstalls(client: PoolClient, deviceId: string, device: Device | null): DeviceInstalls {
  return {
    device,
    getRelease: id => readRelease(client, id),
    findByKey: key => readInstall(client, 'device_id = $1 AND idempotency_key = $2', [deviceId, key]),
    active: () => readInstall(client, `device_id = $1 AND ${activeCondition}`, [deviceId]),
    get: id => readInstall(client, 'device_id = $1 AND id = $2', [deviceId, id]),
    async save(install) {
      if (!device || install.deviceId !== deviceId || install.ownerId !== device.ownerId) {
        throw new Error('Installation does not belong to locked device')
      }
      const { rowCount } = await client.query(`INSERT INTO platform_installations AS saved
        (id, device_id, owner_id, board_id, idempotency_key, requested_release_id, app_id, release_id, version, sha256,
         status, created_at, updated_at, error) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
        ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, updated_at = EXCLUDED.updated_at, error = EXCLUDED.error
        WHERE (saved.device_id,saved.owner_id,saved.idempotency_key,saved.requested_release_id,saved.app_id,saved.release_id,
               saved.version,saved.sha256,saved.created_at) IS NOT DISTINCT FROM
              (EXCLUDED.device_id,EXCLUDED.owner_id,EXCLUDED.idempotency_key,EXCLUDED.requested_release_id,EXCLUDED.app_id,
               EXCLUDED.release_id,EXCLUDED.version,EXCLUDED.sha256,EXCLUDED.created_at)`,
      [install.id, deviceId, install.ownerId, device.boardId, install.idempotencyKey, install.requestedReleaseId,
        install.appId, install.releaseId, install.version, install.sha256, install.status, install.createdAt, install.updatedAt, install.error])
      if (!rowCount) throw new Error('Installation identity cannot change')
    },
  }
}

async function readRelease(db: Pool | PoolClient, id: string) {
  return (await db.query<Release>(`SELECT ${releaseColumns} FROM platform_releases WHERE id = $1`, [id])).rows[0] ?? null
}

export async function createPostgresStore(databaseUrl: string, seed: PlatformSeed, espLink?: EspLinkClient): Promise<PlatformStore & { fleet: ReturnType<typeof createFleetStore>, packages: ProjectPackageStore }> {
  const pool = new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 5000 })
  pool.on('error', () => console.error('An idle platform database connection was lost.'))
  try {
    await inTransaction(pool, async client => {
      await migrate(client, Boolean(espLink))
      await bootstrap(client, seed)
    })
  } catch (error) {
    await pool.end()
    throw error
  }
  return {
    fleet: createFleetStore(pool, work => inTransaction(pool, work), espLink),
    packages: {
      list: async () => (await pool.query<{ metadata: ProjectPackage }>(
        'SELECT metadata FROM platform_project_packages ORDER BY created_at DESC, id')).rows.map(row => row.metadata),
      archive: async id => (await pool.query('SELECT archive FROM platform_project_packages WHERE id=$1', [id])).rows[0]?.archive ?? null,
      image: async (id, version) => (await pool.query(
        "SELECT image FROM platform_project_packages WHERE id=$1 AND metadata->>'version'=$2", [id, version])).rows[0]?.image ?? null,
      save: (project, archive, image, app) => inTransaction(pool, async client => {
        await client.query('SELECT pg_advisory_xact_lock(184827975, 19)')
        if (app) await bootstrap(client, { apps: [app], devices: [] })
        if ((await client.query('SELECT 1 FROM platform_project_packages WHERE id=$1', [project.id])).rowCount) return false
        const { rows: [usage] } = await client.query(
          'SELECT coalesce(sum(octet_length(archive) + coalesce(octet_length(image), 0)), 0) AS bytes FROM platform_project_packages')
        if (Number(usage.bytes) + archive.length + (image?.length ?? 0) > packageStorageBytes) {
          throw new Problem('unavailable', '项目存储空间已满。')
        }
        await client.query('INSERT INTO platform_project_packages (id,metadata,archive,image) VALUES ($1,$2,$3,$4)',
          [project.id, project, archive, image])
        return true
      }),
    },
    async listApps() {
      const { rows } = await pool.query<CatalogApp>(`SELECT app.id, app.title, app.summary,
        COALESCE((SELECT jsonb_agg(to_jsonb(release) ORDER BY release.id) FROM
          (SELECT ${releaseColumns} FROM platform_releases WHERE app_id = app.id) AS release), '[]'::jsonb) AS releases
        FROM platform_apps AS app ORDER BY app.id`)
      return rows
    },
    async listDevices(ownerId) {
      return (await pool.query<Device>(`SELECT ${deviceColumns} FROM platform_devices WHERE owner_id = $1 ORDER BY id`, [ownerId])).rows
    },
    async getDevice(id) {
      return (await pool.query<Device>(`SELECT ${deviceColumns} FROM platform_devices WHERE id = $1`, [id])).rows[0] ?? null
    },
    async getRelease(id) {
      return readRelease(pool, id)
    },
    getInstall: id => readInstall(pool, 'id = $1', [id]),
    withDevice: (id, work) => inTransaction(pool, async client => {
      const { rows } = await client.query<Device>(`SELECT ${deviceColumns} FROM platform_devices WHERE id = $1 FOR UPDATE`, [id])
      return work(deviceInstalls(client, id, rows[0] ?? null))
    }),
    close: () => pool.end(),
  }
}

export async function importManagementHistory(databaseUrl: string, gateway: ReturnType<typeof createEspLinkClient>) {
  const db = new pg.Client({ connectionString: databaseUrl })
  await db.connect()
  try {
    const fleet = await db.query<FleetRelease & { device_id: string }>(`SELECT r.id, r.device_id, d.board_id,
      r.version, r.sha256, r.crc32, r.size FROM fleet_releases r JOIN fleet_devices d ON d.id=r.device_id`)
    for (const row of fleet.rows) await gateway.fleet(row.device_id, row, row.version, 'check')
    const catalog = await db.query<Release & { device: string, job: string }>(`SELECT i.device_id AS device, i.id AS job,
      r.id, r.app_id AS "appId", r.board_id AS "boardId", r.kind, r.version, r.sha256, r.artifact_url AS "artifactUrl"
      FROM platform_installations i JOIN platform_releases r ON r.id=i.release_id`)
    for (const row of catalog.rows) await gateway.catalog(row.device, row.job, row, 'check')
    console.log('EspLink metadata reconciled:', fleet.rowCount, 'fleet releases,', catalog.rowCount, 'catalog installations.')
  } finally {
    await db.end()
  }
}
