import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PublishedFleetImage } from '../application/fleet.ts'
import { Problem } from '../domain/errors.ts'
import { boards, imageVersion, knownBoard, projectPattern, versionPattern } from '../domain/fleetFirmware.ts'
import type { BoardId } from '../domain/fleetFirmware.ts'

type Entry = { boardId: BoardId, version: string, filename: string, size: number, sha256: string }

export async function loadPublishedFleetImages(directory: string): Promise<PublishedFleetImage> {
  const input: unknown = JSON.parse(await readFile(join(directory, 'releases.json'), 'utf8'))
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid fleet release catalog.')
  const index = new Map<string, Entry>()
  for (const [id, candidate] of Object.entries(input as Record<string, unknown>)) {
    if (!candidate || typeof candidate !== 'object') throw new Error('Invalid fleet release catalog entry: ' + id)
    const { boardId, version, filename, size, sha256 } = candidate as Record<string, unknown>
    if (!projectPattern.test(id) || !knownBoard(boardId) || typeof version !== 'string' || !versionPattern.test(version) ||
        typeof filename !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}\.bin$/.test(filename) ||
        typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1024 || size > boards[boardId].maxSize ||
        typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) {
      throw new Error('Invalid fleet release catalog entry: ' + id)
    }
    index.set(id, { boardId, version, filename, size, sha256 })
  }

  return async (projectId, version) => {
    const item = index.get(projectId)
    if (!item || item.version !== version) throw new Problem('not_found', '这个例程版本暂不可用，请刷新商店。')
    let image: Buffer
    try {
      image = await readFile(join(directory, item.boardId, item.version, item.filename))
    } catch {
      throw new Problem('unavailable', 'Spark 固件暂不可读，请稍后重试。')
    }
    if (image.length !== item.size || imageVersion(image, item.boardId) !== version ||
        createHash('sha256').update(image).digest('hex') !== item.sha256) {
      throw new Problem('unavailable', 'Spark 内置固件校验失败，请稍后重试。')
    }
    return image
  }
}
