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
    if (!req || typeof req !== 'object') throw new Error('setAutostart: ожидается объект { enabled: boolean }');
    return ipcRenderer.invoke('set-autostart', req); // как есть — строго валидирует main
  },
  getAppInfo: () => ipcRenderer.invoke('get-app-info'),
  openReleases: () => ipcRenderer.invoke('open-releases'),
  getGenresState: () => ipcRenderer.invoke('get-genres-state'),
  setGenreFetch: (req) => {
    if (!req || typeof req !== 'object') throw new Error('setGenreFetch: ожидается объект { enabled: boolean }');
    return ipcRenderer.invoke('set-genre-fetch', req); // как есть — строго валидирует main
  },
  clearGenreCache: () => ipcRenderer.invoke('clear-genre-cache'),
  onGenresProgress: (cb) => ipcRenderer.on('genres-progress', (_e, p) => cb(p)),
  onGenresUpdated: (cb) => ipcRenderer.on('genres-updated', (_e, list) => cb(list)),
  isWindowVisible: () => ipcRenderer.invoke('is-window-visible'),
  onWindowShown: (cb) => ipcRenderer.on('window-shown', () => cb()),
  getUnblockState: () => ipcRenderer.invoke('get-unblock-state'),
  unblockSelf: () => ipcRenderer.invoke('unblock-self'),
  minimizeWindow: () => ipcRenderer.invoke('minimize-window'),
  quitApp: () => ipcRenderer.invoke('quit-app'),
  logStartup: (code, data) => ipcRenderer.invoke('log-startup', code, data), // журнал старта; main принимает только коды из белого списка
  onEnterBigPicture: (cb) => ipcRenderer.on('enter-big-picture', () => cb()),
  onGameState: (cb) => ipcRenderer.on('game-state', (_e, st) => cb(st)), // { key, state: 'launching'|'started'|'away'|'returned'|'exited'|'timeout', code?, signal? }
  onLeaveFullScreen: (cb) => ipcRenderer.on('leave-full-screen', () => cb()),
  onProgress: (cb) => ipcRenderer.on('scan-progress', (_e, m) => cb(m)),
});
