import { useCallback, useRef, useState } from 'react'

/**
 * The four pipelines that touch the screen: AI answer, Google Lens, screen
 * read, and region copy.
 *
 * They live in one hook because they share a single mutual-exclusion lock —
 * all four hide the window and capture the same screen, so two running at
 * once would photograph each other. Splitting them across hooks would give
 * each its own lock and silently break that guarantee.
 *
 * @param {Function} appendMessage  From useAiChat — the AI pipeline posts the
 *   screenshot and its answer into the chat thread.
 * @param {object}   webview        The useGoogleWebview handle.
 * @param {Function} onScreenResult Called with { url, query } after a
 *   successful screen read.
 */
export function useCapturePipelines({ appendMessage, webview, onScreenResult }) {
  const { prepareFreshSession, setStatus } = webview
  const [isCapturing, setIsCapturing] = useState(false)
  const [capturedImage, setCapturedImage] = useState(null)
  // React batches state updates, so two triggers firing in the same tick (a
  // button click racing the global shortcut) would both still see `false` and
  // start overlapping runs — a ref flips synchronously and actually blocks
  // that. Keeping the guard off state also lets these callbacks stay
  // referentially stable, so the memoized panels aren't re-rendered by every
  // flag change.
  const isCapturingRef = useRef(false)

  // Claims the shared lock. Returns false if a pipeline is already running,
  // in which case the caller must return immediately without releasing it.
  const acquire = useCallback(() => {
    if (isCapturingRef.current) return false
    isCapturingRef.current = true
    setIsCapturing(true)
    return true
  }, [])

  const release = useCallback(() => {
    isCapturingRef.current = false
    setIsCapturing(false)
  }, [])

  // Capture → single API call. No webview, no DOM scraping: the screenshot
  // goes straight to a vision model, falling back to local OCR when no key
  // is configured. In AI mode the screenshot and its answer are appended to
  // the chat thread as a pair of messages.
  const captureAndAnswer = useCallback(async () => {
    if (!acquire()) return
    try {
      setStatus('Scanning screen...')
      const result = await window.api.captureAndAnswer()
      if (result?.preview) {
        // The screenshot is the user's "message" in this turn, so it goes in
        // before the answer regardless of whether the call then succeeds.
        appendMessage({
          role: 'user',
          image: result.preview,
          content: 'Answer what’s on my screen'
        })
      }
      if (result?.error) {
        setStatus(null)
        appendMessage({ role: 'assistant', content: result.error, isError: true })
        return
      }
      appendMessage({
        role: 'assistant',
        content: result.answer || result.note || 'No answer returned.',
        source: result.source,
        model: result.model,
        ocrText: result.ocrText,
        isError: !result.answer
      })
      setStatus(null)
    } catch (error) {
      console.error('AI answer failed:', error)
      setStatus(null)
      appendMessage({ role: 'assistant', content: error.message, isError: true })
    } finally {
      release()
    }
  }, [acquire, release, appendMessage, setStatus])

  const captureAndSearch = useCallback(async () => {
    if (!acquire()) return
    try {
      setStatus('Scanning screen...')
      // Remount the webview with a fresh partition so this capture starts
      // with zero cookies/session history, and wait for the new instance's
      // webContents to actually be ready before handing it to the main process.
      const contentsId = await prepareFreshSession()
      if (!contentsId) {
        setStatus('error: Could not prepare a fresh browser session')
        return
      }
      // Single guarded main-process call: capture (app hides itself during
      // this, so it's never in frame) → upload → search, all under one lock
      // so an overlapping trigger can't interleave with it.
      const result = await window.electron.ipcRenderer.invoke('capture-and-search', contentsId)
      if (result?.preview) setCapturedImage(result.preview)
      setStatus(result?.error ? 'error: ' + result.error : null)
    } catch (error) {
      console.error('Screenshot capture failed:', error)
    } finally {
      release()
    }
  }, [acquire, release, prepareFreshSession, setStatus])

  // Screen share mode: capture what's behind the app, read it locally with
  // OCR (no API key involved) and show a plain Google search for that text
  // in the embedded browser. The Lens flow is left untouched.
  const captureAndReadScreen = useCallback(async () => {
    if (!acquire()) return
    try {
      setStatus('Scanning screen...')
      const result = await window.api.readScreenAndQuery()
      if (result?.preview) setCapturedImage(result.preview)
      if (result?.error) {
        setStatus('error: ' + result.error)
        return
      }
      onScreenResult({ url: result.url, query: result.query })
      setStatus(
        result.captureBlocked
          ? 'Part of the screen is capture-protected and came through black — the search used only what was readable.'
          : null
      )
    } catch (error) {
      console.error('Screen read failed:', error)
      setStatus('error: ' + error.message)
    } finally {
      release()
    }
  }, [acquire, release, onScreenResult, setStatus])

  // Lens-style "copy background text": drag-select a region of the screen,
  // OCR it locally, and put the result straight on the clipboard. Takes the
  // same lock as the other three since they all hide/capture the same screen.
  const copyRegionText = useCallback(async () => {
    if (!acquire()) return
    try {
      const result = await window.api.copyRegionText()
      if (result?.cancelled) {
        setStatus(null)
        return
      }
      setStatus(
        result?.error
          ? 'error: ' + result.error
          : `Copied ${result.text.length} characters to clipboard`
      )
    } catch (error) {
      console.error('Region copy failed:', error)
      setStatus('error: ' + error.message)
    } finally {
      release()
    }
  }, [acquire, release, setStatus])

  return {
    isCapturing,
    capturedImage,
    captureAndAnswer,
    captureAndSearch,
    captureAndReadScreen,
    copyRegionText
  }
}
