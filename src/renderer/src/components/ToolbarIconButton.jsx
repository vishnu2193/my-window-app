import { memo } from 'react'
import { Tooltip } from './Tooltip'

// Icon-only button for the header toolbar pill. The shortcut/description is
// shown in an in-app tooltip (see `Tooltip`) rather than a caption label,
// which is what caused the cramped, overlapping text.
// Memoized: this button is mounted the whole time a capture is running, and
// App re-renders repeatedly during one (each progress message updates
// searchStatus) — with a stable onClick (see App's useCallback-wrapped
// handlers) this skips re-rendering on updates that don't actually change
// its own icon/title/disabled state.
/* eslint-disable react/prop-types -- no prop-types dependency in this small app */
export const ToolbarIconButton = memo(function ToolbarIconButton({
  onClick,
  disabled,
  icon,
  title,
  variant
}) {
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
})
