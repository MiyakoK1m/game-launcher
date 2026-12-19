'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getState: () => ipcRenderer.invoke('get-state'),
  scan: () => ipcRenderer.invoke('scan'),
  saveSettings: (patch) => ipcRenderer.invoke('save-settings', patch),
  epicLogin: () => ipcRenderer.invoke('epic-login'),
  epicLogout: () => ipcRenderer.invoke('epic-logout'),
  run: (action) => ipcRenderer.invoke('run', action),
  setFullScreen: (on) => ipcRenderer.invoke('set-fullscreen', on),
  startInBigPicture: () => process.argv.includes('--bigpicture'),
  onProgress: (cb) => ipcRenderer.on('scan-progress', (_e, m) => cb(m)),
});
