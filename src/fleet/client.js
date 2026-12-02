import { workbenchUrl } from '../utils/workbenchUrl.js'

const api = workbenchUrl('/api/v1/fleet')
const firmwarePath = workbenchUrl('/firmware/fleet')
const ownerStorage = 'vibeboard.fleet.owner.v1'
const ownerFormat = /^vbw_[a-f0-9]{64}$/
const safeId = /^[a-z0-9_-]+$/
const scannerMessages = new Map([
  ['location_required', '请在系统设置中打开定位服务，并允许扫描助手或终端访问位置，再重试。'],
  ['wifi_disabled', '电脑的 Wi-Fi 未开启。开启后可重新扫描。'],
])

export const wifiScannerDownload = workbenchUrl('/firmware/tools/wifi-scanner.mjs')

export async function listNearbyWifi(signal) {
  const response = await fetch('http://127.0.0.1:18762/wifi/scan', {
    cache: 'no-store', credentials: 'omit', redirect: 'error', targetAddressSpace: 'loopback',
    signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
  })
  const result = await response.json()
  if (response.status === 503) {
    throw new WifiScannerError(scannerMessages.get(result?.error) ?? '电脑无法读取附近的 Wi-Fi。请检查无线网卡和系统定位权限后重试。')
  }
  if (!response.ok || !Array.isArray(result?.networks)) throw new Error('Invalid Wi-Fi scan response')
  const encoder = new TextEncoder()
  return [...new Set(result.networks.slice(0, 64).filter(name => typeof name === 'string' && name.trim() &&
    !/[\x00-\x1f\x7f]/.test(name) && encoder.encode(name).length <= 32))]
}

export class WifiScannerError extends Error {}

export function getOwnerKey() {
  const key = localStorage.getItem(ownerStorage)
  return ownerFormat.test(key || '') ? key : ''
}

export function createOwnerKey() {
  const saved = getOwnerKey()
  if (saved) return saved
  const key = 'vbw_' + Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('')
  localStorage.setItem(ownerStorage, key)
  return key
}

async function jsonRequest(path, key, options = {}) {
  const response = await fetch(path, {
    ...options,
    cache: 'no-store',
    headers: { ...options.headers, ...(key && { Authorization: 'Bearer ' + key }) },
  })
  const responseData = await response.json().catch(() => null)
  if (!response.ok || !responseData) throw new Error(responseData?.error?.message || `设备服务暂不可用（${response.status}）。`)
  return responseData
}

export const listDevices = (key, signal) => jsonRequest(api + '/devices', key, { signal })
const consolePath = id => api + '/devices/' + id + '/console'
export const openDeviceConsole = (key, id, signal) => jsonRequest(consolePath(id), key, { method: 'PUT', signal })
export const closeDeviceConsole = (key, id, session, signal) => jsonRequest(consolePath(id) + '/' + session, key, { method: 'DELETE', signal })
export const readDeviceConsole = (key, id, session, after, signal) =>
  jsonRequest(consolePath(id) + '/' + session + '?after=' + after, key, { signal })
export const matchUsbDevice = (key, boardId, hardwareId, signal) => jsonRequest(api + '/usb-device-match', key, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ boardId, hardwareId }),
  signal,
})
export const recordUsbFlash = (key, flash, signal) => jsonRequest(api + '/usb-flash', key, {
  method: 'PUT',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(flash),
  signal,
})
export const startPairing = (key, boardId, name) => jsonRequest(api + '/pairings', key, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ boardId, name }),
})
export const pairingStatus = (key, id, signal) => jsonRequest(api + '/pairings/' + id, key, { signal })
export const publishProjectRelease = (key, id, projectId, version, signal) => jsonRequest(api + '/devices/' + id + '/releases/published', key, {
  method: 'PUT',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ projectId, version }),
  signal,
})

export async function loadCatalog(signal) {
  const data = await jsonRequest(firmwarePath + '/catalog.json', '', { signal })
  if (!Array.isArray(data.boards) || !data.boards.length ||
      data.boards.some(board => !safeId.test(board?.id || '') || !['wifi', 'pan'].includes(board.transport))) {
    throw new Error('Spark 尚未发布可用的首刷固件。')
  }
  return data.boards
}

export const vendorFirmware = board => `${firmwarePath}/${board.id}/vendor-first-flash.zip`

export async function loadBundle(board) {
  const base = `${firmwarePath}/${board.id}/`
  const manifest = await jsonRequest(base + 'manifest.json', '')
  if (manifest.boardId !== board.id || manifest.transport !== board.transport || manifest.version !== '1.0.0' ||
      !Array.isArray(manifest.files) || manifest.files.length < 2 || manifest.files.length > 24) {
    throw new Error('首刷包与选择的板型不符。')
  }
  if (board.transport === 'wifi' && (manifest.target !== board.target || manifest.flashSettings?.flashSize !== board.flashSize)) {
    throw new Error('ESP 首刷包的芯片或 Flash 容量不符。')
  }
  if (board.transport === 'pan' && (manifest.target !== 'SF32LB52' || manifest.memory !== 'NOR')) {
    throw new Error('该板型请使用厂商工具烧录首刷包。')
  }
  const files = await Promise.all(manifest.files.map(async file => {
    if (!/^(?:[a-z0-9_-]+\/)*[a-z0-9_.-]+\.bin$/i.test(file.name) || file.name.split('/').includes('..') ||
        !Number.isInteger(file.size) || file.size < 1 || file.size > 4 * 1024 * 1024 || !lowerDigest(file.sha256)) {
      throw new Error('首刷镜像清单含无效文件。')
    }
    const response = await fetch(base + file.name + '?sha256=' + file.sha256)
    if (!response.ok) throw new Error('无法下载首刷固件。')
    const data = new Uint8Array(await response.arrayBuffer())
    const hash = await crypto.subtle.digest('SHA-256', data)
    const digest = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
    if (data.length !== file.size || digest !== file.sha256) throw new Error('首刷固件校验失败。')
    return { ...file, data }
  }))
  return { manifest, files }
}

function lowerDigest(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
}
