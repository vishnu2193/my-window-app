import { useEffect, useState } from 'react'

// Loads the AI provider settings once on mount. Which key is in use (env vs.
// saved in the app) is resolved in the main process — the renderer only ever
// sees a masked version of it.
export function useAiSettings() {
  const [settings, setSettings] = useState(null)

  useEffect(() => {
    let cancelled = false
    window.api.getAiSettings().then((loaded) => {
      if (!cancelled) setSettings(loaded)
    })
    return () => {
      cancelled = true
    }
  }, [])

  // setSettings is returned so the Settings panels can push an updated copy
  // back after a successful save, instead of re-fetching.
  return [settings, setSettings]
}
