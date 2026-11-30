const BLINK_SOURCE = `#include <zephyr/drivers/gpio.h>
#include <zephyr/kernel.h>

static const struct gpio_dt_spec led = GPIO_DT_SPEC_GET(DT_ALIAS(led0), gpios);

int main(void)
{
    if (!gpio_is_ready_dt(&led) || gpio_pin_configure_dt(&led, GPIO_OUTPUT_INACTIVE) < 0) {
        return 1;
    }

    while (true) {
        if (gpio_pin_toggle_dt(&led) < 0) {
            return 1;
        }
        k_sleep(K_MSEC(500));
    }
    return 0;
}
`

const HELLO_SOURCE = `#include <zephyr/kernel.h>
#include <zephyr/sys/printk.h>

int main(void)
{
    unsigned int count = 0;

    while (true) {
        printk("Hello from VibeBoard: %u\\n", ++count);
        k_sleep(K_SECONDS(1));
    }
    return 0;
}
`

const BEACON_SOURCE = `#include <zephyr/bluetooth/bluetooth.h>
#include <zephyr/bluetooth/hci.h>
#include <zephyr/sys/printk.h>
#include <zephyr/sys/util.h>

static const struct bt_data advertising[] = {
    BT_DATA_BYTES(BT_DATA_FLAGS, BT_LE_AD_GENERAL | BT_LE_AD_NO_BREDR),
    BT_DATA(BT_DATA_NAME_COMPLETE, CONFIG_BT_DEVICE_NAME, sizeof(CONFIG_BT_DEVICE_NAME) - 1),
};

int main(void)
{
    int error = bt_enable(NULL);

    if (error == 0) {
        error = bt_le_adv_start(BT_LE_ADV_NCONN, advertising, ARRAY_SIZE(advertising), NULL, 0);
    }
    printk("VibeBoard beacon status: %d\\n", error);
    return error;
}
`

export const NORDIC_QUICK_EXAMPLES = [
  {
    id: 'blinky', title: '板载 LED 闪烁', description: '板载 LED 每半秒切换一次，无需外接器件',
    source: 'https://docs.zephyrproject.org/latest/samples/basic/blinky/README.html',
    config: ['CONFIG_GPIO=y'], code: BLINK_SOURCE,
    circuitPython: 'import time\nimport board\nimport digitalio\n\nled = digitalio.DigitalInOut(board.LED)\nled.switch_to_output()\n\nwhile True:\n    led.value = not led.value\n    time.sleep(0.5)\n',
  },
  {
    id: 'hello', title: '串口计数', description: '在控制台每秒打印一条带序号的消息',
    source: 'https://docs.zephyrproject.org/latest/samples/hello_world/README.html',
    config: ['CONFIG_PRINTK=y'], code: HELLO_SOURCE,
    circuitPython: 'import time\n\ncount = 0\nwhile True:\n    count += 1\n    print("Hello from VibeBoard:", count)\n    time.sleep(1)\n',
  },
  {
    id: 'beacon', title: '蓝牙广播', description: '用手机 BLE 扫描器找到 VibeBoard Beacon',
    source: 'https://docs.zephyrproject.org/latest/samples/bluetooth/beacon/README.html',
    config: ['CONFIG_BT=y', 'CONFIG_BT_BROADCASTER=y', 'CONFIG_BT_DEVICE_NAME="VibeBoard Beacon"'], code: BEACON_SOURCE,
    circuitPython: `from _bleio import adapter
from time import sleep

name = b"VibeBoard Beacon"
payload = b"\\x02\\x01\\x06" + bytes((len(name) + 1, 0x09)) + name
adapter.start_advertising(payload, connectable=False)
while True:
    sleep(1)
`,
  },
]

export const XIAO_CIRCUITPYTHON_UF2 = 'https://downloads.circuitpython.org/bin/Seeed_XIAO_nRF52840_Sense/en_US/adafruit-circuitpython-Seeed_XIAO_nRF52840_Sense-en_US-10.3.2.uf2'

export function createNordicQuickExampleFiles(example, boardTarget) {
  const xiao = boardTarget.startsWith('xiao_ble')
  return {
    'CMakeLists.txt': `cmake_minimum_required(VERSION 3.20.0)\nfind_package(Zephyr REQUIRED HINTS $ENV{ZEPHYR_BASE})\nproject(vibeboard_example)\ntarget_sources(app PRIVATE src/main.c)\n`,
    'prj.conf': [...example.config, ...(xiao ? ['CONFIG_BUILD_OUTPUT_UF2=y'] : [])].join('\n') + '\n',
    'src/main.c': example.code,
  }
}
