import { useState, useCallback } from 'react'
import { MODES, nextMode } from './components/modes'
import { ScreenSharePanel } from './components/ScreenSharePanel'
import { ToolbarIconButton } from './components/ToolbarIconButton'
import { Section } from './components/Section'
import { ToggleRow } from './components/ToggleRow'
import { ShortcutRow } from './components/ShortcutRow'
import { ChatPanel } from './components/ChatPanel'
import { PromptsSection } from './components/PromptsSection'
import { AiSettingsSection } from './components/AiSettingsSection'
import { VirtualKeyboard } from './components/VirtualKeyboard'
import { useIpcEvent } from './hooks/useIpcEvent'
import { useWindowProtection } from './hooks/useWindowProtection'
import { useAiSettings } from './hooks/useAiSettings'
import { useGoogleWebview } from './hooks/useGoogleWebview'
import { useAiChat } from './hooks/useAiChat'
import { useCapturePipelines } from './hooks/useCapturePipelines'
import { useGoogleKeyboard } from './hooks/useGoogleKeyboard'

// Static tab list for the top-right segmented switcher — hoisted so this
// array (and its two label objects) isn't rebuilt on every App render.
const TOP_TABS = [
  { id: 'home', label: '🛡️ Protection' },
  { id: 'settings', label: '⚙️ Settings' }
]

