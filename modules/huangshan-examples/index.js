const HELLO = {
  id: 'hello',
  title: 'Hello 黄山派',
  description: '启动时从板载串口输出 Hello World',
  source: 'https://wiki.lckfb.com/zh-hans/hspi-sf32lb52/lckfb-hspi-sf32lb52/hello-world.html',
  sdkProject: 'example/get-started/hello_world/rtt/project',
}

export const HUANGSHAN_QUICK_EXAMPLES = [
  HELLO,
  {
    id: 'rgb',
    title: 'WS2812 彩灯',
    description: '点亮板载 RGB 灯，观察例程切换颜色',
    source: 'https://github.com/OpenSiFli/lckfb-hspi-ulp_example/tree/main/ws2812',
    vendorProject: 'ws2812/project',
  },
]

export const HUANGSHAN_BUNDLED_EXAMPLES = [
  { ...HELLO, firmwareDirectory: 'huangshan-hello-sdk-v2.5.2' },
  {
    id: 'rgb',
    title: '板载 RGB 彩灯',
    description: '板上的彩灯每秒切换一种颜色',
    source: 'https://github.com/OpenSiFli/SiFli-SDK/tree/v2.5.2/example/rt_device/rgb_led',
    firmwareDirectory: 'huangshan-rgb-sdk-v2.5.2',
  },
  {
    id: 'xiaozhi',
    title: '小智语音演示',
    description: '启动后进入小智语音界面',
    source: 'https://github.com/78/xiaozhi-sf32/releases/tag/v1.4.0',
    firmwareDirectory: 'huangshan-xiaozhi-v1.4.0',
  },
]
