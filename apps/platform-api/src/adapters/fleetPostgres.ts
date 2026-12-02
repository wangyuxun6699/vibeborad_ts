import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { Problem } from '../domain/errors.ts'
import { packageIdPattern } from '../application/projectPackages.ts'
import { deviceReleaseId, type EspLinkClient } from './esplink.ts'
import { compareVersions, imageVersion, isPan, panChecksum } from '../domain/fleetFirmware.ts'
import type { BoardId } from '../domain/fleetFirmware.ts'
import type { ConsoleChunk, FleetRelease, FleetStore, FleetUpdatePhase, UsbDevice } from '../application/fleet.ts'

interface Query {
  query<Row extends Record<string, unknown> = Record<string, unknown>>(sql: string, inputs?: unknown[]):
    Promise<{ rows: Row[], rowCount: number | null }>
}
type Transaction = <T>(work: (db: Query) => Promise<T>) => Promise<T>
type Device = {
  id: string, owner_id: string, board_id: BoardId, hardware_id: string, name: string,
  running_version: string, last_seen: Date, desired_id: string | null,
  confirmed_id: string | null, failed_id: string | null, failure: string | null, update_phase: FleetUpdatePhase | null
  usb_project_id: string | null, project_revision: string
  usb_ota_version: string | null, usb_boot_confirmed: boolean
}
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const releaseFields = 'r.id, d.board_id, r.version, r.sha256, r.crc32, r.size'
const deviceMissing = () => new Problem('not_found', '未找到此设备。')
const noBoardAccess = () => new Problem('permission_denied', '配对已过期、板型不符或设备已绑定其他浏览器。')

type ConsoleSession = { id: string, expires_at: Date, connected_at: Date | null }

function consoleInfo(row: ConsoleSession) {
  return { session: row.id, expiresAt: row.expires_at.toISOString(),
    connected: row.connected_at !== null && Date.now() - row.connected_at.getTime() <= 15_000 }
}

async function appendConsole(db: Query, deviceId: string, session: string, message: string, final = false) {
  // Serialize writes against closing or replacing this session. Limit the board's write rate.
  const { rowCount } = await db.query(`UPDATE fleet_console_sessions SET connected_at = now()
    WHERE device_id = $1 AND id = $2 AND expires_at > now()
      AND ($3 OR connected_at IS NULL OR connected_at < now() - interval '1 second')`, [deviceId, session, final])
  if (!rowCount || !message) return
  await db.query('INSERT INTO fleet_console_chunks (session_id, message) VALUES ($1,$2)', [session, message])
  await db.query(`DELETE FROM fleet_console_chunks WHERE session_id = $1 AND seq <
    (SELECT seq FROM fleet_console_chunks WHERE session_id = $1 ORDER BY seq DESC OFFSET 63 LIMIT 1)`, [session])
}

function publicRelease(release: FleetRelease) {
  const { id, version, sha256, size } = release
  return { id, version, sha256, size }
}

