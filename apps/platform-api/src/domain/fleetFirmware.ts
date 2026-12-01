export const boards = {
  esp32: { chip: 0, maxSize: 0x1f0000 },
  esp32s2: { chip: 2, maxSize: 0x1f0000 },
  esp32s3: { chip: 9, maxSize: 0x1f0000 },
  esp32c2: { chip: 12, maxSize: 0x1f0000 },
  esp32c3: { chip: 5, maxSize: 0x1f0000 },
  esp32c6: { chip: 13, maxSize: 0x1f0000 },
  szpi_esp32s3: { chip: 9, maxSize: 0x200000 },
  'sf32lb52-lchspi-ulp': { address: 0x12218000, maxSize: 0x300000 },
  'sf32lb52-lcd_n16r8': { address: 0x12218000, maxSize: 0x300000 },
  'sf32lb52-nano_a128r16': { address: 0x620a0000, maxSize: 0x400000 },
} as const

export const versionPattern = /^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/
export const projectPattern = /^[a-z0-9][a-z0-9_-]{0,79}$/
export const uuidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
export type BoardId = keyof typeof boards

const usbProjects: Partial<Record<BoardId, readonly string[]>> = {
  szpi_esp32s3: ['esp-serial', 'esp-ble-receiver', '01-boot_key', '02-attitude', '03-micro_sd',
    '04-audio_es7210', '05-audio_es8311', '06-lcd', '07-lcd_camera', '08-lcd_lvgl', '09-wifi_scan_connect',
    '10-ble_hid_device', '11-mp3_player', '12-speech_recognition'],
  'sf32lb52-lchspi-ulp': ['sifli-hello', 'sifli-rgb', 'sifli-ws2812', 'sifli-xiaozhi'],
}

export function supportsUsbProject(boardId: BoardId, projectId: string) {
  return usbProjects[boardId]?.includes(projectId) ?? false
}

export function knownBoard(value: unknown): value is BoardId {
  return typeof value === 'string' && Object.hasOwn(boards, value)
}

export function isPan(boardId: BoardId) {
  return 'address' in boards[boardId]
}

export function compareVersions(a: string, b: string) {
  const left = a.split('.').map(Number)
  const right = b.split('.').map(Number)
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2]
}

export function imageVersion(image: Buffer, board: BoardId): string | null {
  const profile = boards[board]
  const marker = `VIBEBOARD-FLEET/1/${board}|`
  if (image.length < 1024 || image.length > profile.maxSize) return null
  const at = image.indexOf(marker)
  if (at < 0) return null
  if ('address' in profile) {
    const start = at + marker.length
    const match = /^([^|]+)\|/.exec(image.toString('latin1', start, start + 21))
    return match && versionPattern.test(match[1]) ? match[1] : null
  }
  // Espressif app image header, first segment and esp_app_desc_t.
  const field = (at: number) => image.toString('latin1', at, at + 32).split('\0', 1)[0]
  const version = field(48)
  return image[0] === 0xe9 && image[1] >= 1 && image[1] <= 16 && image.readUInt16LE(12) === profile.chip &&
    image.readUInt32LE(32) === 0xabcd5432 && versionPattern.test(version) && field(80) === 'vb_native_v1' ? version : null
}

export function panChecksum(image: Buffer) {
  // Matches the SiFli PAN manifest generator (zlib.crc32(image, 0xffffffff)).
  let crc = 0
  for (const byte of image) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
  }
  return '0x' + ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0')
}
