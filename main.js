'use strict';
const { app, BrowserWindow, ipcMain, shell, dialog, safeStorage, session, Tray, Menu, Notification, nativeImage, screen, powerMonitor } = require('electron');
const { spawn, execFile } = require('child_process');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { scanAll } = require('./src/library');
const epic = require('./src/scanners/epic');
const actions = require('./src/actions');
const { sanitizeCovers } = require('./src/covers');
const autostart = require('./src/autostart');
const portableLib = require('./src/portable');
const { createPolicy, FOCUS_CHECK_MS } = require('./src/window-policy');
const { createForeground } = require('./src/win/foreground');
const { createPadHotkey, validatePadHotkeyRequest } = require('./src/pad-hotkey');
const messengers = require('./src/messengers');
const { createInstallWatch } = require('./src/install-watch');
const { CLIENTS } = require('./src/clients');
const { createStartupLog, sanitizeRendererEvent } = require('./src/startup-log');
const genresSteam = require('./src/genres/steam');
const { GenreCache, writeFileAtomic, cleanStaleTmp } = require('./src/genres/cache');
const { createQueue } = require('./src/genres/queue');
const { annotate } = require('./src/genres');
const canon = require('./src/genres/canon');
const { createPcService } = require('./src/pc/service');
const { sysDirsFromEnv } = require('./src/pc/store');
const { createUninstaller, createPendingRefresh } = require('./src/uninstall');
const { createStorage } = require('./src/storage');
const { POWERSHELL } = require('./src/util/registry');

// Один экземпляр: второй запуск только показывает уже открытое окно.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit(); // app.quit() асинхронен: модуль продолжает выполняться, поэтому окно и IPC ниже создаём только при gotLock
const IS_AUTOSTART = autostart.parseArgv(process.argv).autostart; // запуск при входе в Windows
// Путь к настоящему portable-файлу читаем один раз, PORTABLE_EXECUTABLE_* удаляем из env: игры и клиенты их не унаследуют.
const PORTABLE_ENV_FILE = portableLib.takePortableEnv();
const PORTABLE_FILE = portableLib.detectPortable({ portableFile: PORTABLE_ENV_FILE, isPackaged: app.isPackaged, execPath: process.execPath, tmpDir: os.tmpdir() });
let autostartRetargeted = false; // автозапуск перенацелен при этом запуске; отдаётся renderer один раз
let quitting = false;

// Страница релизов: URL фиксирован в main, renderer его не передаёт (AC-32: фоновых обращений к GitHub нет).
const RELEASES_URL = 'https://github.com/MiyakoK1m/game-launcher/releases';

const dataDir = () => app.getPath('userData');
const file = (n) => path.join(dataDir(), n);

// Кеши игр «ПК» не разбираем, если они раздуты: долгий JSON.parse задержал бы старт.
const MAX_JSON_BYTES = { 'pc-scan-cache.json': 16 * 1024 * 1024, 'pc-icons.json': 12 * 1024 * 1024 };
function readJson(name, def) {
  try {
    if (MAX_JSON_BYTES[name] && fs.statSync(file(name)).size > MAX_JSON_BYTES[name]) return def;
    return JSON.parse(fs.readFileSync(file(name), 'utf8'));
  } catch { return def; }
}
// Атомарная запись (tmp + fsync + rename): сбой посреди записи не портит прежний файл. compact — без отступов (большие кеши).
function writeJson(name, data, { compact = false } = {}) {
  writeFileAtomic(file(name), compact ? JSON.stringify(data) : JSON.stringify(data, null, 2));
}

// Устаревшие ключи (0.1.x): игнорируем при чтении и не переписываем при сохранении (ADR 11).
const LEGACY_SETTINGS_KEYS = ['autoUpdate', 'autostartHidden'];
// Запись части ключей settings.json без расшифровки секретов; устаревшие ключи отбрасываются.
function patchSettingsRaw(patch) {
  const raw = { ...(readJson('settings.json', {}) || {}), ...patch };
  for (const k of LEGACY_SETTINGS_KEYS) delete raw[k];
  writeJson('settings.json', raw);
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
    genreFetch: raw.genreFetch !== false, // по умолчанию загрузка жанров Steam включена
    padHotkey: raw.padHotkey !== false, // удержание Start (ADR 0005), по умолчанию включено
  };
}
function saveSettings(s) {
  const prev = readJson('settings.json', {}) || {}; // читаем один раз
  writeJson('settings.json', {
    steamApiKey: enc(s.steamApiKey),
    steamId: s.steamId || '',
    epicAuth: enc(s.epicAuth ? JSON.stringify(s.epicAuth) : null),
    extraGameDirs: s.extraGameDirs || [], // не секрет — хранится открыто
    genreFetch: s.genreFetch !== false,
    padHotkey: s.padHotkey !== false,
    ...(autostart.sanitizeSaved(prev.autostart) ? { autostart: prev.autostart } : {}), // не теряем при пересохранении
  });
}
const publicSettings = (s) => ({
  steamApiKeySet: !!s.steamApiKey,
  steamId: s.steamId,
  padHotkey: s.padHotkey,
  extraGameDirs: s.extraGameDirs || [],
  epicUser: s.epicAuth ? s.epicAuth.displayName || 'аккаунт подключён' : null,
});

// Журнал старта (ADR 0003 5.4): только при входе в Windows; второй экземпляр файл не перезаписывает.
const startupLog = createStartupLog({ enabled: IS_AUTOSTART && gotLock, file: () => file(path.join('logs', 'startup-focus.log')) });
const logFocus = (code) => { if (startupLog.active() && win && !win.isDestroyed()) startupLog.log(code, { winFocused: win.isFocused(), wcFocused: win.webContents.isFocused() }); };

let win;
let tray = null;
let muteLeaveFs = false;       // true во время нашего setFullScreen(false) при сворачивании в трей; ожидаемые 'leave-full-screen' от нашего же сворачивания в трей — renderer о них не уведомляем

