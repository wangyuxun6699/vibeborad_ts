import { HUANGSHAN_BOARD_PROFILE } from '../domain/huangshan/boardProfile.js'
import { HUANGSHAN_BUNDLED_EXAMPLES } from '../../modules/huangshan-examples/index.js'

// SiFli serial loading sequence, adapted from the MIT-licensed SiFli-Wiki Web Flasher.
// The firmware loader, framing and CRC are provided by SiFli's WebAssembly module.
const PORT_FILTER = { usbVendorId: 0x1a86, usbProductId: 0x7523 }
const FLASH_BASE = 0x12000000
const FLASH_END = FLASH_BASE + 16 * 1024 * 1024
const CORE = { demcr: 0xe000edfc, aircr: 0xe000ed0c, dhcsr: 0xe000edf0, dcrdr: 0xe000edf8, dcrsr: 0xe000edf4 }
const DEBUG_KEY = 0xa05f0000
const encoder = new TextEncoder()
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
let activeFlash = false
let protocolReady

export function isHuangshanUsbPort(port) {
  const info = port?.getInfo()
  return info?.usbVendorId === PORT_FILTER.usbVendorId && info.usbProductId === PORT_FILTER.usbProductId
}

export async function requestHuangshanUsbPort() {
  const port = await navigator.serial.requestPort({ filters: [PORT_FILTER] })
  if (!isHuangshanUsbPort(port)) throw new Error('请选择黄山派的 CH340 USB 串口。')
  return port
}

export async function readHuangshanBundledFirmware(exampleId) {
  const example = HUANGSHAN_BUNDLED_EXAMPLES.find(item => item.id === exampleId)
  if (!example) throw new Error('没有找到选中例程的固件。')
  const base = `${import.meta.env.BASE_URL}firmware/${example.firmwareDirectory}/`
  const response = await fetch(`${base}manifest.json`)
  if (!response.ok) throw new Error(`无法读取例程固件清单（HTTP ${response.status}）。`)
  const manifest = await response.json()
  if (manifest.board !== HUANGSHAN_BOARD_PROFILE.targetBoard || manifest.chip !== 'SF32LB52' || manifest.memory !== 'NOR') throw new Error('例程固件与黄山派型号不符。')
  return Promise.all(manifest.write_flash.files.map(file => {
    if (!Number.isSafeInteger(file.size) || file.size <= 0 || !/^[0-9a-f]{64}$/i.test(file.sha256)) throw new Error('例程固件缺少大小或 SHA-256 校验信息。')
    if (!/^[\w.-]+\.bin$/i.test(file.path)) throw new Error('例程包含无效的固件文件名。')
    return fetchHuangshanBinary(`${base}${file.path}`, { ...file, name: file.path })
  }))
}

export async function readHuangshanFirmwareFolder(files) {
  const entries = new Map(files.map(file => [file.webkitRelativePath, file]))
  const manifests = files.filter(file => /^(?:sftool_param|manifest)\.json$/i.test(file.name))
  if (manifests.length !== 1 || manifests[0].size > 64 * 1024) throw new Error('请选择包含一个 sftool_param.json 烧录清单的黄山派编译目录。')
  const manifestFile = manifests[0]
  const folder = manifestFile.webkitRelativePath.slice(0, -(manifestFile.name.length + 1))
  const manifest = JSON.parse(await manifestFile.text())
  const target = HUANGSHAN_BOARD_PROFILE.targetBoard
  const directory = folder.split('/').at(-1)
  const boardMatches = manifest.board ? manifest.board === target : directory === target || directory === `build_${target}_hcpu`
  const images = manifest.write_flash?.files
  if (!boardMatches || String(manifest.chip).toUpperCase() !== 'SF32LB52' || String(manifest.memory).toUpperCase() !== 'NOR' ||
      !Array.isArray(images) || !images.length || images.length > 32) {
    throw new Error('烧录清单与黄山派 ULP 板型不符。请选择为 sf32lb52-lchspi-ulp 编译的目录。')
  }
  let total = 0
  const selected = images.map(image => {
    const name = String(image.path).replaceAll('\\', '/')
    const file = /^(?:[\w.-]+\/)*[\w.-]+\.bin$/i.test(name) && !name.split('/').includes('..') && entries.get(`${folder}/${name}`)
    if (!file || !file.size || (total += file.size) > FLASH_END - FLASH_BASE) throw new Error(`缺少正确的烧录文件：${name}`)
    return { name, address: Number(image.address), file, size: image.size, sha256: image.sha256 }
  })
  const result = await Promise.all(selected.map(async ({ name, address, file, size, sha256 }) => {
    const data = new Uint8Array(await file.arrayBuffer())
    if (size !== undefined || sha256 !== undefined) await checkImage(data, { name, size, sha256 })
    return { name, address, data }
  }))
  return { name: directory, images: validateHuangshanImages(result) }
}

