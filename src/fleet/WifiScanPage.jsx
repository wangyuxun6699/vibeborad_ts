import { createRoot } from 'react-dom/client'
import '../index.css'
import './FleetPage.css'

function WifiScanPage() {
  return <div className="fleet-shell">
    <main className="fleet-scan-page fleet-main">
      <a href="./?view=workbench">返回硬件工作台</a>
      <h1>用手机为实战派配网</h1>
      <p>在电脑上通过 USB 烧录一次基础固件。开发板启动后，手机就能连接它的热点，直接选择板子附近的 Wi-Fi。</p>
      <section className="fleet-form" aria-label="手机热点配网">
        <a href="./?view=workbench&amp;add=szpi_esp32s3">打开工作台，烧录配网程序</a>
        <p>已经烧录？在手机 Wi-Fi 设置中连接工作台显示的 VibeBoard 热点，输入热点密码。若配网页未自动弹出，在手机浏览器打开 http://192.168.4.1。</p>
        <p>选择 2.4 GHz 路由器并输入密码。开发板连上后会自动重启，工作台收到设备报到后就会显示在线。</p>
      </section>
    </main>
  </div>
}

createRoot(document.getElementById('root')).render(<WifiScanPage />)
