import { memo } from 'react'

/* eslint-disable react/prop-types -- no prop-types dependency in this small app */
// Shows the model's answer (or, without an API key, the OCR'd screen text).
// Memoized: while a capture is running, App re-renders on every progress
// message (a separate status strip, not this panel) but this panel's own
// props (result/isCapturing/ready/onOpenSettings) stay the same for the
// whole run, so there's nothing here worth re-rendering for each message.
export const AnswerPanel = memo(function AnswerPanel({
  result,
  isCapturing,
  ready,
  onOpenSettings
}) {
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
})
