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

// How long the fade-out transition runs before the parent is actually told
// to close/search/select — keeps the overlay from vanishing mid-animation.
const FADE_MS = 220

// Clamps a row/col pair to a real key — rows have different lengths, so
// moving straight up/down from e.g. the last key of "1234567890" needs to
// land on the nearest key in the shorter row below it, not fall off the end.
// Suggestions are a vertical list, so each one gets its own single-column
// "row" at a negative index (row -1 is the last/bottom suggestion, right
// above the keyboard; row -suggestionCount is the first/top one) — that's
// what lets Up/Down walk through every suggestion one at a time instead of
// only ever reaching a single fixed slot. `sourceLength` is how many
// columns the row being moved *from* has — needed to land on the bottom
// row correctly (see below), since that row only has two real stops.
function clampPosition(row, col, suggestionCount, sourceLength = 1) {
  const minRow = suggestionCount > 0 ? -suggestionCount : 0
  const clampedRow = Math.max(minRow, Math.min(ROWS.length - 1, row))
  if (clampedRow < 0) return { row: clampedRow, col: 0 }
  const rowLength = ROWS[clampedRow].length
  // The bottom row is just a wide Space key (col 0) and a much narrower
  // Search button (col 1) — reusing the same raw column *index* from a
  // much wider row above would clamp almost any column greater than 0
  // straight onto Search, skipping Space entirely (e.g. arrowing down from
  // anywhere but the very first letter always "jumped" to Search). Map the
  // column proportionally — how far across the row above it actually was —
  // instead, so only landing near the row's right edge reaches Search.
  const targetCol =
    clampedRow === ROWS.length - 1 && sourceLength > 1
      ? col / (sourceLength - 1) > 0.8
        ? 1
        : 0
      : col
  const clampedCol = Math.max(0, Math.min(rowLength - 1, targetCol))
  return { row: clampedRow, col: clampedCol }
}

// Converts a negative `pos.row` into the suggestion it refers to. `pos` is
// `null` while nothing has been arrow-navigated to yet (see `pos` state
// below), so that has no suggestion either.
function suggestionAt(pos, suggestions) {
  if (!pos || pos.row >= 0) return undefined
  return suggestions[pos.row + suggestions.length]
}

// Where Up/Down/Left/Right should land the very first time one is pressed,
// i.e. while `pos` is still `null` — picks the row closest to the direction
// being pressed (the nearest suggestion for Up, the top keyboard row
// otherwise) instead of resuming from whatever row happened to be last.
function startPosition(key, suggestionCount) {
  if (key === 'ArrowUp' && suggestionCount > 0) return { row: -1, col: 0 }
  return { row: 0, col: 0 }
}

// The search field is a multi-line <textarea> (so long queries wrap and
// grow instead of scrolling sideways, see its own effect below) — which
// means Up/Down can mean two different things: move the caret to a
// wrapped line above/below (there's text left to edit there), or escape
// the field to arrow-navigate suggestions/keyboard keys. Telling these
// apart needs to know which *visual* line the caret is actually on, which
// a plain <textarea> has no API for — so this measures it the same way
// caret-position libraries do: clone the field's exact text-wrapping
// styles onto a hidden off-screen div, drop the text up to the caret into
// it, and see how many lines that took.
let caretMirror = null
const MIRROR_STYLE_PROPS = [
  'boxSizing',
  'width',
  'paddingTop',
  'paddingRight',
  'paddingBottom',
  'paddingLeft',
  'borderTopWidth',
  'borderRightWidth',
  'borderBottomWidth',
  'borderLeftWidth',
  'fontFamily',
  'fontSize',
  'fontWeight',
  'fontStyle',
  'letterSpacing',
  'lineHeight'
]