// --- Передний план (ADR 0003): только по командам автомата с force; koffi загружается при первом таком вызове ---
const foreground = createForeground();
function forceForeground() {
  let hwnd = 0n;
  try { if (foreground.available) hwnd = win.getNativeWindowHandle().readBigUInt64LE(0); } catch { /* окно без HWND: force вернёт отказ */ }
  const r = foreground.force(hwnd);
  startupLog.log('force', { ok: r.ok, step: r.step, error: r.error, reason: r.reason });
  if (r.step === 'unavailable' || r.step === 'throttled' || !startupLog.active()) return;
  // Активация асинхронна: в журнал пишем, чьё окно активно, чуть позже.
  setTimeout(() => {
    if (!win || win.isDestroyed()) return;
    startupLog.log('check', { foreground: foreground.isForeground(hwnd), winFocused: win.isFocused(), wcFocused: win.webContents.isFocused() });
  }, FOCUS_CHECK_MS).unref();
}

// --- Окно консольного режима: решения принимает src/window-policy.js, здесь только исполнение команд ---
const policy = createPolicy({ autostart: IS_AUTOSTART, now: () => performance.now() }); // монотонные часы: скачок системного времени после входа не продлевает удержание
const policyTimers = new Map();
const primaryBounds = () => { try { return screen.getPrimaryDisplay().bounds; } catch { return null; } };
const sameBounds = (a, b) => !!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
function goFullscreen() {
  if (win.isMinimized()) return; // свёрнутое окно в fullscreen не возвращаем: его покажет «Открыть»/bringToFront
  const b = primaryBounds();
  if (win.isFullScreen() && b && !sameBounds(win.getBounds(), b)) { // не на основном мониторе: заново, уже на нужном
    muteLeaveFs = true;
    try { win.setFullScreen(false); } finally { muteLeaveFs = false; }
  }
  if (!win.isFullScreen()) { if (b) win.setBounds(b); win.setFullScreen(true); }
}
function applyWindowCommands(cmds) {
  for (const c of cmds) {
    startupLog.log('cmd:' + c.cmd, { value: c.value, force: c.force, ms: c.ms });
    if (c.cmd === 'timer') { clearTimeout(policyTimers.get(c.id)); policyTimers.set(c.id, setTimeout(() => { policyTimers.delete(c.id); windowEvent('timer', { id: c.id }); }, c.ms)); continue; }
    if (c.cmd === 'cancelTimer') { clearTimeout(policyTimers.get(c.id)); policyTimers.delete(c.id); continue; }
    if (!win || win.isDestroyed()) return;
    switch (c.cmd) {
      case 'fullscreen': goFullscreen(); break;
      case 'show': win.show(); break;
      case 'focus': if (c.force) forceForeground(); win.focus(); break;
      case 'flashFrame': win.flashFrame(true); break;
      case 'restore': if (win.isMinimized()) win.restore(); break;
      case 'minimize': win.minimize(); break;
      case 'topmost': if (c.value) win.setAlwaysOnTop(true, 'screen-saver'); else win.setAlwaysOnTop(false); break;
      case 'bringToFront':
        if (win.isMinimized()) win.restore();
        win.setAlwaysOnTop(true, 'screen-saver'); win.show();
        if (c.force) forceForeground();
        win.focus(); // отдал ли Windows фокус, проверит таймер 'focus-check' автомата
        break;
      case 'enterBigPicture': win.webContents.send('enter-big-picture'); break;
      case 'gameState':
        send('game-state', { key: c.key, state: c.state });
        if (c.state === 'returned' || c.state === 'timeout') onGameReturned(c.key);
        break;
      default: console.error('Неизвестная команда окна:', c.cmd);
    }
  }
}
// Окно снова наше (фокус вернулся или 20 с ожидания игры истекли): для запуска через URL/клиент (steam://, Galaxy) события exit нет,
// это единственный сигнал «запуск закончился». Живой прямой exe не трогаем: его ключ освободит только 'exit' (иначе Alt+Tab назад дал бы второй экземпляр).
function onGameReturned(key) {
  if (typeof key === 'string' && !runningExe.has(key)) recentLaunch.delete(key);
}
function windowEvent(event, data) {
  try { applyWindowCommands(policy.handle(event, data)); } catch (e) { console.error('Окно:', event, e); }
}

// --- Удержание Start на геймпаде (ADR 0005): XInput читается в main, koffi загружается только при включении на Windows ---
// Системный диалог выбора папки/файла - не BrowserWindow: пока он открыт, getFocusedWindow() его не видит, поэтому считаем сами.
let openDialogs = 0;
const trackedDialog = {
  showOpenDialog: async (...args) => {
    openDialogs++;
    try { return await dialog.showOpenDialog(...args); } finally { openDialogs--; }
  },
};
// Впереди сам лаунчер: главное окно, любое другое наше окно (вход Epic) или открытый диалог.
const launcherActive = () => policy.focused || openDialogs > 0 || !!BrowserWindow.getFocusedWindow();
function onPadHold() {
  if (!win || win.isDestroyed() || launcherActive()) return; // лаунчер уже активен: не выдёргиваем главное окно
  send('pad-hotkey'); // до команд окна: renderer получит сигнал раньше фокуса (проглатывание зажатой кнопки)
  windowEvent('padHotkey');
}
const padHotkey = createPadHotkey({ platform: process.platform, onHold: onPadHold, log: (code) => {
  console.error('XInput недоступен:', code);
  if (code === 'timeout') startupLog.log('xinput', { reason: code }); // пишется, только если журнал старта ещё активен
} });
const readPadHotkey = () => (readJson('settings.json', {}) || {}).padHotkey !== false; // по умолчанию включено
let screenLocked = false; // после сна 'resume' приходит и при заблокированном экране: опрос ждёт 'unlock-screen'

// Скрыть в трей. Из полноэкранного Big Picture сначала выходим из fullscreen; при показе («Открыть») автомат вернёт весь экран.
function hideToTray() {
  if (win.isFullScreen()) {
    muteLeaveFs = true; // в Windows 'leave-full-screen' приходит синхронно внутри setFullScreen(false)
    try { win.setFullScreen(false); } finally { muteLeaveFs = false; }
  }
  win.hide();
  windowEvent('hidden');
}

function refreshTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Открыть', click: () => windowEvent('open') }, // Big Picture на весь экран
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
    tray.on('click', () => windowEvent('open'));
    return true;
  } catch (e) {
    console.error('Не удалось создать значок в трее:', e);
    tray = null;
    return false;
  }
}

