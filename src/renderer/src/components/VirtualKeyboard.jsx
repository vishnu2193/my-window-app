import { memo, useCallback, useEffect, useState } from 'react'

// On-screen QWERTY layout. The last row holds the three "action" keys
// (space / backspace / search) instead of real letters.
const ROWS = [
  ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
  ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'],
  ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L'],
  ['Z', 'X', 'C', 'V', 'B', 'N', 'M'],
  ['SPACE', 'BACKSPACE', 'SEARCH']
]

const KEY_LABELS = { SPACE: '␣', BACKSPACE: '⌫', SEARCH: '🔎 Go' }

// Clamps a row/col pair to a real key — rows have different lengths, so
// moving straight up/down from e.g. the last key of "1234567890" needs to
// land on the nearest key in the shorter row below it, not fall off the end.
function clampPosition(row, col) {
  const clampedRow = Math.max(0, Math.min(ROWS.length - 1, row))
  const clampedCol = Math.max(0, Math.min(ROWS[clampedRow].length - 1, col))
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
  onClose
}) {
  const [pos, setPos] = useState({ row: 1, col: 0 }) // starts highlighted on "Q"

  const pressKey = useCallback(
    (key) => {
      if (key === 'SPACE') onQueryChange(`${query} `)
      else if (key === 'BACKSPACE') onQueryChange(query.slice(0, -1))
      else if (key === 'SEARCH') onSearch(query)
      else onQueryChange(query + key)
    },
    [query, onQueryChange, onSearch]
  )

  // Listens globally (not just while the panel has DOM focus) so the arrow
  // keys work immediately after opening the keyboard without an extra click.
  useEffect(() => {
    const handler = (event) => {
      switch (event.key) {
        case 'ArrowUp':
          event.preventDefault()
          setPos((p) => clampPosition(p.row - 1, p.col))
          break
        case 'ArrowDown':
          event.preventDefault()
          setPos((p) => clampPosition(p.row + 1, p.col))
          break
        case 'ArrowLeft':
          event.preventDefault()
          setPos((p) => clampPosition(p.row, p.col - 1))
          break
        case 'ArrowRight':
          event.preventDefault()
          setPos((p) => clampPosition(p.row, p.col + 1))
          break
        case 'Enter':
          event.preventDefault()
          pressKey(ROWS[pos.row][pos.col])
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
  }, [pos, pressKey, onClose])

  return (
    <div className="vkeyboard">
      <div className="vkeyboard__bar">
        <div className="vkeyboard__query">{query || 'Arrows highlight · Enter types'}</div>
        {/* `aria-label`, not `title`: a native tooltip is an OS window that
            would outlive "Hide window" and show up in captures. */}
        <button className="icon-btn" aria-label="Close keyboard" onClick={onClose}>
          ✕
        </button>
      </div>
      <div className="vkeyboard__grid">
        {ROWS.map((row, r) => (
          <div className="vkeyboard__row" key={r}>
            {row.map((key, c) => (
              <button
                key={key}
                aria-label={key}
                className={`vkeyboard__key${
                  pos.row === r && pos.col === c ? ' vkeyboard__key--active' : ''
                }${key.length > 1 ? ' vkeyboard__key--wide' : ''}`}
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
      </div>
    </div>
  )
})
