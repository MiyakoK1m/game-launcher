'use strict';
const { app, BrowserWindow, ipcMain, shell, safeStorage, session, Tray, Menu, Notification, nativeImage } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { scanAll } = require('./src/library');
const epic = require('./src/scanners/epic');
const actions = require('./src/actions');
const autostart = require('./src/autostart');
const updaterLib = require('./src/updater');

// Один экземпляр: второй запуск только показывает уже открытое окно.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit(); // app.quit() асинхронен: модуль продолжает выполняться, поэтому окно и IPC ниже создаём только при gotLock
const startHidden = autostart.parseArgv(process.argv).hidden;
let quitting = false;
let sessionEnding = false; // выключение/выход из сеанса Windows (session-end): обновление при выходе не устанавливаем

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
    autoUpdate: raw.autoUpdate !== false, // по умолчанию автопроверка обновлений включена
  };
}
function saveSettings(s) {
  writeJson('settings.json', {
    steamApiKey: enc(s.steamApiKey),
    steamId: s.steamId || '',
    epicAuth: enc(s.epicAuth ? JSON.stringify(s.epicAuth) : null),
    extraGameDirs: s.extraGameDirs || [], // не секрет — хранится открыто
    autoUpdate: s.autoUpdate !== false,
    autostartHidden: (readJson('settings.json', {}) || {}).autostartHidden === true, // не теряем при пересохранении
  });
}
const publicSettings = (s) => ({
  steamApiKeySet: !!s.steamApiKey,
  steamId: s.steamId,
  extraGameDirs: s.extraGameDirs || [],
  epicUser: s.epicAuth ? s.epicAuth.displayName || 'аккаунт подключён' : null,
});

let win;
let tray = null;
let updater = null;
let trayShowsUpdate = false; // в меню трея сейчас есть пункт «Перезапустить и обновить»
let pendingFullScreen = false; // полноэкранный режим отложен до показа окна (скрыто в трее / запуск --hidden)
let muteLeaveFs = false;       // true во время нашего setFullScreen(false) при сворачивании в трей; ожидаемые 'leave-full-screen' от нашего же сворачивания в трей — renderer о них не уведомляем

function showWindow() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// Скрыть в трей. Из полноэкранного Big Picture сначала выходим из fullscreen и запоминаем, чтобы вернуть при показе.
function hideToTray() {
  if (win.isFullScreen()) {
    pendingFullScreen = true;
    muteLeaveFs = true; // в Windows 'leave-full-screen' приходит синхронно внутри setFullScreen(false)
    try { win.setFullScreen(false); } finally { muteLeaveFs = false; }
  }
  win.hide();
}

// Меню трея пересобираем при смене статуса обновления: пункт «Перезапустить и обновить» только при готовом обновлении.
function refreshTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  const st = updater ? updater.getStatus() : null;
  trayShowsUpdate = !!(st && st.state === 'downloaded');
  tray.setContextMenu(Menu.buildFromTemplate([
    ...(st && st.state === 'downloaded' ? [{ label: `Перезапустить и обновить${st.version ? ` (${st.version})` : ''}`, click: () => { Promise.resolve().then(() => updater.install()).catch((e) => console.error(e)); } }, { type: 'separator' }] : []),
    { label: 'Открыть', click: showWindow },
    { label: 'Big Picture', click: () => { showWindow(); if (win && !win.isDestroyed()) win.webContents.send('enter-big-picture'); } },
    { type: 'separator' },
    { label: 'Выход', click: () => { quitting = true; app.quit(); } },
  ]));
}

// true — трей создан и пригоден (иначе окно нельзя прятать: достать его будет нечем).
function ensureTray() {
  try {
    if (tray && !tray.isDestroyed()) return true;
    let img = nativeImage.createFromPath(path.join(__dirname, 'build', 'icon.ico')); // многоразмерный ico: Windows сам берёт нужный размер под DPI
    if (img.isEmpty()) img = nativeImage.createFromPath(path.join(__dirname, 'build', 'icon.png')).resize({ width: 32, height: 32 });
    if (img.isEmpty()) return false;
    tray = new Tray(img);
    tray.setToolTip('Game Launcher');
    refreshTrayMenu();
    tray.on('click', showWindow);
    return true;
  } catch (e) {
    console.error('Не удалось создать значок в трее:', e);
    tray = null;
    return false;
  }
}

