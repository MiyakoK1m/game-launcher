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
  getAutostart: () => ipcRenderer.invoke('get-autostart'),
  setAutostart: (req) => {
    if (!req || typeof req !== 'object') throw new Error('setAutostart: ожидается объект { enabled: boolean, hidden: boolean }');
    return ipcRenderer.invoke('set-autostart', req); // как есть — строго валидирует main
  },
  isWindowVisible: () => ipcRenderer.invoke('is-window-visible'),
  onWindowShown: (cb) => ipcRenderer.on('window-shown', () => cb()),
  quitApp: () => ipcRenderer.invoke('quit-app'),
  startHidden: () => process.argv.includes('--hidden-start'),
  onEnterBigPicture: (cb) => ipcRenderer.on('enter-big-picture', () => cb()),
  startInBigPicture: () => process.argv.includes('--bigpicture'),
  onLeaveFullScreen: (cb) => ipcRenderer.on('leave-full-screen', () => cb()),
  onProgress: (cb) => ipcRenderer.on('scan-progress', (_e, m) => cb(m)),
});
