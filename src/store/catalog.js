import { OFFICIAL_EXAMPLES } from '../data/officialExamples.js'
import { NORDIC_QUICK_EXAMPLES } from '../domain/nordic/quickExamples.js'
import { listNordicBoards } from '../domain/nordic/boardProfile.js'
import { HUANGSHAN_BUNDLED_EXAMPLES, HUANGSHAN_QUICK_EXAMPLES } from '../../modules/huangshan/quickExamples.js'
import otaAssets from './otaAssets.json' with { type: 'json' }
import { packageUrl } from './projectPackages.js'

const esp = 'szpi_esp32s3'
const huangshan = 'huangshan_pi_sf32lb52'
const aura = 'rv1126b-aura'
const panBoard = 'sf32lb52-lchspi-ulp'
const nordic = listNordicBoards()

export const boardLabels = {
  [esp]: { name: '立创实战派 ESP32-S3', stack: 'ESP-IDF' },
  [huangshan]: { name: '立创黄山派 ULP', stack: 'SiFli SDK' },
  ...Object.fromEntries(nordic.map(board => [board.id, { name: board.name, stack: 'Zephyr' }])),
  [aura]: { name: 'Luckfox Aura', stack: 'Debian · RV1126B' },
}

const espIntroductions = {
  '01-boot_key': ['BOOT 按键', '按下板上的 BOOT 键，在串口观察电平变化，验证 GPIO 输入。'],
  '02-attitude': ['姿态传感器', '读取 QMI8658 的加速度和角速度，转动板卡观察数据变化。'],
  '03-micro_sd': ['MicroSD 读写', '挂载插入的 microSD 卡，创建并读回文件，检查存储接口。'],
  '04-audio_es7210': ['麦克风采集', '用 ES7210 从板载麦克风采集音频，检查输入数据。'],
  '05-audio_es8311': ['扬声器播放', '通过 ES8311 输出示例音频，检查扬声器和音量。'],
  '06-lcd': ['LCD 图片显示', '向 ST7789 屏幕绘制内置图片，验证屏幕刷新。'],
  '07-lcd_camera': ['摄像头预览', '采集摄像头画面并实时显示在板载 LCD 上。'],
  '08-lcd_lvgl': ['LVGL 界面', '在板载屏幕运行 LVGL 示例，检查图形渲染。'],
  '09-wifi_scan_connect': ['Wi-Fi 扫描与连接', '用板载屏幕操作 Wi-Fi 扫描与连接，体验配网界面。'],
  '10-ble_hid_device': ['蓝牙 HID 键盘', '让开发板作为蓝牙 HID 设备与主机配对，验证按键输入。'],
  '11-mp3_player': ['MP3 播放器', '从 SPIFFS 读取内置 MP3 并播放，验证文件系统和音频输出。'],
  '12-speech_recognition': ['语音识别', '使用板载麦克风和识别模型运行语音交互示例。'],
}
const bundledEspExamples = new Set(['04-audio_es7210', '05-audio_es8311', '11-mp3_player', '12-speech_recognition'])

function otaTest(id, boardId, fleetBoard, title, summary, platformId) {
  return { id, boardId, fleetBoard, title, summary, platformId, usb: 'pair' }
}

