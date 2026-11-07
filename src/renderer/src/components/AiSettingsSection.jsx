import { memo, useState } from 'react'
import { Section } from './Section'

/* eslint-disable react/prop-types -- no prop-types dependency in this small app */
// Provider / API key / model settings. Keys are stored by the main process —
// this only ever displays the masked value it reports back.
// Memoized for the same reason as PromptsSection: `onSaved` is a stable
// state setter, so this only needs to re-render when `settings` actually
// changes.
export const AiSettingsSection = memo(function AiSettingsSection({ settings, onSaved }) {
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
})
