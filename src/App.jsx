import { useState, useCallback, useEffect, useMemo } from 'react'
import ChatPanel from './components/ChatPanel'
import BoardDebugPanel from './components/BoardDebugPanel'
import LogPanel from './components/LogPanel'
import SettingsModal from './components/SettingsModal'
import CompilePanel from './components/CompilePanel'
import ProjectEditor from './components/ProjectEditor'
import HuangshanWorkspace from './components/HuangshanWorkspace'
import AuraWorkspace from './components/AuraWorkspace'
import { auraBoard } from './domain/rv1126b/boardProfile'
import NordicWorkspace from './components/NordicWorkspace'
import McpPanel from './components/McpPanel'
import { BOARDS, DEFAULT_BOARD_ID, getBoard } from './context/boards'
import { listPlatformBoards, getPlatformBoard } from './context/boardPlatform'
import { TOOLCHAINS } from './context/boardContract'
import { providerKeyForBaseUrl } from './utils/aiApi'
import { buildDefaultSettings } from './config/aiDefaults'
import { ENABLE_LEGACY_WEB_AGENT, ENABLE_WEB_CODE_GENERATION } from './config/productFlags'
import { buildGeneratedConfig } from './utils/projectAssembly'
import { isSourcePath } from './utils/filePlacement'
import { normalizeGeneratedSourceFiles } from './utils/projectValidation'
import { normalizeApplicationFiles } from './domain/compilePackage/compilePackage'
import { DIGITAL_TWIN_MANIFEST_KEY } from './domain/digitalTwin/uiManifest'
import { createDeviceRepairContext } from './domain/evidence/deviceEvidence'
import { evaluateAcceptanceChecks } from './domain/workflow/acceptanceChecks'
import { stablePreviewFingerprint } from './utils/preview'
import { loadWorkbenchReferences } from './utils/workbenchReferences'
import './config/monaco'

const STORAGE_KEY = 'esp32-vibe-coder-settings'
const BOARD_STORAGE_KEY = 'esp32-vibe-coder-board'

// Default connection settings come from build-time env vars (see
// src/config/aiDefaults.js and .env.example). No credentials live in source.
const DEFAULT_SETTINGS = buildDefaultSettings()

function withDefaultSettings(settings = {}) {
  const baseUrl = settings.baseUrl?.trim()
  const model = settings.model?.trim()
  const providerKeys = {
    ...(DEFAULT_SETTINGS.providerKeys || {}),
    ...(settings.providerKeys || {}),
  }
  const activeProviderKey = providerKeyForBaseUrl(baseUrl || DEFAULT_SETTINGS.baseUrl)
  if (settings.apiKey && !settings.providerKeys?.[activeProviderKey]) {
    providerKeys[activeProviderKey] = settings.apiKey.trim()
  }
  const apiKey = providerKeys[activeProviderKey] || ''
  return {
    ...DEFAULT_SETTINGS,
    ...settings,
    baseUrl: baseUrl || DEFAULT_SETTINGS.baseUrl,
    providerKeys,
    apiKey,
    model: model || DEFAULT_SETTINGS.model,
  }
}

function getDefaultFiles(boardId) {
  const board = getBoard(boardId)
  if (!board) return { 'main/main.c': '// place your code here\n' }

  return {
    'main/main.c': `#include <stdbool.h>
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

void app_main(void)
{
    unsigned int tick = 0;
    while (true) {
        ESP_LOGI("vibeboard", "Board running (%u)", ++tick);
        vTaskDelay(pdMS_TO_TICKS(2000));
    }
}
`,
  }
}

function getMainSourcePath() { return 'main/main.c' }

function loadInitialBoardId() {
  const storedBoard = localStorage.getItem(BOARD_STORAGE_KEY)
  return Object.hasOwn(BOARDS, storedBoard) ? storedBoard : DEFAULT_BOARD_ID
}

function chooseActiveGeneratedFile(files) {
  if (files['main/main.c']) return 'main/main.c'
  if (files['main/main.cpp']) return 'main/main.cpp'
  return Object.keys(files).find(k => /(^|\/)app_.*\.(c|cpp)$/.test(k)) ||
    Object.keys(files).find(k => /\.(c|cpp|cc|cxx)$/.test(k)) ||
    Object.keys(files).find(k => isSourcePath(k))
}

function loadSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      return withDefaultSettings(JSON.parse(raw))
    }
  } catch {}
  return DEFAULT_SETTINGS
}
function saveSettings(s) { localStorage.setItem(STORAGE_KEY, JSON.stringify(withDefaultSettings(s))) }

function newCompileSessionId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  return `project-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function readBoardRoute() {
  const route = new URLSearchParams(window.location.search)
  const id = route.get('board')
  if (!id && route.get('view') === 'local') return auraBoard.id
  return getPlatformBoard(id) ? id : loadInitialBoardId()
}

export default function App() {
  const [settings, setSettings] = useState(loadSettings)
  const [showSettings, setShowSettings] = useState(false)
  const [compileMode, setCompileMode] = useState(null)
  const [espView, setEspView] = useState('device')
  const [route, setRoute] = useState(readBoardRoute)
  const [workspaceId, setWorkspaceId] = useState(() => route === auraBoard.id ? loadInitialBoardId() : route)
  const [workspaceVisited, setWorkspaceVisited] = useState(route !== auraBoard.id)
  const [mobilePane, setMobilePane] = useState('editor')
  const localExperience = route === auraBoard.id
  const platform = getPlatformBoard(workspaceId)
  const workspaceMode = platform.toolchain === TOOLCHAINS.NCS_ZEPHYR ? 'nordic'
    : platform.toolchain === TOOLCHAINS.SIFLI_SCONS ? 'huangshan' : 'esp-idf'
  const [rightTab, setRightTab] = useState('log')
  const [pendingLogAnalysis, setPendingLogAnalysis] = useState(null)
  const [pendingBuildRepair, setPendingBuildRepair] = useState(null)
  const [compileSessionId, setCompileSessionId] = useState(newCompileSessionId)
  const [boardId, setBoardId] = useState(loadInitialBoardId)
  const [selectedSkills, setSelectedSkills] = useState([])
  const [latestManifest, setLatestManifest] = useState(null)
  const [latestPreviewContext, setLatestPreviewContext] = useState(null)
  const [latestDeviceEvidence, setLatestDeviceEvidence] = useState(null)
  const [latestCompileArtifact, setLatestCompileArtifact] = useState(null)
  const board = BOARDS[boardId]
  const generatedFiles = buildGeneratedConfig(boardId, selectedSkills)
  const webCodeGenerationEnabled = ENABLE_LEGACY_WEB_AGENT && ENABLE_WEB_CODE_GENERATION

  const [projectFiles, setProjectFiles] = useState(() => getDefaultFiles(loadInitialBoardId()))
  const [activeFile, setActiveFile] = useState(() => {
    const files = getDefaultFiles(loadInitialBoardId())
    return Object.keys(files)[0] || ''
  })

  function handleSaveSettings(s) {
    const next = withDefaultSettings(s)
    setSettings(next)
    saveSettings(next)
  }
  useEffect(() => {
    function syncRoute() { setRoute(readBoardRoute()) }
    window.addEventListener('popstate', syncRoute)
    return () => window.removeEventListener('popstate', syncRoute)
  }, [])

  useEffect(() => {
    if (route === auraBoard.id) return
    setWorkspaceVisited(true)
    setWorkspaceId(route)
    if (Object.hasOwn(BOARDS, route) && route !== boardId) {
      setBoardId(route)
      setCompileSessionId(newCompileSessionId())
      setLatestCompileArtifact(null)
      localStorage.setItem(BOARD_STORAGE_KEY, route)
    }
  }, [route, boardId])

  function navigate(id) {
    if (id === route) return
    const url = new URL(window.location.href)
    url.searchParams.delete('view')
    url.searchParams.set('board', id)
    window.history.pushState(null, '', url)
    setRoute(id)
  }

  function handleSkillsChange(nextOrUpdater) {
    setSelectedSkills(prev => {
      const next = typeof nextOrUpdater === 'function' ? nextOrUpdater(prev) : nextOrUpdater
      return next || []
    })
  }

  function resetProjectState() {
    const files = getDefaultFiles(boardId)
    setProjectFiles(files)
    setSelectedSkills([])
    setLatestManifest(null)
    setLatestPreviewContext(null)
    setLatestDeviceEvidence(null)
    setActiveFile(Object.keys(files)[0] || '')
    setPendingLogAnalysis(null)
    setPendingBuildRepair(null)
    setLatestCompileArtifact(null)
    setCompileSessionId(newCompileSessionId())
  }

  useEffect(() => {
    const files = getDefaultFiles(boardId)
    setProjectFiles(files)
    setSelectedSkills([])
    setLatestManifest(null)
    setLatestPreviewContext(null)
    setLatestDeviceEvidence(null)
    setLatestCompileArtifact(null)
    setActiveFile(Object.keys(files)[0] || '')
  }, [boardId])

  const handlePreviewContextChange = useCallback((context) => {
    setLatestPreviewContext(context || null)
  }, [])

  const handleInsertCode = useCallback((codeOrFiles, options = {}) => {
    const manifest = options.manifest === undefined ? latestManifest : options.manifest
    let nextFiles = projectFiles
    if (typeof codeOrFiles === 'string') {
      const target = isSourcePath(activeFile) ? activeFile : getMainSourcePath()
      const normalized = normalizeGeneratedSourceFiles({ [target]: codeOrFiles }).files
      nextFiles = { ...projectFiles, ...normalized }
      setProjectFiles(nextFiles)
      setActiveFile(target)
    } else {
      const digitalTwinManifest = codeOrFiles?.[DIGITAL_TWIN_MANIFEST_KEY]
      const { files: applicationFiles } = normalizeApplicationFiles(codeOrFiles, board)
      const normalized = normalizeGeneratedSourceFiles(applicationFiles).files
      const nextActive = chooseActiveGeneratedFile(normalized)
      nextFiles = { ...projectFiles, ...normalized }
      if (digitalTwinManifest) nextFiles[DIGITAL_TWIN_MANIFEST_KEY] = digitalTwinManifest
      if (normalized['main/main.cpp']) delete nextFiles['main/main.c']
      if (normalized['main/main.c']) delete nextFiles['main/main.cpp']
      setProjectFiles(nextFiles)
      if (nextActive) setActiveFile(nextActive)
    }
    setLatestManifest(manifest || null)
  }, [activeFile, board, latestManifest, projectFiles])

  const currentCompileFingerprint = useCallback((files = projectFiles, skills = selectedSkills, manifest = latestManifest) =>
    stablePreviewFingerprint({
      projectFiles: files,
      selectedSkills: skills,
      manifest,
    }), [latestManifest, projectFiles, selectedSkills])

  const handleCompileArtifact = useCallback((artifact) => {
    if (!artifact?.firmware) {
      setLatestCompileArtifact(null)
      return
    }
    setLatestCompileArtifact({
      ...artifact,
      boardId,
      fingerprint: artifact.fingerprint || currentCompileFingerprint(artifact.projectFiles, artifact.selectedSkills, artifact.manifest),
    })
    if (artifact.autoFlash) setCompileMode('project')
  }, [boardId, currentCompileFingerprint])

  const reusableCompileArtifact = latestCompileArtifact &&
    latestCompileArtifact.boardId === boardId &&
    latestCompileArtifact.fingerprint === currentCompileFingerprint()
      ? latestCompileArtifact
      : null
  const acceptanceState = useMemo(() => evaluateAcceptanceChecks({
    manifest: latestManifest,
    buildEvidence: latestCompileArtifact?.buildEvidence || latestCompileArtifact?.firmware?.buildEvidence || null,
    deviceEvidence: latestDeviceEvidence,
  }), [latestCompileArtifact, latestDeviceEvidence, latestManifest])

  const showDeviceWorkbench = workspaceMode === 'esp-idf' && espView === 'device'

  return (
    <div className="app">
      <header className="app-header">
        <div className="header-inner">
          <div className="logo"><span className="logo-mark" aria-hidden="true">V</span>VibeBoard Micro</div>
          <nav className="workspace-switcher" aria-label="主导航">
            <a href="?view=store">应用商店</a>
            <button aria-current={!localExperience ? 'page' : undefined} onClick={() => navigate(workspaceId)}>硬件工作台</button>
            <button aria-current={localExperience ? 'page' : undefined} onClick={() => navigate(auraBoard.id)}>Aura 本地体验</button>
          </nav>
          {webCodeGenerationEnabled && <button className="settings-btn" onClick={() => setShowSettings(true)}>接口配置</button>}
        </div>
      </header>

      {localExperience && <AuraWorkspace />}
      {workspaceVisited && <main className="workspace-page" hidden={localExperience}>
        <div className="workspace-heading">
          <div><h1>硬件工作台</h1><p>{platform.framework} · {platform.chip}</p></div>
          <div className="board-selector">
            <label htmlFor="workbench-board">开发板</label>
            <select id="workbench-board" className="board-select-input" value={workspaceId} onChange={e => navigate(e.target.value)}>
              {listPlatformBoards().map(b => <option key={b.id} value={b.id}>{b.name} · {formatToolchainLabel(b.toolchain)}</option>)}
            </select>
          </div>
        </div>
        {workspaceMode === 'esp-idf' && <nav className="console-switch" aria-label="ESP-IDF 工作区">
          <button type="button" aria-pressed={espView === 'device'} onClick={() => setEspView('device')}>板卡调试</button>
          <button type="button" aria-pressed={espView === 'project'} onClick={() => setEspView('project')}>工程与预览</button>
        </nav>}
        {workspaceMode === 'esp-idf' && !showDeviceWorkbench && <div className="pane-switch" aria-label="工程面板">
          <button aria-pressed={mobilePane === 'editor'} onClick={() => setMobilePane('editor')}>编辑器</button>
          <button aria-pressed={mobilePane === 'device'} onClick={() => setMobilePane('device')}>设备与 MCP</button>
        </div>}
        {workspaceMode === 'huangshan' ? (
          <div className="app-body huangshan-body">
            <HuangshanWorkspace settings={settings} onOpenSettings={() => setShowSettings(true)} />
          </div>
        ) : workspaceMode === 'nordic' ? (
          <div className="app-body huangshan-body">
            <NordicWorkspace settings={settings} onOpenSettings={() => setShowSettings(true)} />
          </div>
        ) : (
          <div className={`app-body ${showDeviceWorkbench ? 'device-workbench' : 'esp-body'}`} data-pane={mobilePane}>
            <BoardDebugPanel board={board} hidden={localExperience || !showDeviceWorkbench} onOpenCompile={setCompileMode} onDeviceEvidence={setLatestDeviceEvidence} />
            {!showDeviceWorkbench && <div className="editor-pane">
              <ProjectEditor
                files={projectFiles}
                generatedFiles={generatedFiles}
                loadReferenceFiles={loadWorkbenchReferences}
                activeFile={activeFile}
                board={board}
                selectedSkills={selectedSkills}
                onPreviewContextChange={handlePreviewContextChange}
                onFileChange={(newFiles, newActive) => {
                  setProjectFiles(newFiles)
                  setLatestCompileArtifact(null)
                  if (newActive !== undefined) setActiveFile(newActive)
                }}
                onFileSelect={setActiveFile}
                onCompile={() => setCompileMode('project')}
              />
            </div>}

            <div className="right-pane">
              <div className="right-tabs">
                {webCodeGenerationEnabled && (
                  <button className={`right-tab ${rightTab === 'chat' ? 'active' : ''}`} onClick={() => setRightTab('chat')}>
                    归档助手
                  </button>
                )}
                <button className={`right-tab ${rightTab === 'log' ? 'active' : ''}`} onClick={() => setRightTab('log')}>
                  串口与设备证据
                </button>
                <button className={`right-tab ${rightTab === 'mcp' ? 'active' : ''}`} onClick={() => setRightTab('mcp')}>
                  MCP
                </button>
              </div>
              <div className="right-tab-content">
                {webCodeGenerationEnabled && (
                  <div className={`right-tab-panel ${rightTab === 'chat' ? 'active' : ''}`}>
                    <ChatPanel
                      settings={settings}
                      board={board}
                      boardId={boardId}
                      onInsertCode={handleInsertCode}
                      onCompileArtifact={handleCompileArtifact}
                      initialPrompt={pendingLogAnalysis}
                      onConsumePrompt={() => setPendingLogAnalysis(null)}
                      repairRequest={pendingBuildRepair}
                      onConsumeRepairRequest={() => setPendingBuildRepair(null)}
                      projectFiles={projectFiles}
                      latestManifest={latestManifest}
                      previewContext={latestPreviewContext}
                      recentDeviceEvidence={latestDeviceEvidence}
                      acceptanceState={acceptanceState}
                      activeFile={activeFile}
                      selectedSkills={selectedSkills}
                      onSkillsChange={handleSkillsChange}
                      onResetProject={resetProjectState}
                    />
                  </div>
                )}
                <div className={`right-tab-panel ${rightTab === 'log' ? 'active' : ''}`}>
                  <LogPanel
                    onDeviceEvidence={setLatestDeviceEvidence}
                    onAnalyze={webCodeGenerationEnabled ? (logs, deviceEvidence) => {
                      const evidence = deviceEvidence || latestDeviceEvidence
                      if (evidence) setLatestDeviceEvidence(evidence)
                      const deviceRepairContext = createDeviceRepairContext({
                        deviceEvidence: evidence,
                        manifest: latestManifest,
                        userSymptom: '用户请求 AI 分析设备日志。',
                      })
                      setPendingLogAnalysis(`请帮我分析以下 ESP32 设备日志，找出问题原因并给出修复建议：\n\n\`\`\`\n${logs}\n\`\`\``)
                      setPendingBuildRepair(prev => prev ? { ...prev, recentDeviceEvidence: deviceRepairContext } : prev)
                      setRightTab(webCodeGenerationEnabled ? 'chat' : 'log')
                    } : undefined}
                  />
                </div>
                <div className={`right-tab-panel ${rightTab === 'mcp' ? 'active' : ''}`}>
                  <McpPanel />
                </div>
              </div>
            </div>
          </div>
        )}
      </main>}

      {showSettings && (
        <SettingsModal
          settings={settings}
          defaultSettings={DEFAULT_SETTINGS}
          onSave={handleSaveSettings}
          onClose={() => setShowSettings(false)}
        />
      )}

      {compileMode && (
        <CompilePanel
          initialMode={compileMode}
          projectFiles={projectFiles}
          selectedSkills={selectedSkills}
          boardId={boardId}
          projectId={compileSessionId}
          manifest={latestManifest}
          initialFirmware={reusableCompileArtifact?.firmware || null}
          initialBuildEvidence={reusableCompileArtifact?.buildEvidence || null}
          initialBuildStatus={reusableCompileArtifact ? `已自动编译成功 · ${(reusableCompileArtifact.firmware.size / 1024).toFixed(1)} KB` : ''}
          initialAutoFlash={Boolean(reusableCompileArtifact?.autoFlash)}
          onCompileArtifact={handleCompileArtifact}
          onConsumeInitialAutoFlash={() => {
            setLatestCompileArtifact(prev => prev ? { ...prev, autoFlash: false } : prev)
          }}
          onDeviceEvidence={setLatestDeviceEvidence}
          onRepairBuildFailure={webCodeGenerationEnabled ? (request) => {
            setPendingBuildRepair({
              ...request,
              recentDeviceEvidence: latestDeviceEvidence
                ? createDeviceRepairContext({
                    deviceEvidence: latestDeviceEvidence,
                    manifest: latestManifest,
                    userSymptom: '编译修复时附带最近一次设备日志证据。',
                  })
                : null,
            })
            setRightTab(webCodeGenerationEnabled ? 'chat' : 'log')
          } : undefined}
          onClose={() => setCompileMode(null)}
        />
      )}
    </div>
  )
}

function formatToolchainLabel(toolchain) {
  if (toolchain === TOOLCHAINS.LINUX_KIOSK) return 'Linux'
  if (toolchain === TOOLCHAINS.ESP_IDF) return 'ESP-IDF'
  if (toolchain === TOOLCHAINS.SIFLI_SCONS) return 'SiFli'
  if (toolchain === TOOLCHAINS.NCS_ZEPHYR) return 'Nordic'
  return toolchain
}