// --- Автозапуск с Windows ---
const loginOpts = (hidden) => {
  const o = autostart.loginItemOptions({
    execPath: process.execPath, portableFile: process.env.PORTABLE_EXECUTABLE_FILE, hidden,
    appPath: process.defaultApp ? path.resolve(process.argv[1] || '.') : undefined,
  });
  return { path: o.path, args: o.args, portable: o.portable };
};
function readAutostart() {
  const supported = process.platform === 'win32';
  const plain = loginOpts(false);
  let loginSettings = null;
  if (supported) {
    // getLoginItemSettings не принимает name, а openAtLogin читает значение под AppUserModelId — наш пункт ищем в launchItems.
    // Ключи (--hidden) Electron в args не отдаёт, поэтому «свёрнутым» берём из settings.json (autostartHidden).
    try { loginSettings = autostart.interpretLoginSettings(app.getLoginItemSettings({ path: plain.path, args: plain.args }), { name: autostart.LOGIN_ITEM_NAME, path: plain.path, args: plain.args }); } catch { loginSettings = null; }
  }
  const settingsHidden = (readJson('settings.json', {}) || {}).autostartHidden === true; // raw, без расшифровки секретов
  return autostart.computeAutostartState({ loginSettings, settingsHidden, supported, portable: plain.portable });
}
function writeAutostart({ enabled, hidden }) {
  if (process.platform !== 'win32') throw new Error('Автозапуск доступен только в Windows');
  const o = loginOpts(enabled && hidden);
  if (!enabled) {
    // Старые записи без name лежат под AppUserModelId. Electron удаляет значение Run по имени (= AUMID), path/args не учитывает,
    // поэтому одного вызова достаточно. Наше значение GameLauncher удаляется вызовом ниже (openAtLogin:false с name).
    if (!process.defaultApp) { try { app.setLoginItemSettings({ openAtLogin: false }); } catch { /* ignore */ } } // в dev-режиме AUMID общий для Electron — не трогаем
  }
  // Имя одно и то же — значение Run перезаписывается при смене варианта (plain/hidden), второй пункт не появляется.
  // enabled:true заодно снимает отключение в Диспетчере задач (StartupApproved).
  app.setLoginItemSettings({ openAtLogin: enabled, path: o.path, args: o.args, name: autostart.LOGIN_ITEM_NAME });
  try { writeJson('settings.json', { ...(readJson('settings.json', {}) || {}), autostartHidden: !!(enabled && hidden) }); } catch (e) { console.error(e); }
  return readAutostart();
}

// Флаг пишем только после реального показа уведомления: если система его не показала, повторим при следующем закрытии.
let trayNotice = null; // держим ссылку, чтобы уведомление не собрал GC до события 'show'
function notifyTrayOnce() {
  try {
    if (readJson('ui-state.json', {}).trayNoticeShown || !Notification.isSupported()) return;
    const n = trayNotice = new Notification({ title: 'Game Launcher', body: 'Лаунчер продолжает работать в трее', silent: true });
    n.once('show', () => { try { writeJson('ui-state.json', { ...readJson('ui-state.json', {}), trayNoticeShown: true }); } catch { /* ignore */ } });
    n.show();
  } catch (e) { console.error('Уведомление о трее не показано:', e); }
}

// --- Автообновление (только установленная версия; логика и безопасность — в src/updater.js) ---
// autoUpdate читаем и пишем как отдельный флаг settings.json, без расшифровки секретов.
const readAutoUpdate = () => (readJson('settings.json', {}) || {}).autoUpdate !== false; // по умолчанию автопроверка включена
const updaterOff = () => updaterLib.unsupportedInfo('error', app.getVersion());

