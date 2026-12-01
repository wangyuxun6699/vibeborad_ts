export async function readVerifiedAsset(asset, url, signal) {
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error('下载失败（HTTP ' + response.status + '），请重试。')
  const bytes = new Uint8Array(await response.arrayBuffer())
  await verifyBytes(bytes, asset)
  signal?.throwIfAborted()
  return bytes
}

async function verifyBytes(bytes, asset) {
  if (bytes.length !== asset.size) throw new Error('下载文件大小不符，请重试。')
  if (!globalThis.crypto?.subtle) throw new Error('请使用 HTTPS 或 localhost 打开工作台，以校验固件。')
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  const sha256 = Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('')
  if (sha256 !== asset.sha256) throw new Error('下载文件 SHA-256 校验失败，请重试。')
}

export async function writeBoardUf2(directory, board, loadApplication, signal) {
  let info
  try {
    const handle = await directory.getFileHandle('INFO_UF2.TXT')
    info = await handle.getFile()
  } catch (error) {
    if (error.name !== 'NotFoundError') throw error
    throw new Error('找不到 INFO_UF2.TXT，请双击 RESET 后选择 UF2 引导盘。')
  }
  const ids = info.size <= 16384 ? [...(await info.text()).matchAll(/^Board-ID:[ \t]*([^\r\n]+)$/gim)] : []
  if (ids.length !== 1 || ids[0][1].trim() !== board.uf2BoardId) {
    throw new Error('引导盘与所选板型不符，请选择 ' + board.uf2BoardId + '。')
  }
  signal.throwIfAborted()
  const bytes = await loadApplication()
  validateDkApplication(bytes)
  signal.throwIfAborted()
  const target = await directory.getFileHandle('app.uf2', { create: true })
  const writer = await target.createWritable()
  try {
    signal.throwIfAborted()
    await writer.write(bytes)
    signal.throwIfAborted()
    await writer.close()
  } catch (error) {
    await writer.abort().catch(() => {})
    throw error
  }
}

// PCA10056 application layout with the bundled S140 6.1.1 and Adafruit bootloader.
export function validateDkApplication(bytes) {
  const blockSize = 512
  const start = 0x26000
  const limit = 0xf4000 // Bootloader start for Adafruit nRF52840.
  const count = bytes.length / blockSize
  if (!count || !Number.isInteger(count) || count > (limit - start) / 256) throw new Error('DK 应用 UF2 文件大小无效。')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const addresses = new Set()
  const numbers = new Set()
  for (let offset = 0; offset < bytes.length; offset += blockSize) {
    const word = index => view.getUint32(offset + index, true)
    const address = word(12)
    if (word(0) !== 0x0a324655 || word(4) !== 0x9e5d5157 || word(508) !== 0x0ab16f30 ||
        word(8) !== 0x2000 || word(28) !== 0xada52840 || word(16) !== 256 ||
        word(24) !== count || word(20) >= count || numbers.has(word(20)) ||
        address < start || address + 256 > limit || address % 256 || addresses.has(address)) {
      throw new Error('UF2 与 PCA10056 的应用分区不匹配。')
    }
    addresses.add(address)
    numbers.add(word(20))
  }
  if (!addresses.has(start)) throw new Error('DK 应用起始地址应为 0x26000。')
}

export async function readDkApplicationFolder(files) {
  const manifestFile = files.find(file => /^[^/]+\/manifest\.json$/.test(file.webkitRelativePath))
  if (!manifestFile || manifestFile.size > 16384) throw new Error('请选择含 DK 应用 UF2 和 manifest.json 的文件夹。')
  const manifest = JSON.parse(await manifestFile.text())
  if (manifest.boardTarget !== 'nrf52840dk/nrf52840' || !/^[\w.-]+\.uf2$/i.test(manifest.file)) {
    throw new Error('应用清单与所选 DK 板型不符。')
  }
  const folder = manifestFile.webkitRelativePath.split('/')[0]
  const file = files.find(file => file.webkitRelativePath === folder + '/' + manifest.file)
  if (!file || file.size !== manifest.size || file.size > 2 * 1024 * 1024) throw new Error('DK 应用文件缺失或大小不符。')
  const bytes = new Uint8Array(await file.arrayBuffer())
  await verifyBytes(bytes, manifest)
  validateDkApplication(bytes)
  return { name: file.name, bytes }
}