// --- Автозапуск с Windows (логика решений — src/autostart.js) ---
const INSTALLED_FILE = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Game Launcher', 'Game Launcher.exe') : null;
const loginOpts = () => autostart.loginItemOptions({
  execPath: process.execPath, portableFile: PORTABLE_FILE,
  appPath: process.defaultApp ? path.resolve(process.argv[1] || '.') : undefined,
});
const loginItemsAt = (p) => (app.getLoginItemSettings({ path: p }).launchItems || []);

function readAutostart({ consume = false } = {}) {
  const supported = process.platform === 'win32';
  const o = loginOpts();
  let loginSettings = null;
  if (supported) {
    // getLoginItemSettings не принимает name, а openAtLogin читает значение под AppUserModelId — наш пункт ищем в launchItems.
    try { loginSettings = autostart.interpretLoginSettings(app.getLoginItemSettings({ path: o.path, args: o.args }), { name: autostart.LOGIN_ITEM_NAME, path: o.path, args: o.args }); } catch { loginSettings = null; }
  }
  const retargeted = autostartRetargeted;
  if (consume) autostartRetargeted = false; // тост «Автозапуск перенастроен» показываем один раз (читает только IPC)
  return autostart.computeAutostartState({ loginSettings, supported, portable: !!PORTABLE_FILE, retargeted });
}
function writeAutostart({ enabled }) {
  if (process.platform !== 'win32') throw new Error('Автозапуск доступен только в Windows');
  const o = loginOpts();
  if (!enabled && !process.defaultApp) {
    // Старые записи без name лежат под AppUserModelId: Electron удаляет значение Run по имени (= AUMID). Наше значение удаляется вызовом ниже.
    try { app.setLoginItemSettings({ openAtLogin: false }); } catch { /* ignore */ }
  }
  // Имя одно — значение Run перезаписывается. enabled:true заодно снимает отключение в Диспетчере задач (StartupApproved).
  app.setLoginItemSettings({ openAtLogin: enabled, path: o.path, args: o.args, name: autostart.LOGIN_ITEM_NAME });
  if (PORTABLE_FILE) { try { patchSettingsRaw({ autostart: { enabled, path: PORTABLE_FILE, version: app.getVersion() } }); } catch (e) { console.error(e); } }
  autostartRetargeted = false;
  return readAutostart({ consume: true });
}
// При старте portable-файла: миграция с 0.1.x и тихое перенацеливание автозапуска на этот файл (ADR 5.2). Ошибки только в журнал.
function syncAutostart() {
  if (process.platform !== 'win32' || !PORTABLE_FILE || process.defaultApp) return;
  try {
    const saved = autostart.sanitizeSaved((readJson('settings.json', {}) || {}).autostart);
    const plan = autostart.planAutostart({
      saved, portableFile: PORTABLE_FILE, installedFile: INSTALLED_FILE, version: app.getVersion(),
      itemsAt: loginItemsAt, pathExists: (p) => fs.existsSync(p),
    });
    for (const op of plan.ops) {
      try {
        if (op.type === 'remove') app.setLoginItemSettings({ openAtLogin: false, name: op.name });
        else if (op.type === 'write') app.setLoginItemSettings({ openAtLogin: true, path: op.path, args: [autostart.AUTOSTART_ARG], name: autostart.LOGIN_ITEM_NAME, enabled: op.enabled });
      } catch (e) { console.error('Автозапуск:', e); }
    }
    if (JSON.stringify(plan.next) !== JSON.stringify(saved)) patchSettingsRaw({ autostart: plan.next });
    autostartRetargeted = plan.retargeted;
  } catch (e) { console.error('Автозапуск:', e); }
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

function createWindow() {
  const b = primaryBounds(); // окно сразу на основном мониторе: без прыжка с обычного размера на весь экран (Q5)
  win = new BrowserWindow({
    ...(b ? { x: b.x, y: b.y, width: b.width, height: b.height } : { width: 1280, height: 820 }),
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
      // кнопки геймпада Chromium не считает жестом пользователя: без этого не было бы звуков интерфейса
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => {
    startupLog.log('ready-to-show');
    windowEvent('start');
    scheduleGenreFetch(IS_AUTOSTART ? GENRES_AUTOSTART_DELAY_MS : GENRES_START_DELAY_MS); // при входе в Windows не мешаем стартовому сканированию
  });
  win.on('focus', () => {
    if (win.isDestroyed()) return;
    logFocus('focus'); // до страховки ниже: видно, был ли webContents в фокусе
    if (!win.webContents.isFocused()) win.webContents.focus(); // страховка (ADR 0003 5.3): окно активно, а страница без фокуса - геймпад молчал бы
    win.flashFrame(false); windowEvent('focus');
    installWatch.focus(); // вернулись из магазина: проверяем, не установилась ли игра
    pendingUninstall.onFocus();
  });
  win.on('blur', () => { logFocus('blur'); windowEvent('blur'); });
  win.on('minimize', () => windowEvent('osMinimize'));
  win.on('show', () => {
    if (win.isDestroyed()) return;
    startupLog.log('show');
    win.webContents.send('window-shown');
  });
  win.on('session-end', () => { quitting = true; }); // выключение Windows не блокируем сворачиванием в трей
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
    if (muteLeaveFs || win.isDestroyed()) return;
    // Осознанный выход (меню «Обычный режим», F11, ✕) renderer делает через set-fullscreen(false): mode{bigPicture:false} к этому моменту уже применён.
    // Если Big Picture ещё включён, fullscreen сняла система (выключение ТВ, смена дисплея): остаёмся в Big Picture и возвращаем весь экран.
    if (policy.bigPicture) { windowEvent('leaveFullscreen', { minimized: win.isMinimized() }); return; }
    win.webContents.send('leave-full-screen'); // выход не от renderer (например, системный): renderer выходит из Big Picture сам
  });
}

