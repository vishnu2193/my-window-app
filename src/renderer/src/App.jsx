import { useState, useEffect, useLayoutEffect, useRef } from 'react'

function App() {
  // When ON, this window is excluded from screen capture/sharing (Teams, Zoom, Meet).
  // Also removes the taskbar button so no trace appears during a share.
  const [protectedFromCapture, setProtectedFromCapture] = useState(false)
  // Hide the entire app window and taskbar icon. Restore with Ctrl + Shift + H.
  const hideHandle = () => window.api.hideWindow()
  // Toggle screen-share invisibility and taskbar visibility.
  const toggleCaptureHandle = async () => {
    const next = !protectedFromCapture
    await window.api.setContentProtection(next)
    setProtectedFromCapture(next)
  }
  // Keeps the app from getting hidden behind other windows the moment you
  // click one — on by default (main.js creates the window with it already on).
  const [alwaysOnTop, setAlwaysOnTop] = useState(true)
  const toggleAlwaysOnTopHandle = async () => {
    const next = !alwaysOnTop
    await window.api.setAlwaysOnTop(next)
    setAlwaysOnTop(next)
  }
  // While invisible to screen share, tint the app's own background with a
  // semi-transparent black (buttons/text stay fully visible) so you can
  // still make out what's behind it — the window is created with
  // transparent: true in main.js to make this possible.
  useEffect(() => {
    document.body.style.background = protectedFromCapture
      ? 'rgba(0, 0, 0, 0.55)'
      : 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)'
  }, [protectedFromCapture])
  const [activeTab, setActiveTab] = useState('home')
  // 'ai' answers the screenshot with a single API call (or local OCR without
  // a key); 'lens' keeps the original Google Lens browser-automation flow.
  const [searchMode, setSearchMode] = useState('ai')
  const [aiResult, setAiResult] = useState(null)
  const [aiSettings, setAiSettings] = useState(null)
  const [capturedImage, setCapturedImage] = useState(null)
  const [searchStatus, setSearchStatus] = useState(null)
  const [isCapturing, setIsCapturing] = useState(false)
  // A unique, non-"persist:" partition gives the webview a brand-new, fully
  // isolated (empty cookies/storage) session. Regenerated before every
  // capture so leftover Google session cookies from a previous capture can
  // never cause the next one to fail.
  const [webviewKey, setWebviewKey] = useState('lens-0')
  const captureCounterRef = useRef(0)
  const webviewRef = useRef(null)
  // The webview renders pages in a separate process, so our own CSS can't
  // reach it — force the plain arrow cursor inside it too, on every page it loads.
  // Re-runs whenever webviewKey changes since that remounts a brand-new
  // <webview> element that needs its own listener.
  useEffect(() => {
    const wv = webviewRef.current
    if (!wv) return
    const forceArrowCursor = () => {
      wv.insertCSS('*, *:hover { cursor: default !important; }').catch(() => {})
    }
    wv.addEventListener('dom-ready', forceArrowCursor)
    return () => wv.removeEventListener('dom-ready', forceArrowCursor)
  }, [webviewKey])
  // The main process reports progress through each async phase (image-only
  // search, then adding text and searching again) via this event.
  useEffect(() => {
    const handler = (_event, status) => {
      setSearchStatus(status)
      // Once the search finishes, focus the webview so arrow keys scroll
      // the results instead of going nowhere.
      if (status === 'Done') webviewRef.current?.focus()
    }
    window.electron.ipcRenderer.on('lens-progress', handler)
    return () => window.electron.ipcRenderer.removeListener('lens-progress', handler)
  }, [])
  // The AI path reports its own phases (capture → OCR / model call).
  useEffect(() => {
    const handler = (_event, status) => setSearchStatus(status)
    window.electron.ipcRenderer.on('ai-progress', handler)
    return () => window.electron.ipcRenderer.removeListener('ai-progress', handler)
  }, [])
  // Which key is in use (env vs. saved in the app) is resolved in the main
  // process — the renderer only ever sees a masked version of it.
  useEffect(() => {
    let cancelled = false
    window.api.getAiSettings().then((loaded) => {
      if (!cancelled) setAiSettings(loaded)
    })
    return () => {
      cancelled = true
    }
  }, [])
  // Capture → single API call. No webview, no DOM scraping: the screenshot
  // goes straight to a vision model, falling back to local OCR when no key
  // is configured.
  const captureAndAnswer = async () => {
    if (isCapturing) return
    setIsCapturing(true)
    setAiResult(null)
    try {
      setSearchStatus('Scanning screen...')
      const result = await window.api.captureAndAnswer()
      if (result?.preview) setCapturedImage(result.preview)
      if (result?.error) {
        setSearchStatus('error: ' + result.error)
        return
      }
      setAiResult(result)
      setSearchStatus(null)
    } catch (error) {
      console.error('AI answer failed:', error)
      setSearchStatus('error: ' + error.message)
    } finally {
      setIsCapturing(false)
    }
  }
  const captureAndSearch = async () => {
    if (isCapturing) return // ignore clicks while a capture/search is already running
    setIsCapturing(true)
    try {
      setSearchStatus('Scanning screen...')
      // Remount the webview with a fresh partition so this capture starts
      // with zero cookies/session history, then wait for the new instance's
      // webContents to actually be ready before handing it to the main process.
      const previousId = webviewRef.current?.getWebContentsId()
      captureCounterRef.current += 1
      const freshKey = `lens-${captureCounterRef.current}`
      setWebviewKey(freshKey)
      const contentsId = await waitForWebviewReady(previousId)
      if (!contentsId) {
        setSearchStatus('error: Could not prepare a fresh browser session')
        return
      }
      // Single guarded main-process call: capture (app hides itself during
      // this, so it's never in frame) → upload → search, all under one lock
      // so an overlapping trigger can't interleave with it.
      const result = await window.electron.ipcRenderer.invoke('capture-and-search', contentsId)
      if (result?.preview) setCapturedImage(result.preview)
      setSearchStatus(result?.error ? 'error: ' + result.error : null)
    } catch (error) {
      console.error('Screenshot capture failed:', error)
    } finally {
      setIsCapturing(false)
    }
  }
  // Polls until the webview ref's contentsId actually changes to a new one
  // (not just "any truthy id") — right after setWebviewKey, React hasn't
  // re-rendered yet, so the ref briefly still points at the *old* (soon to
  // be destroyed) webview, which would otherwise look falsely "ready".
  const waitForWebviewReady = async (previousId) => {
    for (let i = 0; i < 50; i++) {
      const wv = webviewRef.current
      if (wv) {
        try {
          const id = wv.getWebContentsId()
          if (id && id !== previousId) return id
        } catch {
          // not attached yet
        }
      }
      await new Promise((r) => setTimeout(r, 100))
    }
    return null
  }
  // Both the toolbar button and the global shortcut go through here so the
  // selected mode decides which pipeline runs.
  const runCapture = () => (searchMode === 'ai' ? captureAndAnswer() : captureAndSearch())
  // The main process detects a quick double-tap of "S" globally and asks us
  // to run the same flow as clicking the button. A ref avoids re-subscribing
  // (and avoids a stale closure over isCapturing) on every render. The ref is
  // updated in an effect, not during render, per the rules of hooks.
  const captureAndSearchRef = useRef(runCapture)
  useEffect(() => {
    captureAndSearchRef.current = runCapture
  })
  useEffect(() => {
    const handler = () => captureAndSearchRef.current()
    window.electron.ipcRenderer.on('trigger-capture', handler)
    return () => window.electron.ipcRenderer.removeListener('trigger-capture', handler)
  }, [])
  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <div className="brand__mark">🛡️</div>
          <div className="brand__text">
            <div className="brand__name">Defender Pro</div>
            {/* Live state as quiet metadata, so the user can see at a glance
                what's on without the controls shouting it twice. */}
            <div className="brand__meta">
              <span className="chip chip--accent">
                {searchMode === 'ai' ? '🛡️ Deep scan' : '🔎 Web scan'}
              </span>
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
          {/* Quick-access toolbar: capture + mode + hide, grouped into one
              pill (same look/feel as the tab switcher) instead of separate
              floating buttons with captions that collided. Shortcuts live in
              an in-app tooltip (not the native `title` one, which lingered on
              screen after the window hid).
              "Invisible to share" is intentionally NOT mirrored here — it
              stays Settings-only so a stray click can't turn off screen-share
              protection mid-call. */}
          {activeTab === 'home' && (
            <div className="pill">
              <ToolbarIconButton
                onClick={runCapture}
                disabled={isCapturing}
                title={
                  isCapturing
                    ? 'Scanning…'
                    : `Scan screen — ${searchMode === 'ai' ? 'deep scan' : 'web scan'} (Ctrl+Alt+S)`
                }
                icon={isCapturing ? '⏳' : '🔍'}
                variant="go"
              />
              <span className="pill__divider" />
              {/* Switches which pipeline the capture button runs: a direct
                  model call, or the original Lens browser automation. */}
              <ToolbarIconButton
                onClick={() => setSearchMode(searchMode === 'ai' ? 'lens' : 'ai')}
                disabled={isCapturing}
                title={`Mode: ${searchMode === 'ai' ? 'deep scan — click for web scan' : 'web scan — click for deep scan'}`}
                icon={searchMode === 'ai' ? '🛡️' : '🌐'}
                variant="on"
              />
              <span className="pill__divider" />
              <ToolbarIconButton
                onClick={hideHandle}
                title="Hide window (Ctrl+Shift+H)"
                icon="🫥"
                variant="danger"
              />
            </div>
          )}
          <div className="pill">
            {[
              { id: 'home', label: '🛡️ Protection' },
              { id: 'settings', label: '⚙️ Settings' }
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`seg${activeTab === tab.id ? ' seg--active' : ''}`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
      </header>
      {/* Home tab */}
      {activeTab === 'home' && (
        <div className="app__body">
          {/* Thin status strip — only shown while/after a capture actually
              reports something, not left floating with nothing to say. */}
          {searchStatus && (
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
          {searchMode === 'ai' ? (
            <AnswerPanel
              result={aiResult}
              isCapturing={isCapturing}
              ready={aiSettings?.ready}
              onOpenSettings={() => setActiveTab('settings')}
            />
          ) : (
            <webview
              key={webviewKey}
              // eslint-disable-next-line react/no-unknown-property -- Electron-specific <webview> attribute
              partition={webviewKey}
              ref={webviewRef}
              src="https://www.google.com"
              className="webview"
            />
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
                onClick={toggleCaptureHandle}
              />
              <ToggleRow
                label="Always on top"
                hint="Keeps the app from slipping behind other windows."
                on={alwaysOnTop}
                onClick={toggleAlwaysOnTopHandle}
              />
              <button className="btn btn--danger btn--block" onClick={hideHandle}>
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

// Icon-only button for the header toolbar pill. The shortcut/description is
// shown in an in-app tooltip (see `Tooltip`) rather than a caption label,
// which is what caused the cramped, overlapping text.
// eslint-disable-next-line react/prop-types -- no prop-types dependency in this small app
function ToolbarIconButton({ onClick, disabled, icon, title, variant }) {
  return (
    <Tooltip text={title}>
      <button
        className={`icon-btn${variant ? ` icon-btn--${variant}` : ''}`}
        onClick={onClick}
        disabled={disabled}
      >
        {icon}
      </button>
    </Tooltip>
  )
}

// In-app replacement for the native `title` tooltip. A native tooltip is an
// OS-level window that is NOT part of this app's window, so it kept floating
// on screen after "Hide window" (and showed up in captures, defeating the
// screen-share protection). This one is plain DOM inside the window, so it
// hides with it. Hover state lives here, on the wrapper, so it still works
// (and clears) when the wrapped control is disabled mid-hover.
// eslint-disable-next-line react/prop-types -- no prop-types dependency in this small app
function Tooltip({ text, children }) {
  const [visible, setVisible] = useState(false)
  const tipRef = useRef(null)
  // The toolbar sits near the right edge, so a centered tooltip can run past
  // the window (body is overflow:hidden, so it would just get clipped).
  // Measure once shown and nudge it back inside.
  useLayoutEffect(() => {
    const el = tipRef.current
    if (!el) return
    el.style.transform = 'translateX(-50%)'
    const margin = 8
    const rect = el.getBoundingClientRect()
    const overflowRight = rect.right - (window.innerWidth - margin)
    const overflowLeft = margin - rect.left
    const shift = overflowRight > 0 ? -overflowRight : overflowLeft > 0 ? overflowLeft : 0
    if (shift) el.style.transform = `translateX(calc(-50% + ${shift}px))`
  }, [visible, text])
  // Leaving the window (or losing focus, e.g. the window hiding itself before
  // a capture) never fires mouseleave on the element, which would strand the
  // tooltip on screen.
  useEffect(() => {
    const hide = () => setVisible(false)
    window.addEventListener('blur', hide)
    document.addEventListener('mouseleave', hide)
    document.addEventListener('visibilitychange', hide)
    return () => {
      window.removeEventListener('blur', hide)
      document.removeEventListener('mouseleave', hide)
      document.removeEventListener('visibilitychange', hide)
    }
  }, [])
  return (
    <span
      className="tooltip-anchor"
      onMouseEnter={() => setVisible(true)}
      onMouseLeave={() => setVisible(false)}
      onMouseDown={() => setVisible(false)}
    >
      {children}
      {visible && text && (
        <span ref={tipRef} role="tooltip" className="tooltip">
          {text}
        </span>
      )}
    </span>
  )
}

// Grouped settings card with a title and short description above its content.
// eslint-disable-next-line react/prop-types -- no prop-types dependency in this small app
function Section({ title, icon, description, children }) {
  return (
    <section className="card">
      <div>
        <h2 className="card__title">
          {icon && <span>{icon}</span>}
          {title}
        </h2>
        {description && <p className="card__desc">{description}</p>}
      </div>
      <div className="card__body">{children}</div>
    </section>
  )
}

// Settings row whose state is an on/off switch, so "is this on?" is readable
// at a glance instead of being spelled out in a button label.
// eslint-disable-next-line react/prop-types -- no prop-types dependency in this small app
function ToggleRow({ label, hint, on, onClick }) {
  return (
    <div className="row">
      <div>
        <div className="row__label">{label}</div>
        {hint && <div className="row__hint">{hint}</div>}
      </div>
      <button
        className={`switch${on ? ' switch--on' : ''}`}
        role="switch"
        aria-checked={on}
        aria-label={label}
        onClick={onClick}
      />
    </div>
  )
}

// Read-only reference row: what the shortcut does, and the keys for it.
/* eslint-disable-next-line react/prop-types -- no prop-types dependency in this small app */
function ShortcutRow({ label, keys }) {
  return (
    <div className="row">
      <div className="row__label">{label}</div>
      <span className="kbd">
        {/* eslint-disable-next-line react/prop-types -- same, for the nested access */}
        {keys.map((k) => (
          <span key={k}>{k}</span>
        ))}
      </span>
    </div>
  )
}

/* eslint-disable react/prop-types -- no prop-types dependency in this small app */
// Shows the model's answer (or, without an API key, the OCR'd screen text).
function AnswerPanel({ result, isCapturing, ready, onOpenSettings }) {
  const sourceLabel = {
    vision: '🤖 Answered from the screenshot',
    'ocr+llm': '🔤 Answered from OCR text',
    // OCR-only happens both without a key and when the provider is unreachable.
    ocr: result?.needsKey ? '🔤 OCR only — no API key' : '🔤 OCR only — provider unavailable'
  }
  return (
    <div className="panel">
      {!result && (
        <div className="empty">
          {isCapturing ? (
            <>
              <span className="spinner" />
              <div className="empty__title">Scanning…</div>
              <p className="empty__text">Analysing the current screen.</p>
            </>
          ) : (
            <>
              <div className="empty__icon">🛡️</div>
              <div className="empty__title">Deep scan ready</div>
              <p className="empty__text">
                Scan the current screen and get the question on it answered in one API call — no
                browser automation.
              </p>
              <span className="kbd">
                <span>Ctrl</span>
                <span>Alt</span>
                <span>S</span>
              </span>
              {ready === false && (
                <p className="empty__text notice--warn">
                  No API key set — captures fall back to local OCR and just show the text read from
                  your screen.{' '}
                  <button className="link-btn" onClick={onOpenSettings}>
                    Set up a free provider
                  </button>
                </p>
              )}
            </>
          )}
        </div>
      )}
      {result && (
        <>
          <div className="panel__meta">
            <span>{sourceLabel[result.source] || 'Result'}</span>
            {result.model && <span>· {result.model}</span>}
          </div>
          <div className="card__body">
            {result.note && <div className="notice notice--warn">{result.note}</div>}
            {result.answer && <div className="panel__answer">{result.answer}</div>}
            {result.ocrText && (
              <details className="panel__ocr">
                <summary>Text read from screen</summary>
                <pre>{result.ocrText}</pre>
              </details>
            )}
          </div>
        </>
      )}
    </div>
  )
}

// The two editable prompts: the instruction sent with the screenshot in AI
// mode, and the text typed into Google's search box in Lens mode (which used
// to be hardcoded as "answer please"). Both are stored by the main process
// and fall back to the built-in defaults when cleared.
function PromptsSection({ settings, onSaved }) {
  // null means "untouched", so the fields show whatever the main process
  // reports once settings load, without an effect to seed them.
  const [aiInput, setAiInput] = useState(null)
  const [lensInput, setLensInput] = useState(null)
  const [saveState, setSaveState] = useState(null)
  const defaults = settings?.promptDefaults ?? { ai: '', lens: '' }
  const saved = settings?.prompts ?? { ai: '', lens: '' }
  const ai = aiInput ?? saved.ai
  const lens = lensInput ?? saved.lens
  const dirty = ai !== saved.ai || lens !== saved.lens
  const save = async () => {
    setSaveState('Saving…')
    try {
      const next = await window.api.setAiSettings({ prompts: { ai, lens } })
      onSaved(next)
      setAiInput(null)
      setLensInput(null)
      setSaveState('Saved')
    } catch (error) {
      setSaveState('error: ' + error.message)
    }
  }
  // Only fills the fields — the change still has to be saved, so this can't
  // wipe a prompt with a stray click.
  const resetAll = () => {
    setAiInput(defaults.ai)
    setLensInput(defaults.lens)
    setSaveState(null)
  }
  return (
    <Section
      title="Prompts"
      icon="💬"
      description="What gets asked alongside your screenshot. Leave a field empty to restore its default."
    >
      <div className="field">
        <label className="field__label" htmlFor="prompt-ai">
          🛡️ Deep scan instruction
        </label>
        <textarea
          id="prompt-ai"
          className="input textarea"
          rows={3}
          value={ai}
          onChange={(e) => setAiInput(e.target.value)}
          placeholder={defaults.ai}
        />
        <div className="notice notice--muted">Sent to the model together with the screenshot.</div>
      </div>
      <div className="field">
        <label className="field__label" htmlFor="prompt-lens">
          🌐 Web scan search text
        </label>
        <input
          id="prompt-lens"
          className="input"
          type="text"
          value={lens}
          onChange={(e) => setLensInput(e.target.value)}
          placeholder={defaults.lens}
        />
        <div className="notice notice--muted">
          Typed into Google&apos;s search box and searched together with the uploaded image.
        </div>
      </div>
      <div className="btn-row">
        <button className="btn btn--primary" onClick={save} disabled={!settings || !dirty}>
          💾 Save
        </button>
        <button
          className="btn btn--ghost"
          onClick={resetAll}
          disabled={!settings || (ai === defaults.ai && lens === defaults.lens)}
        >
          ↩️ Reset to default
        </button>
      </div>
      {saveState && (
        <div className={`notice${saveState.startsWith('error') ? ' notice--error' : ''}`}>
          {saveState}
        </div>
      )}
    </Section>
  )
}

// Provider / API key / model settings. Keys are stored by the main process —
// this only ever displays the masked value it reports back.
function AiSettingsSection({ settings, onSaved }) {
  const [apiKey, setApiKey] = useState('')
  // null means "untouched", so these show whatever the main process reports
  // once settings load, without an effect to seed them.
  const [providerInput, setProviderInput] = useState(null)
  const [modelInput, setModelInput] = useState(null)
  const [saveState, setSaveState] = useState(null)
  const [testState, setTestState] = useState(null)
  const provider = providerInput ?? settings?.provider ?? ''
  const providerList = settings?.providers ?? []
  const selected = providerList.find((p) => p.id === provider)
  // Switching provider should show that provider's own default model rather
  // than carrying the previous provider's model into the field.
  const model = modelInput ?? (providerInput ? selected?.defaultModel : settings?.model) ?? ''
  const save = async () => {
    setSaveState('Saving…')
    setTestState(null)
    try {
      const next = await window.api.setAiSettings({ provider, apiKey, model })
      onSaved(next)
      setApiKey('') // never keep the raw key in renderer state
      setProviderInput(null)
      setModelInput(null)
      setSaveState('Saved')
    } catch (error) {
      setSaveState('error: ' + error.message)
    }
  }
  const test = async () => {
    setTestState('Testing…')
    const result = await window.api.testAiConnection()
    setTestState(result.ok ? '✅ ' + result.message : 'error: ' + result.error)
  }
  const statusText = !settings
    ? 'Loading…'
    : !settings.needsKey
      ? 'No key needed — runs locally.'
      : settings.ready
        ? `Key active (${settings.keySource === 'env' ? 'from environment' : 'saved in app'}): ${settings.maskedKey}`
        : 'No key — captures fall back to local OCR.'
  const statusOk = !settings || settings.ready || !settings.needsKey
  return (
    <Section
      title="Deep scan"
      icon="🛡️"
      description="Answers the captured screenshot with one API call instead of browser automation."
    >
      <div className={`notice ${statusOk ? 'notice--ok' : 'notice--warn'}`}>{statusText}</div>
      <div className="field">
        <label className="field__label" htmlFor="ai-provider">
          Provider
        </label>
        <select
          id="ai-provider"
          className="select"
          value={provider}
          onChange={(e) => {
            setProviderInput(e.target.value)
            setModelInput(null)
            setApiKey('')
          }}
        >
          {providerList.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
        {selected && (
          <div className="notice notice--muted">
            {selected.free}
            {selected.keyUrl && (
              <>
                {' '}
                <button className="link-btn" onClick={() => window.open(selected.keyUrl, '_blank')}>
                  {selected.needsKey ? 'Get a key' : 'Install'}
                </button>
              </>
            )}
          </div>
        )}
      </div>
      {selected?.needsKey !== false && (
        <div className="field">
          <label className="field__label" htmlFor="ai-key">
            API key
          </label>
          <input
            id="ai-key"
            className="input"
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={settings?.ready ? 'Replace API key' : 'Paste API key'}
          />
        </div>
      )}
      <div className="field">
        <label className="field__label" htmlFor="ai-model">
          Model
        </label>
        <input
          id="ai-model"
          className="input"
          type="text"
          value={model}
          onChange={(e) => setModelInput(e.target.value)}
          placeholder={selected?.defaultModel || 'model'}
        />
      </div>
      <div className="btn-row">
        <button className="btn btn--primary" onClick={save}>
          💾 Save
        </button>
        <button className="btn btn--ghost" onClick={test} disabled={!settings?.ready}>
          🔌 Test
        </button>
      </div>
      {(saveState || testState) && (
        <div
          className={`notice${(testState || saveState).startsWith('error') ? ' notice--error' : ''}`}
        >
          {testState || saveState}
        </div>
      )}
      <div className="notice notice--muted">
        Clearing the key field and saving falls back to the provider&apos;s environment variable
        (e.g. GEMINI_API_KEY, or MAIN_VITE_GEMINI_API_KEY in a .env file).
      </div>
    </Section>
  )
}

export default App
