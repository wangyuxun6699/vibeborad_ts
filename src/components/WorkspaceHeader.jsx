const views = [
  ['store', '应用商店'],
  ['workbench', '硬件工作台'],
  ['tools', '高级工具'],
]

export default function WorkspaceHeader({ current, onToolsClick, children }) {
  return <header className="app-header">
    <div className="header-inner">
      <div className="logo"><span className="logo-mark" aria-hidden="true">V</span>VibeBoard Micro</div>
      <nav className="workspace-switcher" aria-label="主导航">
        {views.map(([view, label]) => <a key={view} href={`?view=${view}`}
          aria-current={view === current ? 'page' : undefined} onClick={view === 'tools' ? onToolsClick : undefined}>
          {label}
        </a>)}
      </nav>
      {children}
    </div>
  </header>
}
