// Выбор и проверка действий над играми. Чистый модуль без Electron — покрыт тестами в test/run.js.
// Renderer присылает только { key: 'platform:id', kind }, а само действие берётся из библиотеки в main.
'use strict';
const fs = require('fs');
const path = require('path');

const KINDS = ['launch', 'install', 'folder', 'store'];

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
    case 'install': action = g.installed ? null : g.install; break;
    case 'folder': action = g.installPath ? { type: 'folder', path: g.installPath } : null; break;
    case 'store': action = g.store ? { type: 'url', url: g.store } : null; break;
  }
  if (!action || typeof action !== 'object') throw new Error('Для этой игры такое действие недоступно');
  return action;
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
    let cwd = path.dirname(action.path);
    if (typeof action.cwd === 'string') {
      try { if (fsApi.statSync(action.cwd).isDirectory()) cwd = action.cwd; } catch { /* оставляем каталог exe */ }
    }
    return { type: 'exe', path: action.path, cwd };
  }
  throw new Error('Неизвестный тип действия');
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

module.exports = { URL_RULES, isAllowedUrl, helpUrl, findGame, pickAction, validateAction, isEpicHost, isEpicRedirect };
