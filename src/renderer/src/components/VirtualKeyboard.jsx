import { memo, useCallback, useEffect, useRef, useState } from 'react'

// On-screen QWERTY layout. Backspace rides at the end of the number row and
// the last row holds the two "action" keys (space / search) instead of real
// letters — mirrors a typical mobile/secure-keyboard layout.
const ROWS = [
  ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', 'BACKSPACE'],
  ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'],
  ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L'],
  ['Z', 'X', 'C', 'V', 'B', 'N', 'M'],
  ['SPACE', 'SEARCH']
]

const KEY_LABELS = { SPACE: 'space', BACKSPACE: '⌫', SEARCH: 'Search →' }

// Clamps a row/col pair to a real key — rows have different lengths, so
// moving straight up/down from e.g. the last key of "1234567890" needs to
// land on the nearest key in the shorter row below it, not fall off the end.
// Row -1 is the suggestion strip (when there is one); arrowing up past the
// number row lands there instead of being clamped away.
function clampPosition(row, col, suggestionCount) {
  const minRow = suggestionCount > 0 ? -1 : 0
  const clampedRow = Math.max(minRow, Math.min(ROWS.length - 1, row))
  const rowLength = clampedRow === -1 ? suggestionCount : ROWS[clampedRow].length
  const clampedCol = Math.max(0, Math.min(rowLength - 1, col))
  return { row: clampedRow, col: clampedCol }
}

