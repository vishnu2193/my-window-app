import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * The on-screen keyboard's text, and everything needed to make it behave like
 * a real keyboard attached to the embedded Google page.
 *
 * @param {object}   webview       The useGoogleWebview handle.
 * @param {string}   searchMode    Current capture mode.
 * @param {Function} setSearchMode Used to force 'lens' mode, since the
 *   embedded browser only renders there and the keyboard needs a search box.
 */
export function useGoogleKeyboard({ webview, searchMode, setSearchMode }) {
  const { runInWebview, setLensUrl, loadTick } = webview
  const [isOpen, setIsOpen] = useState(false)
  const [query, setQuery] = useState('')
  // Set while a search is being submitted so the results page that loads
  // right after doesn't get the query re-injected (which would re-focus the
  // box and drop the suggestion list back over the results). Cleared as soon
  // as the next key is pressed.
  const suppressBoxSyncRef = useRef(false)

  const updateQuery = useCallback((text) => {
    suppressBoxSyncRef.current = false
    setQuery(text)
  }, [])

  // Opening the keyboard needs the embedded browser on screen (it only
  // renders in 'lens' mode) so there is a Google search box to type into.
  const toggle = useCallback(() => {
    setIsOpen((open) => {
      if (!open) setSearchMode('lens')
      return !open
    })
  }, [setSearchMode])

  const close = useCallback(() => setIsOpen(false), [])

  // Types the text straight into Google's real search box instead of waiting
  // for a full navigation — Google then fetches its autocomplete suggestions
  // live, exactly as if the text had been typed on a physical keyboard.
  // The value is set through the native setter and followed by input/keyup
  // events because Google only refreshes suggestions in response to those.
  const typeIntoGoogleBox = useCallback(
    (text) =>
      runInWebview(`(() => {
        const box = document.querySelector('textarea[name="q"], input[name="q"]')
        if (!box) return false
        const proto =
          box.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
        const setValue = Object.getOwnPropertyDescriptor(proto, 'value').set
        setValue.call(box, ${JSON.stringify(text)})
        box.focus()
        box.setSelectionRange(box.value.length, box.value.length)
        box.dispatchEvent(new Event('input', { bubbles: true }))
        box.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Unidentified' }))
        return true
      })()`),
    [runInWebview]
  )

  // Keeps Google's search box in sync with what the on-screen keyboard has
  // typed. Retries briefly because a key can be pressed while the page (or a
  // freshly remounted webview) is still coming up and has no input element yet.
  useEffect(() => {
    if (!isOpen || searchMode !== 'lens' || suppressBoxSyncRef.current) return
    let cancelled = false
    const sync = async () => {
      for (let attempt = 0; attempt < 20 && !cancelled; attempt++) {
        if (await typeIntoGoogleBox(query)) return
        await new Promise((r) => setTimeout(r, 150))
      }
    }
    sync()
    return () => {
      cancelled = true
    }
  }, [query, isOpen, searchMode, loadTick, typeIntoGoogleBox])

  // "Search" key: submit the box we've been typing into, so the already-loaded
  // Google session handles it (and any suggestion state stays intact). Falls
  // back to a direct URL load if the page has no usable form — e.g. it hasn't
  // finished loading.
  const search = useCallback(
    async (text) => {
      const trimmed = text.trim()
      if (!trimmed) return
      setSearchMode('lens')
      suppressBoxSyncRef.current = true
      const submitted = await runInWebview(`(() => {
        const box = document.querySelector('textarea[name="q"], input[name="q"]')
        const form = box && box.closest('form')
        if (!form) return false
        form.requestSubmit ? form.requestSubmit() : form.submit()
        return true
      })()`)
      if (!submitted) setLensUrl(`https://www.google.com/search?q=${encodeURIComponent(trimmed)}`)
    },
    [runInWebview, setLensUrl, setSearchMode]
  )

  return { isOpen, query, updateQuery, toggle, close, search }
}
