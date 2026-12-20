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

const normPath = (p) => String(p == null ? '' : p).trim().replace(/^"+|"+$/g, '').replace(/\//g, '\\').toLowerCase();
// Electron (CommandLine::GetArgs) отдаёт в args только позиционные аргументы: всё, что начинается с --, - или /, считается ключом
// и отбрасывается. Поэтому запись `"app.exe" --hidden` приходит как args: [].
const isSwitch = (x) => typeof x === 'string' && /^(--|-|\/)/.test(x.trim());
const positionalArgs = (a) => (Array.isArray(a) ? a.filter((x) => !isSwitch(x)) : a);
const samePositional = (a, b) => {
  const x = positionalArgs(a), y = positionalArgs(b);
  return Array.isArray(x) && Array.isArray(y) && x.length === y.length && x.every((v, i) => normPath(v) === normPath(y[i]));
};

// Разбор ответа app.getLoginItemSettings({ path, args }). На Windows Electron считает openAtLogin по значению Run под
// AppUserModelId, а наша запись лежит под именем LOGIN_ITEM_NAME — поэтому ищем её в launchItems (name + scope + path +
// позиционные args; ключи вроде --hidden в args не приходят, вариант «свёрнутым» по ним не различить).
// Запасной путь (launchItems нет/пуст): openAtLogin/executableWillLaunchAtLogin; на Windows практически недостижим
// (launchItems там всегда массив), оставлен для других платформ и неожиданного ответа.
function interpretLoginSettings(s, { name = LOGIN_ITEM_NAME, path, args } = {}) {
  const off = { registered: false, blocked: false };
  if (!s || typeof s !== 'object') return off;
  if (!Array.isArray(s.launchItems) || s.launchItems.length === 0) {
    if (!s.openAtLogin) return off;
    return { registered: true, blocked: s.executableWillLaunchAtLogin === false };
  }
  const wantName = String(name).toLowerCase();
  const mine = s.launchItems.filter((i) => i && typeof i === 'object'
    && typeof i.name === 'string' && i.name.toLowerCase() === wantName
    && (i.scope === undefined || i.scope === 'user')
    && (path === undefined || normPath(i.path) === normPath(path))
    && (args === undefined || samePositional(i.args || [], args)));
  if (!mine.length) return off;
  return { registered: true, blocked: !mine.some((i) => i.enabled !== false) };
}

// Итог для UI. hidden — применённое значение, сохранённое в settings.json (autostartHidden): из реестра/Electron его не прочитать.
function computeAutostartState({ loginSettings, settingsHidden, supported, portable } = {}) {
  const l = supported && loginSettings ? loginSettings : { registered: false, blocked: false };
  return {
    supported: !!supported,
    portable: !!portable,
    enabled: l.registered && !l.blocked,
    hidden: l.registered && settingsHidden === true,
    blockedBySystem: l.registered && l.blocked,
  };
}

module.exports = { HIDDEN_ARG, LOGIN_ITEM_NAME, parseArgv, loginItemOptions, validateRequest, combineState, interpretLoginSettings, computeAutostartState };
