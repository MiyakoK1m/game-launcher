// Выбор и проверка действий над играми. Чистый модуль без Electron — покрыт тестами в test/run.js.
// Renderer присылает только { key: 'platform:id', kind }, а само действие берётся из библиотеки в main.
'use strict';
const fs = require('fs');
const path = require('path');
const { normPath, within } = require('./scanners/folders');
const { CLIENTS, hasClient, isClientExe } = require('./clients');

const KINDS = ['launch', 'launchExe', 'install', 'folder', 'store'];

// Ошибка с кодом результата для renderer (ADR 4.2): INVALID | NOT_FOUND | ...
const fail = (code, message) => Object.assign(new Error(message), { code });
const NOT_FOUND_TEXT = 'Файл игры не найден. Обновите библиотеку (Start → «Обновить библиотеку»).';

// Белый список схем и адресов, которые разрешено открывать через shell.openExternal.
const URL_RULES = [
  /^steam:\/\/(rungameid|install)\/\d+$/i,
  /^steam:\/\/open\/downloads$/, // список загрузок: только точное совпадение
  /^com\.epicgames\.launcher:\/\/apps\/[\w.%-]+\?action=(launch|install)(&silent=true)?$/i,
  /^goggalaxy:\/\/openGameView\/gog_\d+$/i,
  /^uplay:\/\/launch\/\d+\/0$/i,
  // Страницы магазинов: после хоста — «/» либо конец строки (store.ubisoft.com без слеша).
  /^https:\/\/(store\.steampowered\.com|steamcommunity\.com|store\.epicgames\.com|www\.gog\.com|store\.ubisoft\.com)(\/|$)/i,
];
const isAllowedUrl = (u) => typeof u === 'string' && u.length < 2048 && URL_RULES.some((r) => r.test(u));

// Ссылки-справки из настроек: фиксированный набор ключей вместо произвольного URL.
const HELP_LINKS = { 'steam-apikey': 'https://steamcommunity.com/dev/apikey' };
const helpUrl = (key) => (Object.prototype.hasOwnProperty.call(HELP_LINKS, key) ? HELP_LINKS[key] : null);

function findGame(games, key) {
  if (typeof key !== 'string' || !Array.isArray(games)) return null;
  return games.find((g) => `${g.platform}:${g.id}` === key) || null;
}

// Возвращает действие { type: 'url'|'exe'|'folder', ... } из данных игры. Бросает Error, если действия нет.
function pickAction(games, req) {
  if (!req || typeof req !== 'object') throw new Error('Некорректный запрос');
  if (!KINDS.includes(req.kind)) throw new Error('Неизвестное действие');
  const g = findGame(games, req.key);
  if (!g) throw new Error('Игра не найдена в библиотеке — обновите её');
  if (g.platform === 'pc') return pickPcAction(g, req.kind);
  let action = null;
  switch (req.kind) {
    case 'launch': action = g.installed ? g.launch : null; break;
    // Запасной запуск напрямую через exe (когда основной — URL Epic Games Launcher).
    case 'launchExe': action = g.installed && (g.source === 'egstore' || g.platform === 'gog') && g.launchExeFallback && g.launchExeFallback.type === 'exe' ? g.launchExeFallback : null; break;
    case 'install': action = g.installed ? null : g.install; break;
    case 'folder': action = g.installPath ? { type: 'folder', path: g.installPath } : null; break;
    case 'store': action = g.store ? { type: 'url', url: g.store } : null; break;
  }
  if (!action || typeof action !== 'object') throw new Error('Для этой игры такое действие недоступно');
  // Записи, найденные по .egstore, запускаются только из своей папки игры (проверяет validateAction).
  if (action.type === 'exe' && g.source === 'egstore' && (req.kind === 'launch' || req.kind === 'launchExe')) {
    if (typeof g.installPath !== 'string' || !g.installPath) throw new Error('Для этой игры такое действие недоступно');
    return { ...action, root: g.installPath };
  }
  // Открытие клиента магазина: платформа берётся из записи игры, путь - только из скана (validateAction).
  if (action.type === 'openClient') {
    if (req.kind !== 'install' || !hasClient(g.platform)) throw new Error('Для этой игры такое действие недоступно');
    return { type: 'openClient', platform: g.platform };
  }
  // Запуск через клиент Galaxy: папка игры из аргументов должна быть папкой этой игры из библиотеки (проверяет validateAction).
  if (action.type === 'client') {
    if (g.platform !== 'gog' || typeof g.installPath !== 'string' || !g.installPath) throw new Error('Для этой игры такое действие недоступно');
    return { ...action, root: g.installPath, gameId: String(g.id) };
  }
  return action;
}

