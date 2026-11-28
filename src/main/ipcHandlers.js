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

// Live screen-share view (Screen share mode in the renderer). Without a
// handler Electron rejects getDisplayMedia outright; the user already chose
// "primary screen, no picker", so resolve it here instead of showing one.
function registerDisplayMediaHandler() {
  session.defaultSession.setDisplayMediaRequestHandler(
    (_request, callback) => {
      desktopCapturer
        .getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
        .then((sources) => {
          const display = screen.getPrimaryDisplay()
          const source =
            sources.find((s) => s.display_id === String(display.id)) || sources[0] || null
          // Video only: audio loopback isn't needed for reading the screen and
          // asking for it fails outright on some Windows setups.
          callback(source ? { video: source } : {})
        })
        .catch((err) => {
          console.error('[screen-share] could not list screen sources:', err)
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
