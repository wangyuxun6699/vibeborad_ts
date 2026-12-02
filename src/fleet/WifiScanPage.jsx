import { createRoot } from 'react-dom/client'
import WifiNetworks from './WifiNetworks.jsx'
import '../index.css'
import './FleetPage.css'

function WifiScanPage() {
  return <div className="fleet-shell">
    <main className="fleet-scan-page fleet-main">
      <a href="./?view=workbench">返回硬件工作台</a>
      <h1>附近的 Wi-Fi</h1>
      <p>用 Windows 或 macOS 电脑扫描，也可以通过 USB 查看 ESP 开发板能收到的网络。</p>
      <section className="fleet-form" aria-label="扫描附近 Wi-Fi"><WifiNetworks /></section>
    </main>
  </div>
}

createRoot(document.getElementById('root')).render(<WifiScanPage />)
