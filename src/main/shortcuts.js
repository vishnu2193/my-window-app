import { globalShortcut } from 'electron'
import { getMainWindow, createWindow, hideApp, showApp, applyAlwaysOnTop } from './windowManager'

// register() returns false (without throwing) if the combo is already
// claimed by the OS or another app — log it so a silent failure is visible.
function registerShortcut(accelerator, handler) {
  const ok = globalShortcut.register(accelerator, handler)
  console.log(
    ok
      ? `[shortcut] registered ${accelerator}`
      : `[shortcut] FAILED to register ${accelerator} (already in use?)`
  )
  return ok
}

// Registers every global shortcut the app relies on. Call once, during
// app.whenReady(); globalShortcut.unregisterAll() on quit tears them back down.
export function registerAppShortcuts() {
  // Rescue / hide toggle.
  // Deliberately keyed on isFocused(), NOT isVisible(): a window buried under
  // a fullscreen app is still "visible" as far as Electron is concerned, so
  // branching on that would hide the window the moment the user was pressing
  // it to get the app back — which is why it looked like the shortcut did
  // nothing. If the window is not the focused window, the user wants it
  // back; only hide when it is genuinely in use.
  // Debounced because Windows' key-repeat fires this repeatedly while held.
  let lastHideToggleAt = 0
  registerShortcut('CommandOrControl+Shift+H', () => {
    const now = Date.now()
    if (now - lastHideToggleAt < 600) return
    lastHideToggleAt = now
    const mainWindow = getMainWindow()
    if (!mainWindow || mainWindow.isDestroyed()) return createWindow()
    if (mainWindow.isVisible() && mainWindow.isFocused()) {
      hideApp()
    } else {
      showApp()
    }
  })

  // Unconditional "give me the window back", for when the toggle above has
  // put it in a state the user can't see well enough to reason about. This
  // one can only ever reveal the window, never hide it.
  registerShortcut('CommandOrControl+Shift+R', () => {
    const mainWindow = getMainWindow()
    if (!mainWindow || mainWindow.isDestroyed()) return createWindow()
    showApp()
  })

  // Trigger Capture Screen from anywhere, even if the app isn't focused.
  // Windows fires key-repeat events while the combo is held, which would
  // otherwise invoke this multiple times for a single press — debounce it.
  let lastCaptureTriggerAt = 0
  registerShortcut('CommandOrControl+Alt+S', () => {
    const now = Date.now()
    if (now - lastCaptureTriggerAt < 1500) return
    lastCaptureTriggerAt = now
    const mainWindow = getMainWindow()
    if (!mainWindow || mainWindow.isDestroyed()) return
    // The result is only useful if the window is actually reachable
    // afterwards, so make sure it isn't left buried under a fullscreen app.
    if (!mainWindow.isVisible()) showApp()
    mainWindow.webContents.send('trigger-capture')
  })

  // Lens-style "copy background text" from anywhere: drag-select a region
  // and OCR + clipboard-copy it, even if the app isn't focused. Debounced
  // for the same key-repeat reason as the capture shortcut above.
  let lastRegionCopyTriggerAt = 0
  registerShortcut('CommandOrControl+Shift+C', () => {
    const now = Date.now()
    if (now - lastRegionCopyTriggerAt < 1500) return
    lastRegionCopyTriggerAt = now
    const mainWindow = getMainWindow()
    if (!mainWindow || mainWindow.isDestroyed()) return
    if (!mainWindow.isVisible()) showApp()
    mainWindow.webContents.send('trigger-region-copy')
  })

  // On-screen keyboard hide/show toggle, from anywhere — including while the
  // embedded Google page (a separate guest process) has keyboard focus,
  // which a renderer-only keydown listener would never see.
  let lastKeyboardToggleAt = 0
  registerShortcut('CommandOrControl+K', () => {
    const now = Date.now()
    if (now - lastKeyboardToggleAt < 400) return
    lastKeyboardToggleAt = now
    const mainWindow = getMainWindow()
    if (!mainWindow || mainWindow.isDestroyed()) return
    mainWindow.webContents.send('trigger-toggle-keyboard')
  })

  // Nudge the window around the screen with Ctrl + Arrow keys.
  const STEP = 40
  const moveWindow = (dx, dy) => {
    const mainWindow = getMainWindow()
    if (!mainWindow || mainWindow.isDestroyed()) return
    const [x, y] = mainWindow.getPosition()
    mainWindow.setPosition(x + dx, y + dy)
    // Moving a window the user can't see is pointless — a nudge also means
    // "I'm looking for this window", so bring it up with it.
    applyAlwaysOnTop(mainWindow)
    mainWindow.moveTop()
  }
  registerShortcut('CommandOrControl+Left', () => moveWindow(-STEP, 0))
  registerShortcut('CommandOrControl+Right', () => moveWindow(STEP, 0))
  registerShortcut('CommandOrControl+Up', () => moveWindow(0, -STEP))
  registerShortcut('CommandOrControl+Down', () => moveWindow(0, STEP))
}
