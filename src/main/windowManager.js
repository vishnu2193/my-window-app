import { app, shell, BrowserWindow } from 'electron'
import { join } from 'path'
import iconPng from '../../resources/icon.png?asset'
import iconIco from '../../resources/icon.ico?asset'

// Windows picks the closest size out of a multi-resolution .ico, which keeps
// the taskbar button and Alt+Tab crisp; everything else takes the PNG.
const icon = process.platform === 'win32' ? iconIco : iconPng

let mainWindow = null
// Survives window recreation (needed to shrink a transparent window on
// Windows, which otherwise refuses to shrink via setSize once grown).
let contentProtectionOn = false
// Default on so the app doesn't get hidden behind other windows the moment
// you click one (normal window-stacking behavior otherwise).
let alwaysOnTopOn = true

// Electron's default always-on-top level is 'floating', and on Windows every
// level from 'floating' up to 'status' is placed *below* the taskbar band —
// the same band a maximized or borderless-fullscreen app lands in. So when
// another app opened "full", it covered this window: Electron still reported
// the window as visible and focusable, but every click went to the app
// underneath, which looks exactly like the app having frozen.
// 'screen-saver' is the highest band (above the taskbar), which is where an
// always-on-top overlay actually has to live.
const ALWAYS_ON_TOP_LEVEL = 'screen-saver'

export function getMainWindow() {
  return mainWindow
}

// Called by the renderer's own header buttons, which stand in for the
// native title-bar minimize/close controls the frameless window no longer
// has (see `frame: false` below) — those two still need *some* way to
// trigger them.
export function minimizeMainWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize()
}

// `close()` (not `hide()`/`app.quit()` directly) so it goes through the
// window's normal close path — `window-all-closed` in main/index.js already
// calls `app.quit()` for it on Windows, so this always fully exits with
// nothing left running in the background or taskbar.
export function closeMainWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close()
}

export function applyAlwaysOnTop(win) {
  if (!win || win.isDestroyed()) return
  if (!alwaysOnTopOn) {
    win.setAlwaysOnTop(false)
    return
  }
  // When two windows are both topmost, Windows orders them by whichever
  // asserted it last — so simply being already-true is not enough to get back
  // above an app that went fullscreen after us. Dropping and re-applying
  // forces a fresh SetWindowPos(HWND_TOPMOST) that puts this window back on
  // top. Neither call activates the window, so this never steals focus.
  win.setAlwaysOnTop(false)
  win.setAlwaysOnTop(true, ALWAYS_ON_TOP_LEVEL)
}

// There is no event for "another window just covered us" — an app going
// fullscreen claims topmost for itself and Electron is never told — so the
// only way to stay on top is to re-assert it on a timer. Two cheap
// SetWindowPos calls per second, and only while a window is actually visible
// and unfocused (if it's focused it's already on top).
const TOP_REASSERT_INTERVAL_MS = 1000
let alwaysOnTopWatchdog = null

export function startAlwaysOnTopWatchdog() {
  if (alwaysOnTopWatchdog) return
  // Global shortcuts are dispatched on the main process, so anything that
  // blocks its event loop also stops every shortcut from firing — the app
  // then looks completely dead rather than just covered. This timer is
  // supposed to tick once a second, so how late it actually is measures how
  // long the main process was blocked. Logged so a real stall can be told
  // apart from a window that is merely buried.
  let lastTickAt = Date.now()
  alwaysOnTopWatchdog = setInterval(() => {
    const now = Date.now()
    const lateBy = now - lastTickAt - TOP_REASSERT_INTERVAL_MS
    lastTickAt = now
    if (lateBy > 1500) {
      console.warn(`[main] event loop blocked for ~${lateBy}ms — shortcuts were dead meanwhile`)
    }
    if (!alwaysOnTopOn) return
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed() || !win.isVisible() || win.isFocused()) continue
      applyAlwaysOnTop(win)
    }
  }, TOP_REASSERT_INTERVAL_MS)
}

export function stopAlwaysOnTopWatchdog() {
  if (!alwaysOnTopWatchdog) return
  clearInterval(alwaysOnTopWatchdog)
  alwaysOnTopWatchdog = null
}