// Electron по умолчанию одобряет все запросы разрешений, в том числе от сторонних iframe на странице входа Epic (камера, openExternal…).
// Интерфейсу разрешения не нужны (геймпад, полный экран из main, вставка в поля работают без них), поэтому запрещаем всё в обеих сессиях.
const EPIC_PARTITION = 'persist:epic';
function denyPermissions() {
  for (const s of [session.defaultSession, session.fromPartition(EPIC_PARTITION)]) {
    s.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    s.setPermissionCheckHandler(() => false);
    s.setDevicePermissionHandler(() => false);
  }
}
// Адреса фреймов окна Epic: https, а также пустые и blob-фреймы самой https-страницы (их создают виджеты проверки).
const isEpicFrameUrl = (url) => /^(https:|blob:https:)/i.test(url) || url === 'about:blank' || url === 'about:srcdoc';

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
  // Вложенные фреймы окна Epic: file: и внешние протоколы (ms-*, search-ms: …) не открываем.
  contents.on('will-frame-navigate', (ev) => {
    if (epicContents.has(contents) && !isEpicFrameUrl(ev.url)) ev.preventDefault();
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
let platformLib = null; // то же без игр «ПК»: последний результат сканирования платформ
const SYS_DIRS = sysDirsFromEnv(process.env, { tmpdir: os.tmpdir(), self: [PORTABLE_FILE, process.execPath], realpath: fs.realpathSync });
// Игры без лаунчера в выбранных папках (ADR 0004).
const pc = createPcService({
  fsApi: cleanupFs(), // original-fs: app.asar в папках игр - файл, а не каталог
  file, readJson, writeAtomic: writeFileAtomic, dialog: trackedDialog, autostart: IS_AUTOSTART,
  sysDirs: SYS_DIRS,
  getPlatformLib: () => platformLib,
  getWindow: () => win,
  beforeDialog: () => windowEvent('externalAction', { kind: 'modal' }),
  isBigPicture: () => policy.bigPicture,
  onLibraryChanged: (lib) => { library = lib; storage.prune(); saveLibrarySoon(); send('library-updated', lib); },
  onFoldersChanged: (s) => send('pc-folders', s),
  onEpicDirsChanged: () => rescanPlatforms(),
  getFileIcon: (p, o) => app.getFileIcon(p, o),
  onIcons: (list) => { send('game-icons', list); saveLibrarySoon(); },
  log: (...a) => console.error(...a),
});

// Ожидающие установки: пока они есть, библиотека обновляется в фоне (ошибки таких сканов - только в журнал).
const installWatch = createInstallWatch({
  scan: () => rescanPlatforms(), // во время другого скана поставит один повтор: тот мог прочитать диск до конца установки
  isVisible: () => !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized(),
  onInstalled: (titles) => send('game-installed', { titles }),
});

let scanning = null;
let rescanWanted = false; // папки Epic изменились во время скана: повторить после него
// Фоновый платформенный скан после обхода папок «ПК». Сами папки заново не обходим - иначе был бы цикл.
function rescanPlatforms() {
  if (scanning) { rescanWanted = true; return; }
  const content = (lib) => JSON.stringify(lib && [lib.games, lib.notes]);
  const before = content(library);
  runScan({ background: true }).then((lib) => { if (content(lib) !== before) send('library-updated', lib); }) // без изменений экран не перерисовываем
    .catch((e) => console.error('Обновление библиотеки:', e));
}
let pcRescanWanted = false; // «Обновить библиотеку»: после скана обойти и папки «ПК»
async function runScan({ background = false } = {}) {
  if (!background) pcRescanWanted = true; // даже если присоединяемся к уже идущему фоновому скану
  if (scanning) return scanning;
  scanning = (async () => {
    const settings = loadSettings();
    const catalogCache = readJson('epic-catalog.json', {});
    const result = await scanAll(settings, {
      previous: platformLib,
      catalogCache,
      pcEpicDirs: pc.epicDirs(), // установки Epic (.egstore), найденные обходом папок «игр без лаунчера»
      steamCache: genresCache ? genresCache.asFile() : undefined,
      saveEpicAuth: async (auth) => {
        const s = loadSettings();
        s.epicAuth = auth ? { ...s.epicAuth, ...auth } : null;
        saveSettings(s);
      },
      log: (m) => !background && win && win.webContents.send('scan-progress', m),
    });
    try { writeJson('epic-catalog.json', catalogCache); } catch (e) { console.error('Кеш каталога Epic:', e); } // сбой записи кеша не ломает скан
    if (genresCache) annotate(result.games, { steamCache: genresCache.asFile() }); // кеш мог пополниться за время скана
    sanitizeCovers(result.games);
    platformLib = result;
    library = pc.compose(result);
    installWatch.update(library);
    storage.prune();
    try { saveLibraryNow(); } catch (e) { libraryDirty = true; console.error('Кеш библиотеки:', e); } // скан удался, даже если кеш не записался
    return library;
  })();
  try {
    const r = await scanning;
    startGenreFetch();
    if (pcRescanWanted) { pcRescanWanted = false; pc.rescanAll(); }
    return r;
  } finally {
    scanning = null;
    if (rescanWanted) { rescanWanted = false; rescanPlatforms(); }
  }
}

// ---- Жанры Steam: фоновая загрузка, кеш, события для renderer ----
const GENRES_START_DELAY_MS = 10000;
const GENRES_AUTOSTART_DELAY_MS = 60000;
const GENRES_SEND_CHUNK = 500;
const readGenreFetch = () => (readJson('settings.json', {}) || {}).genreFetch !== false; // без расшифровки секретов
let genresCache = null;
let genresStartAllowed = false; // true через 10 с (60 с при --autostart) после показа окна
let genresStartTimer = null;
let progressTimer = null;
let progressLastSent = 0;
let lastProgress = null;
// library-cache.json во время загрузки жанров пишем не чаще раза в 60 с (и принудительно при завершении/остановке очереди и выходе).
const LIBRARY_SAVE_MIN_MS = 60000;
let libraryDirty = false;
let librarySaveTimer = null;
let librarySavedAt = 0;
function saveLibraryNow() {
  if (librarySaveTimer) { clearTimeout(librarySaveTimer); librarySaveTimer = null; }
  libraryDirty = false;
  librarySavedAt = Date.now();
  writeJson('library-cache.json', library, { compact: true });
}
function saveLibrarySoon() {
  libraryDirty = true;
  if (librarySaveTimer) return;
  const wait = Math.max(0, librarySavedAt + LIBRARY_SAVE_MIN_MS - Date.now());
  librarySaveTimer = setTimeout(() => { librarySaveTimer = null; flushLibrarySave(); }, wait);
}
function flushLibrarySave() {
  if (!libraryDirty || !library) return;
  try { saveLibraryNow(); } catch (e) { libraryDirty = true; console.error('Кеш библиотеки:', e); }
}

const send = (channel, payload) => { if (win && !win.isDestroyed()) win.webContents.send(channel, payload); };
const keyOfGame = (g) => `${g.platform}:${g.id}`;

// genres-progress не чаще 2 раз в секунду (последнее значение не теряется).
function sendProgress(p) {
  lastProgress = p;
  const wait = progressLastSent + 500 - Date.now();
  if (wait <= 0) { progressLastSent = Date.now(); send('genres-progress', publicProgress()); return; }
  if (progressTimer) return;
  progressTimer = setTimeout(() => { progressTimer = null; progressLastSent = Date.now(); send('genres-progress', publicProgress()); }, wait);
}
function publicProgress() {
  if (!readGenreFetch()) return { state: 'off', done: 0, total: 0, paused: false, stopped: false, error: null };
  const p = genresQueue.getProgress();
  return p.state === 'off' ? { ...p, state: 'idle' } : p;
}

// Пересчитывает жанры в памяти и возвращает патч изменившихся игр.
function reannotate() {
  if (!library || !Array.isArray(library.games)) return [];
  const before = new Map(library.games.map((g) => [keyOfGame(g), JSON.stringify([g.genres, g.features])]));
  annotate(library.games, { steamCache: genresCache.asFile() });
  const patch = [];
  for (const g of library.games) {
    const k = keyOfGame(g);
    if (before.get(k) !== JSON.stringify([g.genres, g.features])) patch.push({ key: k, genres: g.genres || [], features: g.features || [] });
  }
  return patch;
}
function publishPatch(patch) {
  if (!patch.length) return;
  saveLibrarySoon();
  for (let i = 0; i < patch.length; i += GENRES_SEND_CHUNK) send('genres-updated', patch.slice(i, i + GENRES_SEND_CHUNK));
}

const genresQueue = createQueue({
  fetchOne: (appid, { signal }) => genresSteam.fetchAppGenres(appid, { signal, appVersion: app.getVersion() }),
  store: (appid, result) => { if (!genresCache.set(appid, result)) throw new Error('bad entry'); },
  flush: () => genresCache.flush(),
  onBatch: () => publishPatch(reannotate()),
  onProgress: (p) => { if (p.state !== 'running') flushLibrarySave(); sendProgress(p); }, // завершение, пауза, остановка, отмена
  onRateUntil: (ts) => { if (genresCache) { genresCache.setRateUntil(ts); try { genresCache.flush(); } catch (e) { console.error('Кеш жанров:', e); } } },
});

// Игры Steam без свежего кеша: сначала установленные без жанров, затем установленные, затем остальные.
function steamQueueIds() {
  if (!library || !Array.isArray(library.games) || !genresCache) return [];
  const rank = (g) => (g.installed ? 0 : 2) + (g.genres && g.genres.length ? 1 : 0);
  return library.games
    .filter((g) => g.platform === 'steam' && genresSteam.APPID_RE.test(String(g.id)) && !genresCache.has(g.id))
    .sort((a, b) => rank(a) - rank(b) || (b.lastPlayed || 0) - (a.lastPlayed || 0) || (b.playtime || 0) - (a.playtime || 0))
    .map((g) => String(g.id));
}
function startGenreFetch() {
  if (!genresStartAllowed || !readGenreFetch()) return;
  if (genresCache && genresCache.rateUntil > Date.now()) genresQueue.setPausedUntil(genresCache.rateUntil); // пауза после 429 пережила перезапуск
  const ids = steamQueueIds();
  if (ids.length) genresQueue.start(ids);
}
function scheduleGenreFetch(delayMs) {
  if (genresStartTimer || genresStartAllowed) return;
  genresStartTimer = setTimeout(() => { genresStartTimer = null; genresStartAllowed = true; startGenreFetch(); }, delayMs);
}
function genresState() {
  const steamGames = library && Array.isArray(library.games) ? library.games.filter((g) => g.platform === 'steam') : [];
  return {
    enabled: readGenreFetch(),
    canon: canon.CANON.map(({ id, label }) => ({ id, label })),
    features: canon.FEATURES.map(({ id, label }) => ({ id, label })),
    progress: publicProgress(),
    cache: { count: genresCache ? genresCache.count : 0, bytes: genresCache ? genresCache.bytes() : 0 },
    cached: genresCache ? steamGames.filter((g) => genresCache.has(g.id)).length : 0, // игр Steam с жанрами в кеше
    total: steamGames.length,
  };
}

handle('get-state', () => ({ library, settings: publicSettings(loadSettings()) }));
handle('scan', () => runScan());

handle('save-settings', (_e, patch) => {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Неверный запрос');
  const s = loadSettings();
  // Формат проверяем только у изменённого значения: старое неверное (из прежних версий) не должно мешать сохранить другие настройки.
  if (typeof patch.steamApiKey === 'string' && patch.steamApiKey.trim() !== s.steamApiKey) {
    const key = patch.steamApiKey.trim();
    if (key && !/^[0-9a-f]{32}$/i.test(key)) throw new Error('Steam API Key: нужно 32 символа (цифры и буквы A-F) или пустое поле.');
    s.steamApiKey = key;
  }
  if (typeof patch.steamId === 'string' && patch.steamId.trim() !== String(s.steamId).trim()) {
    const id = patch.steamId.trim();
    if (id && !/^\d{17}$/.test(id)) throw new Error('SteamID: нужно ровно 17 цифр (SteamID64) или пустое поле.');
    s.steamId = id;
  }
  if (patch.extraGameDirs !== undefined) s.extraGameDirs = actions.sanitizeGameDirs(patch.extraGameDirs);
  saveSettings(s);
  return publicSettings(s);
});

handle('epic-logout', async () => {
  await session.fromPartition(EPIC_PARTITION).clearStorageData();
  const raw = readJson('settings.json', {});
  raw.epicAuth = null;
  for (const k of LEGACY_SETTINGS_KEYS) delete raw[k];
  writeJson('settings.json', raw);
  return publicSettings(loadSettings());
});

// Opens Epic's login page; the redirect page returns JSON with authorizationCode.
handle('epic-login', () => new Promise((resolve, reject) => {
  windowEvent('externalAction', { kind: 'modal' });
  const w = new BrowserWindow({
    width: 520, height: 760, parent: win, modal: true, autoHideMenuBar: true, title: 'Вход в Epic Games',
    webPreferences: { partition: EPIC_PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false },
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

// ---- Запуск игр и внешние действия (ADR 4.2) ----
const SPAWN_WAIT_MS = 10000;     // ждём 'spawn' или 'error'
const RELEASE_ALIVE_MS = 30000;  // exe жил не меньше - выход освобождает ключ повтора сразу (меньше - загрузчик, см. 'exit')
const DUPLICATE_MS = 60000;      // повторный запуск той же игры игнорируем
const recentLaunch = new Map();  // key -> время успешного старта (только запуск игры; установка и прочее в повтор не блокируется)
const runningExe = new Set();    // ключи игр, чей прямой exe ещё работает (освобождаются по 'exit' процесса)
const inflightLaunch = new Set();
const GAME_KINDS = ['launch', 'launchExe']; // установка (install) игрой не считается: ни «Недавних», ни блокировки повтора на 60 с

// spawn без блокировки и без необработанных ошибок: 'error' вешаем до unref. Результат: { child } или { error }.
function spawnChecked(file, args, opts, onTimeout) {
  return new Promise((resolve) => {
    let child;
    let done = false;
    let timedOut = false;
    const finish = (r) => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    const timer = setTimeout(() => {
      timedOut = true;
      if (typeof onTimeout === 'function') { try { onTimeout(); } catch { /* ignore */ } } // процесс мог стартовать поздно: повтор запуска не нужен
      finish({ error: Object.assign(new Error('spawn timeout'), { code: 'ETIMEDOUT' }) });
    }, SPAWN_WAIT_MS);
    try { child = spawn(file, args, opts); } catch (e) { return finish({ error: e }); }
    child.on('error', (e) => { if (done) console.error('Процесс игры:', e && e.code); finish({ error: e }); }); // ошибки после старта только в журнал
    child.once('spawn', () => { if (timedOut) { try { child.unref(); } catch { /* ignore */ } } finish({ child }); }); // поздний spawn: уже ответили ошибкой, не держим процесс
  });
}

handle('run', async (_e, req) => {
  const key = req && typeof req.key === 'string' ? req.key : '';
  let action;
  try { action = actions.validateAction(actions.pickAction(library && library.games, req), undefined, { galaxyClient: library && library.galaxyClient, clients: library && library.clients, pc: pc.ctxForValidate() }); } catch (e) { return actions.describeActionError(e); }
  const installing = req.kind === 'install' ? actions.findGame(library.games, key) : null; // до await: библиотека может обновиться
  const isGame = GAME_KINDS.includes(req.kind);
  const guarded = isGame || req.kind === 'install'; // от двойного нажатия «пока идёт запрос» защищаем и установку
  if (guarded) {
    const t = recentLaunch.get(key);
    if (inflightLaunch.has(key) || (isGame && t !== undefined && Date.now() - t < DUPLICATE_MS)) return { ok: true, duplicate: true };
    inflightLaunch.add(key);
  }
  const kind = isGame ? 'game' : req.kind; // 'game' | 'folder' | 'store'
  try {
    if (isGame) send('game-state', { key, state: 'launching' });
    windowEvent('externalAction', { kind, key: isGame ? key : undefined }); // topmost снимаем до самого действия
    const r = await performAction(action, key, isGame);
    if (!r.ok) {
      windowEvent('externalCancel');
      // описания ошибок spawn говорят об игре, а здесь не открылся клиент магазина
      return installing && action.type === 'client' ? { ...r, message: `Не удалось открыть ${CLIENTS[installing.platform].name}. Откройте его сами и попробуйте снова.` } : r;
    }
    if (installing) installWatch.expect(installing);
    if (isGame) { if (!r.exited) recentLaunch.set(key, Date.now()); send('game-state', { key, state: 'started' }); } // exited: процесс уже завершился, повтор не блокируем
    return { ok: true };
  } catch (e) {
    console.error('Запуск:', e);
    windowEvent('externalCancel');
    return { ok: false, code: 'FAILED', message: 'Не удалось запустить игру.' };
  } finally { inflightLaunch.delete(key); }
});

async function performAction(action, key, watchExit) {
  if (action.type === 'url') {
    if (actions.urlScheme(action.url)) { // steam://, goggalaxy://…: без обработчика Windows показала бы окно «Выберите приложение»
      let handler = 'x';
      try { handler = app.getApplicationNameForProtocol(action.url); } catch { /* не удалось узнать - пробуем открыть */ }
      if (handler === '') return actions.noClient(action.url);
    }
    try { await shell.openExternal(action.url); } catch (e) { console.error('openExternal:', e && e.message); return { ok: false, code: 'OPEN_FAILED', message: 'Не удалось открыть клиент платформы.' }; }
    return { ok: true };
  }
  if (action.type === 'exe' || action.type === 'client') { // client: GalaxyClient.exe передаёт команду клиенту и сам скоро завершается - его выход игрой не считаем
    const r = await spawnChecked(action.type === 'client' ? action.exe : action.path, action.type === 'client' ? action.args : [], { cwd: action.cwd, detached: true, stdio: 'ignore', windowsHide: false, env: portableLib.cleanEnv() }, () => { if (key) recentLaunch.set(key, Date.now()); });
    if (r.error) { console.error('spawn:', r.error && r.error.code, r.error && r.error.errno); return actions.describeLaunchError(r.error); }
    const started = Date.now();
    const result = { ok: true };
    if (watchExit && action.type === 'exe') {
      runningExe.add(key);
      r.child.on('exit', (code, signal) => { // возврат в лаунчер: решает автомат (игра жила < 30 с - загрузчик, ничего не делаем)
        const aliveMs = Date.now() - started;
        runningExe.delete(key);
        // Ключ освобождаем сразу, только если игра жила >= 30 с или упала при старте (код != 0 / сигнал). Быстрый выход с кодом 0 - обычный
        // загрузчик, настоящая игра уже стартует: ключ освободит returned (раз живого exe нет) или истечение 60 с.
        if (aliveMs >= RELEASE_ALIVE_MS || code !== 0 || signal) {
          recentLaunch.delete(key);
          result.exited = true; // exit пришёл раньше, чем run записал время старта: run его не запишет
        }
        send('game-state', { key, state: 'exited', code, signal: signal || null });
        windowEvent('gameExit', { aliveMs });
      });
    }
    r.child.unref();
    return result;
  }
  if (action.type === 'folder') {
    const err = await shell.openPath(action.path); // только проверенная папка; для .exe openPath запрещён (UAC)
    return err ? { ok: false, code: 'OPEN_FAILED', message: 'Не удалось открыть папку.' } : { ok: true };
  }
  return { ok: false, code: 'INVALID', message: 'Неизвестный тип действия' };
}

handle('open-help', async (_e, key) => {
  const url = actions.helpUrl(key);
  if (!url) throw new Error('Неизвестная ссылка');
  windowEvent('externalAction', { kind: 'help' });
  try { await shell.openExternal(url); } catch (e) { windowEvent('externalCancel'); throw e; }
  return true;
});

handle('get-autostart', () => readAutostart({ consume: true }));
handle('set-autostart', (_e, req) => writeAutostart(autostart.validateRequest(req)));
// Удержание Start (ADR 0005 5.7). available: false - XInput не загрузился или опрос выключен после таймаутов; null - ещё не загружали.
const padHotkeyState = () => ({ enabled: readPadHotkey(), available: padHotkey.available });
handle('get-pad-hotkey', () => padHotkeyState());
handle('set-pad-hotkey', (_e, req) => {
  const { enabled } = validatePadHotkeyRequest(req);
  patchSettingsRaw({ padHotkey: enabled }); // только этот ключ, секреты не перешифровываем
  padHotkey.setEnabled(enabled);
  return padHotkeyState();
});
handle('get-app-info', () => ({ version: app.getVersion(), portable: !!PORTABLE_FILE }));
handle('get-unblock-state', () => portableLib.getUnblockState(PORTABLE_FILE)); // путь только свой, renderer его не передаёт
handle('unblock-self', () => portableLib.unblockSelf(PORTABLE_FILE));
handle('open-releases', async () => {
  windowEvent('externalAction', { kind: 'releases' });
  try { await shell.openExternal(RELEASES_URL); } catch (e) { windowEvent('externalCancel'); throw e; }
  return true;
});
// Кнопки связи: renderer передаёт только id, адреса зафиксированы в src/messengers.js.
const MESSENGER_REPEAT_MS = 2000;  // повторное нажатие в это время игнорируем
const messengerOpening = new Set();  // id, которые ещё открываются
const messengerOpenedAt = new Map(); // id -> время открытия
handle('open-messenger', async (_e, id) => {
  const m = messengers.findMessenger(id);
  if (!m) return { ok: false, message: 'Неизвестное приложение.' };
  const sinceMs = Date.now() - (messengerOpenedAt.get(id) || 0); // < 0: часы перевели назад, не блокируем
  if (messengerOpening.has(id) || (sinceMs >= 0 && sinceMs < MESSENGER_REPEAT_MS)) return { ok: true, duplicate: true };
  messengerOpening.add(id);
  try {
    windowEvent('externalAction', { kind: 'messenger' });
    const installed = messengers.isInstalled(m, { protocolHandler: (u) => app.getApplicationNameForProtocol(u), existsSync: fs.existsSync, env: process.env });
    for (const t of messengers.openTargets(m, installed)) {
      try {
        await shell.openExternal(t.url);
        messengerOpenedAt.set(id, Date.now());
        return { ok: true, target: t.target, ...(installed && t.target === 'web' ? { appFailed: true } : {}) };
      } catch (e) { console.error('openExternal:', e && e.message); }
    }
    windowEvent('externalCancel');
    return { ok: false, message: `Не удалось открыть ${m.name}.` };
  } finally {
    messengerOpening.delete(id);
  }
});
handle('get-genres-state', () => genresState());
handle('log-startup', (_e, code, data) => {
  const ev = sanitizeRendererEvent(code, data);
  return !!ev && startupLog.log(ev.code, ev.data);
});
handle('set-genre-fetch', (_e, req) => {
  const { enabled } = genresSteam.validateFetchRequest(req);
  patchSettingsRaw({ genreFetch: enabled }); // только этот ключ, секреты не перешифровываем
  if (!enabled) {
    genresQueue.cancel(); // немедленная отмена запросов
    if (genresStartTimer) { clearTimeout(genresStartTimer); genresStartTimer = null; }
  } else { genresStartAllowed = true; startGenreFetch(); }
  sendProgress(genresQueue.getProgress());
  return genresState();
});
handle('clear-genre-cache', () => {
  genresQueue.cancel();
  genresCache.clear();
  publishPatch(reannotate()); // жанры Steam сняты, Galaxy остаются
  flushLibrarySave();
  if (readGenreFetch()) startGenreFetch(); // загрузка включена — сразу заново, не дожидаясь скана
  sendProgress(genresQueue.getProgress());
  return genresState();
});
pc.registerIpc(handle); // папки и игры «ПК»

// ---- Удаление игр и место на дисках (ADR 0006) ----
function runPowershell(script, { timeout = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const args = ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
    execFile(POWERSHELL, args, { encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 16 * 1024 * 1024, env: portableLib.cleanEnv() },
      (err, stdout, stderr) => {
        if (stderr) console.error('PowerShell:', String(stderr).trim()); // только в журнал, пользователю не показываем
        if (err) reject(err); else resolve(String(stdout));
      });
  });
}
// Личные папки нельзя отправить в Корзину вместе с игрой.
function personalDirs() {
  const list = ['documents', 'downloads', 'desktop', 'pictures', 'music', 'videos'].map((name) => {
    try { return app.getPath(name); } catch { return null; }
  });
  return [...list, process.env.OneDrive, process.env.OneDriveConsumer, process.env.OneDriveCommercial].filter(Boolean);
}
const storage = createStorage({
  fsApi: cleanupFs(), runPowershell, now: () => Date.now(),
  getGames: () => library && library.games,
  onUpdate: (s) => send('storage-updated', s),
});
const pendingUninstall = createPendingRefresh({
  isInstalled: (key) => { const g = actions.findGame(library && library.games, key); return !!g && !!g.installed; },
  rescan: (keys) => { rescanPlatforms(); if (keys.some((k) => k.startsWith('pc:'))) pc.rescanAll(); },
});
const uninstaller = createUninstaller({
  fsApi: cleanupFs(), runPowershell, shell,
  getGames: () => library && library.games,
  getPcCtx: () => pc.ctxForValidate(),
  getExtraDirs: () => safeDirs((readJson('settings.json', {}) || {}).extraGameDirs),
  sysDirs: SYS_DIRS,
  getOwnDirs: () => [path.dirname(process.execPath), dataDir()],
  getPersonalDirs: personalDirs,
  isRunning: (key) => runningExe.has(key) || inflightLaunch.has(key),
  hasProtocol: (url) => { try { return app.getApplicationNameForProtocol(url) !== ''; } catch { return true; } },
  // Деинсталлятор может не стартовать (отказ UAC): сначала только снимаем topmost, сворачиваемся после успешного запуска.
  beforeExternal: (method) => windowEvent('externalAction', { kind: method === 'installer' ? 'uninstall' : 'install' }),
  externalStarted: (method) => { if (method === 'installer') windowEvent('externalAction', { kind: 'install' }); },
  externalFailed: () => windowEvent('externalCancel'),
  onExternal: (key) => pendingUninstall.add(key),
  onTrashed: (game) => {
    recentLaunch.delete(keyOfGame(game));
    storage.forget(game.installPath);
    if (game.platform !== 'pc') rescanPlatforms();
    pc.rescanAll();
  },
});
handle('get-uninstall-plan', (_e, req) => uninstaller.getPlan(req));
handle('uninstall-game', (_e, req) => uninstaller.uninstall(req));
handle('get-storage', () => storage.get());
handle('stop-storage', () => storage.stop());
handle('quit-app', () => { quitting = true; app.quit(); return true; });

handle('minimize-window', () => { windowEvent('minimize'); return true; });
handle('is-window-visible', () => !!win && !win.isDestroyed() && win.isVisible());
handle('set-fullscreen', (_e, on) => {
  if (!win || win.isDestroyed()) return true;
  windowEvent('mode', { bigPicture: on === true });
  if (on === true) { if (win.isVisible()) goFullscreen(); } // скрытое окно в fullscreen не переводим: «Открыть» вернёт весь экран
  else win.setFullScreen(false);
  return true;
});

app.on('second-instance', (_e, argv) => {
  if (win && !win.isDestroyed()) windowEvent('secondInstance', { autostart: autostart.parseArgv(argv).autostart }); // AC-28, AC-29
});
app.on('before-quit', () => {
  quitting = true;
  padHotkey.setEnabled(false);
  installWatch.stop();
  try { genresQueue.cancel(); } catch (e) { console.error('Очередь жанров:', e); }
  try { if (genresCache) genresCache.flush(); } catch (e) { console.error('Кеш жанров:', e); }
  pc.abortAll();
  storage.stop();
  pendingUninstall.stop();
  flushLibrarySave();
});
// Через 60 с после старта убираем папки распаковки прежних версий portable в %TEMP% (ADR 6.2); в фоне, ошибки в журнал.
// В собранном Electron `fs` понимает asar (app.asar выглядит каталогом), поэтому уборка идёт через original-fs.
function cleanupFs() { try { return require('original-fs'); } catch { return fs; } }
function scheduleTmpCleanup() {
  if (!PORTABLE_FILE) return;
  const t = setTimeout(() => {
    portableLib.cleanOldUnpackDirs({ tmpDir: os.tmpdir(), execPath: process.execPath, fsApi: cleanupFs(), log: (...a) => console.error(...a) }).catch((e) => console.error('Уборка %TEMP%:', e));
  }, 60000);
  if (t.unref) t.unref();
}

// Сон, блокировка экрана, смена мониторов/разрешения/масштаба: вернуть весь экран основного монитора (AC-24, AC-39).
function watchSystemEvents() {
  try {
    powerMonitor.on('resume', () => { windowEvent('resume'); if (!screenLocked) padHotkey.resume(); });
    powerMonitor.on('unlock-screen', () => { screenLocked = false; windowEvent('unlockScreen'); padHotkey.resume(); });
    powerMonitor.on('lock-screen', () => { screenLocked = true; padHotkey.pause(); }); // AC-91
    powerMonitor.on('suspend', () => padHotkey.pause());
    let t = null;
    const changed = () => { clearTimeout(t); t = setTimeout(() => windowEvent('displayChange'), 500); }; // события приходят пачкой
    for (const ev of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(ev, changed);
  } catch (e) { console.error('Системные события окна:', e); }
}
// Игры «ПК» видны сразу из сохранённого (FS-44): платформенная часть кеша + кеш обхода папок.
function loadPcGames() {
  pc.load();
  const games = library && Array.isArray(library.games) ? library.games : null;
  platformLib = games ? { ...library, games: games.filter((g) => g.platform !== 'pc') } : null;
  library = pc.compose(platformLib) || library;
}

if (gotLock) {
  app.whenReady().then(() => { startupLog.log('start'); cleanStaleTmp(dataDir()); try { require('./src/scanners/gog').preloadWasm(); } catch (e) { console.error('sql-wasm:', e && e.message); } library = readJson('library-cache.json', null); if (library) sanitizeCovers(library.games); denyPermissions(); loadPcGames(); if (library) installWatch.update(library); syncAutostart(); genresCache = new GenreCache(file('genres-cache.json')).load(); createWindow(); watchSystemEvents(); padHotkey.setEnabled(readPadHotkey()); scheduleTmpCleanup(); });
  app.on('window-all-closed', () => app.quit());
}
