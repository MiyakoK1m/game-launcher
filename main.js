'use strict';
const { app, BrowserWindow, ipcMain, shell, safeStorage, session } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { scanAll } = require('./src/library');
const epic = require('./src/scanners/epic');
const actions = require('./src/actions');

const dataDir = () => app.getPath('userData');
const file = (n) => path.join(dataDir(), n);

function readJson(name, def) {
  try { return JSON.parse(fs.readFileSync(file(name), 'utf8')); } catch { return def; }
}
function writeJson(name, data) {
  fs.mkdirSync(dataDir(), { recursive: true });
  fs.writeFileSync(file(name), JSON.stringify(data, null, 2));
}

// Secrets (Steam key, Epic token) are encrypted with Windows DPAPI via safeStorage.
// Без системного хранилища секреты не сохраняем (никакого открытого текста на диске).
const enc = (s) => {
  if (!s) return null;
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Безопасное хранилище Windows недоступно — ключ или вход не сохранены. Войдите в учётную запись Windows с паролем/PIN и попробуйте снова.');
  return { e: safeStorage.encryptString(s).toString('base64') };
};
const dec = (o) => {
  if (!o) return null;
  try { return o.e ? safeStorage.decryptString(Buffer.from(o.e, 'base64')) : o.p || null; } catch { return null; }
};

function safeDirs(list) {
  return actions.sanitizeGameDirsLenient(list);
}

function loadSettings() {
  const raw = readJson('settings.json', {});
  const epicAuth = dec(raw.epicAuth);
  return {
    steamApiKey: dec(raw.steamApiKey) || '',
    steamId: raw.steamId || '',
    epicAuth: epicAuth ? JSON.parse(epicAuth) : null,
    extraGameDirs: safeDirs(raw.extraGameDirs),
  };
}
function saveSettings(s) {
  writeJson('settings.json', {
    steamApiKey: enc(s.steamApiKey),
    steamId: s.steamId || '',
    epicAuth: enc(s.epicAuth ? JSON.stringify(s.epicAuth) : null),
    extraGameDirs: s.extraGameDirs || [], // не секрет — хранится открыто
  });
}
const publicSettings = (s) => ({
  steamApiKeySet: !!s.steamApiKey,
  steamId: s.steamId,
  extraGameDirs: s.extraGameDirs || [],
  epicUser: s.epicAuth ? s.epicAuth.displayName || 'аккаунт подключён' : null,
});

let win;
function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 860,
    minHeight: 560,
    backgroundColor: '#0f1115',
    title: 'Game Launcher',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      additionalArguments: process.argv.includes('--bigpicture') ? ['--bigpicture'] : [],
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('leave-full-screen', () => { if (!win.isDestroyed()) win.webContents.send('leave-full-screen'); });
}

// Все окна: новые окна запрещены; главное окно никуда не навигируется; окно Epic — только на *.epicgames.com.
const epicContents = new Set();
app.on('web-contents-created', (_e, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    if (epicContents.has(contents)) {
      if (actions.isEpicHost(url)) setImmediate(() => { if (!contents.isDestroyed()) contents.loadURL(url); });
    }
    return { action: 'deny' };
  });
  contents.on('will-navigate', (ev, url) => {
    if (epicContents.has(contents)) {
      if (actions.isEpicHost(url)) return;
      ev.preventDefault(); // вход только по email/паролю Epic: чужие сайты не открываем
    } else {
      ev.preventDefault();
    }
  });
  // Серверные редиректы (302) will-navigate не ловит — проверяем их отдельно.
  contents.on('will-redirect', (ev, url, _inPage, isMainFrame) => {
    if (!isMainFrame) return;
    if (epicContents.has(contents) ? !actions.isEpicHost(url) : true) ev.preventDefault();
  });
});

// IPC принимаем только от нашего главного окна и нашей локальной страницы.
function handle(channel, fn) {
  ipcMain.handle(channel, (e, ...args) => {
    const url = e.senderFrame && e.senderFrame.url;
    if (!win || e.sender !== win.webContents || typeof url !== 'string' || !url.startsWith('file://')) throw new Error('Запрос отклонён');
    return fn(e, ...args);
  });
}

