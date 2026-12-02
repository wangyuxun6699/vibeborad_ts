import { createHash } from 'node:crypto'
import type { Readable } from 'node:stream'
import { crc32 } from 'node:zlib'
import yauzl from 'yauzl'
import type { Entry, ZipFile } from 'yauzl'
import type { InspectPackage } from '../application/projectPackages.ts'
import { Problem } from '../domain/errors.ts'
import { boards, imageVersion } from '../domain/fleetFirmware.ts'

const MiB = 1024 * 1024
const board = 'szpi_esp32s3'
const invalid = (message: string) => new Problem('invalid_input', message)

function entriesOf(file: ZipFile): Promise<Entry[]> {
  return new Promise((resolve, reject) => {
    const entries: Entry[] = []
    file.on('error', reject)
    file.on('end', () => resolve(entries))
    file.on('entry', entry => {
      entries.push(entry)
      file.readEntry()
    })
    file.readEntry()
  })
}

function validateEntry(entry: Entry, archive: Buffer) {
  const name = entry.fileName
  if (name.length > 500 || name.split('/').some(part => !part || part === '.' || /[. ]$/.test(part) ||
      /[<>:"|?*\\\x00-\x1f\x7f]/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)) ||
      !['manifest.json', 'firmware.bin'].includes(name) && !name.startsWith('project/')) {
    throw invalid('ZIP 包含无效的工程路径。')
  }
  const mode = (entry.externalFileAttributes >>> 16) & 0xf000
  const limit = name === 'manifest.json' ? 16 * 1024 : name === 'firmware.bin' ? boards[board].maxSize
    : name === 'project/CMakeLists.txt' ? MiB : 64 * MiB
  if (mode && mode !== 0x8000 || entry.isEncrypted() || ![0, 8].includes(entry.compressionMethod) ||
      entry.uncompressedSize > limit) throw invalid('ZIP 包含不支持的条目或超限的文件。')
  // Readers which extract sequentially use the local header name.
  const at = entry.relativeOffsetOfLocalHeader
  if (archive.readUInt32LE(at) !== 0x04034b50 ||
      !archive.subarray(at + 30, at + 30 + archive.readUInt16LE(at + 26)).equals(Buffer.from(name))) {
    throw invalid('ZIP 文件头与目录不一致。')
  }
}

async function readEntry(file: ZipFile, entry: Entry, retain: boolean) {
  const stream = await new Promise<Readable>((resolve, reject) =>
    file.openReadStream(entry, (err, stream) => err ? reject(err) : resolve(stream)))
  const chunks: Buffer[] = []
  let size = 0
  let crc = 0
  for await (const chunk of stream) {
    size += chunk.length
    if (size > entry.uncompressedSize) throw invalid('ZIP 文件长度错误。')
    crc = crc32(chunk, crc)
    if (retain) chunks.push(chunk)
  }
  if (size !== entry.uncompressedSize || crc !== entry.crc32) throw invalid('ZIP 内容损坏，请重新导出。')
  return retain ? Buffer.concat(chunks, size) : null
}

function label(value: unknown, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x1f\x7f]/.test(value)) {
    throw invalid('请检查应用名称和简介。')
  }
  return value.trim()
}

function intactEspImage(image: Buffer) {
  let end = 24
  let checksum = 0xef
  for (let segment = 0; segment < image[1]; segment++) {
    if (end + 8 > image.length) return false
    const start = end + 8
    end = start + image.readUInt32LE(end + 4)
    if (end > image.length) return false
    for (let i = start; i < end; i++) checksum ^= image[i]
  }
  const checksumAt = end | 15
  if (image[checksumAt] !== checksum) return false
  const body = image.subarray(0, checksumAt + 1)
  if (image[23] === 0) return body.length === image.length
  return image[23] === 1 && image.length === body.length + 32 &&
    createHash('sha256').update(body).digest().equals(image.subarray(body.length))
}

export const inspectProjectArchive: InspectPackage = async archive => {
  let file: ZipFile | undefined
  try {
    file = await new Promise<ZipFile>((resolve, reject) => yauzl.fromBuffer(archive, {
      lazyEntries: true, strictFileNames: true, validateEntrySizes: true,
    }, (err, file) => err ? reject(err) : resolve(file)))
    if (file.entryCount < 4 || file.entryCount > 8192) throw invalid('ZIP 文件数量不符合工程包要求。')
    const entries = await entriesOf(file)
    const names = new Set<string>()
    let total = 0
    for (const entry of entries) {
      validateEntry(entry, archive)
      const key = entry.fileName.normalize('NFC').toLowerCase()
      if (names.has(key)) throw invalid('ZIP 包含重复的文件路径。')
      names.add(key)
      total += entry.uncompressedSize
    }
    if (total > 384 * MiB) throw invalid('展开后的工程超过 384 MiB。')
    for (const name of names) {
      const parts = name.split('/')
      while (parts.pop() && parts.length) if (names.has(parts.join('/'))) throw invalid('ZIP 文件和目录路径冲突。')
    }
    if (!entries.some(e => e.fileName === 'project/main/CMakeLists.txt') ||
        !entries.some(e => /^project\/main\/.+\.(?:c|cc|cpp|cxx|S)$/i.test(e.fileName))) {
      throw invalid('工程缺少 ESP-IDF 应用源码。')
    }
    const retained = new Map<string, Buffer>()
    for (const entry of entries) {
      const data = await readEntry(file, entry, ['manifest.json', 'firmware.bin', 'project/CMakeLists.txt'].includes(entry.fileName))
      if (data) retained.set(entry.fileName, data)
    }
    if (!/tools\/cmake\/project\.cmake/i.test(retained.get('project/CMakeLists.txt')?.toString('utf8') ?? '')) {
      throw invalid('工程缺少 ESP-IDF 根 CMakeLists.txt。')
    }
    const manifest = JSON.parse(retained.get('manifest.json')?.toString('utf8') ?? '')
    if (manifest?.format !== 'vibeboard.esp-idf-project.v1' || typeof manifest.target !== 'string' ||
        !/^(?:esp32[a-z0-9]{0,8}|unknown)$/.test(manifest.target) ||
        !(manifest.boardId === null || manifest.boardId === board && manifest.target === 'esp32s3')) {
      throw invalid('项目清单格式、芯片或板型不匹配。')
    }
    const image = retained.get('firmware.bin') ?? null
    const version = image && imageVersion(image, board)
    const firmwareSha256 = image && createHash('sha256').update(image).digest('hex')
    if (image ? !version || !intactEspImage(image) || manifest.boardId !== board || manifest.ota?.version !== version ||
        manifest.ota?.sha256 !== firmwareSha256 || manifest.ota?.size !== image.length : manifest.ota !== null) {
      throw invalid('OTA 固件与清单、实战派板型、版本或 SHA-256 不匹配。')
    }
    return { project: {
      id: 'pkg-' + createHash('sha256').update(archive).digest('hex'), title: label(manifest.title, 80),
      summary: label(manifest.summary, 400), target: manifest.target, boardId: manifest.boardId, version,
      firmwareSha256, sourceFiles: entries.length - 1 - Number(Boolean(image)), size: archive.length,
    }, image }
  } catch (error) {
    if (error instanceof Problem) throw error
    throw invalid('无法读取项目 ZIP，请选择从应用商店导出的完整工程包。')
  } finally {
    file?.close()
  }
}
