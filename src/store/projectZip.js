import { Zip, ZipDeflate, unzipSync } from 'fflate'
import { digest, firmwareVersion, MiB, sourceBytes, szpi } from './importProject.js'

const format = 'vibeboard.esp-idf-project.v1'
const maxZip = 128 * MiB
const maxExpanded = 384 * MiB
const maxEntries = 8192
const encoder = new TextEncoder()

export async function buildProjectZip(files, metadata, image, onProgress) {
  const { title, summary, target, boardId } = metadata
  if (!title.trim() || !summary.trim() || title.length > 80 || summary.length > 400) throw new Error('请填写应用名称和简介。')
  const version = image && firmwareVersion(image)
  if (image && (!version || target !== 'esp32s3' || boardId !== szpi)) throw new Error('固件未通过实战派 OTA 镜像校验。')
  const manifest = { format, title: title.trim(), summary: summary.trim(), target, boardId,
    ota: image ? { version, size: image.length, sha256: await digest(image) } : null }
  const entries = [...files].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  if (entries.length + (image ? 2 : 1) > maxEntries ||
      entries.reduce((n, [, f]) => n + f.size, image?.length || 0) + 16384 > maxExpanded ||
      entries.some(([, f]) => f.size > 64 * MiB)) throw new Error('工程超过包容量（单文件 64 MiB，展开 384 MiB，最多 8192 项）。')
  const chunks = []
  let size = 0
  const zip = new Zip((err, chunk) => {
    if (err) throw err
    size += chunk.length
    if (size > maxZip) throw new Error('压缩后的项目超过 128 MiB。')
    chunks.push(chunk)
  })
  function add(path, bytes) {
    const stream = new ZipDeflate(path, { level: 4 })
    stream.mtime = new Date(2000, 0, 1)
    zip.add(stream)
    stream.push(bytes, true)
  }
  add('manifest.json', encoder.encode(JSON.stringify(manifest, null, 2) + '\n'))
  let done = 0
  for (const [name, file] of entries) {
    add('project/' + name, await sourceBytes(name, file))
    done++
    if (done % 32 === 0 || done === entries.length) onProgress?.(done, entries.length)
  }
  if (image) add('firmware.bin', image)
  zip.end()
  return { blob: new Blob(chunks, { type: 'application/zip' }), manifest }
}

export async function previewProjectZip(blob) {
  if (!blob.size || blob.size > maxZip) throw new Error('请选择 128 MiB 以内的项目 ZIP。')
  const names = new Set()
  let expanded = 0
  const data = unzipSync(new Uint8Array(await blob.arrayBuffer()), { filter(entry) {
    const { name, originalSize } = entry
    expanded += originalSize
    if (names.has(name) || names.size >= maxEntries || expanded > maxExpanded ||
        name.split('/').some(part => !part || part === '..' || part === '.') || /[\\:\0]/.test(name)) {
      throw new Error('ZIP 中的路径、文件数量或大小无效。')
    }
    names.add(name)
    if (name === 'manifest.json' && originalSize <= 16384 || name === 'firmware.bin' && originalSize <= 2 * MiB) return true
    if (!name.startsWith('project/') || originalSize > 64 * MiB) throw new Error('ZIP 包含不支持的文件。')
    return false
  } })
  const manifest = JSON.parse(new TextDecoder().decode(data['manifest.json']))
  if (manifest?.format !== format || !names.has('project/CMakeLists.txt') || !names.has('project/main/CMakeLists.txt') ||
      typeof manifest.title !== 'string' || !manifest.title.trim() || typeof manifest.summary !== 'string') {
    throw new Error('请选择 VibeBoard 应用商店导出的项目包。')
  }
  const image = data['firmware.bin']
  const version = image && firmwareVersion(image)
  if (image ? !version || !manifest.ota || manifest.boardId !== szpi || manifest.target !== 'esp32s3' ||
      version !== manifest.ota.version || image.length !== manifest.ota.size ||
      await digest(image) !== manifest.ota.sha256 : manifest.ota !== null) throw new Error('项目包的 OTA 固件校验失败。')
  return { manifest, sourceFiles: names.size - 1 - Number(Boolean(image)) }
}