export function createFleetStore(pool: Query, transaction: Transaction, espLink?: EspLinkClient): FleetStore {
  return {
    start(key, board, name) {
      return transaction(async db => {
        const owner = hash(key)
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 11))', [owner])
        await db.query('DELETE FROM fleet_pairings WHERE device_id IS NULL AND expires_at <= now()')
        const id = randomUUID()
        const token = 'vbd_' + randomBytes(32).toString('hex')
        const result = await db.query(`INSERT INTO fleet_pairings (id, owner_id, board_id, name, token_hash)
          SELECT $1,$2,$3,$4,$5 WHERE
          (SELECT count(*) FROM fleet_pairings WHERE owner_id = $2 AND device_id IS NULL) < 8
          AND (SELECT count(*) FROM fleet_devices WHERE owner_id = $2) < 32`,
        [id, owner, board, name, hash(token)])
        if (!result.rowCount) throw new Problem('device_busy', '添加次数达到上限，请稍后重试。')
        return { id, token }
      })
    },

    async status(key, id) {
      const { rows: [row] } = await pool.query<{ deviceId: string | null }>(
        `SELECT device_id AS "deviceId" FROM fleet_pairings WHERE id = $1 AND owner_id = $2
          AND (device_id IS NOT NULL OR expires_at > now())`, [id, hash(key)])
      if (!row) throw new Problem('not_found', '这次添加已过期，请重新添加。')
      return row
    },

    async list(key) {
      const { rows } = await pool.query<Device & {
        desired_version: string | null, desired_project_id: string | null,
        project_id: string | null, pending_project_id: string | null,
      }>(`SELECT d.*, desired.version AS desired_version, desired.project_id AS desired_project_id, active.project_id,
          CASE WHEN d.desired_id IS DISTINCT FROM d.confirmed_id AND d.desired_id IS DISTINCT FROM d.failed_id
            THEN desired.project_id END AS pending_project_id
          FROM fleet_devices d
          LEFT JOIN fleet_releases desired ON desired.id = d.desired_id
          LEFT JOIN fleet_releases active ON active.id = d.confirmed_id AND active.version = d.running_version
          WHERE d.owner_id = $1 ORDER BY d.name, d.id`, [hash(key)])
      return rows.map(row => ({
        id: row.id, boardId: row.board_id, name: row.name, version: row.running_version,
        desiredVersion: row.desired_version, lastSeen: row.last_seen.toISOString(), failure: row.failure,
        desiredReleaseId: row.desired_id, desiredProjectId: row.desired_project_id,
        updateStage: !row.desired_id ? null : row.desired_id === row.confirmed_id ? 'confirmed' : row.update_phase ?? 'queued',
        projectId: row.usb_project_id ?? row.project_id, pendingProjectId: row.pending_project_id,
        projectSource: row.usb_project_id ? 'usb' : row.project_id ? 'ota' : null,
        projectRevision: row.project_revision,
        usbOtaVersion: row.usb_ota_version, usbBootConfirmed: row.usb_boot_confirmed,
        status: row.desired_id && row.failed_id === row.desired_id ? 'failed'
          : (row.usb_project_id && !row.usb_boot_confirmed) || Date.now() - row.last_seen.getTime() > 65_000 ? 'offline'
          : row.desired_id && row.desired_id !== row.confirmed_id ? 'updating' : 'online',
      }))
    },

    openConsole(key, deviceId) {
      return transaction(async db => {
        const { rows: [device] } = await db.query<{ id: string }>(
          'SELECT id FROM fleet_devices WHERE id = $1 AND owner_id = $2 FOR UPDATE', [deviceId, hash(key)])
        if (!device) throw deviceMissing()
        // Delete this device's expired lease. Sweep old leases in small batches to bound retained output.
        await db.query('DELETE FROM fleet_console_sessions WHERE device_id = $1 AND expires_at <= now()', [deviceId])
        await db.query(`DELETE FROM fleet_console_sessions WHERE id IN
          (SELECT id FROM fleet_console_sessions WHERE expires_at <= now() ORDER BY expires_at LIMIT 16 FOR UPDATE SKIP LOCKED)`)
        const { rows: [row] } = await db.query<ConsoleSession>(`INSERT INTO fleet_console_sessions (device_id, id, expires_at)
          VALUES ($1,$2,now() + interval '10 minutes') ON CONFLICT (device_id) DO UPDATE
          SET expires_at = now() + interval '10 minutes' RETURNING id, expires_at, connected_at`, [deviceId, randomUUID()])
        return consoleInfo(row)
      })
    },

    async closeConsole(key, deviceId, session) {
      const { rows: [device] } = await pool.query<{ id: string }>(
        'SELECT id FROM fleet_devices WHERE id = $1 AND owner_id = $2', [deviceId, hash(key)])
      if (!device) throw deviceMissing()
      await pool.query('DELETE FROM fleet_console_sessions WHERE device_id = $1 AND id = $2', [deviceId, session])
    },

    async readConsole(key, deviceId, session, after) {
      const { rows: [device] } = await pool.query<{ id: string }>(
        'SELECT id FROM fleet_devices WHERE id = $1 AND owner_id = $2', [deviceId, hash(key)])
      if (!device) throw deviceMissing()
      const { rows: [row] } = await pool.query<ConsoleSession>(`SELECT id,expires_at,connected_at FROM fleet_console_sessions
        WHERE device_id = $1 AND id = $2 AND expires_at > now()`, [deviceId, session])
      if (!row) return { console: null, chunks: [] }
      const { rows: chunks } = await pool.query<ConsoleChunk>(`SELECT chunk.seq::text, chunk.message FROM fleet_console_chunks chunk
        JOIN fleet_console_sessions live ON live.id = chunk.session_id AND live.expires_at > now()
        WHERE live.id = $1 AND chunk.seq > $2 ORDER BY chunk.seq LIMIT 64`, [session, after])
      return { console: consoleInfo(row), chunks }
    },

    writeConsole(token, session, message) {
      return transaction(async db => {
        const { rows: [pair] } = await db.query<{ device_id: string }>(
          'SELECT device_id FROM fleet_pairings WHERE token_hash = $1 AND device_id IS NOT NULL FOR UPDATE', [hash(token)])
        if (!pair) throw noBoardAccess()
        if (session) await appendConsole(db, pair.device_id, session, message)
        const { rows: [row] } = await db.query<{ id: string }>(`SELECT id FROM fleet_console_sessions
          WHERE device_id = $1 AND expires_at > now()`, [pair.device_id])
        if (!row && session) await db.query('DELETE FROM fleet_console_sessions WHERE device_id = $1 AND id = $2 AND expires_at <= now()',
          [pair.device_id, session])
        return row?.id ?? null
      })
    },

    async findUsbDevice(key, boardId, hardwareId) {
      const { rows: [device] } = await pool.query<UsbDevice>(`
        SELECT id, name, project_revision AS "projectRevision" FROM fleet_devices
        WHERE owner_id = $1 AND board_id = $2 AND hardware_id = $3`, [hash(key), boardId, hardwareId])
      return device ?? null
    },

    recordUsbFlash(key, flash) {
      return transaction(async db => {
        const { rows: [device] } = await db.query<Device>(`SELECT * FROM fleet_devices
          WHERE id = $1 AND owner_id = $2 AND board_id = $3
            AND ($4::text IS NULL OR hardware_id = $4) FOR UPDATE`,
        [flash.deviceId, hash(key), flash.boardId, flash.hardwareId])
        if (!device) throw deviceMissing()
        if (device.project_revision === flash.flashId && device.usb_project_id === flash.projectId && device.usb_ota_version === flash.otaVersion) {
          return { id: device.id, name: device.name, projectRevision: device.project_revision }
        }
        if (device.project_revision !== flash.revision) {
          throw new Problem('idempotency_conflict', '这台设备已有更新的项目记录，请到工作台查看。')
        }
        await db.query(`UPDATE fleet_devices SET usb_project_id = $2, project_revision = $3, usb_ota_version = $4, usb_boot_confirmed = false,
          desired_id = NULL, confirmed_id = NULL, failed_id = NULL, failure = NULL, update_phase = NULL WHERE id = $1`,
        [device.id, flash.projectId, flash.flashId, flash.otaVersion])
        return { id: device.id, name: device.name, projectRevision: flash.flashId }
      })
    },

    check(token, input) {
      return transaction(async db => {
        // Serialize two USB re-enrollments for the same physical board.
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 12))', [input.boardId + ':' + input.hardwareId])
        const credential = hash(token)
        const { rows: [pair] } = await db.query<{ id: string, owner_id: string, name: string, device_id: string | null }>(
          `SELECT id, owner_id, name, device_id FROM fleet_pairings WHERE token_hash = $1
            AND board_id = $2 AND (device_id IS NOT NULL OR expires_at > now()) FOR UPDATE`, [credential, input.boardId])
        if (!pair) throw noBoardAccess()
        const { rows: [current] } = await db.query<Device>(
          'SELECT * FROM fleet_devices WHERE board_id = $1 AND hardware_id = $2 FOR UPDATE', [input.boardId, input.hardwareId])
        if ((current && current.owner_id !== pair.owner_id) || (pair.device_id && current?.id !== pair.device_id)) {
          throw noBoardAccess()
        }
        const deviceId = current?.id ?? pair.id
        if (!pair.device_id) {
          if (input.version !== '1.0.0') throw noBoardAccess()
          if (current) {
            await db.query('DELETE FROM fleet_pairings WHERE device_id = $1', [deviceId])
            await db.query('DELETE FROM fleet_console_sessions WHERE device_id = $1', [deviceId])
            await db.query(`UPDATE fleet_devices SET name = $2, running_version = $3, last_seen = now(),
              confirmed_id = NULL, failed_id = NULL, failure = NULL, update_phase = NULL,
              usb_project_id = NULL, usb_ota_version = NULL, usb_boot_confirmed = false,
              project_revision = gen_random_uuid() WHERE id = $1`, [deviceId, pair.name, input.version])
          } else {
            await db.query(`INSERT INTO fleet_devices (id, owner_id, board_id, hardware_id, name, running_version)
              VALUES ($1,$2,$3,$4,$5,$6)`, [deviceId, pair.owner_id, input.boardId, input.hardwareId, pair.name, input.version])
          }
          await db.query('UPDATE fleet_pairings SET device_id = $2 WHERE id = $1', [pair.id, deviceId])
        }
        if (pair.device_id && current?.usb_ota_version && !current.usb_boot_confirmed) {
          if (input.version !== current.usb_ota_version) return { release: null, console: null }
          await db.query(`UPDATE fleet_devices SET usb_boot_confirmed = true, running_version = $2, last_seen = now()
            WHERE id = $1`, [deviceId, input.version])
        }
        const { rows: [desired] } = await db.query<FleetRelease>(
          `SELECT ${releaseFields} FROM fleet_devices d JOIN fleet_releases r ON r.id = d.desired_id WHERE d.id = $1`, [deviceId])
        let completed = Boolean(pair.device_id && current?.confirmed_id === desired?.id)
        let failed = Boolean(pair.device_id && current?.failed_id === desired?.id)
        if (desired && isPan(input.boardId) && input.attempt === desired.id) {
          if (input.version === desired.version && !completed) {
            await db.query(`UPDATE fleet_devices SET confirmed_id = $2, failed_id = NULL, failure = NULL,
              usb_project_id = NULL, usb_ota_version = NULL, usb_boot_confirmed = false,
              project_revision = gen_random_uuid() WHERE id = $1`, [deviceId, desired.id])
            completed = true
            failed = false
          } else if (!completed && !failed) {
            await db.query('UPDATE fleet_devices SET failed_id = $2, failure = $3 WHERE id = $1',
              [deviceId, desired.id, '开机后未运行目标版本'])
            failed = true
          }
        }
        // A USB reflash or a bootloader fallback must not inherit the old online state.
        if (desired && completed && input.version !== desired.version) {
          await db.query('UPDATE fleet_devices SET confirmed_id = NULL, failed_id = $2, failure = $3 WHERE id = $1',
            [deviceId, desired.id, '设备已离开目标版本'])
          completed = false
          failed = true
        }
        if (current?.usb_boot_confirmed && current.usb_ota_version !== input.version) {
          await db.query(`UPDATE fleet_devices SET usb_project_id = NULL, usb_ota_version = NULL,
            usb_boot_confirmed = false, project_revision = gen_random_uuid()
            WHERE id = $1 AND usb_ota_version IS NOT NULL AND usb_boot_confirmed`, [deviceId])
        }
        const eligible = desired && !failed && !completed
        const offered = eligible && (!espLink || await espLink(deviceId, desired, input.version, 'check')) ? desired : null
        await db.query(`UPDATE fleet_devices SET running_version = $2, last_seen = now(),
          update_phase = CASE WHEN $3 AND update_phase IS NULL THEN 'claimed' ELSE update_phase END
          WHERE id = $1 AND (running_version <> $2 OR last_seen < now() - interval '20 seconds'
          OR ($3 AND update_phase IS NULL))`, [deviceId, input.version, Boolean(offered)])
        const live = input.console ? await db.query<{ id: string }>(`SELECT id FROM fleet_console_sessions
          WHERE device_id = $1 AND expires_at > now()`, [deviceId]) : null
        return { release: offered, console: live?.rows[0]?.id ?? null }
      })
    },

    report(token, id, status, version, digest, error, console) {
      return transaction(async db => {
        const credential = hash(token)
        const { rows: [identity] } = await db.query<{ board_id: string, hardware_id: string }>(
          `SELECT d.board_id, d.hardware_id FROM fleet_pairings p JOIN fleet_devices d ON d.id = p.device_id
            WHERE p.token_hash = $1`, [credential])
        if (!identity) throw noBoardAccess()
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 12))', [identity.board_id + ':' + identity.hardware_id])
        const { rows: [pair] } = await db.query<{ device_id: string }>(
          'SELECT device_id FROM fleet_pairings WHERE token_hash = $1 AND device_id IS NOT NULL FOR UPDATE', [credential])
        if (!pair) throw noBoardAccess()
        const { rows: [board] } = await db.query<Device>('SELECT * FROM fleet_devices WHERE id = $1 FOR UPDATE', [pair.device_id])
        // PAN terminal state comes from the application boot check. The DFU image only reports live phases.
        if (!board || board.desired_id !== id || (isPan(board.board_id) && status !== 'downloading' && status !== 'starting'))
          throw deviceMissing()
        if (status === 'succeeded') {
          const { rows: [release] } = await db.query<{ version: string, sha256: string }>(
            'SELECT version, sha256 FROM fleet_releases WHERE id = $1', [id])
          if (version !== release.version || digest !== release.sha256) {
            throw new Problem('evidence_mismatch', '固件重启回报与发布版本或摘要不符。')
          }
          await db.query(`UPDATE fleet_devices SET confirmed_id = $2, running_version = $3, last_seen = now(),
            project_revision = CASE WHEN confirmed_id IS DISTINCT FROM $2 OR usb_project_id IS NOT NULL
              THEN gen_random_uuid() ELSE project_revision END,
            usb_project_id = NULL, usb_ota_version = NULL, usb_boot_confirmed = false,
            failed_id = NULL, failure = NULL WHERE id = $1`, [board.id, id, release.version])
        } else if ((status === 'failed' || status === 'rolled_back') && board.confirmed_id !== id) {
          await db.query('UPDATE fleet_devices SET failed_id = $2, failure = $3, last_seen = now() WHERE id = $1',
            [board.id, id, error || (status === 'rolled_back' ? '设备已回退' : '更新失败')])
        } else if ((status === 'downloading' || status === 'starting') && board.confirmed_id !== id &&
          board.failed_id !== id && board.update_phase !== 'starting') {
          await db.query('UPDATE fleet_devices SET update_phase = $2, last_seen = now() WHERE id = $1', [board.id, status])
        }
        if (console) await appendConsole(db, board.id, console.session, console.message, true)
      })
    },

    publish(key, id, image, projectId, requestedVersion, fromCatalog) {
      return transaction(async db => {
        const { rows: [device] } = await db.query<Device>(
          'SELECT * FROM fleet_devices WHERE id = $1 AND owner_id = $2 FOR UPDATE', [id, hash(key)])
        if (!device) throw deviceMissing()
        if (device.usb_project_id && !device.usb_ota_version) {
          throw new Problem('device_busy', '设备已写入独立固件，请在硬件工作台恢复 OTA 首刷固件。')
        }
        const canSwitchExample = fromCatalog && !isPan(device.board_id)
        const version = imageVersion(image, device.board_id)
        if (!version || (requestedVersion !== undefined && version !== requestedVersion)) {
          throw new Problem('incompatible_release', '固件板型、版本或分区不匹配。请选择该型号的 VibeBoard OTA 应用镜像。')
        }
        const sha = hash(image)
        const { rows: [existing] } = await db.query<FleetRelease & { project_id: string | null }>(
          `SELECT ${releaseFields}, r.project_id FROM fleet_releases r JOIN fleet_devices d ON d.id = r.device_id
            WHERE r.device_id = $1 AND r.version = $2`, [id, version])
        if (!canSwitchExample && (!existing || device.desired_id !== existing.id)) {
          const { rows: [desired] } = await db.query<{ version: string }>('SELECT version FROM fleet_releases WHERE id = $1', [device.desired_id])
          if (compareVersions(version, device.usb_ota_version ?? device.running_version) <= 0 ||
              (desired && compareVersions(version, desired.version) <= 0)) {
            throw new Problem('incompatible_release', '发布版本必须高于板上的版本和已发布版本。')
          }
        }
        if (existing) {
          if (existing.sha256 !== sha) throw new Problem('idempotency_conflict', '同一版本已发布其他镜像。')
          if (projectId && existing.project_id !== projectId) {
            // A shared ZIP can contain the exact image already installed from the bundled catalog.
            // Only catalog installs can adopt that identical image under its other project link.
            const packageAlias = fromCatalog && (packageIdPattern.test(projectId) || packageIdPattern.test(existing.project_id ?? ''))
            if (existing.project_id && !packageAlias) {
              throw new Problem('idempotency_conflict', '同一版本已关联其他项目。请使用更高的固件版本。')
            }
            await db.query('UPDATE fleet_releases SET project_id = $2 WHERE id = $1', [existing.id, projectId])
          }
          if (espLink) await espLink(id, existing, device.running_version, 'publish')
          if (device.desired_id !== existing.id) {
            await db.query(`UPDATE fleet_devices SET desired_id = $2, failed_id = NULL, failure = NULL,
              update_phase = NULL WHERE id = $1`, [id, existing.id])
          }
          return publicRelease(existing)
        }
        // Bound the shared public instance's storage before admitting new uploads.
        await db.query('SELECT pg_advisory_xact_lock(184827975, 13)')
        const { rows: [usage] } = await db.query<{ bytes: string }>('SELECT coalesce(sum(size),0)::text AS bytes FROM fleet_releases')
        if (Number(usage.bytes) + image.length > 512 * 1024 * 1024) {
          throw new Problem('unavailable', '发布存储已满，请联系平台运维。')
        }
        const releaseId = deviceReleaseId(id, version)
        const crc = isPan(device.board_id) ? panChecksum(image) : ''
        if (espLink) await espLink(id, { id: releaseId, board_id: device.board_id, version, sha256: sha,
          size: image.length, crc32: crc }, device.running_version, 'publish')
        await db.query(`INSERT INTO fleet_releases (id, device_id, version, sha256, crc32, size, image, project_id)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [releaseId, id, version, sha, crc, image.length, image, projectId])
        await db.query('UPDATE fleet_devices SET desired_id = $2, failure = NULL, update_phase = NULL WHERE id = $1', [id, releaseId])
        return { id: releaseId, version, sha256: sha, size: image.length }
      })
    },

    async release(id: string, image = false) {
      const { rows: [release] } = await pool.query<FleetRelease & { image?: Buffer }>(
        `SELECT ${releaseFields}${image ? ', r.image' : ''} FROM fleet_releases r
          JOIN fleet_devices d ON d.id = r.device_id WHERE r.id = $1`, [id])
      if (!release) throw new Problem('not_found', 'Firmware release not found.')
      return release
    },
  }
}

