import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'

// In-app replacement for the native `title` tooltip. A native tooltip is an
// OS-level window that is NOT part of this app's window, so it kept floating
// on screen after "Hide window" (and showed up in captures, defeating the
// screen-share protection). This one is plain DOM inside the window, so it
// hides with it. Hover state lives here, on the wrapper, so it still works
// (and clears) when the wrapped control is disabled mid-hover.
// eslint-disable-next-line react/prop-types -- no prop-types dependency in this small app
export const Tooltip = memo(function Tooltip({ text, children }) {
  const [visible, setVisible] = useState(false)
  const tipRef = useRef(null)
  // The toolbar sits near the right edge, so a centered tooltip can run past
  // the window (body is overflow:hidden, so it would just get clipped).
  // Measure once shown and nudge it back inside.
  useLayoutEffect(() => {
    const el = tipRef.current
    if (!el) return
    el.style.transform = 'translateX(-50%)'
    const margin = 8
    const rect = el.getBoundingClientRect()
    const overflowRight = rect.right - (window.innerWidth - margin)
    const overflowLeft = margin - rect.left
    const shift = overflowRight > 0 ? -overflowRight : overflowLeft > 0 ? overflowLeft : 0
    if (shift) el.style.transform = `translateX(calc(-50% + ${shift}px))`
  }, [visible, text])
  // Leaving the window (or losing focus, e.g. the window hiding itself before
  // a capture) never fires mouseleave on the element, which would strand the
  // tooltip on screen.
  useEffect(() => {
    const hide = () => setVisible(false)
    window.addEventListener('blur', hide)
    document.addEventListener('mouseleave', hide)
    document.addEventListener('visibilitychange', hide)
    return () => {
      window.removeEventListener('blur', hide)
      document.removeEventListener('mouseleave', hide)
      document.removeEventListener('visibilitychange', hide)
    }
  }, [])
  return (
    <span
      className="tooltip-anchor"
      onMouseEnter={() => setVisible(true)}
      onMouseLeave={() => setVisible(false)}
      onMouseDown={() => setVisible(false)}
    >
      {children}
      {visible && text && (
        <span ref={tipRef} role="tooltip" className="tooltip">
          {text}
        </span>
      )}
    </span>
  )
})
