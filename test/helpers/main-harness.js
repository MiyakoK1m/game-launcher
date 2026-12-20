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
  if (opts.libraryCache) { fs.mkdirSync(userData, { recursive: true }); fs.writeFileSync(path.join(userData, 'library-cache.json'), JSON.stringify(opts.libraryCache)); }
  if (opts.genresCacheRaw !== undefined) { fs.mkdirSync(userData, { recursive: true }); fs.writeFileSync(path.join(userData, 'genres-cache.json'), opts.genresCacheRaw); }

  const handlers = new Map();   // канал -> функция ipcMain.handle
  const appHandlers = {};       // события app
  const sent = [];              // [{channel, payload}] из webContents.send
  const fetches = [];           // [{url, init}]
  const winHandlers = {};
  const winOnce = {};
  const webContents = { send: (channel, payload) => sent.push({ channel, payload }), setWindowOpenHandler: noop, on: noop, getURL: () => FILE_URL, isDestroyed: () => false };
  const win = {
    webContents,
    loadFile: noop, show: noop, hide: noop, focus: noop, restore: noop, destroy: noop,
    isDestroyed: () => false, isMinimized: () => false, isFullScreen: () => false, isVisible: () => true, setFullScreen: noop,
    on: (ev, fn) => { winHandlers[ev] = fn; },
    once: (ev, fn) => { winOnce[ev] = fn; },
  };

  const electron = {
    app: {
      requestSingleInstanceLock: () => true, quit: noop, getPath: () => userData, getVersion: () => '0.0.0-test', isPackaged: false,
      whenReady: () => Promise.resolve(), on: (ev, fn) => { appHandlers[ev] = fn; },
      getLoginItemSettings: () => ({}), setLoginItemSettings: noop,
    },
    BrowserWindow: function BrowserWindow() { return win; },
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
    shell: { openExternal: async () => {}, openPath: async () => '' },
    safeStorage: { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from('ENC:' + s), decryptString: (b) => String(b).replace(/^ENC:/, '') },
    session: { fromPartition: () => ({ clearStorageData: async () => {} }) },
    Tray: function Tray() {}, Menu: { buildFromTemplate: () => ({}) }, Notification: Object.assign(function Notification() {}, { isSupported: () => false }),
    nativeImage: { createFromPath: () => ({ isEmpty: () => true, resize: () => ({ isEmpty: () => true }) }) },
  };

  // Сканирование: настоящие merge + annotate + (по желанию) настоящий сканер GOG Galaxy на подготовленной БД.
  const library = require('../../src/library');
  const gog = require('../../src/scanners/gog');
  const { annotate } = require('../../src/genres');
  const fakeLibrary = {
    ...library,
    scanAll: async (_settings, { steamCache } = {}) => {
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
  delete require.cache[MAIN];
  try { require(MAIN); } finally { Module._load = origLoad; }

  const event = (over = {}) => ({ sender: webContents, senderFrame: { url: FILE_URL }, ...over });
  return {
    userData, fetches, sent, win, handlers, appHandlers,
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
      delete require.cache[MAIN];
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
