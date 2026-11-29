import { contextBridge, ipcRenderer } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'

// Custom APIs for renderer
const api = {
  hideWindow: () => ipcRenderer.send('window:hide'),
  // Replaces the native title bar's minimize/close buttons, which the
  // frameless main window (see windowManager.js) no longer has.
  minimizeWindow: () => ipcRenderer.send('window:minimize'),
  closeWindow: () => ipcRenderer.send('window:close'),
  setContentProtection: (enabled) => ipcRenderer.invoke('window:set-content-protection', enabled),
  setAlwaysOnTop: (enabled) => ipcRenderer.invoke('window:set-always-on-top', enabled),
  resizeBy: (dw, dh) => ipcRenderer.send('window:resize-by', dw, dh),
  // AI answer mode (no browser automation): capture → vision model, or local
  // OCR when no API key is configured.
  captureAndAnswer: () => ipcRenderer.invoke('capture-and-answer'),
  // AI chat mode: send a typed message plus the thread so far for context.
  chatAnswer: (text, history) => ipcRenderer.invoke('ai:chat', { text, history }),
  // Screen share mode: read the live screen with local OCR and get back a
  // ready-to-load Google search URL for it.
  readScreenAndQuery: () => ipcRenderer.invoke('screen:read-and-query'),
  // Window picker for Screen share mode: list capturable app windows (each
  // with its Windows HWND) and choose one to mirror instead of the whole
  // screen.
  getWindows: () => ipcRenderer.invoke('get-windows'),
  selectWindow: (sourceId) => ipcRenderer.invoke('select-window', sourceId),
  // Lens-style "copy background text": drag-select a region of the screen,
  // OCR it locally, and copy the result straight to the clipboard.
  copyRegionText: () => ipcRenderer.invoke('region:select-and-copy'),
  getAiSettings: () => ipcRenderer.invoke('ai:get-settings'),
  setAiSettings: (settings) => ipcRenderer.invoke('ai:set-settings', settings),
  testAiConnection: () => ipcRenderer.invoke('ai:test-connection')
}

// Use `contextBridge` APIs to expose Electron APIs to
// renderer only if context isolation is enabled, otherwise
// just add to the DOM global.
if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  window.electron = electronAPI
  window.api = api
}
