import { useCallback, useEffect, useRef, useState } from 'react'
import { useIpcEvent } from './useIpcEvent'

/**
 * Owns the one-line progress strip and the embedded Google browser's session.
 *
 * These live together because every capture pipeline needs both: a fresh,
 * cookie-free webview session and somewhere to report its phase. Keeping the
 * status setter here (rather than inside useCapturePipelines) also breaks a
 * dependency cycle — the chat hook clears the status when a question settles,
 * while the capture hook needs the chat hook's appendMessage.
 *
 * @param {boolean} mounted Whether the <webview> is currently rendered, i.e.
 *   searchMode === 'lens'. Switching modes mounts a different element, so the
 *   dom-ready listeners have to be reattached.
 */
export function useGoogleWebview(mounted) {
  const webviewRef = useRef(null)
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

  // The webview renders pages in a separate process, so our own CSS can't
  // reach it — force the plain arrow cursor inside it too, on every page it
  // loads. Re-runs whenever webviewKey changes since that remounts a
  // brand-new <webview> element that needs its own listener.
  useEffect(() => {
    const wv = webviewRef.current
    if (!wv) return
    const forceArrowCursor = () => {
      wv.insertCSS('*, *:hover { cursor: default !important; }').catch(() => {})
    }
    // Every finished navigation replaces the page's search box, so the
    // on-screen keyboard's text has to be re-injected into the new one.
    const markLoaded = () => setLoadTick((tick) => tick + 1)
    wv.addEventListener('dom-ready', forceArrowCursor)
    wv.addEventListener('dom-ready', markLoaded)
    return () => {
      wv.removeEventListener('dom-ready', forceArrowCursor)
      wv.removeEventListener('dom-ready', markLoaded)
    }
  }, [webviewKey, mounted])

  return {
    webviewRef,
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
