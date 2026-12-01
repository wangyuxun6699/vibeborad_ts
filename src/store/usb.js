import { requestHuangshanUsbPort } from '../utils/huangshanUsbFlash.js'
import { requestXiaoBootloaderPort } from '../utils/nordicXiaoFlash.js'

export function usbUnavailable(project) {
  if (project.usb === 'dk') return window.showDirectoryPicker ? '' : '请使用桌面版 Chrome 或 Edge 选择 UF2 引导盘。'
  return window.isSecureContext && navigator.serial ? '' : 'USB 烧录需要在桌面版 Chrome 或 Edge 打开。'
}

export function chooseProjectUsb(project) {
  if (project.usb === 'dk') return window.showDirectoryPicker({ mode: 'readwrite' })
  if (project.usb === 'xiao') return requestXiaoBootloaderPort(project.board.boardTarget)
  if (project.usb.startsWith('pan-')) return requestHuangshanUsbPort()
  return navigator.serial.requestPort()
}

export async function writeProjectOverUsb(project, target, { onProgress, onStatus, onHardware, onIdentity, otaBoardId, onWritten }) {
  if (otaBoardId) {
    const { loadUsbOtaImage, panUsbOtaPlan, usbRecoveryHint } = await import('../fleet/usbOta.js')
    const release = project.update
    onStatus('正在从 Spark 下载 OTA 兼容固件…')
    const data = await loadUsbOtaImage(release, otaBoardId)
    if (project.usb.startsWith('pan-')) {
      const { flashHuangshanOverUsb } = await import('../utils/huangshanUsbFlash.js')
      return flashHuangshanOverUsb({ port: target, ...panUsbOtaPlan(release.filename, data),
        layoutError: usbRecoveryHint, onLog: onStatus, onProgress, onWritten })
    }
    const { flashEsp32OverUsb } = await import('../utils/usbFlash.js')
    return flashEsp32OverUsb({ port: target, firmware: {
      expectedChip: 'ESP32-S3',
      flashSettings: { flashMode: 'keep', flashFreq: 'keep', flashSize: '16MB' },
      allowManualReset: true,
      usbOta: { data, md5: release.usbMd5 },
    }, onProgress, onLog: onStatus, onHardware, onIdentity, onWritten })
  }
  if (project.usb === 'dk') {
    const { default: catalog } = await import('virtual:board-base-packages')
    const { readVerifiedAsset, writeBoardUf2 } = await import('../utils/boardBasePackage.js')
    const board = catalog[project.boardId]
    const { signal } = new AbortController()
    onStatus('正在验证并写入 UF2…')
    return writeBoardUf2(target, board, () => readVerifiedAsset(board.application, import.meta.env.BASE_URL + board.application.path, signal), signal)
  }
  const port = target
  if (project.usb === 'xiao') {
    const [{ loadNordicExampleUf2 }, { flashXiaoApplication }] = await Promise.all([
      import('../utils/nordicFirmware.js'), import('../utils/nordicXiaoFlash.js'),
    ])
    onStatus('正在校验例程固件…')
    const uf2 = await loadNordicExampleUf2(project.board, { id: project.example })
    return flashXiaoApplication({ port, uf2, boardTarget: project.board.boardTarget, onProgress, onLog: onStatus })
  }
  if (project.usb.startsWith('pan-')) {
    const { flashHuangshanOverUsb, readHuangshanBundledFirmware } = await import('../utils/huangshanUsbFlash.js')
    onStatus('正在准备例程固件…')
    let images
    if (project.usb === 'pan-compile') {
      const { buildHuangshanWorkspace, readHuangshanBuildFirmware } = await import('../utils/huangshanCompiler.js')
      const build = await buildHuangshanWorkspace({ exampleId: project.example, onStatus })
      images = await readHuangshanBuildFirmware(build)
    } else {
      images = await readHuangshanBundledFirmware(project.example)
    }
    return flashHuangshanOverUsb({ port, images, onProgress, onLog: onStatus })
  }
  const { flashEsp32OverUsb } = await import('../utils/usbFlash.js')
  return flashEsp32OverUsb({ port, onProgress, onLog: onStatus, onHardware, onIdentity, loadFirmware: async () => {
    onStatus('正在准备例程固件…')
    if (project.usb === 'esp-bundle') {
      const { readBundledEspIdfBuild } = await import('../utils/localEspIdfBuild.js')
      return readBundledEspIdfBuild(project.example)
    }
    const { compileOfficialExample } = await import('../utils/compiler.js')
    const firmware = await compileOfficialExample(project.example, onStatus)
    if (!firmware.flashError && !firmware.flashFiles?.length) throw new Error('编译器未提供完整的 USB 烧录清单。')
    return firmware
  } })
}