function getCaretLine(textarea) {
  if (!caretMirror) {
    caretMirror = document.createElement('div')
    caretMirror.style.position = 'fixed'
    caretMirror.style.visibility = 'hidden'
    caretMirror.style.top = '0'
    caretMirror.style.left = '-9999px'
    caretMirror.style.whiteSpace = 'pre-wrap'
    caretMirror.style.wordBreak = 'break-word'
    document.body.appendChild(caretMirror)
  }
  const style = window.getComputedStyle(textarea)
  for (const prop of MIRROR_STYLE_PROPS) caretMirror.style[prop] = style[prop]
  const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2

  caretMirror.textContent = textarea.value.slice(0, textarea.selectionStart) || '\u200b'
  const line = Math.max(0, Math.round(caretMirror.scrollHeight / lineHeight) - 1)

  caretMirror.textContent = textarea.value || '\u200b'
  const lines = Math.max(1, Math.round(caretMirror.scrollHeight / lineHeight))

  return { line, lines }
}

// Spotlight-style focused search overlay: tapping/focusing the search field
// hides the embedded Google page (done by the caller, see App.jsx) and
// shows this modal instead — a centered glass card for the field and
// suggestions, floating directly over whatever is behind this (transparent,
// always-on-top) app window, with the on-screen keyboard docked separately
// below it. Selecting a suggestion or pressing Search fades the whole
// thing back out and hands control back to the embedded page, which is
// exactly where the actual navigation happens.
/* eslint-disable react/prop-types -- no prop-types dependency in this small app */
export const VirtualKeyboard = memo(function VirtualKeyboard({
  query,
  onQueryChange,
  onSearch,
  onClose,
  suggestions = [],
  onSuggestionSelect
}) {
  // `null` means nothing is highlighted — the real input below still has
  // normal keyboard focus and Enter means "search", exactly like typing
  // into any other search box. Pressing an arrow key (or clicking a
  // suggestion/key directly) moves this to a real `{row, col}`, and *that*
  // is what makes Enter act on the highlighted key/suggestion instead of
  // searching — see the Enter case below. Previously this defaulted to a
  // real position ("Q"), which both looked like something was selected
  // when nothing had actually been touched, and meant Enter would search
  // instead of pressing whatever key the user had arrowed onto, since the
  // real input never actually loses DOM focus while arrow-navigating.
  const [pos, setPos] = useState(null)
  // Drives the fade-in on mount and the fade-out right before the overlay
  // actually goes away — a plain conditional render has no transition to
  // play, so this two-step boolean is what makes `opacity` actually animate.
  const [visible, setVisible] = useState(false)
  const [closing, setClosing] = useState(false)
  const suggestionsRef = useRef(null)
  const inputRef = useRef(null)
  // Set by `pressKey` right before it calls `onQueryChange`, so the effect
  // below knows where the caret should end up once React actually commits
  // the new `query` text — a plain state update alone doesn't move it, so
  // without this, pressing an on-screen key while editing in the *middle*
  // of existing text would insert correctly but then silently jump the
  // caret to the end on the next press, making typing look like it was
  // always appending instead of continuing from where it was.
  const caretTargetRef = useRef(null)

  useEffect(() => {
    const id = requestAnimationFrame(() => setVisible(true))
    return () => cancelAnimationFrame(id)
  }, [])

  // The overlay opens because the search field was tapped/focused — put
  // real keyboard focus there immediately so typing works without an extra
  // click, same as a native search sheet.
  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  // Grows the search field to fit long queries (like Google's own search
  // box) instead of leaving it a fixed single line that just scrolls its
  // text sideways, hiding whatever was typed most recently. `rows={1}` plus
  // `overflow: hidden` (see the CSS) keeps it collapsed to one line for
  // short text; this resets the height to measure the *real* content height
  // on every keystroke, then grows to fit it.
  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [query])

  // Restores the caret to where `pressKey` says it should land after a
  // virtual-key press updates `query` — see `caretTargetRef` above. Typing
  // directly into the field never touches this ref, so it's a no-op then;
  // the browser already places the caret correctly on its own in that case.
  useEffect(() => {
    if (caretTargetRef.current == null) return
    const pos = caretTargetRef.current
    caretTargetRef.current = null
    inputRef.current?.setSelectionRange(pos, pos)
  }, [query])

  // Finishes the current typing session: plays the fade-out, then calls
  // whichever action actually ends it (close / search / pick a suggestion)
  // once the animation has had time to run.
  const requestClose = useCallback((action) => {
    setClosing(true)
    setTimeout(() => action?.(), FADE_MS)
  }, [])

  const handleCancel = useCallback(() => requestClose(onClose), [requestClose, onClose])
  const handleSearch = useCallback(
    () => requestClose(() => onSearch(query)),
    [requestClose, onSearch, query]
  )
  const handlePickSuggestion = useCallback(
    (text) => requestClose(() => onSuggestionSelect(text)),
    [requestClose, onSuggestionSelect]
  )

  // Re-clamps the highlight whenever the suggestion list changes shape — not
  // just when it empties out. Without this, typing more letters can replace
  // a long suggestion list with a shorter one while the highlight is still
  // sitting on a now out-of-range index, so arrows/Enter silently do nothing
  // until the user nudges the highlight again. Leaves `null` (nothing
  // highlighted) alone — there's nothing to re-clamp yet.
  useEffect(() => {
    setPos((p) => (p == null ? null : clampPosition(p.row, p.col, suggestions.length)))
  }, [suggestions.length])

  // Scrolls the list back to the top whenever its *content* changes (a new
  // batch of suggestions came in for the current query) rather than only
  // when nothing is highlighted — without this, manually scrolling down to
  // read earlier suggestions and then typing another character swaps in a
  // fresh top-of-list suggestion that stays scrolled out of view until the
  // list is scrolled back up by hand. Skipped while a suggestion is
  // currently arrow-highlighted — the effect below scrolls to that one
  // instead, and typing always drops the highlight back to `null` anyway
  // (see the input's `onChange` below), so this and that effect never
  // fight over the scroll position for the same suggestion list.
  useEffect(() => {
    if (pos && pos.row < 0) return
    suggestionsRef.current?.scrollTo({ top: 0 })
  }, [suggestions, pos])

  // Keeps the highlighted suggestion scrolled into view.
  useEffect(() => {
    if (!pos || pos.row >= 0) return
    const index = pos.row + suggestions.length
    suggestionsRef.current?.children[index]?.scrollIntoView({
      block: 'nearest',
      inline: 'nearest'
    })
  }, [pos, suggestions.length])

  // Inserts at (or replaces) whatever's currently selected in the real
  // field, rather than always appending to the very end — so pressing an
  // on-screen key after arrowing/clicking the caret into the *middle* of
  // existing text continues from there, the same as typing directly would.
  const pressKey = useCallback(
    (key) => {
      if (key === 'SEARCH') {
        handleSearch()
        return
      }
      const el = inputRef.current
      const start = el ? el.selectionStart : query.length
      const end = el ? el.selectionEnd : query.length
      if (key === 'BACKSPACE') {
        // A real selection (not just a caret) backspaces like deleting any
        // other selected text; otherwise it removes the one character
        // immediately before the caret, same as a physical Backspace key.
        const deleteStart = start === end ? Math.max(0, start - 1) : start
        caretTargetRef.current = deleteStart
        onQueryChange(query.slice(0, deleteStart) + query.slice(end))
        return
      }
      // The on-screen keys are labeled in uppercase (standard key-cap
      // styling, matches the physical-keyboard convention of printing
      // capital letters on the keys) but there's no Shift/Caps Lock here,
      // so what actually gets typed should default to lowercase the same
      // way a real keyboard does without Shift held — `.toLowerCase()` is
      // a no-op for digits/symbols, so this only affects the letter keys.
      const insert = key === 'SPACE' ? ' ' : key.toLowerCase()
      caretTargetRef.current = start + insert.length
      onQueryChange(query.slice(0, start) + insert + query.slice(end))
    },
    [query, onQueryChange, handleSearch]
  )

  // Enter (or clicking the active key) acts on whatever is highlighted,
  // which is either a suggestion or a regular key.
  const pressActive = useCallback(() => {
    const suggestion = suggestionAt(pos, suggestions)
    if (suggestion) handlePickSuggestion(suggestion)
    else if (pos && pos.row >= 0) pressKey(ROWS[pos.row][pos.col])
  }, [pos, suggestions, handlePickSuggestion, pressKey])

  // Listens globally (not just while the panel has DOM focus) so the arrow
  // keys work immediately after opening without an extra click, while still
  // letting Left/Right/Up/Down move the text caret normally when the real
  // search field is focused and there's somewhere for the caret to actually
  // go (see `targetIsInput` and `getCaretLine` below).
  useEffect(() => {
    const handler = (event) => {
      // The real input keeps DOM focus the whole time (so typing never
      // stops working while arrow-navigating), so `event.target` alone
      // can't tell "still just typing" apart from "arrowed onto a key".
      // Only let Left/Right fall through to the input's native caret
      // movement while nothing is highlighted yet (`pos == null`) —
      // otherwise every Left/Right would always hit this early return and
      // the highlight could never move off the first column it landed on.
      const targetIsInput = event.target === inputRef.current && pos == null
      switch (event.key) {
        case 'ArrowUp':
          // A wrapped-to-multiple-lines query (see the auto-grow effect
          // above) means Up can mean "edit the line above" instead of
          // "start navigating suggestions" — only treat it as the latter
          // once the caret is already on the field's topmost visual line,
          // same as how there'd be nothing left above it to edit either.
          if (targetIsInput && getCaretLine(event.target).line > 0) break
          event.preventDefault()
          setPos((p) => {
            if (p == null) return startPosition(event.key, suggestions.length)
            // When there's nothing left above to move onto — the topmost
            // suggestion if there are any, otherwise the keyboard's very
            // first row — clampPosition has nowhere further to go and just
            // returns the same row again. Treat that as "back out of the
            // list" and return to the search field instead of staying
            // stuck on that row forever.
            const next = clampPosition(p.row - 1, p.col, suggestions.length)
            return next.row === p.row ? null : next
          })
          break
        case 'ArrowDown': {
          if (targetIsInput) {
            const { line, lines } = getCaretLine(event.target)
            if (line < lines - 1) break
          }
          event.preventDefault()
          setPos((p) =>
            p == null
              ? startPosition(event.key, suggestions.length)
              : clampPosition(
                  p.row + 1,
                  p.col,
                  suggestions.length,
                  p.row >= 0 ? ROWS[p.row].length : 1
                )
          )
          break
        }
        case 'ArrowLeft':
          if (targetIsInput) break
          event.preventDefault()
          setPos((p) =>
            p == null
              ? startPosition(event.key, suggestions.length)
              : clampPosition(p.row, p.col - 1, suggestions.length)
          )
          break
        case 'ArrowRight':
          if (targetIsInput) break
          event.preventDefault()
          setPos((p) =>
            p == null
              ? startPosition(event.key, suggestions.length)
              : clampPosition(p.row, p.col + 1, suggestions.length)
          )
          break
        case 'Enter': {
          event.preventDefault()
          // Nothing highlighted (the common case: just typing normally,
          // then hitting Enter) means "search" — only treat Enter as
          // activating a specific key/suggestion once the user has
          // actually arrow-navigated to one. The real input never loses
          // DOM focus while arrow-navigating, so `targetIsInput` alone
          // can't tell these two cases apart.
          if (pos == null) handleSearch()
          else pressActive()
          break
        }
        case 'Tab': {
          // Tab on a highlighted suggestion fills the search field with it
          // (like typical autocomplete "tab to complete") instead of
          // running the search or moving focus elsewhere — lets the text
          // be edited further before actually searching. Only meaningful
          // while a suggestion (not a keyboard key) is highlighted; falls
          // through to normal Tab/focus behavior otherwise.
          const suggestion = suggestionAt(pos, suggestions)
          if (!suggestion) break
          event.preventDefault()
          onQueryChange(suggestion)
          setPos(null)
          break
        }
        case 'Escape':
          event.preventDefault()
          handleCancel()
          break
        default:
          break
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [pos, suggestions, pressActive, handleSearch, handleCancel, onQueryChange])

  return (
    <div
      className={`search-overlay${visible && !closing ? ' search-overlay--visible' : ''}${
        closing ? ' search-overlay--closing' : ''
      }`}
    >
      {/* Centered glass card — the search field and its suggestions live
          here, not spread across the full width/height of the overlay, so
          the backdrop around it stays visible as the dark/blue gradient
          rather than one flat color filling the screen. */}
      <div className="search-overlay__panel">
        <div className="search-overlay__bar">
          <button className="search-overlay__icon-btn" aria-label="Back" onClick={handleCancel}>
            ←
          </button>
          <div
            className={`search-overlay__field${pos == null ? ' search-overlay__field--active' : ''}`}
          >
            <span className="search-overlay__field-icon" aria-hidden="true">
              🔍
            </span>
            <textarea
              ref={inputRef}
              className="search-overlay__input"
              rows={1}
              value={query}
              onChange={(event) => {
                // Typing directly means "back to normal typing mode" — drop
                // any arrow-key highlight so Enter goes back to searching
                // instead of re-activating whatever key was last navigated
                // to.
                setPos(null)
                onQueryChange(event.target.value)
              }}
              onKeyDown={(event) => {
                // A <textarea> inserts a literal newline on Enter by
                // default; this is a single-line search field (Enter always
                // means "search" or "activate the highlighted key", handled
                // by the global keydown effect below), so block that here.
                if (event.key === 'Enter') event.preventDefault()
              }}
              onFocus={() => setPos(null)}
              placeholder="Search Google"
              aria-label="Search Google"
            />
            {query.length > 0 && (
              <button
                className="search-overlay__clear"
                aria-label="Clear search text"
                onClick={() => onQueryChange('')}
              >
                ✕
              </button>
            )}
          </div>
          <button className="search-overlay__cancel" onClick={handleCancel}>
            Cancel
          </button>
        </div>

        {/* Mirrors Google's own autocomplete dropdown as a scrollable list,
            so a suggestion can be picked (filling + searching instantly)
            instead of typing the rest of the word out. */}
        {suggestions.length > 0 && (
          <>
            <div className="search-overlay__suggestions-label">
              <span>Search suggestions</span>
              <span>Suggestions update as you type</span>
            </div>
            <div className="search-overlay__suggestions" ref={suggestionsRef}>
              {suggestions.map((suggestion, i) => (
                <button
                  key={`${i}-${suggestion}`}
                  className={`search-overlay__suggestion${
                    pos && pos.row < 0 && pos.row + suggestions.length === i
                      ? ' search-overlay__suggestion--active'
                      : ''
                  }`}
                  onClick={() => {
                    setPos({ row: i - suggestions.length, col: 0 })
                    handlePickSuggestion(suggestion)
                  }}
                >
                  <span className="search-overlay__suggestion-icon" aria-hidden="true">
                    🔍
                  </span>
                  <span className="search-overlay__suggestion-text">{suggestion}</span>
                  <span className="search-overlay__suggestion-insert" aria-hidden="true">
                    ↖
                  </span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      {/* Pushes the on-screen keyboard dock all the way to the bottom of
          the overlay, leaving the backdrop visible between it and the
          panel above instead of the two touching edge-to-edge. */}
      <div className="search-overlay__spacer" />

      <div className="search-overlay__keyboard">
        <div className="search-overlay__grid">
          {ROWS.slice(0, -1).map((row, r) => (
            <div className="search-overlay__row" key={r}>
              {row.map((key, c) => (
                <button
                  key={key}
                  aria-label={key}
                  className={`search-overlay__key${
                    pos && pos.row === r && pos.col === c ? ' search-overlay__key--active' : ''
                  }${key === 'BACKSPACE' ? ' search-overlay__key--wide' : ''}`}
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
          <div className="search-overlay__row search-overlay__row--actions">
            <button
              className="search-overlay__key search-overlay__key--mini"
              disabled
              title="Not available yet"
            >
              123
            </button>
            <button
              className="search-overlay__key search-overlay__key--mini"
              disabled
              title="Not available yet"
            >
              🌐
            </button>
            <button
              aria-label="SPACE"
              className={`search-overlay__key search-overlay__key--space${
                pos && pos.row === ROWS.length - 1 && pos.col === 0
                  ? ' search-overlay__key--active'
                  : ''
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
              className={`search-overlay__key search-overlay__key--search${
                pos && pos.row === ROWS.length - 1 && pos.col === 1
                  ? ' search-overlay__key--active'
                  : ''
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
    </div>
  )
})
