import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'

// Where an assistant bubble's answer came from, shown as a small footnote so
// an OCR-only fallback is never mistaken for a real model answer.
const SOURCE_LABELS = {
  vision: '🤖 from screenshot',
  'ocr+llm': '🔤 from OCR text',
  ocr: '🔤 OCR only',
  chat: '💬 chat'
}

/* eslint-disable react/prop-types -- no prop-types dependency in this small app */
// WhatsApp-style conversation view for AI mode: user messages on the right,
// answers on the left, a composer at the bottom, and screenshots (Ctrl+Alt+S)
// appearing inline as image attachments on a user bubble.
export const ChatPanel = memo(function ChatPanel({
  messages,
  isBusy,
  statusText,
  ready,
  onSend,
  onCapture,
  onClear,
  onOpenSettings
}) {
  const [draft, setDraft] = useState('')
  const listRef = useRef(null)
  const inputRef = useRef(null)

  // Pin to the newest message. useLayoutEffect so the jump happens before
  // paint — with a plain effect the previous scroll position flashes first.
  useLayoutEffect(() => {
    const list = listRef.current
    if (list) list.scrollTop = list.scrollHeight
  }, [messages, isBusy])

  // A capture triggered by the global shortcut leaves focus wherever it was;
  // putting it back on the composer means you can keep typing follow-ups.
  useEffect(() => {
    if (!isBusy) inputRef.current?.focus()
  }, [isBusy])

  const submit = () => {
    const text = draft.trim()
    if (!text || isBusy) return
    setDraft('')
    onSend(text)
  }

  return (
    <div className="chat">
      <div className="chat__list" ref={listRef}>
        {messages.length === 0 && (
          <div className="empty">
            <div className="empty__icon">💬</div>
            <div className="empty__title">Ask anything</div>
            <p className="empty__text">
              Type a question below, or press the shortcut to add the current screen to the
              conversation and have it answered.
            </p>
            <span className="kbd">
              <span>Ctrl</span>
              <span>Alt</span>
              <span>S</span>
            </span>
            {ready === false && (
              <p className="empty__text notice--warn">
                No API key set — add one to chat and get screenshots answered.{' '}
                <button className="link-btn" onClick={onOpenSettings}>
                  Set up a free provider
                </button>
              </p>
            )}
          </div>
        )}
        {messages.map((message) => (
          <div
            key={message.id}
            className={`bubble bubble--${message.role}${message.isError ? ' bubble--error' : ''}`}
          >
            {message.image && (
              <img src={message.image} alt="Captured screen" className="bubble__image" />
            )}
            {message.content && <div className="bubble__text">{message.content}</div>}
            {message.ocrText && (
              <details className="bubble__ocr">
                <summary>Text read from screen</summary>
                <pre>{message.ocrText}</pre>
              </details>
            )}
            <div className="bubble__meta">
              {message.role === 'assistant' && SOURCE_LABELS[message.source] && (
                <span>{SOURCE_LABELS[message.source]}</span>
              )}
              {message.model && <span>· {message.model}</span>}
              <span className="bubble__time">{message.time}</span>
            </div>
          </div>
        ))}
        {isBusy && (
          <div className="bubble bubble--assistant bubble--typing">
            <span className="spinner" />
            <span className="bubble__text">{statusText || 'Thinking…'}</span>
          </div>
        )}
      </div>
      <div className="chat__composer">
        <button
          className="icon-btn icon-btn--go"
          onClick={onCapture}
          disabled={isBusy}
          aria-label="Add the current screen to the conversation (Ctrl+Alt+S)"
        >
          📷
        </button>
        <input
          ref={inputRef}
          className="chat__input"
          value={draft}
          placeholder="Type a message…"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              submit()
            }
          }}
        />
        {messages.length > 0 && (
          <button
            className="icon-btn"
            onClick={onClear}
            disabled={isBusy}
            aria-label="Clear the conversation"
          >
            🗑️
          </button>
        )}
        <button
          className="icon-btn icon-btn--on"
          onClick={submit}
          disabled={isBusy || !draft.trim()}
          aria-label="Send message"
        >
          ➤
        </button>
      </div>
    </div>
  )
})