// Composition root. Each feature owns its own state in a hook under ./hooks;
// App only wires them together and renders. The call order below is load
// bearing: the webview hook owns the progress strip that both the chat and
// capture hooks write to, and the capture hook posts into the chat thread.
function App() {
  const [activeTab, setActiveTab] = useState('home')
  // 'ai' answers the screenshot with a single API call (or local OCR without
  // a key); 'lens' keeps the original Google Lens browser-automation flow;
  // 'screen' mirrors the whole screen live, reads it with local OCR and runs
  // a plain Google text search on what it read.
  const [searchMode, setSearchMode] = useState('ai')
  // Screen share mode: the Google results URL built from the last OCR read,
  // and whether the stage is showing the live mirror or those results.
  const [screenResult, setScreenResult] = useState(null)
  const [screenView, setScreenView] = useState('live')

  const { protectedFromCapture, alwaysOnTop, hideWindow, toggleCapture, toggleAlwaysOnTop } =
    useWindowProtection()
  const [aiSettings, setAiSettings] = useAiSettings()

  const webview = useGoogleWebview()
  const { attachWebview, webviewKey, lensUrl, status: searchStatus } = webview

  const {
    messages: chatMessages,
    isAsking,
    appendMessage,
    clearChat,
    sendMessage: sendChatMessage
  } = useAiChat(webview.setStatus)

  const showScreenResult = useCallback((result) => {
    setScreenResult(result)
    setScreenView('results')
  }, [])

  const {
    isCapturing,
    capturedImage,
    captureAndAnswer,
    captureAndSearch,
    captureAndReadScreen,
    copyRegionText
  } = useCapturePipelines({ appendMessage, webview, onScreenResult: showScreenResult })

  const {
    isOpen: keyboardOpen,
    minimized: keyboardMinimized,
    query: keyboardQuery,
    updateQuery: updateKeyboardQuery,
    toggle: toggleKeyboard,
    minimize: minimizeKeyboard,
    restore: restoreKeyboard,
    search: searchWithKeyboard,
    suggestions: keyboardSuggestions,
    selectSuggestion: selectKeyboardSuggestion
  } = useGoogleKeyboard({ webview, searchMode, setSearchMode })

  // Both the toolbar button and the global shortcut go through here so the
  // selected mode decides which pipeline runs.
  const runCapture = useCallback(() => {
    if (searchMode === 'ai') return captureAndAnswer()
    if (searchMode === 'screen') return captureAndReadScreen()
    return captureAndSearch()
  }, [searchMode, captureAndAnswer, captureAndReadScreen, captureAndSearch])

  // Cycles to the next capture pipeline. Uses the functional setState form
  // so this stays a stable, zero-dependency callback (needed so the
  // memoized ToolbarIconButton it's passed to doesn't re-render every time
  // searchStatus changes mid-capture) while still always acting on the
  // current mode.
  const cycleSearchMode = useCallback(() => setSearchMode((mode) => nextMode(mode)), [])
  // Jumps to the Settings tab — passed to the memoized ChatPanel as a
  // stable callback for the same reason as above.
  const openSettingsTab = useCallback(() => setActiveTab('settings'), [])

  // Ctrl+K cycles the keyboard through the same three states as using it by
  // hand: closed → open, open → hidden (minimized), hidden → open again.
  const toggleKeyboardVisibility = useCallback(() => {
    if (!keyboardOpen) toggleKeyboard()
    else if (keyboardMinimized) restoreKeyboard()
    else minimizeKeyboard()
  }, [keyboardOpen, keyboardMinimized, toggleKeyboard, restoreKeyboard, minimizeKeyboard])

  // The main process detects a quick double-tap of "S" globally and asks us
  // to run the same flow as clicking the button; Ctrl+Shift+C does the same
  // for region copy. useIpcEvent keeps the handler in a ref, so these never
  // resubscribe and never close over a stale searchMode.
  useIpcEvent('trigger-capture', runCapture)
  useIpcEvent('trigger-region-copy', copyRegionText)
  // Registered globally in the main process (not a renderer keydown
  // listener) so it still fires while the embedded Google page — a separate
  // guest process — has keyboard focus.
  useIpcEvent('trigger-toggle-keyboard', toggleKeyboardVisibility)

  return (
    <div className="app">
      <header className={`topbar${keyboardOpen && !keyboardMinimized ? ' topbar--hidden' : ''}`}>
        <div className="brand">
          <div className="brand__mark">🛡️</div>
          <div className="brand__text">
            <div className="brand__name">Defender Pro</div>
            {/* Live state as quiet metadata, so the user can see at a glance
                what's on without the controls shouting it twice. */}
            <div className="brand__meta">
              <span className="chip chip--accent">{MODES[searchMode].chip}</span>
              {protectedFromCapture && (
                <span className="chip chip--on">
                  <i className="chip__dot" />
                  Real-time protection
                </span>
              )}
              {alwaysOnTop && <span className="chip">📌 Pinned</span>}
            </div>
          </div>
        </div>
        <div className="topbar__actions">
          {/* Quick-access toolbar: capture + mode + region copy + keyboard,
              grouped into one pill (same look/feel as the tab switcher)
              instead of separate floating buttons with captions that
              collided. Shortcuts live in an in-app tooltip (not the native
              `title` one, which lingered on screen after the window hid).
              "Hide window" is intentionally NOT in this toolbar — it used to
              sit here but got hit by accidental clicks; it's Settings-only
              now (same as "Invisible to share" below), while Ctrl+Shift+H
              still hides it instantly without needing a click at all. */}
          {activeTab === 'home' && (
            <div className="pill">
              <ToolbarIconButton
                onClick={runCapture}
                disabled={isCapturing}
                title={
                  isCapturing ? 'Scanning…' : `Scan screen — ${MODES[searchMode].name} (Ctrl+Alt+S)`
                }
                icon={isCapturing ? '⏳' : '🔍'}
                variant="go"
              />
              <span className="pill__divider" />
              {/* Switches which pipeline the capture button runs: a direct
                  model call, the original Lens browser automation, or the
                  live screen share + OCR + Google text search. */}
              <ToolbarIconButton
                onClick={cycleSearchMode}
                disabled={isCapturing}
                title={`Mode: ${MODES[searchMode].name} — click for ${MODES[nextMode(searchMode)].name}`}
                icon={MODES[searchMode].icon}
                variant="on"
              />
              <span className="pill__divider" />
              {/* Lens-style: drag-select any text on screen — selectable or
                  not — and copy it straight to the clipboard via local OCR. */}
              <ToolbarIconButton
                onClick={copyRegionText}
                disabled={isCapturing}
                title={isCapturing ? 'Scanning…' : 'Copy text from a screen region (Ctrl+Shift+C)'}
                icon="📋"
                variant="on"
              />
              <span className="pill__divider" />
              {/* On-screen keyboard: arrow keys highlight a key, Enter types
                  it, and its Search key runs a plain Google search. Cycles
                  the same closed → open → hidden → open states as Ctrl+K. */}
              <ToolbarIconButton
                onClick={toggleKeyboardVisibility}
                title={
                  !keyboardOpen
                    ? 'Open on-screen keyboard (Ctrl+K)'
                    : keyboardMinimized
                      ? 'Show on-screen keyboard (Ctrl+K)'
                      : 'Hide on-screen keyboard (Ctrl+K)'
                }
                icon="⌨️"
                variant={keyboardOpen ? 'on' : undefined}
              />
            </div>
          )}
          <div className="pill">
            {TOP_TABS.map((tab) => (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`seg${activeTab === tab.id ? ' seg--active' : ''}`}
              >
                {tab.label}
              </button>
            ))}
          </div>
          {/* Stand in for the native title-bar minimize/close buttons the
              frameless window doesn't have (see windowManager.js). Hidden
              entirely while "Invisible to screen share" is on — the whole
              point of that mode is nothing stands out as something to click
              by accident, and there'd be nothing left to restore the window
              from if Close were clicked while it's meant to be unnoticeable
              anyway. Ctrl+Shift+H / the tray-less hide shortcut remains the
              way to bring it back either way. */}
          {!protectedFromCapture && (
            <div className="winctl">
              <button
                className="winctl__btn"
                aria-label="Minimize"
                title="Minimize"
                onClick={() => window.api.minimizeWindow()}
              >
                &#8211;
              </button>
              <button
                className="winctl__btn winctl__btn--close"
                aria-label="Close"
                title="Close"
                onClick={() => window.api.closeWindow()}
              >
                &#10005;
              </button>
            </div>
          )}
        </div>
      </header>
      {/* Home tab */}
      {activeTab === 'home' && (
        <div className="app__body app__body--stage">
          {/* Thin status strip — only shown while/after a capture actually
              reports something, not left floating with nothing to say. AI
              mode is excluded: the chat shows the same progress in its own
              typing bubble, so the strip would just say it twice. */}
          {searchStatus && searchMode !== 'ai' && (
            <div
              className={`status${searchStatus.toLowerCase().startsWith('error') ? ' status--error' : ''}`}
            >
              {capturedImage && (
                <img src={capturedImage} alt="Last capture" className="status__thumb" />
              )}
              {isCapturing && <span className="spinner" />}
              <span className="status__text">{searchStatus}</span>
            </div>
          )}
          {searchMode === 'ai' && (
            <ChatPanel
              messages={chatMessages}
              isBusy={isCapturing || isAsking}
              statusText={searchStatus}
              ready={aiSettings?.ready}
              onSend={sendChatMessage}
              onCapture={captureAndAnswer}
              onClear={clearChat}
              onOpenSettings={openSettingsTab}
            />
          )}
          {searchMode === 'lens' && (
            <webview
              key={webviewKey}
              // eslint-disable-next-line react/no-unknown-property -- Electron-specific <webview> attribute
              partition={webviewKey}
              ref={attachWebview}
              src={lensUrl}
              className={`webview${keyboardOpen && !keyboardMinimized ? ' webview--hidden' : ''}`}
            />
          )}
          {searchMode === 'screen' && (
            <ScreenSharePanel
              resultUrl={screenResult?.url}
              resultQuery={screenResult?.query}
              view={screenView}
              onViewChange={setScreenView}
              isCapturing={isCapturing}
            />
          )}
          {/* Replaces the embedded Google page full-screen (rather than
              shrinking or docking over it) while the search field has
              focus, so the page's own logo/results never show through
              mid-typing — the <webview> above is hidden (not removed) for
              exactly as long as this is shown. */}
          {keyboardOpen && !keyboardMinimized && (
            <VirtualKeyboard
              query={keyboardQuery}
              onQueryChange={updateKeyboardQuery}
              onSearch={searchWithKeyboard}
              onClose={minimizeKeyboard}
              suggestions={keyboardSuggestions}
              onSuggestionSelect={selectKeyboardSuggestion}
            />
          )}
          {/* "Hide keyboard" tucks the panel away without ending the typing
              session — this restores it from the bottom-right corner. */}
          {keyboardOpen && keyboardMinimized && (
            <button
              className="vkeyboard-restore"
              aria-label="Show keyboard"
              title="Show keyboard"
              onClick={restoreKeyboard}
            >
              ⌨️
            </button>
          )}
        </div>
      )}
      {/* Settings tab */}
      {activeTab === 'settings' && (
        <div className="app__body app__body--scroll">
          <div className="settings-grid">
            <AiSettingsSection settings={aiSettings} onSaved={setAiSettings} />
            <PromptsSection settings={aiSettings} onSaved={setAiSettings} />
            <Section
              title="Protection"
              icon="🛡️"
              description="Control how this app behaves during screen shares."
            >
              <ToggleRow
                label="Invisible to screen share"
                hint="Hides the window from Teams, Zoom and Meet captures."
                on={protectedFromCapture}
                onClick={toggleCapture}
              />
              <ToggleRow
                label="Always on top"
                hint="Keeps the app from slipping behind other windows."
                on={alwaysOnTop}
                onClick={toggleAlwaysOnTop}
              />
              <button className="btn btn--danger btn--block" onClick={hideWindow}>
                🫥 Hide window
              </button>
            </Section>
            <Section
              title="Shortcuts"
              icon="⌨️"
              description="These work globally, even when the app isn't focused."
            >
              <ShortcutRow label="Scan screen" keys={['Ctrl', 'Alt', 'S']} />
              <ShortcutRow label="Show / hide window" keys={['Ctrl', 'Shift', 'H']} />
              <ShortcutRow label="Force window back on top" keys={['Ctrl', 'Shift', 'R']} />
              <ShortcutRow label="Show / hide on-screen keyboard" keys={['Ctrl', 'K']} />
              <ShortcutRow label="Move window" keys={['Ctrl', '←↑↓→']} />
            </Section>
            <Section
              title="Window size"
              icon="📐"
              description="Transparent windows can't be drag-resized, so use these instead."
            >
              <div className="btn-row">
                <button className="btn btn--ghost" onClick={() => window.api.resizeBy(-80, -60)}>
                  ➖ Smaller
                </button>
                <button className="btn btn--ghost" onClick={() => window.api.resizeBy(80, 60)}>
                  ➕ Larger
                </button>
              </div>
            </Section>
          </div>
        </div>
      )}
    </div>
  )
}

export default App