// DevTools in a detached window keeps its own taskbar entry, so close it too.
export function hideApp() {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.webContents.isDevToolsOpened()) win.webContents.closeDevTools()
    win.setSkipTaskbar(true)
    win.hide()
  }
}

// Drags a window out from under whatever is covering it and gives it the
// foreground. show()/focus() alone are not enough on Windows: a window in a
// lower always-on-top band can only be raised *within* its own band, so while
// a fullscreen app holds the top band this window stays unreachable no matter
// how often it is shown. Forcing the top band first is what lets it escape.
function forceForeground(win) {
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  if (!win.isVisible()) win.show()
  // Hiding sets skipTaskbar unconditionally; restore the user's real setting
  // so the taskbar button comes back unless capture protection is on.
  win.setSkipTaskbar(contentProtectionOn)
  // Claim the top band even when always-on-top is switched off — otherwise
  // there is no way back onto the screen from under a fullscreen window.
  win.setAlwaysOnTop(true, ALWAYS_ON_TOP_LEVEL)
  win.moveTop()
  win.focus()
  // If the user has always-on-top off, let go of the top band once the
  // window has actually been raised, so this stays a rescue and not a
  // silent override of their setting.
  if (!alwaysOnTopOn) {
    setTimeout(() => {
      if (!win.isDestroyed()) win.setAlwaysOnTop(false)
    }, 500)
  }
}

export function showApp() {
  for (const win of BrowserWindow.getAllWindows()) {
    forceForeground(win)
  }
  app.focus({ steal: true })
  mainWindow?.focus()
}

// Windows has a long-standing bug (electron/electron#29085, #45990, #47834)
// where a content-protected window that gets hidden and shown again can
// start rendering as a solid BLACK rectangle in screenshots/captures instead
// of properly passing through to whatever is behind it. This app hides and
// re-shows its own window on *every single capture* (hideApp()/showApp()),
// which is exactly the trigger — so a capture taken right after an earlier
// one can come back with a black hole sitting where this (supposedly
// invisible) window is, right over whatever the user was trying to read.
// Protection is only meaningful while the window is actually visible (for
// live tools like Zoom/Teams); during this app's own captures the window is
// genuinely hidden anyway, so there is nothing to protect — dropping it for
// the duration sidesteps the bug entirely instead of trying to out-guess it.
export function suspendContentProtectionForCapture() {
  if (!contentProtectionOn) return () => {}
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.setContentProtection(false)
  }
  return () => {
    if (!contentProtectionOn) return
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.setContentProtection(true)
    }
  }
}

export function setContentProtection(enabled) {
  const on = Boolean(enabled)
  contentProtectionOn = on
  for (const win of BrowserWindow.getAllWindows()) {
    win.setContentProtection(on)
    // The taskbar is itself captured during a share, so drop the button too.
    win.setSkipTaskbar(on)
  }
  return on
}

export function setAlwaysOnTopPreference(enabled) {
  const on = Boolean(enabled)
  alwaysOnTopOn = on
  for (const win of BrowserWindow.getAllWindows()) {
    applyAlwaysOnTop(win)
  }
  return on
}

