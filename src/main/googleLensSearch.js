import { webContents } from 'electron'
import { getPrompts } from './ai'

// Guard every step with a timeout so a stuck CDP call can't hang the UI.
// Module-level (not re-created per search) since it closes over nothing
// but its own arguments.
const withTimeout = (promise, label, ms = 8000) =>
  Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`Timed out: ${label}`)), ms))
  ])

// Repeatedly runs checkFn until it returns truthy or timeoutMs elapses.
async function pollUntil(checkFn, timeoutMs, intervalMs = 400) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await checkFn()) return true
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  return false
}

// Drives the real Google Images "search by image" upload via DevTools
// Protocol: sets the file directly on the page's (hidden) file input, same
// as a human picking a file, so it rides the actual browser session/cookies
// instead of a hand-built API request (which Google was silently rejecting).
export async function searchGoogleLensInWebview(contentsId, imagePath, notify = () => {}) {
  const wc = webContents.fromId(contentsId)
  if (!wc) throw new Error('Target browser view not found')

  // Navigating away from a page that's still mid-load makes Electron reject
  // loadURL with ERR_ABORTED for the *previous* page — that's an expected
  // side effect here, not a real failure, so swallow just that error.
  const safeLoadURL = async (url) => {
    try {
      await wc.loadURL(url)
    } catch (err) {
      // errno -3 is Chromium's ERR_ABORTED — the message/code text varies,
      // so check the numeric code instead of matching strings.
      const isAborted = err?.errno === -3 || /ERR_ABORTED|\(-3\)/.test(String(err?.message))
      if (!isAborted) throw err
    }
  }

  console.log('[lens] navigating to Google Images')
  // Google sticks a previous Lens session onto images.google.com if the
  // webview still has that session/cookies loaded, redirecting straight back
  // to old results instead of the plain upload page. Clearing to about:blank
  // first breaks that continuity so each capture starts fresh.
  await withTimeout(safeLoadURL('about:blank'), 'loadURL about:blank', 5000)
  // A lingering redirect from the just-cleared page can abort this next
  // navigation too, silently leaving us on about:blank — verify it actually
  // landed and retry if not, instead of trusting a resolved promise alone.
  for (let attempt = 0; attempt < 3; attempt++) {
    await withTimeout(safeLoadURL('https://images.google.com/'), 'loadURL', 15000)
    if (wc.getURL() !== 'about:blank') break
    console.warn('[lens] navigation landed on about:blank, retrying')
    await new Promise((r) => setTimeout(r, 400))
  }
  console.log('[lens] page loaded:', wc.getURL())

  const dbg = wc.debugger
  if (!dbg.isAttached()) dbg.attach('1.3')
  try {
    await withTimeout(dbg.sendCommand('DOM.enable'), 'DOM.enable')
    await withTimeout(dbg.sendCommand('Runtime.enable'), 'Runtime.enable')

    // Runs a JS expression in the page and returns its value directly,
    // instead of callers repeatedly destructuring `{ result } => result.value`.
    const evalJS = async (expression) => {
      const { result } = await dbg.sendCommand('Runtime.evaluate', { expression })
      return result?.value
    }

    // Dispatches a full real keypress (down + optional char + up) —
    // 'rawKeyDown' (not 'keyDown') is what triggers the page's default
    // action, e.g. actually submitting a form on Enter.
    const pressKey = async (key, windowsVirtualKeyCode, { withChar = false } = {}) => {
      await dbg.sendCommand('Input.dispatchKeyEvent', {
        type: 'rawKeyDown',
        windowsVirtualKeyCode,
        key,
        code: key
      })
      if (withChar) {
        await dbg.sendCommand('Input.dispatchKeyEvent', {
          type: 'char',
          text: '\r',
          key,
          code: key
        })
      }
      await dbg.sendCommand('Input.dispatchKeyEvent', {
        type: 'keyUp',
        windowsVirtualKeyCode,
        key,
        code: key
      })
    }

    const iconSelector =
      '[aria-label*="image" i], [aria-label*="camera" i], div[jsaction*="drag"] svg, .nDcEnd'

    // Click the camera / "search by image" icon so Google renders the
    // upload modal (and its file input) into the DOM. Poll for the icon to
    // actually exist first instead of assuming the page is ready immediately.
    const clickSearchByImageIcon = async () => {
      console.log('[lens] waiting for search-by-image icon...')
      await pollUntil(
        () => evalJS(`!!document.querySelector(${JSON.stringify(iconSelector)})`),
        6000
      )
      console.log('[lens] clicking search-by-image icon')
      return withTimeout(
        evalJS(`
          (function() {
            const el = document.querySelector(${JSON.stringify(iconSelector)});
            if (el) { el.click(); return true; }
            return false;
          })();
        `),
        'click search-by-image icon'
      )
    }
    await clickSearchByImageIcon()

    const findFileInputNodeId = async (label) => {
      const { root } = await withTimeout(
        dbg.sendCommand('DOM.getDocument', { depth: -1, pierce: true }),
        `DOM.getDocument${label}`
      )
      const { nodeId } = await withTimeout(
        dbg.sendCommand('DOM.querySelector', {
          nodeId: root.nodeId,
          selector: 'input[type="file"]'
        }),
        `DOM.querySelector${label}`
      )
      return nodeId
    }

    // Poll for the file input to actually show up (the upload modal can
    // take a moment to render it after the icon click) instead of checking
    // once after a flat delay.
    const waitForFileInputNodeId = async (label, timeoutMs = 4000) => {
      const deadline = Date.now() + timeoutMs
      let nodeId = null
      while (Date.now() < deadline) {
        nodeId = await findFileInputNodeId(label)
        if (nodeId) return nodeId
        await new Promise((r) => setTimeout(r, 300))
      }
      return nodeId
    }

    let nodeId = await waitForFileInputNodeId('')

    if (!nodeId) {
      // Likely landed on a leftover Lens results page instead of the plain
      // upload page — force a hard reload (bypassing cache/redirect),
      // re-click the icon, and retry once before giving up.
      console.warn('[lens] upload field missing, forcing a hard reload and retrying')
      wc.reloadIgnoringCache()
      await withTimeout(
        new Promise((resolve) => wc.once('did-finish-load', resolve)),
        'hard reload',
        15000
      )
      await clickSearchByImageIcon()
      nodeId = await waitForFileInputNodeId(' (retry)')
    }

    if (!nodeId) throw new Error('Could not find the upload field on Google Images')
    console.log('[lens] found file input, setting file')

    const startingUrl = wc.getURL()
    notify('Uploading screenshot to Google Images...')
    await withTimeout(
      dbg.sendCommand('DOM.setFileInputFiles', {
        files: [imagePath],
        nodeId
      }),
      'DOM.setFileInputFiles'
    )
    console.log('[lens] file set — Google should now search automatically')

    // --- Phase 1: let the image-only search complete on its own first. ---
    notify('Searching by image...')
    // Google's image-search transition can be a client-side (SPA) route
    // change rather than a full navigation, so poll the URL instead of
    // relying on a navigation event.
    console.log('[lens] waiting for results page URL to change...')
    await pollUntil(async () => {
      const href = await evalJS('location.href')
      return href && href !== startingUrl
    }, 12000)
    console.log('[lens] image search results loaded:', wc.getURL())

    // --- Phase 2: once image results are in, add the text query and
    // search again, combining both. ---
    notify('Adding text to the search...')
    const boxSelector =
      'textarea[aria-label*="search" i], input[aria-label*="search" i], textarea[name="q"], input[name="q"], div[contenteditable="true"][role="combobox"], div[contenteditable="true"]'
    const boxReady = await pollUntil(
      () => evalJS(`!!document.querySelector(${JSON.stringify(boxSelector)})`),
      8000
    )
    if (!boxReady) console.warn('[lens] search box never appeared, trying anyway')

    const queryText = getPrompts().lens
    console.log('[lens] typing query text:', queryText)
    const fillResult = await withTimeout(
      evalJS(`
          (function() {
            const box = document.querySelector(${JSON.stringify(boxSelector)});
            if (!box) return false;
            box.focus();
            if ('value' in box) {
              const proto = box.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
              const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
              if (setter) setter.call(box, ${JSON.stringify(queryText)});
              else box.value = ${JSON.stringify(queryText)};
            } else {
              box.textContent = ${JSON.stringify(queryText)};
            }
            box.dispatchEvent(new Event('input', { bubbles: true }));
            return true;
          })();
        `),
      'fill query text'
    )

    if (fillResult) {
      await pressKey('Enter', 13, { withChar: true })

      // The search box keeps focus after submitting and Google re-shows its
      // suggestion dropdown over the (already-loaded) results — blur it and
      // press Escape to force the dropdown closed.
      await new Promise((r) => setTimeout(r, 300))
      await evalJS('document.activeElement && document.activeElement.blur();')
      await pressKey('Escape', 27)

      // Nudge the page down a bit and expand the AI Overview's "Show more"
      // if it's there. Wait for Google to actually finish rendering the
      // answer first (poll for it) instead of a blind fixed delay, so we
      // don't scroll/click before the content exists yet.
      const showMoreExists = () =>
        evalJS(`
            Array.from(document.querySelectorAll('div[role="button"], button, span[role="button"]')).some(
              (el) => el.textContent.trim().toLowerCase() === 'show more'
            )
          `)
      await pollUntil(showMoreExists, 6000)
      await evalJS(`
          (function() {
            window.scrollBy({ top: 80, behavior: 'smooth' });
            const candidates = Array.from(document.querySelectorAll('div[role="button"], button, span[role="button"]'));
            const showMore = candidates.find(
              (el) => el.textContent.trim().toLowerCase() === 'show more'
            );
            if (showMore) showMore.click();
            return !!showMore;
          })();
        `)

      // Put real keyboard focus back on the page content (not just the DOM
      // active element) so arrow keys actually scroll it afterwards.
      wc.focus()
      await evalJS('document.body.focus(); window.focus();')

      // Google occasionally rejects the combined image+text request with a
      // dead-end "400. That's an error" page — detect it and bounce back to
      // a clean Google Images page instead of leaving the user stuck on it.
      const hitErrorPage = await withTimeout(
        evalJS(`document.body.innerText.toLowerCase().includes("that's an error")`),
        'check for Google error page',
        5000
      ).catch(() => false)
      if (hitErrorPage) {
        console.warn('[lens] Google returned an error page, resetting to a clean page')
        await safeLoadURL('about:blank')
        await safeLoadURL('https://images.google.com/')
        notify('Google rejected that search — press Capture to try again')
      } else {
        console.log('[lens] submitted combined image + text search')
        notify('Done')
      }
    } else {
      console.warn('[lens] could not find the "Add to your search" box')
      notify('Could not find the search box, showing image-only results')
    }
  } finally {
    if (dbg.isAttached()) dbg.detach()
  }
}
