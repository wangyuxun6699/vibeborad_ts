import { decodeXiaoApplicationUf2 } from './nordicXiaoFlash.js'

export function nordicFirmwareUrl(boardId, exampleId, name) {
  return `${import.meta.env.BASE_URL}firmware/nordic/${boardId}/${exampleId}/${name}`
}

export async function loadNordicExampleUf2(board, example) {
  const fetchFile = name => fetch(nordicFirmwareUrl(board.id, example.id, name))
  const [manifestResponse, firmwareResponse] = await Promise.all([fetchFile('manifest.json'), fetchFile('app.uf2')])
  if (!manifestResponse.ok || !firmwareResponse.ok) throw new Error('无法读取内置例程固件，请刷新页面后重试。')
  const manifest = await manifestResponse.json()
  if (manifest.boardTarget !== board.boardTarget || manifest.exampleId !== example.id) throw new Error('例程固件与当前板型不符。')
  const data = new Uint8Array(await firmwareResponse.arrayBuffer())
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
  const sha256 = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
  if (data.length !== manifest.size || sha256 !== manifest.sha256) throw new Error('例程固件校验失败。')
  return data
}

export async function readNordicUf2Folder(files, boardTarget) {
  const uf2 = Array.from(files).filter(file => /\.uf2$/i.test(file.name) && !/(?:^|\/)mcuboot(?:\/|$)/i.test(file.webkitRelativePath))
  if (uf2.length !== 1) throw new Error('请选择包含一个应用 UF2 的编译输出目录，通常是 build/zephyr。')
  const manifestFile = Array.from(files).find(file => file.name === 'manifest.json' && file.webkitRelativePath.split('/').length === 2)
  let manifest
  if (manifestFile) {
    if (manifestFile.size > 16 * 1024) throw new Error('固件清单过大。')
    manifest = JSON.parse(await manifestFile.text())
    if (manifest.boardTarget && manifest.boardTarget !== boardTarget) throw new Error('所选文件夹与当前 XIAO 板型不符。')
  }
  const file = uf2[0]
  if (file.size > 2 * 1024 * 1024) throw new Error('UF2 文件超出了 XIAO 应用分区容量。')
  const data = new Uint8Array(await file.arrayBuffer())
  if (manifest?.size !== undefined && data.length !== manifest.size) throw new Error('UF2 文件大小与清单不符。')
  if (manifest?.sha256 !== undefined) {
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
    const sha256 = Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('')
    if (sha256 !== manifest.sha256) throw new Error('UF2 文件校验失败。')
  }
  decodeXiaoApplicationUf2(data)
  return { name: file.name, data }
}
