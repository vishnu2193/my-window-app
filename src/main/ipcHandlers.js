import { ipcMain, session, screen, desktopCapturer } from 'electron'
import fs from 'fs'
import {
  answerFromChat,
  answerFromScreenshot,
  extractText,
  getPublicSettings,
  saveSettings,
  testConnection
} from './ai'
import { captureScreen, PROTECTED_BLACK_RATIO } from './screenCapture'
import { selectRegionAndCopyText } from './regionCapture'
import { searchGoogleLensInWebview } from './googleLensSearch'
import { buildSearchQuery } from './searchQuery'
import {
  hideApp,
  setContentProtection,
  setAlwaysOnTopPreference,
  resizeWindowBy,
  minimizeMainWindow,
  closeMainWindow
} from './windowManager'

// Window-picker support for Screen share mode: lets the renderer mirror one
// specific application window (by HWND) instead of always the whole primary
// screen. `select-window` just records the choice; the next getDisplayMedia
// call (handled below) is what actually resolves it to a source.
let selectedWindowSourceId = null

// desktopCapturer's window source ids look like "window:<HWND>:<index>" on
// Windows — the HWND is the one stable, OS-level handle a caller could later
// correlate with other Win32 APIs (e.g. to check if the window is still
// alive), whereas `id`/`index` are Chromium-internal and can change between
// calls.
function toWindowEntry(source) {
  return {
    id: source.id,
    hwnd: source.id.split(':')[1] ?? null,
    name: source.name,
    thumbnail: source.thumbnail.isEmpty() ? null : source.thumbnail.toDataURL()
  }
}

// Live screen-share view (Screen share mode in the renderer). Without a
// handler Electron rejects getDisplayMedia outright; this resolves it to
// either the user's selected window or the primary screen (the original
// "no picker" default) instead of showing Chromium's own picker UI.
function registerDisplayMediaHandler() {
  session.defaultSession.setDisplayMediaRequestHandler(
    (_request, callback) => {
      const types = selectedWindowSourceId ? ['window'] : ['screen']
      desktopCapturer
        .getSources({ types, thumbnailSize: { width: 0, height: 0 } })
        .then((sources) => {
          let source = null
          if (selectedWindowSourceId) {
            source = sources.find((s) => s.id === selectedWindowSourceId) || null
          } else {
            const display = screen.getPrimaryDisplay()
            source = sources.find((s) => s.display_id === String(display.id)) || sources[0] || null
          }
          // Video only: audio loopback isn't needed for reading the screen and
          // asking for it fails outright on some Windows setups.
          callback(source ? { video: source } : {})
        })
        .catch((err) => {
          console.error('[screen-share] could not list capture sources:', err)
          callback({})
        })
    },
    { useSystemPicker: false }
  )
}