export async function fetchHuangshanBinary(url, file) {
  const response = await fetch(url)
  if (!response.ok) {
    const error = new Error(`无法读取固件 ${file.name}（HTTP ${response.status}）。请重新编译或刷新页面。`)
    error.status = response.status
    throw error
  }
  const data = new Uint8Array(await response.arrayBuffer())
  await checkImage(data, file)
  return { name: file.name, address: Number(file.address), data }
}

async function checkImage(data, file) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
  const sha256 = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
  if ((file.size !== undefined && data.byteLength !== file.size) || (file.sha256 !== undefined && sha256 !== file.sha256)) throw new Error(`固件 ${file.name} 校验失败。`)
}

export function validateHuangshanImages(images) {
  if (!images?.length) throw new Error('当前工程没有可烧录的固件。')
  const sorted = [...images].sort((a, b) => a.address - b.address)
  for (const [index, image] of sorted.entries()) {
    const end = image.address + image.data.byteLength
    if (!Number.isInteger(image.address) || image.address < FLASH_BASE || image.address % 4096 ||
        !image.data.byteLength || end > Math.min(sorted[index + 1]?.address ?? FLASH_END, FLASH_END)) {
      throw new Error(`固件地址无效或烧录区域重叠：${image.name}`)
    }
  }
  return sorted
}

function loadProtocol() {
  protocolReady ??= import('../vendor/sifli/sftoolWeb.js').then(async engine => {
    await engine.init()
    return engine.Sf32Protocol
  }).catch(error => {
    protocolReady = undefined
    throw error
  })
  return protocolReady
}

export async function flashHuangshanOverUsb({ port, images, otaLayouts, layoutError, onLog, onProgress, onWritten }) {
  if (!isHuangshanUsbPort(port)) throw new Error('请连接黄山派的 CH340 USB 串口。')
  const files = validateHuangshanImages(images)
  if (activeFlash) throw new Error('已有黄山派 USB 烧录任务，请等待结束。')
  activeFlash = true
  let protocol
  let serial
  try {
    const Protocol = await loadProtocol()
    protocol = new Protocol()
    protocol.configure('SF32LB52', 'nor')
    if (protocol.loader_kind() !== 0) throw new Error('当前烧录引擎未配置黄山派 NOR 调试加载器。')
    serial = await openSerial(port)
    onLog?.('正在连接 SF32LB52 并上传 SiFli RAM 烧录程序…')
    await startRamLoader(serial, protocol, onProgress)
    if (otaLayouts) {
      onLog?.('正在确认 OTA 引导、PAN 和分区布局…')
      async function matchesLayout(parts) {
        for (const part of parts) {
          await serial.write(encoder.encode(protocol.verify_command(part.address, part.size, part.crc)))
          const timeout = 4000 + 500 * Math.ceil(part.size / 1048576)
          if (await waitForText(serial, ['OK', 'Fail'], timeout) !== 'OK') return false
        }
        return true
      }
      let matched = false
      for (const layout of otaLayouts) {
        matched = await matchesLayout(layout)
        if (matched) break
      }
      if (!matched) throw new Error(layoutError)
      onLog?.('只写应用分区，保留设备配对和 PAN 配置。')
    }

    const total = files.reduce((sum, file) => sum + file.data.byteLength, 0)
    let written = 0
    for (const file of files) {
      onLog?.(`烧录 ${file.name} → 0x${file.address.toString(16)}`)
      await writeImage(serial, protocol, file, bytes => {
        written += bytes
        onProgress?.(25 + Math.floor(written / total * 70))
      })
      onLog?.(`${file.name} 校验通过`)
    }

    await onWritten?.()
    try {
      await serial.write(encoder.encode(protocol.soft_reset_command()))
    } catch (error) {
      throw new Error('固件已写入并校验，发送复位指令失败。请按板上的 RESET。', { cause: error })
    }
    onProgress?.(100)
  } finally {
    try {
      if (serial) await serial.close()
    } finally {
      activeFlash = false
      protocol?.free()
    }
  }
}

