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
  const { runInWebview, setLensUrl, loadTick, webviewRef } = webview
  const [isOpen, setIsOpen] = useState(false)
  // Keyboard can be "open but minimized": the panel is hidden but the typing
  // session (query/suggestions/lens mode) stays alive, and a small restore
  // button floats in the bottom-right corner to bring it back.
  const [minimized, setMinimized] = useState(false)
  const [query, setQuery] = useState('')
  // Google's own autocomplete suggestions for the current query, scraped out
  // of the embedded page so they can be shown as tappable chips on the
  // on-screen keyboard — picking one fills + searches instantly instead of
  // typing the rest of the word out.
  const [suggestions, setSuggestions] = useState([])
  // Set while a search is being submitted so the results page that loads
  // right after doesn't get the query re-injected (which would re-focus the
  // box and drop the suggestion list back over the results). Self-clears the
  // first time the sync effect below runs afterwards (see there) — it must
  // NOT stay suppressed indefinitely: if the embedded page later gets torn
  // down and recreated from scratch (e.g. the Home tab is hidden and shown
  // again), that fresh page needs the query re-typed into its own box just
  // like any other reload, and nothing presses a key in between to clear it.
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
    setMinimized(false)
  }, [setSearchMode])

  const close = useCallback(() => {
    setIsOpen(false)
    setMinimized(false)
    setSuggestions([])
    // Nothing else can take the arrow keys once the panel is gone — hand
    // them back to the embedded page so Down/Up actually scroll it, instead
    // of silently going nowhere.
    webviewRef.current?.focus()
  }, [webviewRef])

  // "Hide keyboard" tucks the panel away without losing the typing session —
  // the query, suggestions and lens mode all stay put so restoring it picks
  // up exactly where it left off. Also hands focus to the embedded page for
  // the same scrolling reason as close() above.
  const minimize = useCallback(() => {
    setMinimized(true)
    webviewRef.current?.focus()
  }, [webviewRef])
  const restore = useCallback(() => setMinimized(false), [])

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

  // Reads whatever Google's own autocomplete dropdown is currently showing
  // for the search box, so it can be mirrored as tappable chips on the
  // on-screen keyboard instead of requiring the rest of the word to be typed.
  const scrapeSuggestions = useCallback(
    () =>
      runInWebview(`(() => {
        const items = Array.from(document.querySelectorAll('[role="option"]'))
        const seen = new Set()
        const out = []
        for (const el of items) {
          // Prefer aria-label (Google sets it to the clean suggestion text),
          // since each row also ships its own scoped <style>/<script> tags
          // whose CSS/JS text would otherwise get swept into textContent.
          let text = el.getAttribute('aria-label')
          if (!text) {
            const clone = el.cloneNode(true)
            clone.querySelectorAll('style, script').forEach((n) => n.remove())
            text = clone.textContent
          }
          text = (text || '').replace(/\\s+/g, ' ').trim()
          if (!text || text.length > 60 || seen.has(text)) continue
          seen.add(text)
          out.push(text)
          if (out.length >= 10) break
        }
        return out
      })()`),
    [runInWebview]
  )

  // Keeps Google's search box in sync with what the on-screen keyboard has
  // typed. Retries briefly because a key can be pressed while the page (or a
  // freshly remounted webview) is still coming up and has no input element yet.
  useEffect(() => {
    if (!isOpen || searchMode !== 'lens') return
    if (suppressBoxSyncRef.current) {
      // Consume the one-shot suppression set by search() below: this run
      // corresponds to the results page that search navigated to, which
      // already has the right query showing — skip it, but let every run
      // after this one (including a later reload of the same page) sync
      // normally again.
      suppressBoxSyncRef.current = false
      return
    }
    let cancelled = false
    const sync = async () => {
      let typed = false
      for (let attempt = 0; attempt < 20 && !cancelled; attempt++) {
        if (await typeIntoGoogleBox(query)) {
          typed = true
          break
        }
        await new Promise((r) => setTimeout(r, 150))
      }
      if (cancelled || !typed) return
      if (!query.trim()) {
        setSuggestions([])
        return
      }
      // Google renders its suggestion dropdown asynchronously after the
      // input event fires, so poll for it instead of scraping immediately.
      // Right after a fresh page navigation (e.g. just after a search), the
      // results page's autocomplete script takes noticeably longer to boot
      // than it does on an already-loaded page, so this needs real headroom
      // rather than a quick one-off check.
      for (let attempt = 0; attempt < 15 && !cancelled; attempt++) {
        await new Promise((r) => setTimeout(r, 200))
        const found = await scrapeSuggestions()
        if (cancelled) return
        if (found?.length) {
          setSuggestions(found)
          return
        }
      }
      if (!cancelled) setSuggestions([])
    }
    sync()
    return () => {
      cancelled = true
    }
  }, [query, isOpen, searchMode, loadTick, typeIntoGoogleBox, scrapeSuggestions])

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
      setSuggestions([])
      // Submitting the search form starts a brand-new top-level navigation,
      // which aborts whatever navigation the page is still mid-flight on —
      // including its own *initial* page load, if Search gets pressed that
      // quickly (right after opening the keyboard for the first time). That
      // abort is harmless (the results page loads anyway), but it surfaces
      // as a noisy "Error occurred in handler for 'GUEST_VIEW_MANAGER_CALL'"
      // in the terminal. Waiting here for the current navigation to
      // actually finish — not just for the box to exist, which can be true
      // well before Chromium itself considers the page "loaded" — avoids
      // starting the new one while the old one is still settling.
      for (let attempt = 0; attempt < 20 && webviewRef.current?.isLoading(); attempt++) {
        await new Promise((r) => setTimeout(r, 100))
      }
      // Forces the real box to hold exactly `trimmed` right before
      // submitting it, rather than trusting whatever it currently has. The
      // keystroke-sync effect above re-types the box on a polling retry
      // loop, so if Search/Enter is pressed right after the last couple of
      // keystrokes, that sync can still be mid-retry and the box can be
      // lagging behind the query that's actually being submitted — which
      // searched the wrong (stale/partial) text instead of what was typed.
      const submitted = await runInWebview(`(() => {
        const box = document.querySelector('textarea[name="q"], input[name="q"]')
        if (!box) return false
        const form = box.closest('form')
        if (!form) return false
        const proto =
          box.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
        const setValue = Object.getOwnPropertyDescriptor(proto, 'value').set
        setValue.call(box, ${JSON.stringify(trimmed)})
        box.dispatchEvent(new Event('input', { bubbles: true }))
        form.requestSubmit ? form.requestSubmit() : form.submit()
        return true
      })()`)
      if (!submitted) setLensUrl(`https://www.google.com/search?q=${encodeURIComponent(trimmed)}`)
      // The query has been submitted (or a results URL queued) — close the
      // focused-search overlay so the embedded page, now loading the
      // results, reappears instead of staying hidden underneath it.
      setIsOpen(false)
      setMinimized(false)
      webviewRef.current?.focus()
    },
    [runInWebview, setLensUrl, setSearchMode, webviewRef]
  )

  // Picking a suggestion chip should behave like tapping one on a phone
  // keyboard: fill the box with the full word/phrase and run the search
  // immediately, skipping however much of it was left untyped. This types
  // directly into the real Google box and awaits it (rather than going
  // through updateQuery + the regular sync effect) because suppressBoxSyncRef
  // has to flip back to "true" before search() submits — relying on the sync
  // effect here would race it and submit whatever was typed earlier instead
  // of the picked suggestion.
  const selectSuggestion = useCallback(
    async (text) => {
      if (!text) return
      suppressBoxSyncRef.current = true
      setQuery(text)
      setSuggestions([])
      await typeIntoGoogleBox(text)
      search(text)
    },
    [typeIntoGoogleBox, search]
  )

  return {
    isOpen,
    minimized,
    query,
    updateQuery,
    toggle,
    close,
    minimize,
    restore,
    search,
    suggestions,
    selectSuggestion
  }
}
