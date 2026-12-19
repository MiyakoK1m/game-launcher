'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getState: () => ipcRenderer.invoke('get-state'),
  scan: () => ipcRenderer.invoke('scan'),
  saveSettings: (patch) => ipcRenderer.invoke('save-settings', patch),
  epicLogin: () => ipcRenderer.invoke('epic-login'),
  epicLogout: () => ipcRenderer.invoke('epic-logout'),
  run: (req) => ipcRenderer.invoke('run', req), // { key: 'platform:id', kind: 'launch'|'launchExe'|'install'|'folder'|'store' }
  openHelp: (key) => ipcRenderer.invoke('open-help', key),
  setFullScreen: (on) => ipcRenderer.invoke('set-fullscreen', on),
  startInBigPicture: () => process.argv.includes('--bigpicture'),
  onLeaveFullScreen: (cb) => ipcRenderer.on('leave-full-screen', () => cb()),
  onProgress: (cb) => ipcRenderer.on('scan-progress', (_e, m) => cb(m)),
});