export function createWindow(bounds) {
  // Create the browser window.
  mainWindow = new BrowserWindow({
    width: bounds?.width ?? 900,
    height: bounds?.height ?? 670,
    ...(bounds ? { x: bounds.x, y: bounds.y } : {}),
    show: false,
    title: 'Defender Pro',
    autoHideMenuBar: true,
    skipTaskbar: true,
    resizable: true,
    // No native title bar — its minimize/close buttons are replaced by the
    // renderer's own header controls (App.jsx), which can be hidden while
    // "Invisible to screen share" is on (so nothing stands out as something
    // to click by accident) in a way the OS's own title bar never could be.
    // The header area is marked as a drag region in CSS to make up for the
    // lost native title-bar dragging.
    frame: false,
    alwaysOnTop: alwaysOnTopOn,
    // Lets the renderer make its background crisply see-through when
    // "Invisible to screen share" is on — must be set here, can't be
    // toggled afterwards. Trade-off: Windows drops drag-to-resize AND
    // refuses to shrink a transparent window via setSize at all once it's
    // grown (confirmed: getSize() still reports the larger size after a
    // shrink attempt) — so shrinking is done by recreating the window
    // instead (see resizeWindowBy below).
    transparent: true,
    backgroundColor: '#00000000',
    icon,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      webviewTag: true
    }
  })

  // Off by default; the renderer's "Invisible to screen share" toggle turns
  // this (and setSkipTaskbar) on via window:set-content-protection.
  mainWindow.setContentProtection(contentProtectionOn)
  mainWindow.setSkipTaskbar(contentProtectionOn)
  const thisWindow = mainWindow
  // The constructor's alwaysOnTop option uses the default 'floating' level,
  // which on Windows sits below the taskbar band — re-apply it at the level
  // that actually keeps the window above fullscreen apps.
  applyAlwaysOnTop(thisWindow)
  thisWindow.on('ready-to-show', () => {
    thisWindow.show()
    applyAlwaysOnTop(thisWindow)
  })
  // Whenever something else takes the foreground (an app going fullscreen is
  // exactly this), immediately put this window back on top instead of waiting
  // up to a second for the watchdog tick.
  thisWindow.on('blur', () => applyAlwaysOnTop(thisWindow))
  // Safety net: if ready-to-show never fires (e.g. a load failure), the
  // window would otherwise stay invisible forever — force it visible.
  setTimeout(() => {
    if (!thisWindow.isDestroyed() && !thisWindow.isVisible()) thisWindow.show()
  }, 3000)

  // A genuinely wedged renderer (infinite loop, blocked main-world script)
  // leaves the window painted but dead to every click. Electron tells us when
  // that happens, so recover instead of leaving the user with a frozen app.
  thisWindow.webContents.on('unresponsive', () => {
    console.warn('[window] renderer stopped responding — reloading it')
    if (!thisWindow.isDestroyed()) thisWindow.webContents.reload()
  })
  thisWindow.webContents.on('responsive', () => {
    console.log('[window] renderer is responsive again')
  })
  // A crashed/killed renderer paints nothing and never recovers on its own.
  thisWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error('[window] renderer process gone:', details.reason)
    if (details.reason === 'clean-exit' || thisWindow.isDestroyed()) return
    thisWindow.webContents.reload()
  })

  // Guarded by identity: when shrinking recreates the window, the *old*
  // window's closed event must not null out the *new* mainWindow reference.
  thisWindow.on('closed', () => {
    if (mainWindow === thisWindow) mainWindow = null
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  // HMR for renderer base on electron-vite cli.
  // Load the remote URL for development or the local html file for production.
  // Note: don't gate this on `is.dev` (which is `!app.isPackaged`) — the dev
  // branding script (scripts/brand-dev-electron.cjs) renames electron.exe to
  // "Defender Pro.exe" so the taskbar/Task Manager show the right name, but
  // Electron's isPackaged detection considers any exe not named "electron*"
  // to be packaged. That silently made is.dev false in dev builds, which
  // caused the app to always load the stale, pre-built out/renderer bundle
  // instead of the live Vite dev server. ELECTRON_RENDERER_URL is only ever
  // set by electron-vite's dev CLI, so it alone is a reliable dev-mode check.
  if (process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  return mainWindow
}

// Compensates for losing drag-to-resize on the transparent window.
// Growing works fine via setSize, but Windows refuses to shrink a
// transparent window at all once it's grown (confirmed via testing —
// getSize() keeps reporting the larger size) — so shrinking recreates
// the window instead, which is the only way that actually works.
export function resizeWindowBy(dw, dh) {
  if (!mainWindow) return
  const bounds = mainWindow.getBounds()
  const targetW = Math.max(300, bounds.width + dw)
  const targetH = Math.max(200, bounds.height + dh)

  if (dw >= 0 && dh >= 0) {
    mainWindow.setSize(targetW, targetH)
    return
  }

  const wasVisible = mainWindow.isVisible()
  const oldWindow = mainWindow
  createWindow({ x: bounds.x, y: bounds.y, width: targetW, height: targetH })
  if (wasVisible) {
    mainWindow.once('ready-to-show', () => oldWindow.close())
  } else {
    oldWindow.close()
  }
}
