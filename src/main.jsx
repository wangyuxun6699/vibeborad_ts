import React, { lazy, Suspense } from 'react'
import ReactDOM from 'react-dom/client'
import WorkspaceHeader from './components/WorkspaceHeader.jsx'
import { storefront } from './platform/bootstrap'
import './index.css'
import './App.css'

const Workbench = lazy(() => import('./App.jsx'))
const FleetPage = lazy(() => import('./fleet/FleetPage.jsx'))
const BoardStore = lazy(() => import('./store/BoardStore.jsx'))
const ProjectImport = lazy(() => import('./store/ProjectImport.jsx'))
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
      <WorkspaceHeader current="store" />
      <Suspense fallback={<p role="status">正在读取例程…</p>}>
        {route.has('import') ? <ProjectImport /> : <BoardStore store={storefront} model={route.get('model')} projectId={route.get('project')} newRequestId={newRequestId}
          initialInstallation={route.get('installation')} rememberInstallation={rememberInstallation} />}
      </Suspense>
    </div> : <Suspense fallback={<p role="status">正在加载工作台…</p>}>
      {advanced ? <Workbench /> : <FleetPage addBoard={route.get('add')} />}
    </Suspense>}
  </React.StrictMode>,
)