function createAppUpdater() {
  try { updater = buildUpdater(); } catch (e) { console.error('Автообновление недоступно:', e); updater = null; }
}
function buildUpdater() {
  return updaterLib.createUpdater({
    isPackaged: app.isPackaged,
    portableFile: process.env.PORTABLE_EXECUTABLE_FILE,
    platform: process.platform,
    currentVersion: app.getVersion(),
    getAutoUpdater: () => {
      const { autoUpdater } = require('electron-updater'); // грузим только когда обновление поддерживается
      autoUpdater.logger = { info() {}, debug() {}, warn: (m) => console.warn(m), error: (m) => console.error(m) };
      return autoUpdater;
    },
    getAutoUpdate: readAutoUpdate,
    onStatus: (st) => {
      if (win && !win.isDestroyed()) win.webContents.send('update-status', st);
      if ((st.state === 'downloaded') !== trayShowsUpdate) refreshTrayMenu(); // меню трея пересобираем только при входе/выходе из downloaded
    },
    // quitting выставляет только before-quit (и при установке на выходе тоже); откат при сбое касается установки по кнопке «Перезапустить и обновить».
    log: (...a) => console.error(...a),
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 860,
    minHeight: 560,
    show: false,
    backgroundColor: '#0f1115',
    title: 'Game Launcher',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      additionalArguments: [...(process.argv.includes('--bigpicture') ? ['--bigpicture'] : []), ...(startHidden ? ['--hidden-start'] : [])],
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // --hidden: окно остаётся скрытым только если трей реально создан, иначе его нечем было бы открыть.
  const trayOk = startHidden ? ensureTray() : true;
  win.once('ready-to-show', () => {
    if (!startHidden || !trayOk) win.show();
    if (updater) updater.start({ initialDelayMs: startHidden && trayOk ? updaterLib.HIDDEN_START_DELAY_MS : updaterLib.START_DELAY_MS }); // при --hidden через 60 с, чтобы не мешать сканированию
  });
  win.on('show', () => {
    if (win.isDestroyed()) return;
    win.webContents.send('window-shown');
    if (pendingFullScreen) { pendingFullScreen = false; win.setFullScreen(true); }
  });
  win.on('session-end', () => { quitting = true; sessionEnding = true; }); // выключение Windows не блокируем сворачиванием в трей
  win.on('close', (e) => {
    if (quitting) return;
    let active = false;
    try { const a = readAutostart(); active = a.enabled && !a.blockedBySystem; } catch { /* реестр недоступен — просто закрываемся */ }
    if (!active || !ensureTray()) return; // автозапуск не работает или трея нет — обычное закрытие
    e.preventDefault(); // автозапуск включён — сворачиваем в трей, выход через меню трея
    try { hideToTray(); } catch (err) { console.error(err); quitting = true; win.destroy(); return; }
    notifyTrayOnce();
  });
  win.on('leave-full-screen', () => {
    if (muteLeaveFs) return;
    if (!win.isDestroyed()) win.webContents.send('leave-full-screen');
  });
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

handle('get-autostart', () => readAutostart());
handle('set-autostart', (_e, req) => writeAutostart(autostart.validateRequest(req)));
handle('get-update-state', () => (updater ? updater.getInfo() : updaterOff()));
handle('check-for-updates', () => (updater ? updater.checkNow({ manual: true }) : updaterOff()));
handle('install-update', () => { if (!updater) throw new Error(updaterLib.UNSUPPORTED_TEXT.error); return updater.install(); });
handle('set-auto-update', (_e, req) => {
  const { enabled } = updaterLib.validateAutoUpdateRequest(req);
  writeJson('settings.json', { ...(readJson('settings.json', {}) || {}), autoUpdate: enabled }); // только этот ключ, секреты не перешифровываем
  if (!updater) return updaterOff();
  updater.setAutoUpdate(enabled);
  return updater.getInfo();
});
handle('quit-app', () => { quitting = true; app.quit(); return true; });

handle('is-window-visible', () => !!win && !win.isDestroyed() && win.isVisible());
handle('set-fullscreen', (_e, on) => {
  if (!win) return true;
  if (on === true && !win.isVisible()) { pendingFullScreen = true; return true; } // скрытое окно в fullscreen не переводим — дождёмся 'show'
  pendingFullScreen = false;
  win.setFullScreen(on === true);
  return true;
});

app.on('second-instance', (_e, argv) => {
  if (updater && updater.isInstalling()) return; // идёт установка обновления: окно не поднимаем
  showWindow();
  if (autostart.parseArgv(argv).bigpicture && win && !win.isDestroyed()) win.webContents.send('enter-big-picture');
});
// Установка скачанного обновления при выходе делаем сами (autoInstallOnAppQuit выключен): перехэш и проверка подписи в updater.installOnQuit().
// before-quit вызывается и самим quitAndInstall (через app.quit): тогда updater.isInstalling() = true и выход не задерживаем.
let quitInstallTried = false; // попытка установки при выходе делается один раз за запуск
app.on('before-quit', (event) => {
  quitting = true;
  if (sessionEnding || quitInstallTried || !updater || !updater.canInstallOnQuit()) return;
  quitInstallTried = true;
  event.preventDefault(); // отложить выход до проверки файла (обычно доли секунды)
  if (win && !win.isDestroyed()) win.hide(); // для пользователя выход происходит сразу
  const deadline = new Promise((r) => setTimeout(() => r(false), 40000)); // общий дедлайн проверки (PowerShell — до 30 с)
  Promise.race([updater.installOnQuit(), deadline])
    .catch((e) => { console.error('Установка при выходе:', e); return false; })
    .then((started) => {
      if (!started) app.quit(); // без установки
      else setTimeout(() => app.exit(0), 15000).unref(); // страховка: библиотека должна закрыть приложение сама
    });
});
if (gotLock) {
  app.whenReady().then(() => { library = readJson('library-cache.json', null); createAppUpdater(); createWindow(); });
  app.on('window-all-closed', () => app.quit());
}