// Игра «ПК» (ADR 0004, раздел 8): только запуск своего exe и открытие папки. Права на запуск проверяет validatePcExe.
function pickPcAction(g, kind) {
  if (kind === 'folder' && g.installPath) return { type: 'folder', path: g.installPath };
  if (kind === 'launch' && g.installed && g.launch && g.launch.type === 'exe') {
    const info = g.pc || {};
    return { type: 'exe', path: g.launch.path, cwd: g.launch.cwd, pc: { id: g.id, root: info.root || null, gameDir: g.installPath, manual: info.manual === true } };
  }
  throw new Error('Для этой игры такое действие недоступно');
}

// true, если target лежит строго внутри base (не равен base и не выходит наверх ни через «..», ни через другой диск).
// Работает с путями текущей платформы (на Windows — path.win32).
function isInside(base, target) {
  if (typeof base !== 'string' || typeof target !== 'string' || !base || !target) return false;
  const rel = path.relative(path.resolve(base), path.resolve(target));
  return !!rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

// Безопасный путь к exe из манифеста: относительный, без «..» (в т.ч. с обратным слэшем), внутри папки игры,
// *.exe, существующий обычный файл (после раскрытия ссылок — тоже внутри). Иначе null.
function resolveGameExe(dir, launchExe, fsApi = fs) {
  if (typeof dir !== 'string' || typeof launchExe !== 'string' || !launchExe || launchExe.includes('\0')) return null;
  if (path.isAbsolute(launchExe) || path.win32.isAbsolute(launchExe) || path.posix.isAbsolute(launchExe) || /^[A-Za-z]:/.test(launchExe)) return null;
  if (launchExe.split(/[\\/]/).includes('..')) return null;
  const exe = path.resolve(dir, launchExe);
  if (!/\.exe$/i.test(exe) || !isInside(dir, exe)) return null;
  try {
    if (!fsApi.statSync(exe).isFile()) return null;
    if (fsApi.realpathSync && !isInside(fsApi.realpathSync(dir), fsApi.realpathSync(exe))) return null;
  } catch { return null; }
  return exe;
}

// Защита в глубину: проверяет действие перед выполнением. Возвращает его нормализованную копию.
// ctx.galaxyClient - путь к GalaxyClient.exe из последнего скана (нужен для действий типа 'client').
function validateAction(action, fsApi = fs, ctx = {}) {
  if (!action || typeof action !== 'object') throw fail('INVALID', 'Нет действия');
  if (action.type === 'url') {
    if (!isAllowedUrl(action.url)) throw fail('INVALID', 'Недопустимая ссылка');
    return { type: 'url', url: action.url };
  }
  if (action.type === 'folder') {
    let ok = false;
    try { ok = typeof action.path === 'string' && fsApi.statSync(action.path).isDirectory(); } catch { ok = false; }
    if (!ok) throw fail('NOT_FOUND', 'Папка игры не найдена. Обновите библиотеку (Start → «Обновить библиотеку»).');
    return { type: 'folder', path: action.path };
  }
  if (action.type === 'exe' && action.pc !== undefined) return validatePcExe(action, fsApi, ctx);
  if (action.type === 'exe') {
    if (typeof action.path !== 'string' || !/\.exe$/i.test(action.path)) throw fail('INVALID', 'Можно запускать только .exe');
    let ok = false;
    try { ok = fsApi.statSync(action.path).isFile(); } catch { ok = false; }
    if (!ok) throw fail('NOT_FOUND', NOT_FOUND_TEXT);
    // root задаёт pickAction для записей из .egstore: exe обязан лежать внутри папки игры.
    if (action.root !== undefined && !isInside(action.root, action.path)) throw fail('INVALID', 'Запуск разрешён только из папки игры');
    let cwd = path.dirname(action.path);
    if (typeof action.cwd === 'string') {
      try { if (fsApi.statSync(action.cwd).isDirectory()) cwd = action.cwd; } catch { /* оставляем каталог exe */ }
    }
    return { type: 'exe', path: action.path, cwd };
  }
  if (action.type === 'client') return validateClientAction(action, fsApi, ctx);
  if (action.type === 'openClient') return validateOpenClient(action, fsApi, ctx);
  throw fail('INVALID', 'Неизвестный тип действия');
}

const PC_GONE_TEXT = 'Папка этой игры удалена из списка. Обновите библиотеку.';

// Запуск игры «ПК»: ctx.pc = { roots, manual } - текущее состояние хранилища, а не данные из записи игры (FS-39, FS-56).
// Необязательные ctx.pc.isHung(path) - диск не отвечает; ctx.pc.checkExe(real) - годится ли раскрытый путь ручной игры.
function validatePcExe(action, fsApi, ctx) {
  const bad = (m) => fail('INVALID', m || 'Запуск разрешён только из папки игры');
  const p = action.path;
  const pc = action.pc || {};
  const allowed = ctx && ctx.pc;
  if (typeof p !== 'string' || p.includes('\0') || !/\.exe$/i.test(p)) throw bad('Можно запускать только .exe');
  // Только локальный диск с буквой; вне Windows (тесты) - абсолютный путь.
  const P = /^[A-Za-z]:[\\/]/.test(p) ? path.win32 : process.platform !== 'win32' && /^\/(?!\/)/.test(p) ? path.posix : null;
  if (!P || !allowed) throw bad();
  const n = normPath(p);
  if (pc.manual) {
    if (!allowed.manual.some((m) => normPath(m) === n)) throw bad(PC_GONE_TEXT);
  } else {
    if (typeof pc.root !== 'string' || !allowed.roots.some((r) => normPath(r) === normPath(pc.root))) throw bad(PC_GONE_TEXT);
    if (typeof pc.gameDir !== 'string' || !within(normPath(pc.root), normPath(pc.gameDir))) throw bad();
    if (n === normPath(pc.gameDir) || !within(normPath(pc.gameDir), n)) throw bad();
  }
  // Синхронные обращения к зависшему диску остановили бы всё окно.
  if (allowed.isHung && allowed.isHung(p)) throw fail('NOT_FOUND', 'Диск недоступен. Проверьте, что он подключён и отвечает, и попробуйте ещё раз.');
  let st;
  try { st = fsApi.lstatSync(p); } catch { throw fail('NOT_FOUND', NOT_FOUND_TEXT); }
  if (!st.isFile() || st.isSymbolicLink()) throw bad();
  // Защита от junction, подложенного после обхода.
  let real;
  let realDir = null;
  let realRoot = null;
  try {
    real = fsApi.realpathSync(p);
    if (!pc.manual) {
      realDir = fsApi.realpathSync(pc.gameDir);
      realRoot = fsApi.realpathSync(pc.root); // саму выбранную папку разрешено задать ссылкой
    }
  } catch { throw fail('NOT_FOUND', NOT_FOUND_TEXT); }
  if (!/\.exe$/i.test(real)) throw bad();
  if (pc.manual) {
    // Путь ведёт в другое место: повторяем правила добавления (Windows, %TEMP%, сам лаунчер, сеть).
    if (normPath(real) !== n && !(allowed.checkExe && allowed.checkExe(real))) throw bad('Файл игры ведёт в недопустимое место');
  } else if (!within(normPath(realRoot), normPath(realDir)) || !within(normPath(realDir), normPath(real))) throw bad();
  // Запускаем ровно проверенный путь: подмена ссылки между проверкой и spawn на него не влияет.
  return { type: 'exe', path: real, cwd: P.dirname(real) };
}

const samePath = (a, b) => typeof a === 'string' && typeof b === 'string' && path.resolve(a).replace(/[\\/]+$/, '').toLowerCase() === path.resolve(b).replace(/[\\/]+$/, '').toLowerCase();

// Действие GOG через Galaxy: exe - ровно GalaxyClient.exe из последнего скана, gameId - только цифры и тот же, что у игры,
// path - существующая папка игры из библиотеки. Аргументы собираем заново, присланные не используем (инъекция в командную строку невозможна).
function validateClientAction(action, fsApi, ctx) {
  const bad = (m) => fail('INVALID', m || 'Недопустимое действие');
  if (typeof action.exe !== 'string' || path.basename(action.exe).toLowerCase() !== 'galaxyclient.exe') throw bad('Можно запускать только клиент GOG Galaxy');
  if (!ctx || !samePath(action.exe, ctx.galaxyClient)) throw bad('Клиент GOG Galaxy не найден. Обновите библиотеку.');
  const args = Array.isArray(action.args) ? action.args : [];
  const idArg = /^\/gameId=(\d{1,20})$/.exec(args[1] || '');
  const pathArg = /^\/path=(.+)$/s.exec(args[2] || '');
  if (args.length !== 3 || args[0] !== '/command=runGame' || !idArg || !pathArg) throw bad();
  if (action.gameId !== undefined && String(action.gameId) !== idArg[1]) throw bad();
  const dir = pathArg[1];
  if (/["\0\r\n]/.test(dir) || action.root === undefined || !samePath(dir, action.root)) throw bad('Запуск разрешён только из папки игры');
  let ok = false;
  try { ok = fsApi.statSync(action.exe).isFile() && fsApi.statSync(dir).isDirectory(); } catch { ok = false; }
  if (!ok) throw fail('NOT_FOUND', NOT_FOUND_TEXT);
  return { type: 'client', exe: action.exe, args: ['/command=runGame', `/gameId=${idArg[1]}`, `/path=${dir}`], cwd: path.dirname(action.exe) };
}

const noStoreClient = (platform) => fail('NO_CLIENT', `Не найден клиент ${CLIENTS[platform].name}. Установите его и попробуйте снова.`);

// Клиент Ubisoft, EA, Battle.net: путь - из последнего скана (ctx.clients), имя и наличие перепроверяются, аргументов нет.
function validateOpenClient(action, fsApi, ctx) {
  const { platform } = action;
  if (!hasClient(platform)) throw fail('INVALID', 'Недопустимое действие');
  const exe = ctx && ctx.clients && ctx.clients[platform];
  if (!isClientExe(platform, exe, fsApi)) throw noStoreClient(platform);
  return { type: 'client', exe, args: [], cwd: path.win32.dirname(exe) };
}

// Список дополнительных папок с играми из настроек: абсолютные пути с буквой диска (C:\…), ≤ 20 шт., ≤ 260 символов.
// Сетевые UNC-пути (\\сервер\…), \\?\ и относительные пути отклоняются.
// Возвращает очищенный массив; бросает Error, если что-то не так.
function sanitizeGameDirs(list) {
  if (!Array.isArray(list)) throw new Error('Папки: ожидается список');
  const out = [];
  for (const raw of list) {
    if (typeof raw !== 'string') throw new Error('Папки: некорректная запись');
    let p = raw.trim().replace(/^"(.*)"$/, '$1').trim();
    if (!p) continue;
    if (p.length > 260) throw new Error(`Папка слишком длинная: ${p.slice(0, 40)}…`);
    if (!/^[A-Za-z]:[\\/]/.test(p) || /[<>"|?*\u0000-\u001f]/.test(p.slice(2)) || p.slice(2).includes(':')) throw new Error(`Нужен абсолютный путь вида C:\\Games: ${p}`);
    if (p.split(/[\\/]/).includes('..')) throw new Error(`Недопустимый путь: ${p}`);
    p = p.replace(/\//g, '\\').replace(/\\+$/, '');
    if (/^[A-Za-z]:$/.test(p)) p += '\\';
    if (!out.some((x) => x.toLowerCase() === p.toLowerCase())) out.push(p);
  }
  if (out.length > 20) throw new Error('Не больше 20 папок');
  return out;
}

// Мягкая версия для чтения настроек с диска: каждый путь проверяется отдельно, плохие отбрасываются, остальные сохраняются.
function sanitizeGameDirsLenient(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const raw of list) {
    try {
      for (const p of sanitizeGameDirs([raw])) if (!out.some((x) => x.toLowerCase() === p.toLowerCase())) out.push(p);
    } catch { /* пропускаем только эту запись */ }
  }
  return out.slice(0, 20);
}

// Хосты, которым разрешена навигация в окне входа Epic.
const isEpicHost = (u) => {
  try {
    const x = new URL(u);
    return x.protocol === 'https:' && (x.hostname === 'epicgames.com' || x.hostname.endsWith('.epicgames.com'));
  } catch { return false; }
};
// Страница, на которую Epic перенаправляет после входа (в теле — JSON с authorizationCode).
const isEpicRedirect = (u) => {
  try {
    const x = new URL(u);
    return x.origin === 'https://www.epicgames.com' && x.pathname === '/id/api/redirect';
  } catch { return false; }
};

// ---- Запуск: имена клиентов, ошибки spawn/openExternal (ADR 4.2) ----
const CLIENT_NAMES = { steam: 'Steam', 'com.epicgames.launcher': 'Epic Games Launcher', goggalaxy: 'GOG Galaxy', uplay: 'Ubisoft Connect' };
// Схема не-http URL (steam, goggalaxy…) или null для https и мусора.
function urlScheme(url) {
  const m = /^([a-z][a-z0-9.+-]*):/i.exec(typeof url === 'string' ? url : '');
  const sch = m ? m[1].toLowerCase() : null;
  return sch && sch !== 'https' && sch !== 'http' ? sch : null;
}
const clientName = (url) => CLIENT_NAMES[urlScheme(url)] || null;
const noClient = (url) => { const n = clientName(url); return { ok: false, code: 'NO_CLIENT', message: `Не найден клиент ${n || 'платформы'}. Установите его и попробуйте снова.` }; };

const ELEVATION_TEXT = 'Для этой игры нужны права администратора. Запустите её из клиента платформы или от имени администратора.';
// Ошибка spawn -> { ok:false, code, message }. libuv переводит ERROR_ELEVATION_REQUIRED (740) в EACCES; UNKNOWN с errno 740 - тоже.
// Подробности (err.code) уходят только в журнал вызывающего, не в UI.
function describeLaunchError(err) {
  const code = err && typeof err === 'object' ? err.code : undefined;
  const errno = err && typeof err === 'object' ? err.errno : undefined;
  if (code === 'EACCES' || errno === -4092 || (code === 'UNKNOWN' && (errno === 740 || errno === -740))) return { ok: false, code: 'ELEVATION', message: ELEVATION_TEXT };
  if (code === 'ENOENT') return { ok: false, code: 'NOT_FOUND', message: NOT_FOUND_TEXT };
  if (code === 'EPERM' || code === 'EBUSY') return { ok: false, code: 'BLOCKED', message: 'Windows не дал запустить игру (файл занят или заблокирован антивирусом).' };
  return { ok: false, code: 'FAILED', message: 'Не удалось запустить игру.' };
}
// Ошибка validateAction/pickAction (с кодом или без) -> результат для renderer.
function describeActionError(err) {
  const code = err && (err.code === 'NOT_FOUND' || err.code === 'NO_CLIENT') ? err.code : 'INVALID';
  return { ok: false, code, message: String((err && err.message) || 'Не удалось выполнить действие.').slice(0, 200) };
}

module.exports = {
  urlScheme, clientName, noClient, describeLaunchError, describeActionError, CLIENT_NAMES, URL_RULES, isAllowedUrl, helpUrl, findGame, pickAction, validateAction, isEpicHost, isEpicRedirect, sanitizeGameDirs, sanitizeGameDirsLenient, isInside, resolveGameExe };
