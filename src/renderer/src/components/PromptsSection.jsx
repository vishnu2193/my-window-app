import { memo, useState } from 'react'
import { Section } from './Section'

/* eslint-disable react/prop-types -- no prop-types dependency in this small app */
// The two editable prompts: the instruction sent with the screenshot in AI
// mode, and the text typed into Google's search box in Lens mode (which used
// to be hardcoded as "answer please"). Both are stored by the main process
// and fall back to the built-in defaults when cleared.
// Memoized: `onSaved` is the setAiSettings state setter (stable by React's
// own guarantee), so with an unchanged `settings` this skips re-rendering
// when some other part of the Settings tab or a background capture's
// progress updates cause App to re-render.
export const PromptsSection = memo(function PromptsSection({ settings, onSaved }) {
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
})