async function openSerial(port) {
  try {
    await port.open({ baudRate: HUANGSHAN_BOARD_PROFILE.debug.logBaud, bufferSize: 65536 })
  } catch (error) {
    throw new Error('无法打开黄山派串口。请确认已插好 USB 数据线，并关闭占用串口的监视器。', { cause: error })
  }
  let reader
  let writer
  try {
    reader = port.readable.getReader()
    writer = port.writable.getWriter()
  } catch (error) {
    reader?.releaseLock()
    await port.close().catch(() => {})
    throw error
  }
  // Keep one pending read across timeouts so retries do not accumulate pending Web Serial reads.
  let pending
  function readWithTimeout(ms) {
    pending ??= reader.read()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('等待黄山派响应超时。')), ms)
      const read = pending
      read.then(result => {
        clearTimeout(timer)
        if (pending === read) pending = undefined
        if (result.done) reject(new Error('黄山派串口已断开。'))
        else resolve(result.value)
      }, error => { clearTimeout(timer); reject(error) })
    })
  }
  return {
    readWithTimeout,
    write: bytes => writer.write(bytes),
    setRts: requestToSend => port.setSignals({ requestToSend }),
    async close() {
      await reader.cancel().catch(() => {})
      reader.releaseLock()
      writer.releaseLock()
      await port.close().catch(() => {})
    },
  }
}

function word(value) {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setUint32(0, value, true)
  return bytes
}

