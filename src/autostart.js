'use strict';
// Чистая логика автозапуска (без Electron): разбор argv, path/args для setLoginItemSettings, валидация IPC.
const HIDDEN_ARG = '--hidden';
// Явное имя значения в HKCU\\...\\Run (иначе Electron берёт AppUserModelId).
const LOGIN_ITEM_NAME = 'GameLauncher';

function parseArgv(argv) {
  const a = Array.isArray(argv) ? argv : [];
  const has = (flag) => a.some((x) => typeof x === 'string' && x.toLowerCase() === flag);
  return { hidden: has(HIDDEN_ARG), bigpicture: has('--bigpicture') };
}

// portableFile — process.env.PORTABLE_EXECUTABLE_FILE (путь к самому portable .exe; execPath там — временная распаковка).
// appPath — только для запуска из исходников (electron .), где exe — это electron.exe.
function loginItemOptions({ execPath, portableFile, hidden, appPath }) {
  const portable = typeof portableFile === 'string' && portableFile.trim() !== '';
  const args = [];
  if (!portable && appPath) args.push(appPath);
  if (hidden) args.push(HIDDEN_ARG);
  return { path: portable ? portableFile : execPath, args, portable };
}

function validateRequest(req) {
  if (!req || typeof req !== 'object' || Array.isArray(req)) throw new Error('Неверный запрос автозапуска');
  if (typeof req.enabled !== 'boolean' || typeof req.hidden !== 'boolean') throw new Error('Параметры автозапуска должны быть true/false');
  return { enabled: req.enabled, hidden: req.hidden };
}

// Итог чтения: openAtLogin для варианта без --hidden и с ним (при чтении Electron сверяет args).
function combineState(plainOn, hiddenOn) {
  return { enabled: !!(plainOn || hiddenOn), hidden: !!hiddenOn };
}

// Разбор ответа app.getLoginItemSettings(): зарегистрирован ли наш пункт и не отключён ли он в Диспетчере задач
// («Параметры → Автозагрузка»). launchItems фильтруем по имени, если они есть; иначе — executableWillLaunchAtLogin.
function interpretLoginSettings(s, name = LOGIN_ITEM_NAME) {
  if (!s || typeof s !== 'object') return { registered: false, blocked: false };
  const registered = !!s.openAtLogin;
  if (!registered) return { registered: false, blocked: false };
  const items = Array.isArray(s.launchItems) ? s.launchItems.filter((i) => i && typeof i.name === 'string' && i.name.toLowerCase() === String(name).toLowerCase()) : [];
  const enabledBySystem = items.length ? items.some((i) => i.enabled !== false) : s.executableWillLaunchAtLogin !== false;
  return { registered: true, blocked: !enabledBySystem };
}

// Итог для UI: enabled = зарегистрирован и не заблокирован системой; blockedBySystem — зарегистрирован, но отключён.
function combineSettings(plain, hidden) {
  const p = plain || { registered: false, blocked: false };
  const h = hidden || { registered: false, blocked: false };
  const registered = p.registered || h.registered;
  const blocked = registered && (p.registered ? p.blocked : true) && (h.registered ? h.blocked : true);
  return { enabled: registered && !blocked, hidden: h.registered, blockedBySystem: blocked };
}

module.exports = { HIDDEN_ARG, LOGIN_ITEM_NAME, parseArgv, loginItemOptions, validateRequest, combineState, interpretLoginSettings, combineSettings };
