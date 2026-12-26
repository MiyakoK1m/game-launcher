// Загрузка настоящего main.js в Node с подставным модулем 'electron' (без Electron и Windows).
// Нужен, чтобы проверять связку жанров (очередь, кеш, IPC, события) на реальном коде main.js.
// Сеть подменена: globalThis.fetch записывает обращения и отвечает как Steam Store.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const ROOT = path.join(__dirname, '..', '..');
const MAIN = path.join(ROOT, 'main.js');
const FILE_URL = 'file:///app/renderer/index.html';

const noop = () => {};

function createHarness(opts = {}) {
  const userData = opts.userData || fs.mkdtempSync(path.join(os.tmpdir(), 'gl-main-'));
  const settingsFile = path.join(userData, 'settings.json');
  if (opts.settings) { fs.mkdirSync(userData, { recursive: true }); fs.writeFileSync(settingsFile, JSON.stringify(opts.settings)); }
  for (const [name, data] of Object.entries(opts.userFiles || {})) { fs.mkdirSync(userData, { recursive: true }); fs.writeFileSync(path.join(userData, name), JSON.stringify(data)); }
  if (opts.libraryCache) { fs.mkdirSync(userData, { recursive: true }); fs.writeFileSync(path.join(userData, 'library-cache.json'), JSON.stringify(opts.libraryCache)); }
  if (opts.genresCacheRaw !== undefined) { fs.mkdirSync(userData, { recursive: true }); fs.writeFileSync(path.join(userData, 'genres-cache.json'), opts.genresCacheRaw); }

  const loginItems = (opts.loginItems || []).map((i) => ({ args: [], scope: 'user', enabled: true, ...i })); // записи Run, как их отдаёт Electron
  const loginCalls = [];
  const shellCalls = [];
  const dialogCalls = [];
  const handlers = new Map();   // канал -> функция ipcMain.handle
  const appHandlers = {};       // события app
  const sent = [];              // [{channel, payload}] из webContents.send
  const fetches = [];           // [{url, init}]
  const winHandlers = {};
  const winCalls = [];          // вызовы окна: [имя, ...аргументы]
  let fullScreen = false;       // состояние fullscreen окна: goFullscreen в main идемпотентен
  const rec = (n) => (...a) => { winCalls.push([n, ...a]); };
  const winOnce = {};
  // Поддельный src/win/user32.js вместо koffi. opts.native: true - «работает», false/нет - «не загрузился» (как вне Windows).
  const user32Path = require.resolve('../../src/win/user32');
  const HWND = 0x10042n;
  const fakeUser32 = opts.native ? {
    sendDummyKey: () => { winCalls.push(['sendDummyKey']); return 2; },
    setForeground: (h) => { winCalls.push(['setForeground', h]); return true; },
    getForeground: () => HWND,
  } : null;
  require.cache[user32Path] = { id: user32Path, filename: user32Path, loaded: true, exports: fakeUser32 };
  // Поддельный src/win/xinput.js: opts.xinput - { getState }; нет - «недоступно», настоящий koffi не грузится.
  const xinputPath = require.resolve('../../src/win/xinput');
  require.cache[xinputPath] = { id: xinputPath, filename: xinputPath, loaded: true, exports: opts.xinput || null };
  const powerHandlers = {};     // события powerMonitor (resume, unlock-screen)
  let wcFocused = opts.wcFocused !== false; // false: окно активно, а webContents без фокуса (ADR 0003 5.3)
  const wcCalls = [];
  const webContents = { isFocused: () => wcFocused, focus: () => { wcCalls.push('focus'); wcFocused = true; }, send: (channel, payload) => sent.push({ channel, payload }), setWindowOpenHandler: noop, on: noop, getURL: () => FILE_URL, isDestroyed: () => false };
  const win = {
    webContents,
    getNativeWindowHandle: () => { const b = Buffer.alloc(8); b.writeBigUInt64LE(HWND); return b; },
    loadFile: noop, show: rec('show'), hide: rec('hide'), focus: rec('focus'), restore: noop, destroy: noop,
    minimize: rec('minimize'), setAlwaysOnTop: rec('setAlwaysOnTop'), isFocused: () => (typeof opts.isFocused === 'function' ? opts.isFocused() : true), flashFrame: rec('flashFrame'), setBounds: rec('setBounds'), getBounds: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
    isDestroyed: () => false, isMinimized: () => false, isFullScreen: () => fullScreen, isVisible: () => true, setFullScreen: (v) => { fullScreen = !!v; winCalls.push(['setFullScreen', v]); },
    on: (ev, fn) => { winHandlers[ev] = ev === 'leave-full-screen' ? (...a) => { fullScreen = false; return fn(...a); } : fn; }, // как в Electron: к моменту события окно уже не fullscreen
    once: (ev, fn) => { winOnce[ev] = fn; },
  };

  // Сессии: запоминаем обработчики разрешений, чтобы тест мог проверить их для каждой.
  const sessions = new Map(); // раздел ('' - defaultSession) -> { request, check, device }
  const fakeSession = (name) => {
    if (!sessions.has(name)) {
      const s = { clearStorageData: async () => {} };
      s.setPermissionRequestHandler = (fn) => { s.request = fn; };
      s.setPermissionCheckHandler = (fn) => { s.check = fn; };
      s.setDevicePermissionHandler = (fn) => { s.device = fn; };
      sessions.set(name, s);
    }
    return sessions.get(name);
  };

  const electron = {
    app: {
      requestSingleInstanceLock: () => true, quit: noop, getPath: () => userData, getVersion: () => '0.0.0-test', isPackaged: !!opts.portableFile,
      whenReady: () => Promise.resolve(), on: (ev, fn) => { appHandlers[ev] = fn; },
      getFileIcon: async (p, o) => { if (!opts.getFileIcon) throw new Error('getFileIcon не настроен'); return opts.getFileIcon(p, o); },
      getApplicationNameForProtocol: (u) => (opts.protocolHandler ? opts.protocolHandler(u) : 'Handler'),
      getLoginItemSettings: (o = {}) => ({ launchItems: loginItems.filter((i) => !o.path || i.path.toLowerCase() === String(o.path).toLowerCase()) }),
      setLoginItemSettings: (o) => {
        loginCalls.push(o);
        const name = o.name || 'AUMID';
        for (let i = loginItems.length - 1; i >= 0; i--) if (loginItems[i].name === name) loginItems.splice(i, 1);
        if (o.openAtLogin) loginItems.push({ name, path: o.path, args: [], scope: 'user', enabled: o.enabled !== false });
      },
    },
    BrowserWindow: Object.assign(function BrowserWindow() { return win; }, { getFocusedWindow: () => (opts.focusedWindow ? opts.focusedWindow() : null) }),
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
    dialog: { showOpenDialog: async (w, o) => { dialogCalls.push(o); return opts.dialog ? opts.dialog(o) : { canceled: true, filePaths: [] }; } },
    shell: { openExternal: async (u) => { shellCalls.push(['openExternal', u]); if (opts.openExternal) return opts.openExternal(u); }, openPath: async (p) => { shellCalls.push(['openPath', p]); return ''; }, trashItem: async (p) => { shellCalls.push(['trashItem', p]); if (opts.trashItem) return opts.trashItem(p); } },
    safeStorage: { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from('ENC:' + s), decryptString: (b) => String(b).replace(/^ENC:/, '') },
    session: { get defaultSession() { return fakeSession(''); }, fromPartition: (p) => fakeSession(p) },
    Tray: function Tray() {}, Menu: { buildFromTemplate: () => ({}) }, Notification: Object.assign(function Notification() {}, { isSupported: () => false }),
    screen: { getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 } }), on: noop },
    powerMonitor: { on: (ev, fn) => { powerHandlers[ev] = fn; } },
    nativeImage: { createFromPath: () => ({ isEmpty: () => true, resize: () => ({ isEmpty: () => true }) }) },
  };

  // Сканирование: настоящие merge + annotate + (по желанию) настоящий сканер GOG Galaxy на подготовленной БД.
  const library = require('../../src/library');
  const gog = require('../../src/scanners/gog');
  const { annotate } = require('../../src/genres');
  const fakeLibrary = {
    ...library,
    scanAll: async (_settings, { steamCache, pcEpicDirs } = {}) => {
      if (opts.onScan) await opts.onScan({ pcEpicDirs });
      const groups = [];
      let extra = [];
      if (opts.galaxyDb) {
        const g = await gog.scan({ galaxyDb: opts.galaxyDb, regGames: opts.regGames || [] });
        groups.push(g); extra = g.extra;
      }
      groups.push({ platform: 'steam', games: (opts.steamGames || []).map((x) => ({ owned: true, ...x })), notes: [] });
      const games = annotate(library.merge(groups, extra), { steamCache });
      return { games, notes: [], scannedAt: 1 };
    },
  };

  // Загрузка main.js с подменами
  const origLoad = Module._load;
  const libPath = require.resolve('../../src/library');
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return electron;
    if (request === 'child_process' && parent && parent.filename === MAIN && (opts.spawn || opts.execFile)) {
      return { ...origLoad.apply(this, arguments), ...(opts.spawn ? { spawn: opts.spawn } : {}), ...(opts.execFile ? { execFile: opts.execFile } : {}) };
    }
    if (parent && parent.filename === MAIN && request === './src/library') return fakeLibrary;
    if (request === libPath) return fakeLibrary;
    return origLoad.apply(this, arguments);
  };
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    fetches.push({ url: String(url), init });
    if (!opts.fetch) throw new Error('fetch не настроен');
    return opts.fetch(String(url), init);
  };
  // Имитация portable в Windows: платформа, PORTABLE_EXECUTABLE_FILE, execPath во временной папке.
  const saved = { platform: Object.getOwnPropertyDescriptor(process, 'platform'), execPath: process.execPath, env: process.env.PORTABLE_EXECUTABLE_FILE, local: process.env.LOCALAPPDATA };
  // Платформа всегда задана явно ('linux' по умолчанию): результат не зависит от ОС, на которой идёт CI.
  Object.defineProperty(process, 'platform', { value: opts.platform || 'linux' });
  if (opts.portableFile) { process.env.PORTABLE_EXECUTABLE_FILE = opts.portableFile; process.env.PORTABLE_EXECUTABLE_DIR = path.dirname(opts.portableFile); process.execPath = path.join(os.tmpdir(), 'gl-unpacked', 'Game Launcher.exe'); }
  if (opts.localAppData) process.env.LOCALAPPDATA = opts.localAppData;
  const restoreProcess = () => {
    Object.defineProperty(process, 'platform', saved.platform);
    process.execPath = saved.execPath;
    if (saved.env === undefined) delete process.env.PORTABLE_EXECUTABLE_FILE; else process.env.PORTABLE_EXECUTABLE_FILE = saved.env;
    delete process.env.PORTABLE_EXECUTABLE_DIR;
    if (saved.local === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = saved.local;
  };
  delete require.cache[MAIN];
  try { require(MAIN); } finally { Module._load = origLoad; }
  // main.js уже прочитал константы при загрузке; платформа нужна и позже (вызовы IPC), поэтому её возвращаем только в dispose().
  if (opts.portableFile) { process.execPath = saved.execPath; }

  const event = (over = {}) => ({ sender: webContents, senderFrame: { url: FILE_URL }, ...over });
  return {
    userData, sessions, fetches, sent, win, handlers, appHandlers, loginItems, loginCalls, shellCalls, dialogCalls, winHandlers, winCalls, wcCalls, powerHandlers,
    file: (n) => path.join(userData, n),
    // Дожидается whenReady().then(...) и показа окна (запускает таймер жанров).
    async ready() { await new Promise((r) => setImmediate(r)); if (winOnce['ready-to-show']) winOnce['ready-to-show'](); },
    invoke: (ch, ...args) => { const h = handlers.get(ch); if (!h) throw new Error('нет обработчика ' + ch); return Promise.resolve().then(() => h(event(), ...args)); },
    invokeFrom: (ch, ev, ...args) => { const h = handlers.get(ch); return Promise.resolve().then(() => h({ ...event(), ...ev }, ...args)); },
    beforeQuit() { const ev = { preventDefault: noop }; if (appHandlers['before-quit']) appHandlers['before-quit'](ev); },
    channel: (ch) => sent.filter((s) => s.channel === ch).map((s) => s.payload),
    // Останавливает фоновую очередь жанров (иначе её таймеры «текут» в следующие тесты), затем возвращает настройки как были.
    async dispose() {
      let raw = null;
      try { raw = fs.readFileSync(settingsFile, 'utf8'); } catch { /* файла нет */ }
      try { await this.invoke('set-genre-fetch', { enabled: false }); } catch { /* не критично */ }
      try { if (raw === null) fs.unlinkSync(settingsFile); else fs.writeFileSync(settingsFile, raw); } catch { /* ignore */ }
      globalThis.fetch = origFetch;
      restoreProcess();
      delete require.cache[MAIN];
      delete require.cache[user32Path];
      delete require.cache[xinputPath];
      if (!opts.keepData) { try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* ignore */ } }
    },
  };
}

// Ответ Steam Store appdetails (как у настоящего API): { "<id>": { success, data: { genres, categories } } }.
function steamOk(appid, genres, categories) {
  const body = JSON.stringify({ [appid]: { success: true, data: { genres: genres.map((id) => ({ id: String(id), description: 'x' })), categories: categories.map((id) => ({ id, description: 'x' })) } } });
  return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
}
const steamFail = (appid) => new Response(JSON.stringify({ [appid]: { success: false } }), { status: 200 });
const status = (code) => new Response('', { status: code });

module.exports = { createHarness, steamOk, steamFail, status, FILE_URL };