// A fully keyboard-navigable (and clickable) on-screen keyboard: arrow keys
// move the active-key highlight, Enter "presses" whatever is highlighted,
// and the typed text drives a plain Google search once "Search" is pressed.
/* eslint-disable react/prop-types -- no prop-types dependency in this small app */
export const VirtualKeyboard = memo(function VirtualKeyboard({
  query,
  onQueryChange,
  onSearch,
  onClose,
  suggestions = [],
  onSuggestionSelect
}) {
  const [pos, setPos] = useState({ row: 1, col: 0 }) // starts highlighted on "Q"
  const suggestionsRef = useRef(null)

  // Re-clamps the highlight whenever the suggestion list changes shape — not
  // just when it empties out. Without this, typing more letters can replace
  // a long suggestion list with a shorter one while the highlight is still
  // sitting on a now out-of-range index, so arrows/Enter silently do nothing
  // until the user nudges the highlight again.
  useEffect(() => {
    setPos((p) => clampPosition(p.row, p.col, suggestions.length))
  }, [suggestions.length])

  // Keeps the highlighted chip scrolled into view — the strip holds more
  // suggestions than fit in the panel's width, and moving the highlight with
  // arrow keys doesn't move the scroll position on its own.
  useEffect(() => {
    if (pos.row !== -1) return
    suggestionsRef.current?.children[pos.col]?.scrollIntoView({
      block: 'nearest',
      inline: 'nearest'
    })
  }, [pos.row, pos.col])

  const pressKey = useCallback(
    (key) => {
      if (key === 'SPACE') onQueryChange(`${query} `)
      else if (key === 'BACKSPACE') onQueryChange(query.slice(0, -1))
      else if (key === 'SEARCH') onSearch(query)
      else onQueryChange(query + key)
    },
    [query, onQueryChange, onSearch]
  )

  // Enter (or clicking the active key) acts on whatever is highlighted,
  // which is either a suggestion chip or a regular key.
  const pressActive = useCallback(() => {
    if (pos.row === -1) {
      if (suggestions[pos.col]) onSuggestionSelect(suggestions[pos.col])
    } else {
      pressKey(ROWS[pos.row][pos.col])
    }
  }, [pos, suggestions, onSuggestionSelect, pressKey])

  // Listens globally (not just while the panel has DOM focus) so the arrow
  // keys work immediately after opening the keyboard without an extra click.
  useEffect(() => {
    const handler = (event) => {
      switch (event.key) {
        case 'ArrowUp':
          event.preventDefault()
          setPos((p) => clampPosition(p.row - 1, p.col, suggestions.length))
          break
        case 'ArrowDown':
          event.preventDefault()
          setPos((p) => clampPosition(p.row + 1, p.col, suggestions.length))
          break
        case 'ArrowLeft':
          event.preventDefault()
          setPos((p) => clampPosition(p.row, p.col - 1, suggestions.length))
          break
        case 'ArrowRight':
          event.preventDefault()
          setPos((p) => clampPosition(p.row, p.col + 1, suggestions.length))
          break
        case 'Enter':
          event.preventDefault()
          pressActive()
          break
        case 'Escape':
          event.preventDefault()
          onClose()
          break
        default:
          break
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [pressActive, onClose, suggestions.length])

  return (
    <div className="vkeyboard">
      {/* Decorative drag-handle grip, purely visual (matches the familiar
          sheet/panel affordance) — the panel isn't actually draggable. */}
      <div className="vkeyboard__grip" />
      <div className="vkeyboard__bar">
        <div className="vkeyboard__query">{query || 'Arrows highlight · Enter types'}</div>
        {/* `aria-label`, not `title`: a native tooltip is an OS window that
            would outlive "Hide window" and show up in captures. Hiding keeps
            the typing session alive — a small button in the bottom-right
            corner brings this panel straight back. */}
        <button className="vkeyboard__hide" aria-label="Hide keyboard" onClick={onClose}>
          Hide keyboard <span className="vkeyboard__hide-chevron">⌄</span>
        </button>
      </div>
      {/* Mirrors Google's own autocomplete dropdown as tappable chips, so a
          suggestion can be picked (filling + searching instantly) instead of
          typing the rest of the word out — the same shortcut Gboard offers. */}
      {suggestions.length > 0 && (
        <div className="vkeyboard__suggestions" ref={suggestionsRef}>
          {suggestions.map((suggestion, i) => (
            <button
              key={`${i}-${suggestion}`}
              className={`vkeyboard__suggestion${
                pos.row === -1 && pos.col === i ? ' vkeyboard__key--active' : ''
              }`}
              onClick={() => {
                setPos({ row: -1, col: i })
                onSuggestionSelect(suggestion)
              }}
            >
              {suggestion}
            </button>
          ))}
        </div>
      )}
      <div className="vkeyboard__grid">
        {ROWS.slice(0, -1).map((row, r) => (
          <div className="vkeyboard__row" key={r}>
            {row.map((key, c) => (
              <button
                key={key}
                aria-label={key}
                className={`vkeyboard__key${
                  pos.row === r && pos.col === c ? ' vkeyboard__key--active' : ''
                }${key === 'BACKSPACE' ? ' vkeyboard__key--wide' : ''}`}
                onClick={() => {
                  setPos({ row: r, col: c })
                  pressKey(key)
                }}
              >
                {KEY_LABELS[key] ?? key}
              </button>
            ))}
          </div>
        ))}
        {/* Bottom action row: "123"/🌐 are decorative placeholders (layout
            switching isn't implemented), space is a wide real key, and
            Search is styled as the primary action button. */}
        <div className="vkeyboard__row vkeyboard__row--actions">
          <button
            className="vkeyboard__key vkeyboard__key--mini"
            disabled
            title="Not available yet"
          >
            123
          </button>
          <button
            className="vkeyboard__key vkeyboard__key--mini"
            disabled
            title="Not available yet"
          >
            🌐
          </button>
          <button
            aria-label="SPACE"
            className={`vkeyboard__key vkeyboard__key--space${
              pos.row === ROWS.length - 1 && pos.col === 0 ? ' vkeyboard__key--active' : ''
            }`}
            onClick={() => {
              setPos({ row: ROWS.length - 1, col: 0 })
              pressKey('SPACE')
            }}
          >
            {KEY_LABELS.SPACE}
          </button>
          <button
            aria-label="SEARCH"
            className={`vkeyboard__key vkeyboard__key--search${
              pos.row === ROWS.length - 1 && pos.col === 1 ? ' vkeyboard__key--active' : ''
            }`}
            onClick={() => {
              setPos({ row: ROWS.length - 1, col: 1 })
              pressKey('SEARCH')
            }}
          >
            {KEY_LABELS.SEARCH}
          </button>
        </div>
      </div>
    </div>
  )
})
