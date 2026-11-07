import { useCallback, useEffect, useRef, useState } from 'react'

// Owns the two window-level protection toggles and the background tint that
// goes with them. Both settings live in the main process; this hook mirrors
// them so the header chips can reflect the current state.
export function useWindowProtection() {
  // When ON, this window is excluded from screen capture/sharing (Teams, Zoom,
  // Meet). Also removes the taskbar button so no trace appears during a share.
  const [protectedFromCapture, setProtectedFromCapture] = useState(false)
  // Keeps the app from getting hidden behind other windows the moment you
  // click one — on by default (main.js creates the window with it already on).
  const [alwaysOnTop, setAlwaysOnTop] = useState(true)

  // Hide the entire app window and taskbar icon. Restore with Ctrl + Shift + H.
  const hideWindow = useCallback(() => window.api.hideWindow(), [])

  // Ref mirrors let the toggles read the current value without depending on
  // it, so they keep a stable identity for the memoized rows they're passed
  // to. The state is still only committed *after* the main process confirms
  // the change, so a failed IPC call can't leave the UI claiming protection
  // that isn't actually on.
  const protectedRef = useRef(protectedFromCapture)
  const alwaysOnTopRef = useRef(alwaysOnTop)
  useEffect(() => {
    protectedRef.current = protectedFromCapture
    alwaysOnTopRef.current = alwaysOnTop
  }, [protectedFromCapture, alwaysOnTop])

  const toggleCapture = useCallback(async () => {
    const next = !protectedRef.current
    await window.api.setContentProtection(next)
    setProtectedFromCapture(next)
  }, [])

  const toggleAlwaysOnTop = useCallback(async () => {
    const next = !alwaysOnTopRef.current
    await window.api.setAlwaysOnTop(next)
    setAlwaysOnTop(next)
  }, [])

  // While invisible to screen share, tint the app's own background with a
  // semi-transparent black (buttons/text stay fully visible) so you can still
  // make out what's behind it — the window is created with transparent: true
  // in main.js to make this possible.
  useEffect(() => {
    document.body.style.background = protectedFromCapture
      ? 'rgba(0, 0, 0, 0.55)'
      : 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)'
  }, [protectedFromCapture])

  return { protectedFromCapture, alwaysOnTop, hideWindow, toggleCapture, toggleAlwaysOnTop }
}
