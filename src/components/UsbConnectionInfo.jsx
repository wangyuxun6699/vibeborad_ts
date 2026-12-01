import './UsbConnectionInfo.css'

function usbId(value) {
  return typeof value === 'number' ? '0x' + value.toString(16).padStart(4, '0').toUpperCase() : '未提供'
}

export default function UsbConnectionInfo({ board, port, drive, directory, hardware }) {
  const info = port?.getInfo()
  return <dl className="usb-connection-info" aria-label="USB 接口信息">
    <div><dt>目标开发板</dt><dd>{board}</dd></div>
    <div><dt>烧录接口</dt><dd>{drive ? 'USB · UF2 引导盘' : 'USB 串口 · Web Serial'}</dd></div>
    {drive ? <div><dt>引导盘</dt><dd>{directory?.name || '尚未选择'}</dd></div> : info ? <>
      <div><dt>厂商 ID (VID)</dt><dd><code>{usbId(info.usbVendorId)}</code></dd></div>
      <div><dt>产品 ID (PID)</dt><dd><code>{usbId(info.usbProductId)}</code></dd></div>
    </> : <div><dt>串口</dt><dd>尚未选择</dd></div>}
    {hardware && <div><dt>检测到的芯片与 Flash</dt>
      <dd>{hardware.chip}{hardware.flashCapacity && ` · ${hardware.flashCapacity / 1024 ** 2} MiB`}</dd>
    </div>}
  </dl>
}
