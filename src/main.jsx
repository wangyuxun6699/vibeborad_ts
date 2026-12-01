import React, { lazy, Suspense } from 'react'
import ReactDOM from 'react-dom/client'
import StorePage from './platform/presentation/StorePage'
import { storefront } from './platform/bootstrap'
import './index.css'
import './App.css'

const Workbench = lazy(() => import('./App.jsx'))
const FleetPage = lazy(() => import('./fleet/FleetPage.jsx'))
const route = new URLSearchParams(window.location.search)
const openStore = route.get('view') === 'store'
const advanced = route.has('board') || ['tools', 'local'].includes(route.get('view'))

function rememberInstallation(id) {
  const url = new URL(window.location.href)
  if (id) url.searchParams.set('installation', id)
  else url.searchParams.delete('installation')
  window.history.replaceState(null, '', url)
}

function newRequestId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    {openStore ? <div className="app">
      <header className="app-header"><div className="header-inner">
        <div className="logo"><span aria-hidden="true" className="logo-mark">V</span>VibeBoard Micro</div>
        <nav className="workspace-switcher" aria-label="主导航">
          <a href="?view=store" aria-current="page">应用商店</a>
          <a href="?view=workbench">硬件工作台</a>
          <a href="?view=tools">高级工具</a>
        </nav>
      </div></header>
      <StorePage store={storefront} newRequestId={newRequestId} initialInstallation={route.get('installation')} rememberInstallation={rememberInstallation} />
    </div> : <Suspense fallback={<p role="status">正在加载工作台…</p>}>
      {advanced ? <Workbench /> : <FleetPage />}
    </Suspense>}
  </React.StrictMode>,
)
