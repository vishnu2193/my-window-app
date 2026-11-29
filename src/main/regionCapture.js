import { BrowserWindow, clipboard, ipcMain } from 'electron'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { hideApp, showApp, suspendContentProtectionForCapture } from './windowManager'
import {
  capturePrimaryDisplayImageRetrying,
  measureBlackRatio,
  PROTECTED_BLACK_RATIO
} from './screenCapture'
import { extractText } from './ai'

// Minimal, self-contained drag-to-select overlay: dims the screen, lets the
// user draw a rectangle, and reports it back over IPC on mouseup (or reports
// a cancellation on Escape / a too-small drag). Built as an inline HTML
// string rather than a renderer route — it's a one-off native-feeling tool
// window with no app UI of its own, so it doesn't need a bundler entry.
// nodeIntegration is only safe here because the window never loads anything
// but this trusted, locally-built markup.
const OVERLAY_HTML = `<!doctype html>
<html><head><meta charset="utf-8" />
<style>
  /* Plain arrow everywhere, including while dragging: a crosshair (or an
     I-beam from the drag being read as a text selection) is a giveaway that
     a capture tool is running, so user-select is off and the cursor is
     pinned to the normal pointer the rest of the desktop shows. */
  html, body, * { cursor: default !important; -webkit-user-select: none; user-select: none; }
  /* Effectively invisible: the screenshot is already taken before this
     overlay opens, so it needs no dimming to do its job — a visible tint
     would just advertise that something is running. The alpha is 0.01
     rather than 0 because a fully transparent window stops registering
     mouse events on Windows, and this still needs to catch the drag. */
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: rgba(0,0,0,0.01); }
  /* Only visual feedback left, and only while actually dragging: a thin
     blue outline of the selection. Blue (not white) so the edges stay
     visible against light app backgrounds too, which is what tells you
     exactly where the copy starts and ends. */
  #sel { position: fixed; border: 1px solid rgba(77,163,255,0.95); background: rgba(77,163,255,0.12); display: none; pointer-events: none; }
</style></head>
<body>
  <div id="sel"></div>
  <script>
    const { ipcRenderer } = require('electron')
    const sel = document.getElementById('sel')
    let startX = 0, startY = 0, dragging = false
    function rectFrom(x1, y1, x2, y2) {
      return { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) }
    }
    window.addEventListener('mousedown', (e) => {
      // Stops the browser treating the drag as a native text/element drag,
      // which would briefly swap the arrow for an I-beam or drag cursor.
      e.preventDefault()
      dragging = true
      startX = e.clientX; startY = e.clientY
      Object.assign(sel.style, { display: 'block', left: startX + 'px', top: startY + 'px', width: '0px', height: '0px' })
    })
    window.addEventListener('mousemove', (e) => {
      if (!dragging) return
      const r = rectFrom(startX, startY, e.clientX, e.clientY)
      Object.assign(sel.style, { left: r.x + 'px', top: r.y + 'px', width: r.width + 'px', height: r.height + 'px' })
    })
    window.addEventListener('mouseup', (e) => {
      if (!dragging) return
      dragging = false
      const r = rectFrom(startX, startY, e.clientX, e.clientY)
      if (r.width < 4 || r.height < 4) { ipcRenderer.send('region-select:cancel'); return }
      ipcRenderer.send('region-select:done', r)
    })
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') ipcRenderer.send('region-select:cancel')
    })
  </script>
</body></html>`

// Encoded once at module load instead of on every region selection — the
// markup never changes, so re-serializing and re-encoding it per capture
// was wasted work on a string that's always identical.
const OVERLAY_DATA_URL = `data:text/html;charset=utf-8,${encodeURIComponent(OVERLAY_HTML)}`

let overlayWindow = null

function closeOverlay() {
  const win = overlayWindow
  overlayWindow = null
  if (win && !win.isDestroyed()) win.close()
}

