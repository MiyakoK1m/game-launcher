// Выбор и проверка действий над играми. Чистый модуль без Electron — покрыт тестами в test/run.js.
// Renderer присылает только { key: 'platform:id', kind }, а само действие берётся из библиотеки в main.
'use strict';
const fs = require('fs');
const path = require('path');

const KINDS = ['launch', 'launchExe', 'install', 'folder', 'store'];

// Белый список схем и адресов, которые разрешено открывать через shell.openExternal.
const URL_RULES = [
  /^steam:\/\/(rungameid|install)\/\d+$/i,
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
  let action = null;
  switch (req.kind) {
    case 'launch': action = g.installed ? g.launch : null; break;
    // Запасной запуск напрямую через exe (когда основной — URL Epic Games Launcher).
    case 'launchExe': action = g.installed && g.source === 'egstore' && g.launchExeFallback && g.launchExeFallback.type === 'exe' ? g.launchExeFallback : null; break;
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
  return action;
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
function validateAction(action, fsApi = fs) {
  if (!action || typeof action !== 'object') throw new Error('Нет действия');
  if (action.type === 'url') {
    if (!isAllowedUrl(action.url)) throw new Error('Недопустимая ссылка');
    return { type: 'url', url: action.url };
  }
  if (action.type === 'folder') {
    let ok = false;
    try { ok = typeof action.path === 'string' && fsApi.statSync(action.path).isDirectory(); } catch { ok = false; }
    if (!ok) throw new Error(`Папка не найдена: ${action.path}`);
    return { type: 'folder', path: action.path };
  }
  if (action.type === 'exe') {
    if (typeof action.path !== 'string' || !/\.exe$/i.test(action.path)) throw new Error('Можно запускать только .exe');
    let ok = false;
    try { ok = fsApi.statSync(action.path).isFile(); } catch { ok = false; }
    if (!ok) throw new Error(`Файл не найден: ${action.path}`);
    // root задаёт pickAction для записей из .egstore: exe обязан лежать внутри папки игры.
    if (action.root !== undefined && !isInside(action.root, action.path)) throw new Error('Запуск разрешён только из папки игры');
    let cwd = path.dirname(action.path);
    if (typeof action.cwd === 'string') {
      try { if (fsApi.statSync(action.cwd).isDirectory()) cwd = action.cwd; } catch { /* оставляем каталог exe */ }
    }
    return { type: 'exe', path: action.path, cwd };
  }
  throw new Error('Неизвестный тип действия');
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

module.exports = { URL_RULES, isAllowedUrl, helpUrl, findGame, pickAction, validateAction, isEpicHost, isEpicRedirect, sanitizeGameDirs, sanitizeGameDirsLenient, isInside, resolveGameExe };