// Registers every ipcMain handler the renderer talks to. Call once, during
// app.whenReady().
export function registerIpcHandlers() {
  registerDisplayMediaHandler()

  // Lists capturable application windows for Screen share mode's window
  // picker. A minimized (or otherwise not-currently-rendering) window
  // reliably comes back with an empty thumbnail from desktopCapturer — that
  // is also exactly the case that paints solid black once captured, so it's
  // filtered out here rather than offered as a pickable-but-broken option.
  ipcMain.handle('get-windows', async () => {
    const sources = await desktopCapturer.getSources({
      types: ['window'],
      thumbnailSize: { width: 240, height: 150 }
    })
    return sources.filter((s) => !s.thumbnail.isEmpty()).map(toWindowEntry)
  })

  // Records which window (or `null` for "whole screen") the next
  // getDisplayMedia call in registerDisplayMediaHandler should resolve to.
  ipcMain.handle('select-window', (_event, sourceId) => {
    selectedWindowSourceId = sourceId || null
    return true
  })

  ipcMain.on('window:hide', () => {
    hideApp()
  })

  // Stand-ins for the native title-bar minimize/close buttons the frameless
  // window no longer has — see the header controls in App.jsx.
  ipcMain.on('window:minimize', () => {
    minimizeMainWindow()
  })

  ipcMain.on('window:close', () => {
    closeMainWindow()
  })

  // Guards against overlapping capture/search runs regardless of trigger
  // source (button click vs. global shortcut racing each other). This spans
  // the *entire* capture → upload → search lifecycle in one lock, since two
  // overlapping Lens searches on the same webview can interleave requests
  // and Google rejects the result as a malformed request.
  let captureBusy = false

  // Combined capture + upload + search, all under one lock, so a second
  // trigger while the first is still running is rejected outright instead
  // of starting a second navigation on the same webview concurrently.
  ipcMain.handle('capture-and-search', async (event, contentsId) => {
    if (captureBusy) return { error: 'Already capturing — please wait' }
    if (typeof contentsId !== 'number') return { error: 'No target browser view' }
    captureBusy = true
    let shot = null
    try {
      shot = await captureScreen()
      if (!shot) return { error: 'Screen capture failed' }

      const notify = (status) => event.sender.send('lens-progress', status)
      // Overall safety net: if anything inside hangs (a CDP call that never
      // resolves, a debugger disconnect, etc.), this still fails after 45s
      // instead of leaving captureBusy stuck forever and blocking every
      // future capture silently.
      await Promise.race([
        searchGoogleLensInWebview(contentsId, shot.path, notify),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('Search timed out after 45s')), 45000)
        )
      ])
      return { ok: true, preview: shot.preview }
    } catch (error) {
      console.error('Google Lens search failed:', error)
      return { error: error.message }
    } finally {
      captureBusy = false
      // The screenshot can contain anything that was on screen — never leave
      // it sitting in temp, on the failure paths either.
      if (shot) fs.promises.unlink(shot.path).catch(() => {})
    }
  })

  // Alternative to the Lens flow: capture → single multimodal API call (or
  // local OCR when no key is configured). Shares captureBusy with the Lens
  // handler so the two can never capture/hide the window at the same time.
  ipcMain.handle('capture-and-answer', async (event) => {
    if (captureBusy) return { error: 'Already capturing — please wait' }
    captureBusy = true
    let shot = null
    try {
      shot = await captureScreen()
      if (!shot) return { error: 'Screen capture failed' }

      const onProgress = (status) => event.sender.send('ai-progress', status)
      const result = await answerFromScreenshot({ imagePath: shot.path, onProgress })
      return { ok: true, preview: shot.preview, ...result }
    } catch (error) {
      console.error('AI answer failed:', error)
      return { error: error.message }
    } finally {
      captureBusy = false
      if (shot) fs.promises.unlink(shot.path).catch(() => {})
    }
  })

  // Screen share mode: capture the screen behind the app, read it with the
  // local OCR engine, and hand the renderer a plain Google text query. Shares
  // captureBusy with the other two pipelines so the window can never be
  // hidden/captured by two flows at once.
  ipcMain.handle('screen:read-and-query', async (event) => {
    if (captureBusy) return { error: 'Already capturing — please wait' }
    captureBusy = true
    let shot = null
    try {
      const notify = (status) => event.sender.send('screen-progress', status)
      shot = await captureScreen()
      if (!shot) return { error: 'Screen capture failed' }

      notify('Reading the screen...')
      const text = await extractText(shot.path)
      const query = buildSearchQuery(text)
      const captureBlocked = shot.blackRatio > PROTECTED_BLACK_RATIO
      if (!query) {
        return {
          preview: shot.preview,
          error: captureBlocked
            ? 'That window blocks screen capture, so it came through black — Windows enforces this for banking and DRM-protected apps and no capture tool can read it.'
            : 'No readable text found on screen'
        }
      }

      notify('Searching Google...')
      return {
        ok: true,
        preview: shot.preview,
        text,
        query,
        // Some text was readable, but part of the screen still came back
        // black — tell the renderer so it can warn that the search may be
        // based on an incomplete read.
        captureBlocked,
        url: `https://www.google.com/search?q=${encodeURIComponent(query)}`
      }
    } catch (error) {
      console.error('Screen read failed:', error)
      return { error: error.message }
    } finally {
      captureBusy = false
      if (shot) fs.promises.unlink(shot.path).catch(() => {})
    }
  })

  // Lens-style "copy background text": drag-select a region, OCR it, copy
  // it to the clipboard. Has its own lock (selectRegionAndCopyText) rather
  // than sharing captureBusy — it opens its own overlay window instead of
  // using a webview/live-mirror, so it can't collide with the other three.
  ipcMain.handle('region:select-and-copy', (event) =>
    selectRegionAndCopyText((status) => event.sender.send('region-progress', status))
  )

  // AI chat mode: a typed question plus the thread so far. Intentionally
  // outside captureBusy — it never touches the screen or hides the window,
  // so it can run while a capture is in flight.
  ipcMain.handle('ai:chat', async (event, payload) => {
    const { text, history } = payload || {}
    try {
      return await answerFromChat({
        text,
        history,
        onProgress: (status) => event.sender.send('ai-progress', status)
      })
    } catch (error) {
      console.error('AI chat failed:', error)
      return { error: error.message }
    }
  })

  ipcMain.handle('ai:get-settings', () => getPublicSettings())
  ipcMain.handle('ai:set-settings', (_event, settings) => saveSettings(settings || {}))
  ipcMain.handle('ai:test-connection', () => testConnection())

  ipcMain.handle('window:set-content-protection', (_event, enabled) =>
    setContentProtection(enabled)
  )

  ipcMain.handle('window:set-always-on-top', (_event, enabled) => setAlwaysOnTopPreference(enabled))

  ipcMain.on('window:resize-by', (_event, dw, dh) => {
    resizeWindowBy(dw, dh)
  })
}
