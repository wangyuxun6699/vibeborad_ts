import BoardBasePanel from './BoardBasePanel'
import './BoardDebugPanel.css'
import './BoardQuickStart.css'

export function BoardWorkspaceTabs({ advanced, onChange }) {
  return (
    <nav className="board-workspace-tabs" aria-label="工作区视图">
      <button type="button" aria-pressed={!advanced} onClick={() => onChange(false)}>板卡调试</button>
      <button type="button" aria-pressed={advanced} onClick={() => onChange(true)}>工程与高级工具</button>
    </nav>
  )
}

export default function BoardQuickStart({ board, description, baseActions, examples, selected, onSelect, busy, service, actions, delivery, device }) {
  return (
    <div className="board-quick-layout">
      <section className="board-debug" aria-label={`${board.name} 板卡调试`}>
        <header className="board-debug-heading">
          <h1>板卡调试工作台</h1>
          <p>{description}</p>
        </header>

        <div className="board-debug-target">
          <span className="board-debug-chip" aria-hidden="true"><i /></span>
          <div>
            <h2>{board.name}</h2>
            <p><code>{board.chip}</code><span aria-hidden="true">·</span>{board.framework}</p>
          </div>
        </div>
        <BoardBasePanel boardId={board.id}>{baseActions}</BoardBasePanel>

        <section className="board-debug-card" aria-label="入门例程">
          <div className="board-debug-card-head">
            <h2>入门例程</h2>
            {service}
          </div>
          <fieldset className="board-quick-examples" disabled={busy}>
            <legend className="board-quick-sr-only">选择入门例程</legend>
            {examples.map(example => (
              <label key={example.id} className="board-quick-example">
                <input type="radio" name={`${board.id}-example`} checked={selected.id === example.id} onChange={() => onSelect(example.id)} />
                <span>
                  <strong>{example.title}</strong>
                  <span>{example.description}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <div className="board-debug-actions board-quick-actions">
            {actions}
            <a href={selected.source} target="_blank" rel="noreferrer">例程出处 ↗</a>
          </div>
        </section>

      </section>
      <aside className="board-debug board-quick-device" aria-label="设备状态">
        {delivery}
        {device}
      </aside>
    </div>
  )
}

export function QuickStatus({ state, onRefresh, title }) {
  return (
    <button type="button" className="board-debug-health" data-state={state} disabled={state === 'checking'} onClick={onRefresh} title="重新检查服务">
      <span aria-live="polite">{title}</span><span aria-hidden="true">↻</span>
    </button>
  )
}
