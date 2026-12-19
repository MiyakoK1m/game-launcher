'use strict';
const { app, BrowserWindow, ipcMain, shell, safeStorage } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { scanAll } = require('./src/library');
const epic = require('./src/scanners/epic');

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
const enc = (s) => (s && safeStorage.isEncryptionAvailable() ? { e: safeStorage.encryptString(s).toString('base64') } : s ? { p: s } : null);
const dec = (o) => {
  if (!o) return null;
  try { return o.e ? safeStorage.decryptString(Buffer.from(o.e, 'base64')) : o.p || null; } catch { return null; }
};

function loadSettings() {
  const raw = readJson('settings.json', {});
  const epicAuth = dec(raw.epicAuth);
  return {
    steamApiKey: dec(raw.steamApiKey) || '',
    steamId: raw.steamId || '',
    epicAuth: epicAuth ? JSON.parse(epicAuth) : null,
  };
}
function saveSettings(s) {
  writeJson('settings.json', {
    steamApiKey: enc(s.steamApiKey),
    steamId: s.steamId || '',
    epicAuth: enc(s.epicAuth ? JSON.stringify(s.epicAuth) : null),
  });
}
const publicSettings = (s) => ({
  steamApiKeySet: !!s.steamApiKey,
  steamId: s.steamId,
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
      additionalArguments: process.argv.includes('--bigpicture') ? ['--bigpicture'] : [],
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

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
    return result;
  })();
  try { return await scanning; } finally { scanning = null; }
}

ipcMain.handle('get-state', () => ({ library: readJson('library-cache.json', null), settings: publicSettings(loadSettings()) }));
ipcMain.handle('scan', () => runScan());

ipcMain.handle('save-settings', (_e, patch) => {
  const s = loadSettings();
  if (typeof patch.steamApiKey === 'string') s.steamApiKey = patch.steamApiKey.trim();
  if (typeof patch.steamId === 'string') s.steamId = patch.steamId.trim();
  saveSettings(s);
  return publicSettings(s);
});

ipcMain.handle('epic-logout', () => {
  const s = loadSettings();
  s.epicAuth = null;
  saveSettings(s);
  return publicSettings(s);
});

// Opens Epic's login page; the redirect page returns JSON with authorizationCode.
ipcMain.handle('epic-login', () => new Promise((resolve, reject) => {
  const w = new BrowserWindow({
    width: 520, height: 760, parent: win, modal: true, autoHideMenuBar: true, title: 'Вход в Epic Games',
    webPreferences: { partition: 'persist:epic' },
  });
  w.webContents.setUserAgent(w.webContents.getUserAgent().replace(/\s(Electron|game-launcher)\/\S+/gi, ''));
  let done = false;
  const check = async () => {
    if (done || !w.webContents.getURL().includes('/id/api/redirect')) return;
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

ipcMain.handle('run', async (_e, action) => {
  if (!action) throw new Error('Нет действия');
  if (action.type === 'url') {
    if (!/^(steam|com\.epicgames\.launcher|goggalaxy|uplay|https):/i.test(action.url)) throw new Error('Недопустимая ссылка');
    await shell.openExternal(action.url);
  } else if (action.type === 'exe') {
    if (!fs.existsSync(action.path)) throw new Error(`Файл не найден: ${action.path}`);
    spawn(action.path, [], { cwd: action.cwd || path.dirname(action.path), detached: true, stdio: 'ignore' }).unref();
  } else if (action.type === 'folder') {
    const err = await shell.openPath(action.path);
    if (err) throw new Error(err);
  }
  return true;
});

ipcMain.handle('set-fullscreen', (_e, on) => { if (win) win.setFullScreen(!!on); return true; });

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
