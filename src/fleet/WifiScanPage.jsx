import { createRoot } from 'react-dom/client'
import '../index.css'
import './FleetPage.css'
import BluetoothSetup from './BluetoothSetup.jsx'

function WifiScanPage() {
  return <div className="fleet-shell">
    <main className="fleet-scan-page fleet-main">
      <a href="./?view=workbench">返回硬件工作台</a>
      <h1>实战派 ESP32-S3 蓝牙配网</h1>
      <p>先在电脑工作台通过 USB 烧录蓝牙固件，记下设备名称和六位配对码。</p>
      <a href="./?view=workbench&amp;add=szpi_esp32s3">打开工作台首刷</a>
      <p>连接首刷时显示的 Device- 设备，在系统提示时输入六位码。连好蓝牙后，在本页选择 Wi-Fi 并输入路由器密码。若开发板已等待超过 10 分钟，请按 RESET 后重试。</p>
      <BluetoothSetup />
    </main>
  </div>
}

createRoot(document.getElementById('root')).render(<WifiScanPage />)
