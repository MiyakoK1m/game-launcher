'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const object = (name, req) => {
  if (!req || typeof req !== 'object') throw new Error(`${name}: ожидается объект`);
  return req; // содержимое строго проверяет main
};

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
  getPadHotkey: () => ipcRenderer.invoke('get-pad-hotkey'), // { enabled, available }
  setPadHotkey: (req) => ipcRenderer.invoke('set-pad-hotkey', object('setPadHotkey', req)), // { enabled: boolean }
  onPadHotkey: (cb) => ipcRenderer.on('pad-hotkey', () => cb()), // лаунчер вызван удержанием Start; без данных
  getAppInfo: () => ipcRenderer.invoke('get-app-info'),
  openReleases: () => ipcRenderer.invoke('open-releases'),
  openMessenger: (id) => ipcRenderer.invoke('open-messenger', id), // 'discord' | 'telegram' | 'whatsapp' -> { ok, target?, appFailed?, duplicate?, message? }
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
  onGameInstalled: (cb) => ipcRenderer.on('game-installed', (_e, p) => cb(p)), // { titles } - ожидавшие игры установились
  onGameState: (cb) => ipcRenderer.on('game-state', (_e, st) => cb(st)), // { key, state: 'launching'|'started'|'away'|'returned'|'exited'|'timeout', code?, signal? }
  onLeaveFullScreen: (cb) => ipcRenderer.on('leave-full-screen', () => cb()),
  onProgress: (cb) => ipcRenderer.on('scan-progress', (_e, m) => cb(m)),
  // Игры без лаунчера, платформа «ПК» (ADR 0004, раздел 12). Пути для запуска и обхода из renderer не передаются.
  getPcFolders: () => ipcRenderer.invoke('get-pc-folders'),
  addPcFolder: () => ipcRenderer.invoke('add-pc-folder'),
  removePcFolder: (req) => ipcRenderer.invoke('remove-pc-folder', object('removePcFolder', req)), // { path }
  addPcExe: () => ipcRenderer.invoke('add-pc-exe'),
  getPcCandidates: (req) => ipcRenderer.invoke('get-pc-candidates', object('getPcCandidates', req)), // { key }
  setPcExe: (req) => ipcRenderer.invoke('set-pc-exe', object('setPcExe', req)), // { key, rel }
  hidePcGame: (req) => ipcRenderer.invoke('hide-pc-game', object('hidePcGame', req)), // { key }
  unhidePcGame: (req) => ipcRenderer.invoke('unhide-pc-game', object('unhidePcGame', req)), // { id }
  renamePcGame: (req) => ipcRenderer.invoke('rename-pc-game', object('renamePcGame', req)), // { key, title }
  onPcFolders: (cb) => ipcRenderer.on('pc-folders', (_e, s) => cb(s)),
  // Удаление игр и место на дисках (ADR 0006).
  getUninstallPlan: (req) => ipcRenderer.invoke('get-uninstall-plan', object('getUninstallPlan', req)), // { key }
  uninstallGame: (req) => ipcRenderer.invoke('uninstall-game', object('uninstallGame', req)), // { key, token } из getUninstallPlan
  getStorage: () => ipcRenderer.invoke('get-storage'),
  stopStorage: () => ipcRenderer.invoke('stop-storage'),
  onStorage: (cb) => ipcRenderer.on('storage-updated', (_e, s) => cb(s)),
  onLibraryUpdated: (cb) => ipcRenderer.on('library-updated', (_e, lib) => cb(lib)),
  onGameIcons: (cb) => ipcRenderer.on('game-icons', (_e, list) => cb(list)),
});
