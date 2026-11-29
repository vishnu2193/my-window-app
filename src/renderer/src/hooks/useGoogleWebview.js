import { useCallback, useRef, useState } from 'react'
import { useIpcEvent } from './useIpcEvent'

/**
 * Owns the one-line progress strip and the embedded Google browser's session.
 *
 * These live together because every capture pipeline needs both: a fresh,
 * cookie-free webview session and somewhere to report its phase. Keeping the
 * status setter here (rather than inside useCapturePipelines) also breaks a
 * dependency cycle — the chat hook clears the status when a question settles,
 * while the capture hook needs the chat hook's appendMessage.
 */
export function useGoogleWebview() {
  const webviewRef = useRef(null)
  // Cleans up the previous <webview> node's listeners before a new one (or
  // none) takes its place — see attachWebview below.
  const cleanupRef = useRef(null)
  // The URL the embedded page is actually sitting on right now, tracked from
  // real navigation events rather than the `lensUrl` state. In-page actions
  // (typing + submitting Google's own search form) navigate the guest page
  // without ever touching `lensUrl`, so `lensUrl` — and therefore the
  // <webview>'s `src` attribute — goes stale the moment that happens. See
  // attachWebview for why this matters.
  const lastUrlRef = useRef('https://www.google.com')
  // Set right before prepareFreshSession swaps in a new partition/key, so the
  // next attachWebview call knows this remount is a deliberate "start clean"
  // one and shouldn't restore the previous page.
  const freshSessionRef = useRef(false)
  // A unique, non-"persist:" partition gives the webview a brand-new, fully
  // isolated (empty cookies/storage) session. Regenerated before every
  // capture so leftover Google session cookies from a previous capture can
  // never cause the next one to fail.
  const [webviewKey, setWebviewKey] = useState('lens-0')
  const captureCounterRef = useRef(0)
  // Address the Lens webview navigates to. Defaults to plain Google; the
  // on-screen keyboard rewrites it to a /search?q= URL when a key press has
  // to fall back to a direct navigation.
  const [lensUrl, setLensUrl] = useState('https://www.google.com')
  // Flipped on each time the embedded browser finishes loading a page, so the
  // typed text can be re-injected into the fresh page's search box.
  const [loadTick, setLoadTick] = useState(0)

  const [status, setStatus] = useState(null)

  // The main process reports progress through each async phase on its own
  // channel: image-only search then text search (lens), capture → OCR /
  // model call (ai), capture → OCR → search (screen), select → OCR →
  // clipboard (region).
  useIpcEvent('lens-progress', (_event, next) => {
    setStatus(next)
    // Once the search finishes, focus the webview so arrow keys scroll the
    // results instead of going nowhere.
    if (next === 'Done') webviewRef.current?.focus()
  })
  useIpcEvent('ai-progress', (_event, next) => setStatus(next))
  useIpcEvent('screen-progress', (_event, next) => setStatus(next))
  useIpcEvent('region-progress', (_event, next) => setStatus(next))

  // Runs a snippet inside the embedded Google page. Returns null (instead of
  // throwing) when the webview isn't attached or the page isn't ready yet, so
  // callers can simply retry.
  const runInWebview = useCallback(async (script) => {
    const wv = webviewRef.current
    if (!wv) return null
    try {
      return await wv.executeJavaScript(script)
    } catch {
      return null
    }
  }, [])

  // Remounts the webview on a fresh partition and resolves once the *new*
  // instance is actually ready, returning its webContents id (or null on
  // timeout).
  //
  // The readiness poll compares against the previous id rather than accepting
  // "any truthy id" because right after setWebviewKey React hasn't re-rendered
  // yet, so the ref briefly still points at the old (soon to be destroyed)
  // webview, which would otherwise look falsely ready.
  const prepareFreshSession = useCallback(async () => {
    const previousId = webviewRef.current?.getWebContentsId()
    captureCounterRef.current += 1
    freshSessionRef.current = true
    setWebviewKey(`lens-${captureCounterRef.current}`)
    for (let i = 0; i < 50; i++) {
      const wv = webviewRef.current
      if (wv) {
        try {
          const id = wv.getWebContentsId()
          if (id && id !== previousId) return id
        } catch {
          // not attached yet
        }
      }
      await new Promise((r) => setTimeout(r, 100))
    }
    return null
  }, [])

  // Attaches the dom-ready listeners directly to whatever <webview> DOM node
  // React just (dis)connected, instead of reacting to state like webviewKey.
  // A plain useEffect keyed on webviewKey/mode missed remounts that don't
  // touch either of those — e.g. leaving the Home tab unmounts the <webview>
  // (it lives inside the tab's JSX), and coming back remounts a brand-new
  // node with the *same* key, so the old effect never re-ran and the fresh
  // node never got its listeners. That silently broke the arrow-cursor CSS
  // injection and, worse, loadTick (which drives re-typing the on-screen
  // keyboard's text into the reloaded page's search box) — so the keyboard
  // kept showing what had been typed while the actual Google page, having
  // reloaded from scratch, no longer had it.
  const attachWebview = useCallback((node) => {
    cleanupRef.current?.()
    cleanupRef.current = null
    webviewRef.current = node
    if (!node) return

    if (freshSessionRef.current) {
      // Deliberate fresh-partition remount (image search pipeline) — start
      // clean on whatever `src` this new node was actually given, don't
      // resurrect the previous session's page.
      freshSessionRef.current = false
      lastUrlRef.current = node.getAttribute('src') || 'https://www.google.com'
    } else if (lastUrlRef.current && lastUrlRef.current !== node.getAttribute('src')) {
      // A plain remount (e.g. the Home tab was hidden and shown again, which
      // unmounts/remounts the <webview> without ever touching webviewKey)
      // tore down the old guest page and recreated this one from whatever
      // `src` it last *rendered* with. That's stale whenever the user
      // navigated inside the page itself (typing + submitting Google's own
      // search form) without going through setLensUrl — so restore the page
      // it actually last showed instead of silently reverting to it.
      //
      // Captured into a const rather than read again inside the listener:
      // this new node's own initial navigation to its (stale) `src` fires
      // `did-navigate` before `dom-ready`, and trackUrl below would
      // otherwise have already overwritten lastUrlRef.current with that
      // stale URL by the time this listener runs.
      const restoreUrl = lastUrlRef.current
      node.addEventListener(
        'dom-ready',
        () => {
          // A second remount/navigation racing this one aborts it
          // (ERR_ABORTED) — expected, not a real failure — but loadURL's
          // promise is otherwise left uncaught, which Electron logs as a
          // raw internal stack trace. Swallow just that case, matching the
          // same safeLoadURL pattern used for this in googleLensSearch.js.
          node.loadURL(restoreUrl).catch((err) => {
            const isAborted = err?.errno === -3 || /ERR_ABORTED|\(-3\)/.test(String(err?.message))
            if (!isAborted) console.error('[webview] restoring URL failed:', err)
          })
        },
        { once: true }
      )
    }

    const forceArrowCursor = () => {
      node.insertCSS('*, *:hover { cursor: default !important; }').catch(() => {})
    }
    // Every finished navigation replaces the page's search box, so the
    // on-screen keyboard's text has to be re-injected into the new one.
    const markLoaded = () => setLoadTick((tick) => tick + 1)
    // Keeps lastUrlRef pointing at wherever the page actually is, including
    // in-page navigations (e.g. submitting the search form) that never flow
    // through setLensUrl.
    const trackUrl = () => {
      try {
        lastUrlRef.current = node.getURL()
      } catch {
        // not attached yet
      }
    }
    node.addEventListener('dom-ready', forceArrowCursor)
    node.addEventListener('dom-ready', markLoaded)
    node.addEventListener('did-navigate', trackUrl)
    node.addEventListener('did-navigate-in-page', trackUrl)
    cleanupRef.current = () => {
      node.removeEventListener('dom-ready', forceArrowCursor)
      node.removeEventListener('dom-ready', markLoaded)
      node.removeEventListener('did-navigate', trackUrl)
      node.removeEventListener('did-navigate-in-page', trackUrl)
    }
  }, [])

  return {
    webviewRef,
    attachWebview,
    webviewKey,
    lensUrl,
    setLensUrl,
    loadTick,
    runInWebview,
    prepareFreshSession,
    status,
    setStatus
  }
}
