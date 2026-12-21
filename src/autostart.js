'use strict';
// Чистая логика автозапуска (без Electron): разбор argv, path/args для setLoginItemSettings, валидация IPC,
// миграция и тихое перенацеливание на текущий portable-файл (ADR 0002, раздел 5).

// Аргумент записи Run: по нему main понимает, что запуск произошёл при входе в Windows. Прежний --hidden игнорируется.
const AUTOSTART_ARG = '--autostart';
// Явное имя значения в HKCU\\...\\Run (иначе Electron берёт AppUserModelId).
const LOGIN_ITEM_NAME = 'GameLauncher';

function parseArgv(argv) {
  const a = Array.isArray(argv) ? argv : [];
  const has = (flag) => a.some((x) => typeof x === 'string' && x.toLowerCase() === flag);
  return { autostart: has(AUTOSTART_ARG) };
}

// portableFile — путь к самому portable .exe (execPath там — временная распаковка), уже проверенный как «мы в portable».
// appPath — только для запуска из исходников (electron .), где exe — это electron.exe.
function loginItemOptions({ execPath, portableFile, appPath }) {
  const portable = typeof portableFile === 'string' && portableFile.trim() !== '';
  const args = [];
  if (!portable && appPath) args.push(appPath);
  args.push(AUTOSTART_ARG);
  return { path: portable ? portableFile : execPath, args, portable };
}

// Только { enabled: boolean }. Лишние поля (в т.ч. прежний hidden) игнорируются.
function validateRequest(req) {
  if (!req || typeof req !== 'object' || Array.isArray(req)) throw new Error('Неверный запрос автозапуска');
  if (typeof req.enabled !== 'boolean') throw new Error('Параметр автозапуска должен быть true/false');
  return { enabled: req.enabled };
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

// Итог для UI. retargeted — автозапуск только что перенацелен на этот файл (читается один раз, см. main.js).
function computeAutostartState({ loginSettings, supported, portable, retargeted } = {}) {
  const l = supported && loginSettings ? loginSettings : { registered: false, blocked: false };
  return {
    supported: !!supported,
    portable: !!portable,
    enabled: l.registered && !l.blocked,
    blockedBySystem: l.registered && l.blocked,
    retargeted: !!supported && retargeted === true,
  };
}

// ---- SemVer (только то, что нужно для «не ниже») ----
const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
function parseSemver(v) {
  const m = SEMVER_RE.exec(typeof v === 'string' ? v.trim() : '');
  if (!m) return null;
  return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : [] };
}
// -1/0/1 или null, если версия не разобралась.
function compareSemver(a, b) {
  const x = parseSemver(a), y = parseSemver(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x.nums[i] !== y.nums[i]) return x.nums[i] < y.nums[i] ? -1 : 1;
  if (!x.pre.length || !y.pre.length) return x.pre.length === y.pre.length ? 0 : (x.pre.length ? -1 : 1);
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i], q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p), qn = /^\d+$/.test(q);
    if (pn && qn) return Number(p) < Number(q) ? -1 : 1;
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

// Намерение пользователя из settings.json: { enabled, path, version } или null, если записи нет/она повреждена.
function sanitizeSaved(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (typeof raw.enabled !== 'boolean') return null;
  if (typeof raw.path !== 'string' || !raw.path.trim() || raw.path.length > 1024 || raw.path.includes('\0')) return null;
  if (!parseSemver(raw.version)) return null;
  return { enabled: raw.enabled, path: raw.path, version: raw.version.trim() };
}

const sameFile = (a, b) => normPath(a) === normPath(b);
const isOurItem = (i) => !!i && typeof i === 'object' && typeof i.name === 'string' && i.name.toLowerCase() === LOGIN_ITEM_NAME.toLowerCase()
  && (i.scope === undefined || i.scope === 'user');
const itemsFor = (items, p) => (Array.isArray(items) ? items : []).filter((i) => i && typeof i === 'object' && sameFile(i.path, p));

// Решение при старте portable-файла (ADR 5.2). Чистая функция: ничего не читает и не пишет.
//   saved          — settings.autostart (sanitizeSaved) или null (первый запуск после 0.1.x)
//   portableFile   — путь к текущему файлу, version — его версия
//   itemsAt        — fn(path) -> launchItems из app.getLoginItemSettings({ path }) для этого пути
//   pathExists     — fn(path) -> boolean
// Результат: { next, ops, retargeted }. ops: { type: 'remove', name } | { type: 'write', path, enabled }.
function planAutostart({ saved, portableFile, installedFile, version, itemsAt, pathExists }) {
  const ops = [];
  // null - не удалось прочитать настройки автозапуска (разовая ошибка): тогда ничего не меняем, чтобы не записать enabled:false по ошибке.
  const itemsOf = (p) => { if (!p || typeof itemsAt !== 'function') return []; try { return itemsFor(itemsAt(p), p); } catch { return null; } };
  const exists = typeof pathExists === 'function' ? pathExists : () => true;
  let st = saved;
  const unchanged = () => ({ next: saved, ops: [], retargeted: false });

  if (!st) {
    // Миграция с 0.1.x: ищем наши записи для текущего файла и для установленной версии.
    let found = null;
    for (const p of [portableFile, installedFile].filter(Boolean)) {
      const items = itemsOf(p);
      if (items === null) return unchanged();
      for (const i of items) if (!isOurItem(i) && (i.scope === undefined || i.scope === 'user') && typeof i.name === 'string' && i.name) ops.push({ type: 'remove', name: i.name }); // старые записи под AppUserModelId
      if (!found && items.some(isOurItem)) found = { path: p, isSelf: sameFile(p, portableFile) };
    }
    if (!found) return { next: { enabled: false, path: portableFile, version }, ops, retargeted: false };
    st = { enabled: true, path: found.path, version: found.isSelf ? version : '0.0.0' };
  }
  if (!st.enabled) return { next: st, ops, retargeted: false };

  const ownAll = itemsOf(portableFile);
  if (ownAll === null) return unchanged();
  const own = ownAll.filter(isOurItem);
  if (own.length && st.version === version && sameFile(st.path, portableFile)) return { next: st, ops, retargeted: false };

  // Своей записи Run нет, хотя тот же файл и та же версия: запись удалил пользователь (настройки Windows, реестр) - уважаем это, не восстанавливаем.
  if (!own.length && st.version === version && sameFile(st.path, portableFile)) return { next: { ...st, enabled: false }, ops, retargeted: false };

  const cmp = compareSemver(version, st.version);
  const retarget = (cmp !== null && cmp >= 0) || !exists(st.path);
  if (!retarget) return { next: st, ops: ops.filter((o) => o.type === 'remove'), retargeted: false }; // старая версия не перехватывает автозапуск

  // Сохраняем отключение пользователем в Диспетчере задач: берём состояние прежней записи (не нашли — считаем включённой).
  const prevAll = itemsOf(st.path);
  if (prevAll === null) return unchanged();
  const prev = prevAll.filter(isOurItem);
  const enabled = prev.length ? prev.some((i) => i.enabled !== false) : (own.length ? own.some((i) => i.enabled !== false) : true);
  ops.push({ type: 'write', path: portableFile, enabled });
  return { next: { enabled: true, path: portableFile, version }, ops, retargeted: !sameFile(st.path, portableFile) };
}

module.exports = {
  AUTOSTART_ARG, LOGIN_ITEM_NAME, parseArgv, loginItemOptions, validateRequest, interpretLoginSettings, computeAutostartState,
  parseSemver, compareSemver, sanitizeSaved, planAutostart,
};