async function startRamLoader(serial, protocol, onProgress) {
  async function debugCommand(frame, kind, timeout = 3000) {
    await serial.write(frame)
    const until = performance.now() + timeout
    while (performance.now() < until) {
      protocol.push_rx(await serial.readWithTimeout(Math.max(1, until - performance.now())))
      let response = protocol.next_response_kind()
      while (response !== 0) {
        const data = response === 3 ? protocol.take_memory_read_data() : undefined
        if (response === kind) return data
        response = protocol.next_response_kind()
      }
    }
    throw new Error('等待调试响应超时。')
  }
  const write = (address, value) => debugCommand(protocol.memory_write_frame(address, word(value)), 4)
  const read = async address => protocol.decode_word(await debugCommand(protocol.memory_read_frame(address, 1), 3))
  await serial.setRts(false)
  for (let attempt = 1; ; attempt += 1) {
    try {
      await serial.setRts(true)
      await delay(100)
      await serial.setRts(false)
      await delay(100)
      await debugCommand(protocol.enter_frame(), 1, 900)
      break
    } catch (error) {
      if (attempt === 5) throw new Error('连接黄山派失败。确认选的是 USB 转串口接口，可按 RESET 后重试。', { cause: error })
      protocol.reset_parser()
      await delay(500)
    }
  }

  await write(CORE.demcr, (await read(CORE.demcr)) | 1)
  await serial.write(protocol.memory_write_frame(CORE.aircr, word(0x05fa0004)))
  await delay(10)
  protocol.reset_parser()
  await debugCommand(protocol.enter_frame(), 1, 1500)
  await write(CORE.dhcsr, DEBUG_KEY | 3)
  await delay(10)
  await write(CORE.demcr, (await read(CORE.demcr)) & ~1)
  await delay(100)

  const stub = protocol.stub()
  if (stub.length < 8 || stub.length % 4) throw new Error('SiFli RAM 烧录程序无效。')
  const address = protocol.stub_load_address()
  for (let offset = 0; offset < stub.length; offset += 256) {
    const chunk = stub.subarray(offset, offset + 256)
    await debugCommand(protocol.memory_write_frame(address + offset, chunk), 4)
    onProgress?.(8 + Math.round((offset + chunk.length) / stub.length * 16))
  }
  if (protocol.needs_gpio_init()) {
    await write(0x500cb030, 0xa640)
    await write(0x500a0008, (await read(0x500a0008)) | (1 << 21))
  }
  const vectors = new DataView(stub.buffer, stub.byteOffset, stub.byteLength)
  for (const [register, value] of [[15, vectors.getUint32(4, true)], [13, vectors.getUint32(0, true)]]) {
    await write(CORE.dcrdr, value)
    await write(CORE.dcrsr, 0x10000 | register)
    await delay(10)
  }
  await write(CORE.dhcsr, DEBUG_KEY | 13)
  await delay(110)
  await write(CORE.dhcsr, DEBUG_KEY | 1)
  await delay(200)
  await serial.write(protocol.exit_frame())
  for (let attempt = 1; ; attempt += 1) {
    await serial.write(encoder.encode('\r\n'))
    try {
      await waitForText(serial, ['msh >'], 300)
      return
    } catch (error) {
      if (attempt === 5) throw new Error('SiFli RAM 烧录程序未启动。', { cause: error })
    }
  }
}

async function waitForText(serial, tokens, timeout) {
  const decoder = new TextDecoder()
  const until = performance.now() + timeout
  let text = ''
  while (performance.now() < until) {
    text += decoder.decode(await serial.readWithTimeout(Math.max(1, until - performance.now())), { stream: true })
    for (const token of tokens) if (text.includes(token)) return token
    text = text.slice(-128)
  }
  throw new Error('等待 SiFli 烧录响应超时。')
}

async function writeImage(serial, protocol, { name, address, data }, onBytes) {
  const crc = protocol.crc32(data)
  const verify = protocol.verify_command(address, data.length, crc)
  const tokens = ['OK', 'Fail', 'RX_WAIT']
  const mib = Math.ceil(data.length / 1048576)
  async function command(text, timeout) {
    await serial.write(encoder.encode(text))
    return waitForText(serial, tokens, timeout)
  }
  if (await command(verify, 4000 + 500 * mib) === 'OK') {
    onBytes(data.length)
    return
  }
  if (await command(protocol.write_erase_command(address, data.length), 4000 + 1000 * mib) !== 'RX_WAIT') {
    throw new Error(`无法擦除 ${name} 的烧录区域。`)
  }
  const blockSize = 128 * 1024
  for (let offset = 0; offset < data.length; offset += blockSize) {
    const end = Math.min(offset + blockSize, data.length)
    for (let chunk = offset; chunk < end; chunk += 4096) await serial.write(data.subarray(chunk, Math.min(chunk + 4096, end)))
    const response = await waitForText(serial, tokens, 4000)
    if (response !== (end === data.length ? 'OK' : 'RX_WAIT')) throw new Error(`烧录 ${name} 失败：${response}`)
    onBytes(end - offset)
  }
  if (await command(verify, 4000 + 500 * mib) !== 'OK') throw new Error(`烧录后校验失败：${name}`)
}
