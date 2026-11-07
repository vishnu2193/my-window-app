import { memo } from 'react'

// Read-only reference row: what the shortcut does, and the keys for it.
// Memoized: it only ever renders from the static shortcut list in App, so it
// has no reason to redo this work on unrelated re-renders.
/* eslint-disable-next-line react/prop-types -- no prop-types dependency in this small app */
export const ShortcutRow = memo(function ShortcutRow({ label, keys }) {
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
})
