import { app, BrowserWindow, globalShortcut } from 'electron'
import { electronApp, optimizer } from '@electron-toolkit/utils'
import { terminateOcr } from './ai'
import { createWindow, startAlwaysOnTopWatchdog, stopAlwaysOnTopWatchdog } from './windowManager'
import { registerIpcHandlers } from './ipcHandlers'
import { registerAppShortcuts } from './shortcuts'

// Must happen before 'ready'. Without it Electron falls back to the binary's
// own name — which is literally "Electron" during development — and that name
// is what Windows shows in the taskbar and what names the userData folder.
app.setName('Defender Pro')

// On some Windows GPU-driver/DWM combinations, Chromium's newer Windows
// Graphics Capture (WGC) based window/screen capturers hand desktopCapturer
// and getDisplayMedia a frame before WGC's swapchain hand-off has actually
// completed, which is what shows up as a solid black window/screen capture.
// Forcing Chromium back onto its older (GDI-based) capturers avoids that
// race entirely. Must be set before 'ready' — Chromium picks its capturer
// implementation at startup and ignores the switch afterwards.
app.commandLine.appendSwitch('disable-features', 'AllowWgcWindowCapturer,AllowWgcScreenCapturer')
// A heavier hammer for machines where the above isn't enough (rare — GPU
// compositing itself, not just WGC, producing black frames). Left off by
// default since this app relies on GPU compositing for its transparent,
// always-on-top window; only enable if black frames persist after the
// switch above:
// app.disableHardwareAcceleration()

// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
app.whenReady().then(() => {
  // Set app user model id for windows
  electronApp.setAppUserModelId('com.defenderpro.app')

  // Default open or close DevTools by F12 in development
  // and ignore CommandOrControl + R in production.
  // see https://github.com/alex8088/electron-toolkit/tree/master/packages/utils
  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  registerIpcHandlers()

  createWindow()
  // Keeps the window above apps that go fullscreen after it (see the
  // watchdog's comment — there's no event for being covered).
  startAlwaysOnTopWatchdog()

  registerAppShortcuts()

  app.on('activate', function () {
    // On macOS it's common to re-create a window in the app when the
    // dock icon is clicked and there are no other windows open.
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('will-quit', () => {
  globalShortcut.unregisterAll()
  stopAlwaysOnTopWatchdog()
  // The OCR worker runs in its own thread and would otherwise keep the
  // process alive after the windows are gone.
  terminateOcr()
})

// Main process code is split across focused modules in this directory:
// windowManager.js (window lifecycle/always-on-top), screenCapture.js
// (screenshot capture + black-frame detection), searchQuery.js (OCR text ->
// Google query), googleLensSearch.js (search-by-image automation),
// shortcuts.js (global shortcuts) and ipcHandlers.js (renderer IPC).