// Opens the fullscreen overlay on the given display and resolves with the
// selected rectangle in that display's logical (CSS) coordinates, or null if
// the user cancelled (Escape, a near-zero drag, or closing the window).
function pickRegion(display) {
  return new Promise((resolve) => {
    let settled = false
    const cleanup = () => {
      ipcMain.removeListener('region-select:done', onDone)
      ipcMain.removeListener('region-select:cancel', onCancel)
      closeOverlay()
    }
    const onDone = (_event, rect) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(rect)
    }
    const onCancel = () => {
      if (settled) return
      settled = true
      cleanup()
      resolve(null)
    }
    ipcMain.once('region-select:done', onDone)
    ipcMain.once('region-select:cancel', onCancel)

    overlayWindow = new BrowserWindow({
      x: display.bounds.x,
      y: display.bounds.y,
      width: display.bounds.width,
      height: display.bounds.height,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      movable: false,
      fullscreenable: false,
      skipTaskbar: true,
      show: false,
      webPreferences: {
        nodeIntegration: true,
        contextIsolation: false,
        sandbox: false
      }
    })
    overlayWindow.setAlwaysOnTop(true, 'screen-saver')
    // The overlay is invisible to the user, but without this it would still
    // be a capturable window — excluding it keeps it out of Teams/Zoom/Meet
    // shares the same way the main window's protection mode works.
    overlayWindow.setContentProtection(true)
    overlayWindow.once('ready-to-show', () => {
      overlayWindow?.show()
      overlayWindow?.focus()
    })
    // Covers Alt+F4 / the overlay being torn down some other way, so this
    // never hangs waiting for an IPC message that can no longer arrive.
    overlayWindow.once('closed', () => {
      overlayWindow = null
      onCancel()
    })
    overlayWindow.loadURL(OVERLAY_DATA_URL)
  })
}

// Guards the whole select → capture → OCR → clipboard lifecycle so a second
// trigger (shortcut racing a button click) can't open a second overlay.
let busy = false

// Lets the user drag-select a region of whatever is behind the app, reads
// the text in it with local OCR, and copies it straight to the clipboard —
// the same "copy text Windows itself can't select" idea as Google Lens,
// applied to this app's own screen-reading pipeline instead of an image.
export async function selectRegionAndCopyText(onProgress = () => {}) {
  if (busy) return { error: 'Already selecting a region — please wait' }
  busy = true
  try {
    // See suspendContentProtectionForCapture in windowManager.js: this
    // window is about to be genuinely hidden for the capture anyway, so
    // drop content protection for the duration to avoid the Windows bug
    // where hiding/showing a protected window makes it paint as solid black
    // in screenshots instead of properly letting whatever is behind it
    // (like the page the user is trying to copy from) show through.
    const restoreProtection = suspendContentProtectionForCapture()
    hideApp()
    await new Promise((r) => setTimeout(r, 250))

    let image, display, scaleFactor
    try {
      ;({ image, display, scaleFactor } = await capturePrimaryDisplayImageRetrying())
    } catch (err) {
      console.error('Region capture failed:', err)
      return { error: 'Screen capture failed' }
    } finally {
      restoreProtection()
      showApp()
    }

    onProgress('Drag to select text to copy…')
    const rect = await pickRegion(display)
    if (!rect) return { cancelled: true }

    // The overlay reports CSS pixels relative to the display; the captured
    // image is in physical pixels, so scale up by the same factor
    // desktopCapturer was asked to render at.
    const crop = {
      x: Math.max(0, Math.round(rect.x * scaleFactor)),
      y: Math.max(0, Math.round(rect.y * scaleFactor)),
      width: Math.max(1, Math.round(rect.width * scaleFactor)),
      height: Math.max(1, Math.round(rect.height * scaleFactor))
    }

    let tempFile = null
    try {
      onProgress('Reading selected text…')
      const cropped = image.crop(crop)
      // Check the selection itself, not the whole screen — a black rect can
      // sit over just this one region (a capture-protected window, DRM
      // video) while the rest of the screenshot is completely normal.
      const blackRatio = measureBlackRatio(cropped)
      tempFile = path.join(os.tmpdir(), 'region-ocr-' + Date.now() + '.png')
      await fs.promises.writeFile(tempFile, cropped.toPNG())
      const text = await extractText(tempFile)
      if (!text) {
        return {
          error:
            blackRatio > PROTECTED_BLACK_RATIO
              ? 'That selection came through black — it overlaps a window that blocks screen capture (banking/DRM content, or this app itself). Move or resize the app window so it is not over the area you want to copy, then try again.'
              : 'No readable text found in that selection'
        }
      }

      clipboard.writeText(text)
      return { ok: true, text }
    } catch (err) {
      console.error('Region OCR failed:', err)
      return { error: err.message }
    } finally {
      if (tempFile) fs.promises.unlink(tempFile).catch(() => {})
    }
  } finally {
    busy = false
  }
}