const catalog = [
  { id: 'esp-serial', boardId: esp, title: '串口心跳', summary: '开机后每两秒输出 Board running，用于检查串口和启动状态。', usb: 'esp-bundle', example: 'szpi-serial-demo' },
  otaTest('esp-ota-test', esp, esp, 'ESP32-S3 OTA 连通性测试', '验证 OTA 下载、Flash 校验和重启后重新联网回报版本。',
    'vb-ota-check'),
  { id: 'esp-ble-receiver', boardId: esp, title: '蓝牙 OTA 接收器', summary: '通过 USB 安装接收器，之后可在高级工具里用附近蓝牙推送应用。', usb: 'esp-bundle', example: 'szpi-ble-receiver' },
  { id: '13-human_face_detection', boardId: esp, title: '摄像头人脸检测',
    summary: '使用板载摄像头采集画面，在实战派上运行 ESP-DL 人脸检测并显示结果。' },
  ...OFFICIAL_EXAMPLES.map(({ id, name, description }) => {
    const [title, summary] = espIntroductions[id] || [name, description]
    return { id, boardId: esp, usb: bundledEspExamples.has(id) ? 'esp-bundle' : 'esp-compile', example: id,
      title, summary, keywords: name,
      ...(id === '12-speech_recognition' && { otaNote: '语音识别使用独立的模型分区，请通过 USB 写入配套固件和模型。' }),
    }
  }),
  ...HUANGSHAN_BUNDLED_EXAMPLES.map(({ id, title, description, source }) => ({ id: `sifli-${id}`, boardId: huangshan,
    title, summary: description, source, usb: 'pan-bundle', example: id,
    ...(id === 'xiaozhi' && { otaNote: '小智使用原厂固件和厂商 OTA。首次安装请通过 USB 写入配套固件。' }),
  })),
  { id: 'sifli-ws2812', boardId: huangshan, title: HUANGSHAN_QUICK_EXAMPLES[1].title,
    summary: HUANGSHAN_QUICK_EXAMPLES[1].description, source: HUANGSHAN_QUICK_EXAMPLES[1].source, usb: 'pan-compile', example: 'rgb' },
  otaTest('sifli-ota-test', huangshan, panBoard, '黄山派 PAN OTA 连通性测试', '通过手机的蓝牙网络共享更新固件，查看重启后的版本回报。'),
  ...nordic.filter(board => board.boardTarget.startsWith('xiao_ble')).flatMap(board => NORDIC_QUICK_EXAMPLES.map(example => ({
    id: `${board.id}-${example.id}`, boardId: board.id, title: example.title, summary: example.description,
    source: example.source, usb: 'xiao', example: example.id, board,
  }))),
  { id: 'dk-circuitpython', boardId: 'nrf52840dk_nrf52840', title: 'CircuitPython',
    summary: '写入 PCA10056 的 CircuitPython 应用，重启后通过 CIRCUITPY 盘运行 Python 脚本。', usb: 'dk' },
  { id: 'aura-pocket-arcade', boardId: aura, title: 'Pocket Arcade', summary: '在口袋街机里切换像素赛车、太空闪避和钓鱼。',
    usb: 'aura', platformId: 'vb-pocket-arcade' },
]

export function groupProjects(online, packages = []) {
  const imported = packages.map(pkg => ({ id: pkg.id, boardId: pkg.boardId || 'esp-idf-source',
    title: pkg.title, summary: pkg.summary, packageUrl: packageUrl(pkg.id), sourceFiles: pkg.sourceFiles,
    platformApp: online.find(app => app.id === pkg.id && app.boards.includes(pkg.boardId)),
    update: pkg.version ? { version: pkg.version, sha256: pkg.firmwareSha256 } : undefined,
    otaNote: '此版本提供源码和工程资源，等待适配 OTA。' }))
  const projects = [...imported, ...catalog.map(project => ({ ...project,
    update: Object.hasOwn(otaAssets, project.id) ? otaAssets[project.id] : undefined,
    platformApp: online.find(app => app.id === project.platformId && app.boards.includes(project.boardId)),
  }))]
  for (const app of online) {
    for (const boardId of app.boards) {
      if (imported.some(project => project.id === app.id && project.boardId === boardId) ||
          catalog.some(project => project.platformId === app.id && project.boardId === boardId)) continue
      projects.push({ id: `platform-${boardId}-${app.id}`, boardId, title: app.title, summary: app.summary, platformApp: app })
    }
  }
  return [...new Set([...Object.keys(boardLabels), ...projects.map(project => project.boardId)])].map(id => ({
    id, ...(boardLabels[id] || { name: id === 'esp-idf-source' ? 'ESP-IDF 源码工程' : id }), projects: projects.filter(project => project.boardId === id),
  }))
}

export function fleetProject(boardId, projectId) {
  const model = boardId === panBoard ? huangshan : boardId
  if (/^pkg-[a-f0-9]{64}$/.test(projectId || '')) return { id: projectId, boardId: model, title: '查看导入的项目' }
  return catalog.find(project => project.boardId === model && project.id === projectId)
}

export function projectUrl(board, project) {
  const query = new URLSearchParams({ view: 'store', model: board })
  if (project) query.set('project', project)
  return `?${query}`
}
