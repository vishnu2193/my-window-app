import { memo } from 'react'

// Settings row whose state is an on/off switch, so "is this on?" is readable
// at a glance instead of being spelled out in a button label. Memoized so a
// stable onClick (see App's useCallback-wrapped toggle handlers) lets it skip
// re-rendering when an unrelated part of the Settings tab changes.
// eslint-disable-next-line react/prop-types -- no prop-types dependency in this small app
export const ToggleRow = memo(function ToggleRow({ label, hint, on, onClick }) {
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
})