// Копия библиотеки в памяти: действия над играми берём отсюда, а не из renderer.
let library = null; // загружается из library-cache.json при старте приложения

let scanning = null;
async function runScan() {
  if (scanning) return scanning;
  scanning = (async () => {
    const settings = loadSettings();
    const catalogCache = readJson('epic-catalog.json', {});
    const result = await scanAll(settings, {
      catalogCache,
      saveEpicAuth: async (auth) => {
        const s = loadSettings();
        s.epicAuth = auth ? { ...s.epicAuth, ...auth } : null;
        saveSettings(s);
      },
      log: (m) => win && win.webContents.send('scan-progress', m),
    });
    writeJson('epic-catalog.json', catalogCache);
    writeJson('library-cache.json', result);
    library = result;
    return result;
  })();
  try { return await scanning; } finally { scanning = null; }
}

handle('get-state', () => ({ library, settings: publicSettings(loadSettings()) }));
handle('scan', () => runScan());

handle('save-settings', (_e, patch) => {
  const s = loadSettings();
  if (typeof patch.steamApiKey === 'string') s.steamApiKey = patch.steamApiKey.trim();
  if (typeof patch.steamId === 'string') s.steamId = patch.steamId.trim();
  if (patch.extraGameDirs !== undefined) s.extraGameDirs = actions.sanitizeGameDirs(patch.extraGameDirs);
  saveSettings(s);
  return publicSettings(s);
});

handle('epic-logout', async () => {
  await session.fromPartition('persist:epic').clearStorageData();
  const raw = readJson('settings.json', {});
  raw.epicAuth = null;
  writeJson('settings.json', raw);
  return publicSettings(loadSettings());
});

// Opens Epic's login page; the redirect page returns JSON with authorizationCode.
handle('epic-login', () => new Promise((resolve, reject) => {
  const w = new BrowserWindow({
    width: 520, height: 760, parent: win, modal: true, autoHideMenuBar: true, title: 'Вход в Epic Games',
    webPreferences: { partition: 'persist:epic', sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  const epicWc = w.webContents;
  epicContents.add(epicWc);
  w.on('closed', () => epicContents.delete(epicWc));
  w.webContents.setUserAgent(w.webContents.getUserAgent().replace(/\s(Electron|game-launcher)\/\S+/gi, ''));
  let done = false;
  const check = async () => {
    if (done || !actions.isEpicRedirect(w.webContents.getURL())) return;
    try {
      const text = await w.webContents.executeJavaScript('document.body.innerText');
      const data = JSON.parse(text);
      if (!data.authorizationCode) return;
      done = true;
      const t = await epic.loginWithCode(data.authorizationCode);
      const s = loadSettings();
      s.epicAuth = { refresh_token: t.refresh_token, displayName: t.displayName, account_id: t.account_id };
      saveSettings(s);
      w.close();
      resolve(publicSettings(s));
    } catch (e) {
      if (done) { w.close(); reject(e); }
    }
  };
  w.webContents.on('did-finish-load', check);
  w.webContents.on('did-navigate', check);
  w.on('closed', () => { if (!done) reject(new Error('Вход отменён')); });
  w.loadURL(epic.LOGIN_URL);
}));

handle('run', async (_e, req) => {
  const action = actions.validateAction(actions.pickAction(library && library.games, req));
  if (action.type === 'url') {
    await shell.openExternal(action.url);
  } else if (action.type === 'exe') {
    spawn(action.path, [], { cwd: action.cwd, detached: true, stdio: 'ignore' }).unref();
  } else if (action.type === 'folder') {
    const err = await shell.openPath(action.path);
    if (err) throw new Error(err);
  }
  return true;
});

handle('open-help', async (_e, key) => {
  const url = actions.helpUrl(key);
  if (!url) throw new Error('Неизвестная ссылка');
  await shell.openExternal(url);
  return true;
});

handle('set-fullscreen', (_e, on) => { if (win) win.setFullScreen(!!on); return true; });

app.whenReady().then(() => { library = readJson('library-cache.json', null); createWindow(); });
app.on('window-all-closed', () => app.quit());
