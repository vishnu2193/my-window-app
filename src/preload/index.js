import { contextBridge, ipcRenderer } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'

// Custom APIs for renderer
const api = {
  hideWindow: () => ipcRenderer.send('window:hide'),
  setContentProtection: (enabled) => ipcRenderer.invoke('window:set-content-protection', enabled),
  setAlwaysOnTop: (enabled) => ipcRenderer.invoke('window:set-always-on-top', enabled),
  resizeBy: (dw, dh) => ipcRenderer.send('window:resize-by', dw, dh),
  // AI answer mode (no browser automation): capture → vision model, or local
  // OCR when no API key is configured.
  captureAndAnswer: () => ipcRenderer.invoke('capture-and-answer'),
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
