// Big Picture mode: full-screen, gamepad-first UI (also works with the keyboard).
// Uses globals from app.js: state, pinfo, esc, coverHtml, fmtSize, fmtTime, recent, keyOf, run, scan, toast; GLSearch from lib/search.js.
'use strict';

const BTN = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, BACK: 8, START: 9, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15, HOME: 16 };
const REPEAT_DELAY = 380;
const REPEAT_RATE = 95;

const bp = {
  active: false,
  screen: 'library', // library | detail | menu | search
  tab: 0,
  focus: 0,
  list: [],
  detailFocus: 0,
  detailActions: [],
  menuFocus: 0,
  menuKey: null,
  game: null,
  held: {},
  padName: null,
  blurred: false, // окно теряло фокус: зажатые тогда кнопки не считаются новым нажатием
  clock: null,
  // Экран поиска (см. раздел «Search» ниже). open — поиск открыт (может быть перекрыт экраном игры или меню).
  search: {
    open: false, q: '', lang: 'ru', zone: 'keys', // zone: keys | chips | results
    f: { installed: false, platforms: [], genres: [] }, chip: 'installed', fmenu: null,
    keys: [], kf: 0, list: [], mode: 'recent', resFocus: 0, queryGames: null, back: null,
  },
};

function bpTabs() {
  const tabs = [
    { id: 'recent', label: 'Недавние' },
    { id: 'installed', label: 'Установленные' },
    { id: 'all', label: 'Вся библиотека' },
    { id: 'notinstalled', label: 'Не установленные' },
  ];
  const platforms = [...new Set(state.games.map((g) => g.platform))];
  for (const p of Object.keys(PLATFORMS).filter((x) => platforms.includes(x))) tabs.push({ id: `p:${p}`, label: pinfo(p).name, platform: p });
  return tabs;
}

const lastPlayedOf = (g) => Math.max(recent[keyOf(g)] || 0, g.lastPlayed || 0);

function bpList(tab) {
  const byTitle = (a, b) => a.title.localeCompare(b.title, 'ru');
  const g = state.games;
  switch (tab.id) {
    case 'recent': {
      const played = g.filter((x) => lastPlayedOf(x)).sort((a, b) => lastPlayedOf(b) - lastPlayedOf(a));
      const rest = g.filter((x) => x.installed && !lastPlayedOf(x)).sort(byTitle);
      return [...played, ...rest].slice(0, 60);
    }
    case 'installed': return g.filter((x) => x.installed).sort(byTitle);
    case 'notinstalled': return g.filter((x) => !x.installed).sort(byTitle);
    case 'all': return [...g].sort(byTitle);
    default: return g.filter((x) => x.platform === tab.platform).sort((a, b) => (b.installed - a.installed) || byTitle(a, b));
  }
}

/* ---------- rendering ---------- */

function bpRender() {
  const root = $('#bp');
  const tabs = bpTabs();
  bp.tab = Math.min(bp.tab, tabs.length - 1);
  bp.list = bpList(tabs[bp.tab]);
  bp.focus = Math.max(0, Math.min(bp.focus, bp.list.length - 1));

  $('#bpTabs').innerHTML = tabs.map((t, i) => `<div class="bp-tab${i === bp.tab ? ' active' : ''}" data-tab="${i}">${esc(t.label)}</div>`).join('');
  const activeTab = $('#bpTabs .bp-tab.active');
  if (activeTab) activeTab.scrollIntoView({ inline: 'center', block: 'nearest' });
  const grid = $('#bpGrid');
  grid.innerHTML = bp.list.map((g, i) => `
    <div class="bp-card${g.installed ? '' : ' not-installed'}" data-i="${i}" style="--c: var(--${esc(g.platform)}, #999)">
      <div class="bp-cover">${coverHtml(g)}${g.installed ? '<span class="bp-inst">● Установлена</span>' : ''}</div>
    </div>`).join('') ||
    '<div class="bp-empty">Здесь пока пусто. Нажмите <b>Start</b> → «Обновить библиотеку».</div>';
  bpUpdateFocus(false);
  bpShowScreen();
}

// Переключает видимость экрана игры / меню и подсказки, не перестраивая сетку.
function bpShowScreen() {
  const root = $('#bp');
  root.querySelector('.bp-detail').classList.toggle('hidden', bp.screen !== 'detail');
  root.querySelector('.bp-menu').classList.toggle('hidden', bp.screen !== 'menu');
  const so = bp.search.open;
  root.classList.toggle('search-on', so);
  $('#bpSearch').classList.toggle('hidden', !so);
  $('#bpGrid').classList.toggle('hidden', so);
  $('#bpInfo').classList.toggle('hidden', so);
  $('#bpFmenu').classList.toggle('hidden', !(so && bp.search.fmenu));
  bpHints();
}

// Запоминает вкладку и фокус перед пересканированием (applyLibrary) и восстанавливает после.
function bpSnapshot() {
  const t = bpTabs()[bp.tab];
  const g = bp.list[bp.focus];
  return { tabId: t && t.id, key: g ? keyOf(g) : null, detailKey: bp.screen === 'detail' && bp.game ? keyOf(bp.game) : null };
}
function bpAfterLibrary(snap) {
  const tabs = bpTabs();
  const ti = tabs.findIndex((t) => t.id === snap.tabId);
  bp.tab = ti >= 0 ? ti : 0;
  bp.list = bpList(tabs[bp.tab]);
  const gi = snap.key ? bp.list.findIndex((g) => keyOf(g) === snap.key) : -1;
  if (gi >= 0) bp.focus = gi;
  if (bp.screen === 'detail') {
    const g = state.games.find((x) => keyOf(x) === snap.detailKey);
    if (g) { const f = bp.detailFocus; bpBuildDetail(g); bp.detailFocus = Math.min(f, bp.detailActions.length - 1); }
    else bp.screen = bp.search.open ? 'search' : 'library';
  }
  bpRender();
  if (bp.screen === 'detail') bpDetailFocus();
  if (bp.search.open) bpRefreshSearch(true); // библиотека изменилась: пересчитываем выдачу, фокус по игре
}

function bpUpdateFocus(smooth = true) {
  const cards = $('#bpGrid').querySelectorAll('.bp-card');
  cards.forEach((c, i) => c.classList.toggle('focused', i === bp.focus));
  const el = cards[bp.focus];
  const g = bp.list[bp.focus];
  if (el) el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: smooth ? 'smooth' : 'auto' });
  $('#bpBg').style.backgroundImage = g && g.cover ? `url("${g.cover.replace(/"/g, '%22')}")` : 'none';
  $('#bpInfo').innerHTML = g
    ? `<div class="bp-info-title">${esc(g.title)}</div>
       <div class="bp-info-sub"><span style="color: var(--${esc(g.platform)})">${esc(pinfo(g.platform).name)}</span>
       · ${g.installed ? 'установлена' : 'не установлена'}${g.playtime ? ` · ${esc(fmtTime(g.playtime))}` : ''}${g.size ? ` · ${esc(fmtSize(g.size))}` : ''}</div>`
    : '';
}

// Заполняет экран игры (без показа). kind — действие для window.api.run.
function bpBuildDetail(g) {
  bp.game = g;
  const p = pinfo(g.platform);
  const acts = [];
  if (g.installed && g.launch) acts.push({ label: '▶ Играть', cls: 'play', kind: 'launch' });
  if (hasExeFallback(g)) acts.push({ label: 'Запустить напрямую (exe)', kind: 'launchExe' });
  if (!g.installed && g.install) acts.push({ label: `Установить в ${p.name}`, cls: 'primary', kind: 'install' });
  if (g.installPath) acts.push({ label: 'Открыть папку', kind: 'folder' });
  if (g.store) acts.push({ label: 'Страница в магазине', kind: 'store' });
  acts.push({ label: 'Назад', back: true });
  bp.detailActions = acts;
  bp.detailFocus = 0;

  const d = $('#bp .bp-detail');
  d.querySelector('.bp-d-bg').style.backgroundImage = g.cover ? `url("${g.cover.replace(/"/g, '%22')}")` : 'none';
  d.querySelector('.bp-d-cover').innerHTML = coverHtml(g);
  const meta = [
    [p.name, ''],
    [g.installed ? 'Установлена' : 'Не установлена', ''],
    [fmtTime(g.playtime), 'в игре'],
    [fmtSize(g.size), ''],
    [lastPlayedOf(g) ? new Date(lastPlayedOf(g)).toLocaleDateString('ru-RU') : null, 'последний запуск'],
  ].filter(([v]) => v).map(([v, k]) => `<span>${esc(v)}${k ? ` <i>${esc(k)}</i>` : ''}</span>`).join('');
  d.querySelector('.bp-d-title').textContent = g.title;
  d.querySelector('.bp-d-meta').innerHTML = meta;
  d.querySelector('.bp-d-actions').innerHTML = acts.map((a, i) => `<button class="bp-btn ${a.cls || ''}" data-a="${i}">${esc(a.label)}</button>`).join('');
}

function bpOpenDetail(g) {
  bpBuildDetail(g);
  bp.screen = 'detail';
  bpShowScreen();
  bpDetailFocus();
}
function bpBackToLibrary() { bp.screen = bp.search.open ? 'search' : 'library'; bpShowScreen(); if (bp.search.open) bpSRenderInfo(); }

function bpDetailFocus() {
  $('#bp .bp-d-actions').querySelectorAll('.bp-btn').forEach((b, i) => b.classList.toggle('focused', i === bp.detailFocus));
}

const bpOn = () => localStorage.getItem('bpOnStart') === '1';
const MENU_BASE = [
  { key: 'update', label: 'Обновить до', update: true, fn: () => { installUpdate(); } }, // первым; виден только при готовом обновлении (см. menuItems)
  { label: 'Обновить библиотеку', fn: () => { bpCloseMenu(); toast('Сканирую…'); scan(); } },
  { label: 'Обычный режим', fn: () => bpExit() },
  { label: 'Big Picture при запуске', state: bpOn, fn: () => { localStorage.setItem('bpOnStart', localStorage.getItem('bpOnStart') === '1' ? '0' : '1'); bpMenuRender(); } },
  { label: 'Запуск с Windows', need: 'setAutostart', state: () => autostartState.enabled, fn: () => {
    if (!autostartState.loaded) return toast('Состояние ещё загружается…');
    if (!autostartState.supported) return toast('Автозапуск доступен только в Windows', true);
    const on = !autostartState.enabled;
    changeAutostart(on, on ? lastAutostartHidden() : false);
  } },
  { label: 'Закрыть лаунчер', fn: () => (window.api.quitApp ? window.api.quitApp() : window.close()) },
].filter((m) => !m.need || window.api[m.need]);
// Пункт «Обновить до X» появляется первым, когда обновление загружено. key — стабильный идентификатор пункта (метка меняется).
const menuItems = () => MENU_BASE.filter((m) => !m.update || updateState.state === 'downloaded').map((m) => ({ ...m, key: m.key || m.label, label: m.update ? `Обновить до ${updateState.version || 'новой версии'}` : m.label }));
// Меню изменилось снаружи (пришёл статус обновления): фокус остаётся на том же пункте по ключу, а не по номеру.
function bpMenuRefresh() {
  if (bp.screen !== 'menu') return;
  const items = menuItems(), i = items.findIndex((m) => m.key === bp.menuKey);
  bp.menuFocus = i >= 0 ? i : Math.max(0, Math.min(bp.menuFocus, items.length - 1));
  bpMenuRender();
}

function bpMenuRender() {
  const items = menuItems();
  if (bp.menuFocus >= items.length) bp.menuFocus = items.length - 1;
  bp.menuKey = items[bp.menuFocus] && items[bp.menuFocus].key; // запоминаем пункт под фокусом
  $('#bp .bp-menu-list').innerHTML = items.map((m, i) => {
    const on = m.state ? (m.state() ? ': вкл' : ': выкл') : '';
    return `<button class="bp-btn${i === bp.menuFocus ? ' focused' : ''}" data-m="${i}">${esc(m.label)}${on}</button>`;
  }).join('');
}
function bpOpenMenu() { bp.prevScreen = bp.screen; bp.search.fmenu = null; bp.screen = 'menu'; bp.menuFocus = 0; bpMenuRender(); bpShowScreen(); }
function bpCloseMenu() { bp.screen = bp.prevScreen === 'detail' ? 'detail' : bp.prevScreen === 'search' && bp.search.open ? 'search' : 'library'; bpShowScreen(); }

function bpHints() {
  const h = {
    library: [['A', 'Открыть'], ['X', 'Играть'], ['Y', 'Поиск'], ['LB', ''], ['RB', 'Раздел'], ['LT', ''], ['RT', 'Листать'], ['Start', 'Меню'], ['B', 'Выйти']],
    search: bpSearchHints(),
    detail: [['A', 'Выбрать'], ['B', 'Назад'], ['Start', 'Меню']],
    menu: [['A', 'Выбрать'], ['B', 'Закрыть']],
  }[bp.screen];
  let html = h.map(([k, t]) => `<span class="bp-hint"><kbd class="k-${k}">${k}</kbd>${t ? ` ${esc(t)}` : ''}</span>`).join('');
  // Без геймпада на экране поиска показываем подсказку для клавиатуры вторым рядом.
  if (bp.screen === 'search' && !getPads().length) html += '<span class="bp-hint-kb">Клавиатура: печатайте, Enter — к результатам, Esc — закрыть</span>';
  $('#bpHints').innerHTML = html;
}

/* ---------- input ---------- */

function bpColumns() {
  const cards = $('#bpGrid').querySelectorAll('.bp-card');
  if (!cards.length) return 1;
  const top = cards[0].offsetTop;
  let n = 0;
  for (const c of cards) { if (c.offsetTop !== top) break; n++; }
  return Math.max(1, n);
}

function bpInput(cmd) {
  if (!bp.active) return;
  if (bp.screen === 'menu') {
    const items = menuItems();
    if (bp.menuFocus >= items.length) bp.menuFocus = items.length - 1;
    if (cmd === 'up') bp.menuFocus = (bp.menuFocus + items.length - 1) % items.length;
    else if (cmd === 'down') bp.menuFocus = (bp.menuFocus + 1) % items.length;
    else if (cmd === 'a') return items[bp.menuFocus].fn();
    else if (cmd === 'b' || cmd === 'start') return bpCloseMenu();
    return bpMenuRender();
  }
  if (cmd === 'start') return bp.screen === 'search' && bp.search.fmenu ? bpSFmenuClose() : bpOpenMenu();

  if (bp.screen === 'search') return bpSearchInput(cmd);

  if (bp.screen === 'detail') {
    const n = bp.detailActions.length;
    if (cmd === 'up' || cmd === 'left') bp.detailFocus = (bp.detailFocus + n - 1) % n;
    else if (cmd === 'down' || cmd === 'right') bp.detailFocus = (bp.detailFocus + 1) % n;
    else if (cmd === 'b') return bpBackToLibrary();
    else if (cmd === 'x') {
      // X — только «Играть»: если игра не установлена или запускать нечего, ничего не делаем.
      if (bp.game.installed && bp.game.launch) return run(bp.game, 'launch');
      return null;
    } else if (cmd === 'a') {
      const a = bp.detailActions[bp.detailFocus];
      if (a.back) return bpBackToLibrary();
      return run(bp.game, a.kind);
    }
    return bpDetailFocus();
  }

  // library
  const len = bp.list.length;
  const cols = bpColumns();
  const tabs = bpTabs().length;
  const move = (to) => { bp.focus = Math.max(0, Math.min(len - 1, to)); bpUpdateFocus(); };
  switch (cmd) {
    case 'left': return move(bp.focus - 1);
    case 'right': return move(bp.focus + 1);
    case 'up': return bp.focus >= cols ? move(bp.focus - cols) : null;
    case 'down': {
      if (bp.focus + cols < len) return move(bp.focus + cols);
      // под карточкой пусто: прыгаем на последнюю, только если есть ряд ниже; в последнем ряду остаёмся на месте
      return Math.floor(bp.focus / cols) < Math.floor((len - 1) / cols) ? move(len - 1) : null;
    }
    case 'pageup': return move(bp.focus - cols * 3);
    case 'pagedown': return move(bp.focus + cols * 3);
    case 'lb': bp.tab = (bp.tab + tabs - 1) % tabs; bp.focus = 0; return bpRender();
    case 'rb': bp.tab = (bp.tab + 1) % tabs; bp.focus = 0; return bpRender();
    case 'a': return bp.list[bp.focus] && bpOpenDetail(bp.list[bp.focus]);
    case 'x': {
      const g = bp.list[bp.focus];
      if (g && g.installed && g.launch) return run(g, 'launch');
      if (g) return bpOpenDetail(g);
      return null;
    }
    case 'y': return bpSearchOpen();
    case 'b': return bpExit();
    default: return null;
  }
}

// Gamepad polling with auto-repeat for directions.
const DIRS = ['up', 'down', 'left', 'right', 'pageup', 'pagedown'];
// Автоповтор: направления; на экранной клавиатуре ещё X (стереть символ).
const bpRepeatable = (k) => DIRS.includes(k) || (k === 'x' && bp.screen === 'search' && bp.search.zone === 'keys' && !bp.search.fmenu);
function readPad(pad) {
  const b = (i) => !!(pad.buttons[i] && (pad.buttons[i].pressed || pad.buttons[i].value > 0.5));
  const ax = pad.axes[0] || 0;
  const ay = pad.axes[1] || 0;
  return {
    up: b(BTN.UP) || ay < -0.55, down: b(BTN.DOWN) || ay > 0.55,
    left: b(BTN.LEFT) || ax < -0.55, right: b(BTN.RIGHT) || ax > 0.55,
    pageup: b(BTN.LT), pagedown: b(BTN.RT),
    a: b(BTN.A), b: b(BTN.B), x: b(BTN.X), y: b(BTN.Y),
    lb: b(BTN.LB), rb: b(BTN.RB), start: b(BTN.START), back: b(BTN.BACK), home: b(BTN.HOME),
  };
}

// Только геймпады со стандартной раскладкой (иначе номера кнопок не совпадают).
function getPads() {
  return [...(navigator.getGamepads ? navigator.getGamepads() : [])].filter((p) => p && p.mapping === 'standard');
}

let polling = false;
function pollStart() {
  if (polling) return;
  polling = true;
  requestAnimationFrame(poll);
}

function poll(ts) {
  const pads = getPads();
  if (!pads.length) { polling = false; bp.held = {}; return; } // геймпадов нет — цикл останавливается до gamepadconnected
  requestAnimationFrame(poll);
  if (!document.hasFocus()) { bp.held = {}; bp.blurred = true; return; }
  const now = {};
  for (const p of pads) {
    const s = readPad(p);
    for (const k in s) now[k] = now[k] || s[k];
  }
  if (bp.blurred) {
    // Фокус вернулся: то, что зажато прямо сейчас, не считается новым нажатием, пока кнопку не отпустят.
    bp.blurred = false;
    for (const k in now) if (now[k]) bp.held[k] = { t: ts, next: Infinity };
    return;
  }
  for (const k in now) {
    const was = bp.held[k];
    if (now[k] && !was) {
      bp.held[k] = { t: ts, next: ts + REPEAT_DELAY };
      onPadPress(k);
    } else if (now[k] && was && bpRepeatable(k) && ts >= was.next) {
      was.next = ts + REPEAT_RATE;
      onPadPress(k);
    } else if (!now[k]) {
      delete bp.held[k];
    }
  }
}

function onPadPress(k) {
  if (!bp.active) {
    // In normal mode: Start or Guide opens Big Picture.
    if (k === 'start' || k === 'home') bpEnter();
    return;
  }
  if (k === 'back') return bpExit();
  if (k === 'home') return bp.screen === 'menu' ? bpCloseMenu() : bpOpenMenu();
  bpInput(k);
}

window.addEventListener('gamepadconnected', (e) => {
  if (e.gamepad.mapping !== 'standard') return;
  bp.padName = e.gamepad.id;
  $('#bpPad').textContent = '🎮';
  pollStart();
  if (bp.active && bp.screen === 'search') bpHints();
  if (!bp.active) toast('Геймпад подключён — нажмите Start, чтобы открыть режим Big Picture');
});
window.addEventListener('gamepaddisconnected', () => {
  $('#bpPad').textContent = getPads().length ? '🎮' : '';
  if (bp.active && bp.screen === 'search') bpHints();
});

const KEY_BY_CODE = { KeyQ: 'lb', KeyE: 'rb', KeyM: 'start' }; // физические клавиши: работает в любой раскладке, с Caps Lock и Shift
const KEY_BY_KEY = {
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
  Enter: 'a', ' ': 'x', Escape: 'b', Backspace: 'b', PageUp: 'pageup', PageDown: 'pagedown', F11: 'exit',
};
const REPEATABLE = ['up', 'down', 'left', 'right', 'pageup', 'pagedown'];

document.addEventListener('keydown', (e) => {
  if (!bp.active) {
    if (e.key === 'F11') { e.preventDefault(); bpEnter(); }
    return;
  }
  // Ctrl+F и «/»: на экране библиотеки открывают поиск; в остальных экранах поле поиска обычного режима не трогаем.
  if ((e.ctrlKey && !e.altKey && !e.metaKey && e.code === 'KeyF') || (e.key === '/' && !e.ctrlKey && !e.altKey && !e.metaKey)) {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (bp.screen === 'library') bpSearchOpen();
    return;
  }
  if (bp.screen === 'search') return bpSearchKey(e);
  if (e.ctrlKey || e.altKey || e.metaKey) return; // системные сочетания не трогаем
  const cmd = KEY_BY_CODE[e.code] || (e.key === 'Tab' ? (e.shiftKey ? 'lb' : 'rb') : KEY_BY_KEY[e.key]);
  if (!cmd) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  if (e.repeat && !REPEATABLE.includes(cmd)) return; // автоповтор — только для направлений и PageUp/PageDown
  if (cmd === 'exit') bpExit(); else bpInput(cmd);
}, true);

// Mouse support inside Big Picture.
document.addEventListener('click', (e) => {
  if (!bp.active) return;
  const t = e.target;
  const tab = t.closest('.bp-tab');
  const card = t.closest('.bp-card');
  const act = t.closest('[data-a]');
  const m = t.closest('[data-m]');
  if (t.closest('#bpExitBtn')) return bpExit();
  if (bp.search.open && (t.closest('#bpSearch') || t.closest('#bpFmenu'))) return bpSearchClick(t);
  if (tab) { bp.tab = Number(tab.dataset.tab); bp.focus = 0; return bpRender(); }
  if (card) { bp.focus = Number(card.dataset.i); bpUpdateFocus(); return bpInput('a'); }
  if (act) { bp.detailFocus = Number(act.dataset.a); return bpInput('a'); }
  if (m) { bp.menuFocus = Number(m.dataset.m); return bpInput('a'); }
});

/* ---------- search (экран поиска: экранная клавиатура, чипы фильтров, результаты) ---------- */

// Запасные подписи жанров (если main не прислал canon): в обычном случае берутся из genreState.canon (app.js). Порядок = порядок показа.
const BP_GENRES = [
  ['action', 'Экшен'], ['shooter', 'Шутеры'], ['rpg', 'Ролевые'], ['adventure', 'Приключения'], ['strategy', 'Стратегии'],
  ['simulation', 'Симуляторы'], ['racing', 'Гонки'], ['sports', 'Спорт'], ['platformer', 'Платформеры'], ['puzzle', 'Головоломки'],
  ['fighting', 'Файтинги'], ['horror', 'Ужасы'], ['casual', 'Казуальные'], ['indie', 'Инди'], ['mmo', 'Онлайн (MMO)'], ['other', 'Другое'],
];
const bpGenreList = () => (typeof genreState !== 'undefined' && Array.isArray(genreState.canon) && genreState.canon.length ? genreState.canon.map((x) => [x.id, x.label]) : BP_GENRES);
const bpGenreName = (id) => {
  if (id === 'none') return 'Без жанра';
  const f = bpGenreList().find(([k]) => k === id) || BP_GENRES.find(([k]) => k === id);
  return f ? f[1] : id;
};
const BP_MAXQ = 60;
const BP_CHAR = /^[\p{L}\p{N} \-':’]$/u;
const BP_KB = {
  ru: ['1234567890-\'', 'йцукенгшщзхъ', 'фывапролджэ:', 'ячсмитьбю'],
  en: ['1234567890-\'', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm:'],
};
const BP_KB_SERVICE = [{ k: '@lang', w: 2 }, { k: '@space', w: 4 }, { k: '@bksp', w: 2 }, { k: '@clear', w: 2 }, { k: '@done', w: 2 }];
const BP_KEY_NAMES = { '-': 'Дефис', "'": 'Апостроф', ':': 'Двоеточие' };

const bpTiebreak = (a, b) => ((b.installed ? 1 : 0) - (a.installed ? 1 : 0)) || (lastPlayedOf(b) - lastPlayedOf(a));
const bpSByTitle = (a, b) => ((b.installed ? 1 : 0) - (a.installed ? 1 : 0)) || a.title.localeCompare(b.title, 'ru');
const bpSFilterN = () => (bp.search.f.installed ? 1 : 0) + bp.search.f.platforms.length + bp.search.f.genres.length;
const bpSHasGenres = () => state.games.some((g) => Array.isArray(g.genres) && g.genres.length);

function bpSReset() {
  const s = bp.search;
  Object.assign(s, { open: false, nRender: 0, q: '', zone: 'keys', chip: 'installed', fmenu: null, list: [], resFocus: 0, queryGames: null, back: null });
  s.f = { installed: false, platforms: [], genres: [] };
}

function bpSearchOpen() {
  if (!bp.active || bp.screen !== 'library') return;
  const s = bp.search;
  const t = bpTabs()[bp.tab];
  const g = bp.list[bp.focus];
  bpSReset();
  s.back = { tabId: t && t.id, key: g ? keyOf(g) : null };
  s.open = true;
  s.lang = localStorage.getItem('bpKbLang') === 'en' ? 'en' : 'ru';
  bp.screen = 'search';
  bpSBuildKeys();
  s.kf = s.keys.findIndex((m) => m.row === 1); // ряд 2, клавиша 1
  bpShowScreen();
  bpSUpdate(true);
}

// Закрытие: строка и фильтры сбрасываются, возврат на прежнюю вкладку и игру.
function bpSearchClose() {
  const s = bp.search;
  if (!s.open) return;
  const back = s.back || {};
  bpSReset();
  bp.screen = 'library';
  bpAfterLibrary({ tabId: back.tabId, key: back.key, detailKey: null });
}

// Колбэк для app.js: игры или жанры обновились — пересчитываем выдачу, не сбивая фокус.
// full - библиотека изменилась (полный пересчёт). Патч жанров: выдача зависит от него только при фильтре по жанру или открытом списке (там счётчики); иначе обновляем лишь чипы.
function bpRefreshSearch(full) {
  const s = bp.search;
  if (!bp.active || !s.open) return;
  if (full || s.f.genres.length || s.fmenu) { bpSUpdate(false); return; }
  if (!bpSChipList().some((c) => c.id === s.chip)) s.chip = 'installed';
  bpSRenderChips();
  bpHints();
}
window.bpRefreshSearch = bpRefreshSearch;

/* --- данные --- */

// Игры после запроса и всех фильтров, кроме группы excl (для фасетных счётчиков).
function bpSFilter(excl) {
  const s = bp.search;
  const f = { status: s.f.installed ? 'installed' : 'all', platforms: excl === 'platform' ? [] : s.f.platforms, genres: excl === 'genre' ? [] : s.f.genres };
  return (s.queryGames || state.games).filter((g) => GLSearch.matchFilters(g, f));
}

function bpSCompute() {
  const s = bp.search;
  const q = s.q.trim();
  s.queryGames = q ? GLSearch.search(state.games, q, { tiebreak: bpTiebreak }).map((r) => r.game) : null;
  if (!q && !bpSFilterN()) {
    s.mode = 'recent';
    s.list = state.games.filter((g) => lastPlayedOf(g)).sort((a, b) => lastPlayedOf(b) - lastPlayedOf(a)).slice(0, 12);
  } else {
    s.mode = 'results';
    s.list = bpSFilter(null);
    if (!q) s.list.sort(bpSByTitle);
  }
}

// Полное обновление: пересчёт выдачи и перерисовка всех частей. reset — фокус результатов в начало.
function bpSUpdate(reset) {
  const s = bp.search;
  const keep = !reset && s.zone === 'results' && s.list[s.resFocus] ? keyOf(s.list[s.resFocus]) : null;
  bpSCompute();
  if (s.zone === 'results') {
    const i = keep ? s.list.findIndex((g) => keyOf(g) === keep) : -1;
    s.resFocus = i >= 0 ? i : 0;
    if (!s.list.length) s.zone = 'keys';
  } else {
    s.resFocus = 0;
  }
  if (!bpSChipList().some((c) => c.id === s.chip)) s.chip = 'installed';
  if (s.fmenu) bpSFmenuItems();
  bpSRenderInput();
  bpSRenderCount();
  bpSRenderChips();
  bpSRenderKeysState();
  bpSRenderResults(!!keep);
  if (s.fmenu) bpSRenderFmenu();
  bpHints();
}

/* --- экранная клавиатура --- */

function bpSKeyHtml(m) {
  const s = bp.search;
  if (!m.service) {
    const name = /\d/.test(m.k) ? `Цифра ${m.k}` : BP_KEY_NAMES[m.k] || `Буква ${m.k}`;
    return `<button type="button" class="bp-key" data-k="${esc(m.k)}" style="--w:1" tabindex="-1" aria-label="${esc(name)}">${esc(m.k)}</button>`;
  }
  const body = {
    '@lang': s.lang === 'ru' ? '<b>[RU]</b> / EN' : 'RU / <b>[EN]</b>',
    '@space': '␣ Пробел',
    '@bksp': '<span class="k-long">⌫ Стереть</span><span class="k-short">⌫</span>',
    '@clear': '<span class="k-long">Очистить</span><span class="k-short">✕ Всё</span>',
    '@done': '✓ Готово',
  }[m.k];
  const aria = { '@lang': `Раскладка: ${s.lang === 'ru' ? 'русская' : 'английская'}, переключить`, '@space': 'Пробел', '@bksp': 'Стереть символ', '@clear': 'Очистить строку', '@done': 'Готово, перейти к результатам' }[m.k];
  return `<button type="button" class="bp-key service" data-k="${m.k}" style="--w:${m.w}" tabindex="-1" aria-label="${esc(aria)}">${body}</button>`;
}

function bpSBuildKeys() {
  const s = bp.search;
  const model = [];
  BP_KB[s.lang].forEach((chars, r) => {
    const list = Array.from(chars);
    const off = (12 - list.length) / 2;
    list.forEach((ch, i) => model.push({ k: ch, row: r, x: off + i + 0.5, w: 1 }));
  });
  let x = 0;
  for (const sv of BP_KB_SERVICE) { model.push({ k: sv.k, row: 4, x: x + sv.w / 2, w: sv.w, service: true }); x += sv.w; }
  $('#bpKb').innerHTML = [0, 1, 2, 3, 4].map((r) => `<div class="bp-kb-row">${model.filter((m) => m.row === r).map(bpSKeyHtml).join('')}</div>`).join('');
  const els = $('#bpKb').querySelectorAll('.bp-key');
  model.forEach((m, i) => { m.el = els[i]; });
  s.keys = model;
}

function bpSNearestKey(row, x) {
  let best = -1;
  let bd = Infinity;
  bp.search.keys.forEach((m, i) => {
    if (m.row !== row) return;
    const d = Math.abs(m.x - x);
    if (d < bd - 1e-9) { bd = d; best = i; }
  });
  return best;
}

// Фокус клавиши виден только в зоне keys; в других зонах позицию помним тонкой рамкой.
function bpSRenderKeysState() {
  const s = bp.search;
  const on = s.zone === 'keys' && !s.fmenu;
  s.keys.forEach((m, i) => {
    m.el.classList.toggle('focused', on && i === s.kf);
    m.el.classList.toggle('mem', !on && i === s.kf);
  });
  const done = s.keys.find((m) => m.k === '@done');
  if (done) done.el.setAttribute('aria-disabled', s.list.length ? 'false' : 'true');
}

function bpSSetLang(lang) {
  const s = bp.search;
  const cur = s.keys[s.kf];
  s.lang = lang;
  localStorage.setItem('bpKbLang', lang);
  bpSBuildKeys();
  s.kf = Math.max(0, bpSNearestKey(cur.row, cur.x));
  bpSRenderKeysState();
}

function bpSPress(el) {
  if (!el) return;
  el.classList.add('pressed');
  setTimeout(() => el.classList.remove('pressed'), 120);
}

function bpSMax() {
  const el = $('#bpSCount');
  el.textContent = `Максимум ${BP_MAXQ} символов`;
  el.style.visibility = 'visible';
  clearTimeout(bpSMax.t);
  bpSMax.t = setTimeout(bpSRenderCount, 600);
}

function bpSType(ch) {
  const s = bp.search;
  if (Array.from(s.q).length >= BP_MAXQ) return bpSMax();
  if (ch === ' ' && (!s.q || s.q.endsWith(' '))) return null;
  s.q += ch.toLowerCase();
  return bpSUpdate(true);
}
function bpSErase() {
  const s = bp.search;
  if (!s.q) return;
  s.q = Array.from(s.q).slice(0, -1).join('');
  bpSUpdate(true);
}
function bpSClear() {
  const s = bp.search;
  if (!s.q) return;
  s.q = '';
  bpSUpdate(true);
}

// Нажатие клавиши экранной клавиатуры (геймпад A или мышь).
function bpSPressKey(m) {
  const s = bp.search;
  bpSPress(m.el);
  switch (m.k) {
    case '@lang': return bpSSetLang(s.lang === 'ru' ? 'en' : 'ru');
    case '@space': return bpSType(' ');
    case '@bksp': return bpSErase();
    case '@clear': return bpSClear();
    case '@done': return s.list.length ? bpSToResults(false) : null;
    default: return bpSType(m.k);
  }
}

/* --- отрисовка --- */

function bpSRenderInput() {
  const s = bp.search;
  $('#bpSText').textContent = s.q;
  $('#bpSPh').style.display = s.q ? 'none' : '';
  $('#bpSClear').style.visibility = s.q ? 'visible' : 'hidden';
  const view = $('#bpSView');
  view.scrollLeft = view.scrollWidth; // показываем конец строки
  $('#bpSInput').classList.toggle('over', view.scrollWidth > view.clientWidth + 1);
}

function bpSCountText() {
  const s = bp.search;
  return s.mode === 'results' ? `Найдено ${s.list.length} из ${state.games.length}` : '';
}
function bpSRenderCount() {
  const el = $('#bpSCount');
  const txt = bpSCountText();
  el.textContent = txt || '\u00a0';
  el.style.visibility = txt ? 'visible' : 'hidden';
  // для скринридера — не чаще раза в 400 мс
  clearTimeout(bpSRenderCount.t);
  bpSRenderCount.t = setTimeout(() => { $('#bpSLive').textContent = bpSCountText(); }, 400);
}

function bpSChipList() {
  const s = bp.search;
  const n = bpSFilterN();
  const list = [{ id: 'installed' }, { id: 'platform' }];
  if (bpSHasGenres() || s.f.genres.length) list.push({ id: 'genre' });
  if (n > 0) list.push({ id: 'reset', n });
  return list;
}
function bpSChipLabel(c) {
  const s = bp.search;
  const sel = (arr, nameOf) => (arr.length === 1 ? nameOf(arr[0]) : String(arr.length));
  switch (c.id) {
    case 'installed': return s.f.installed ? '✓ Установленные' : 'Установленные';
    case 'platform': return s.f.platforms.length ? `Платформа: ${sel(s.f.platforms, (p) => pinfo(p).name)}` : 'Платформа ▾';
    case 'genre': return s.f.genres.length ? `Жанр: ${sel(s.f.genres, bpGenreName)}` : 'Жанр ▾';
    default: return `✕ Сбросить (${c.n})`;
  }
}
function bpSRenderChips() {
  const s = bp.search;
  $('#bpSChips').innerHTML = bpSChipList().map((c) => {
    const on = (c.id === 'installed' && s.f.installed) || (c.id === 'platform' && s.f.platforms.length) || (c.id === 'genre' && s.f.genres.length);
    const pressed = c.id === 'reset' ? '' : ` aria-pressed="${on ? 'true' : 'false'}"`;
    const popup = c.id === 'platform' || c.id === 'genre' ? ' aria-haspopup="dialog"' : '';
    return `<button type="button" class="bp-chip${on ? ' on' : ''}${s.zone === 'chips' && !s.fmenu && s.chip === c.id ? ' focused' : ''}" data-f="${c.id}" tabindex="-1"${pressed}${popup}>${esc(bpSChipLabel(c))}</button>`;
  }).join('');
}
function bpSChipFocus() {
  const s = bp.search;
  $('#bpSChips').querySelectorAll('.bp-chip').forEach((el) => el.classList.toggle('focused', s.zone === 'chips' && !s.fmenu && el.dataset.f === s.chip));
}

function bpSActiveFiltersText() {
  const s = bp.search;
  const parts = [];
  if (s.f.installed) parts.push('Установленные');
  for (const p of s.f.platforms) parts.push(pinfo(p).name);
  for (const g of s.f.genres) parts.push(bpGenreName(g));
  return parts.join(', ');
}

function bpSRenderResults(keepScroll) {
  const s = bp.search;
  const grid = $('#bpSGrid');
  if (!s.list.length) {
    if (s.mode === 'recent') {
      grid.innerHTML = state.games.length
        ? `<div class="bp-s-empty"><div class="bp-s-empty-t">Начните вводить название</div><div class="bp-s-empty-h">Всего игр: ${state.games.length}</div></div>`
        : '<div class="bp-s-empty"><div class="bp-s-empty-t">Библиотека пока пуста</div><div class="bp-s-empty-h">Нажмите Start → «Обновить библиотеку».</div></div>';
    } else {
      const ft = bpSActiveFiltersText();
      grid.innerHTML = `<div class="bp-s-empty" role="status"><div class="bp-s-empty-t">Ничего не найдено</div>
        <div class="bp-s-empty-h">Проверьте раскладку (LB/RB) или введите часть названия</div>
        ${ft ? `<div class="bp-s-empty-h bp-s-empty-f">Фильтры: ${esc(ft)}. Нажмите X на чипах, чтобы сбросить</div>` : ''}</div>`;
    }
  } else {
    // Рисуем только видимые ряды с запасом, остальное дорисовывается при прокрутке и перемещении фокуса (bpSEnsureCards).
    grid.innerHTML = s.mode === 'recent' ? '<div class="bp-s-section">Недавно запущенные</div>' : '';
    s.nRender = 0;
    bpSAppendCards(Math.max(BP_S_FIRST, keepScroll ? s.resFocus + BP_S_FIRST : 0));
    if (!grid._lazy) {
      grid._lazy = true;
      grid.addEventListener('scroll', () => {
        if (grid.scrollTop + grid.clientHeight * 2 >= grid.scrollHeight) bpSAppendCards(bp.search.nRender + BP_S_CHUNK);
      }, { passive: true });
    }
  }
  if (!keepScroll) grid.scrollTop = 0;
  bpSResFocus(false);
}

const BP_S_FIRST = 60; const BP_S_CHUNK = 60;
function bpSAppendCards(to) {
  const s = bp.search;
  to = Math.min(s.list.length, to);
  if (to <= (s.nRender || 0)) return;
  let html = '';
  for (let i = s.nRender || 0; i < to; i++) {
    const g = s.list[i];
    html += `<div class="bp-card${g.installed ? '' : ' not-installed'}" data-i="${i}" style="--c: var(--${esc(g.platform)}, #999)">
        <div class="bp-cover">${coverHtml(g)}${g.installed ? '<span class="bp-inst">● Установлена</span>' : ''}</div></div>`;
  }
  $('#bpSGrid').insertAdjacentHTML('beforeend', html);
  s.nRender = to;
}
// Карточка i (и два ряда за ней) должна быть в DOM до фокуса и прокрутки.
function bpSEnsureCards(i) {
  const s = bp.search;
  if (i + 1 > (s.nRender || 0)) bpSAppendCards(i + 1 + bpSColumns() * 3);
}

function bpSResFocus(smooth) {
  const s = bp.search;
  if (s.zone === 'results') bpSEnsureCards(s.resFocus);
  const cards = $('#bpSGrid').querySelectorAll('.bp-card');
  cards.forEach((c, i) => c.classList.toggle('focused', s.zone === 'results' && i === s.resFocus));
  if (s.zone === 'results' && cards[s.resFocus]) cards[s.resFocus].scrollIntoView({ block: 'center', inline: 'nearest', behavior: smooth ? 'smooth' : 'auto' });
  bpSRenderInfo();
}

// Информация: игра под фокусом, а при фокусе на клавиатуре/чипах — лучшее совпадение.
function bpSRenderInfo() {
  const s = bp.search;
  let g = null;
  let best = false;
  if (s.zone === 'results') g = s.list[s.resFocus];
  else if (s.q.trim() && s.list.length) { g = s.list[0]; best = true; }
  $('#bpSInfo').innerHTML = g
    ? `<div class="bp-info-title">${esc(g.title)}</div>
       <div class="bp-info-sub">${best ? 'Лучшее совпадение · ' : ''}<span style="color: var(--${esc(g.platform)})">${esc(pinfo(g.platform).name)}</span>
       · ${g.installed ? 'установлена' : 'не установлена'}${g.playtime ? ` · ${esc(fmtTime(g.playtime))}` : ''}</div>`
    : '';
  $('#bpBg').style.backgroundImage = g && g.cover ? `url("${g.cover.replace(/"/g, '%22')}")` : 'none';
}

function bpSearchHints() {
  const s = bp.search;
  if (s.fmenu) return [['A', 'Отметить'], ['X', 'Сбросить'], ['B', 'Готово']];
  if (s.zone === 'chips') return [['A', 'Выбрать'], ['X', 'Сбросить'], ['RT', 'Результаты'], ['B', 'Клавиатура'], ['Start', 'Меню']];
  if (s.zone === 'results') return [['A', 'Подробнее'], ['X', 'Играть'], ['LT', ''], ['RT', 'Листать'], ['Y', 'Клавиатура'], ['B', 'Закрыть'], ['Start', 'Меню']];
  return [['A', 'Ввод'], ['X', 'Стереть'], ['Y', 'Пробел'], ['LB', ''], ['RB', 'Язык'], ...(s.q ? [['RT', 'Результаты']] : []), ['B', s.q ? 'Очистить' : 'Закрыть'], ['Start', 'Меню']];
}

/* --- зоны и навигация --- */

function bpSZone(zone) {
  bp.search.zone = zone;
  bpSRenderKeysState();
  bpSChipFocus();
  bpSResFocus(false);
  bpHints();
}

function bpSColumns() {
  const cards = $('#bpSGrid').querySelectorAll('.bp-card');
  if (!cards.length) return 1;
  const top = cards[0].offsetTop;
  let n = 0;
  for (const c of cards) { if (c.offsetTop !== top) break; n++; }
  return Math.max(1, n);
}

// Карточка первой колонки на уровне текущей клавиши (если видна), иначе первая.
function bpSAlignedCard() {
  const s = bp.search;
  const cards = $('#bpSGrid').querySelectorAll('.bp-card');
  const cols = bpSColumns();
  const gr = $('#bpSGrid').getBoundingClientRect();
  const kr = s.keys[s.kf].el.getBoundingClientRect();
  const cy = (kr.top + kr.bottom) / 2;
  let best = 0;
  let bd = Infinity;
  for (let i = 0; i < cards.length; i += cols) {
    const r = cards[i].getBoundingClientRect();
    if (r.bottom < gr.top || r.top > gr.bottom) continue;
    const d = Math.abs((r.top + r.bottom) / 2 - cy);
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}

function bpSToResults(fromKeys) {
  const s = bp.search;
  if (!s.list.length) return;
  s.resFocus = fromKeys ? bpSAlignedCard() : 0;
  bpSZone('results');
}
const bpSToKeys = () => bpSZone('keys');
// При вводе с физической клавиатуры фокус возвращается в зону keys.
const bpSToKeysIf = () => { if (bp.search.zone !== 'keys') bpSZone('keys'); };

function bpSearchInput(cmd) {
  const s = bp.search;
  if (s.fmenu) return bpSFmenuInput(cmd);
  if (s.zone === 'chips') return bpSChipsInput(cmd);
  if (s.zone === 'results') return bpSResultsInput(cmd);
  return bpSKeysInput(cmd);
}

function bpSKeysInput(cmd) {
  const s = bp.search;
  const cur = s.keys[s.kf];
  const setKey = (i) => { if (i >= 0 && i !== s.kf) { s.kf = i; bpSRenderKeysState(); } };
  switch (cmd) {
    case 'left': case 'right': {
      const row = s.keys.map((m, i) => (m.row === cur.row ? i : -1)).filter((i) => i >= 0);
      const n = row.indexOf(s.kf) + (cmd === 'left' ? -1 : 1);
      if (n >= 0 && n < row.length) setKey(row[n]);
      else if (cmd === 'right') bpSToResults(true); // от правого края — на результаты
      return null;
    }
    case 'up':
      if (cur.row === 0) return bpSZone('chips');
      return setKey(bpSNearestKey(cur.row - 1, cur.x));
    case 'down': return cur.row < 4 ? setKey(bpSNearestKey(cur.row + 1, cur.x)) : null;
    case 'a': return bpSPressKey(cur);
    case 'x': return bpSErase();
    case 'y': return bpSType(' ');
    case 'lb': case 'rb': return bpSSetLang(s.lang === 'ru' ? 'en' : 'ru');
    case 'pagedown': return bpSToResults(true);
    case 'b': return s.q ? bpSClear() : bpSearchClose();
    default: return null;
  }
}

function bpSChipsInput(cmd) {
  const s = bp.search;
  const list = bpSChipList();
  const i = list.findIndex((c) => c.id === s.chip);
  const setChip = (id) => { s.chip = id; bpSChipFocus(); };
  switch (cmd) {
    case 'left': return i > 0 ? setChip(list[i - 1].id) : null;
    case 'right': return i < list.length - 1 ? setChip(list[i + 1].id) : bpSToResults(false);
    case 'down': case 'b': return bpSToKeys();
    case 'pagedown': return bpSToResults(false);
    case 'a': return bpSChipActivate(s.chip);
    case 'x': return bpSChipActivate('reset');
    default: return null;
  }
}

function bpSChipActivate(id) {
  const s = bp.search;
  if (id === 'installed') { s.f.installed = !s.f.installed; return bpSUpdate(true); }
  if (id === 'platform' || id === 'genre') return bpSFmenuOpen(id);
  if (id === 'reset' && bpSFilterN()) {
    s.f = { installed: false, platforms: [], genres: [] };
    s.chip = 'installed';
    return bpSUpdate(true);
  }
  return null;
}

function bpSResultsInput(cmd) {
  const s = bp.search;
  const len = s.list.length;
  const cols = bpSColumns();
  const move = (to) => { s.resFocus = Math.max(0, Math.min(len - 1, to)); bpSResFocus(true); };
  switch (cmd) {
    case 'left': return s.resFocus % cols === 0 ? bpSToKeys() : move(s.resFocus - 1);
    case 'right': return move(s.resFocus + 1);
    case 'up': return s.resFocus >= cols ? move(s.resFocus - cols) : bpSToKeys();
    case 'down':
      if (s.resFocus + cols < len) return move(s.resFocus + cols);
      return Math.floor(s.resFocus / cols) < Math.floor((len - 1) / cols) ? move(len - 1) : null;
    case 'pageup': return move(s.resFocus - cols * 3);
    case 'pagedown': return move(s.resFocus + cols * 3);
    case 'a': return s.list[s.resFocus] && bpOpenDetail(s.list[s.resFocus]);
    case 'x': {
      const g = s.list[s.resFocus];
      if (g && g.installed && g.launch) return run(g, 'launch'); // поиск остаётся открытым
      return g ? bpOpenDetail(g) : null;
    }
    case 'y': return bpSToKeys();
    case 'b': return bpSearchClose();
    default: return null;
  }
}

/* --- список выбора платформы / жанра --- */

function bpSFmenuOpen(kind) {
  bp.search.fmenu = { kind, focus: 0, items: [], cols: 1 };
  bpSFmenuItems();
  $('#bpFmTitle').textContent = kind === 'platform' ? 'Платформа' : 'Жанр';
  bpShowScreen();
  bpSRenderKeysState();
  bpSChipFocus();
  bpSRenderFmenu();
  bpHints();
}

function bpSFmenuItems() {
  const s = bp.search;
  const m = s.fmenu;
  const rows = bpSFilter(m.kind); // фасет: свою группу не учитываем
  let items;
  if (m.kind === 'platform') {
    const cnt = {};
    for (const g of rows) cnt[g.platform] = (cnt[g.platform] || 0) + 1;
    items = Object.keys(PLATFORMS).filter((p) => state.games.some((g) => g.platform === p) || s.f.platforms.includes(p))
      .map((p) => ({ id: p, label: pinfo(p).name, count: cnt[p] || 0, on: s.f.platforms.includes(p) }));
  } else {
    const cnt = {};
    for (const g of rows) {
      const gg = Array.isArray(g.genres) ? g.genres : [];
      if (!gg.length) cnt.none = (cnt.none || 0) + 1;
      for (const id of gg) cnt[id] = (cnt[id] || 0) + 1;
    }
    const total = {};
    for (const g of state.games) for (const id of Array.isArray(g.genres) ? g.genres : []) total[id] = 1;
    items = bpGenreList().filter(([id]) => total[id] || s.f.genres.includes(id)).map(([id, label]) => ({ id, label, count: cnt[id] || 0, on: s.f.genres.includes(id) }));
    items.push({ id: 'none', label: 'Без жанра', count: cnt.none || 0, on: s.f.genres.includes('none') });
  }
  m.items = items;
  m.cols = items.length > 6 ? 2 : 1;
  m.focus = Math.max(0, Math.min(m.focus, items.length - 1));
}

function bpSRenderFmenu() {
  const m = bp.search.fmenu;
  if (!m) return;
  const list = $('#bpFlist');
  list.classList.toggle('cols2', m.cols === 2);
  list.innerHTML = m.items.map((it, i) => `<div class="bp-fitem${it.on ? ' on' : ''}${i === m.focus ? ' focused' : ''}${it.count ? '' : ' zero'}" role="option" aria-selected="${it.on}" data-i="${i}">
      <span class="bp-fbox" aria-hidden="true">${it.on ? '☑' : '☐'}</span><span class="bp-flabel">${esc(it.label)}</span><span class="bp-fcount">${it.count}</span></div>`).join('');
  const el = list.querySelector('.focused');
  if (el) el.scrollIntoView({ block: 'nearest' });
}

function bpSFmenuClose() {
  const s = bp.search;
  if (!s.fmenu) return;
  s.fmenu = null;
  s.zone = 'chips';
  bpShowScreen();
  bpSRenderKeysState();
  bpSChipFocus();
  bpHints();
}

function bpSFmenuToggle(i) {
  const s = bp.search;
  const m = s.fmenu;
  const it = m.items[i];
  if (!it) return;
  const arr = m.kind === 'platform' ? s.f.platforms : s.f.genres;
  const at = arr.indexOf(it.id);
  if (at >= 0) arr.splice(at, 1); else arr.push(it.id);
  bpSUpdate(true);
}

function bpSFmenuInput(cmd) {
  const s = bp.search;
  const m = s.fmenu;
  const len = m.items.length;
  const move = (to) => { m.focus = Math.max(0, Math.min(len - 1, to)); bpSRenderFmenu(); };
  switch (cmd) {
    case 'left': return m.cols === 2 && m.focus % 2 === 1 ? move(m.focus - 1) : null;
    case 'right': return m.cols === 2 && m.focus % 2 === 0 && m.focus + 1 < len ? move(m.focus + 1) : null;
    case 'up': return m.focus >= m.cols ? move(m.focus - m.cols) : null;
    case 'down':
      if (m.focus + m.cols < len) return move(m.focus + m.cols);
      return Math.floor(m.focus / m.cols) < Math.floor((len - 1) / m.cols) ? move(len - 1) : null;
    case 'a': return bpSFmenuToggle(m.focus);
    case 'x':
      if (m.kind === 'platform') s.f.platforms = []; else s.f.genres = [];
      return bpSUpdate(true);
    case 'b': return bpSFmenuClose();
    default: return null;
  }
}

/* --- физическая клавиатура и мышь --- */

function bpSearchKey(e) {
  const s = bp.search;
  if (e.altKey || e.metaKey) return;
  const stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };
  const k = e.key;
  if (e.ctrlKey) {
    if (k === 'Backspace' && !s.fmenu) { stop(); bpSToKeysIf(); bpSClear(); }
    return; // остальные сочетания с Ctrl не трогаем
  }
  const DIRMAP = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', PageUp: 'pageup', PageDown: 'pagedown' };
  if (k === 'F11') { stop(); if (!e.repeat) bpExit(); return; }
  if (DIRMAP[k]) { stop(); bpSearchInput(DIRMAP[k]); return; } // автоповтор разрешён
  if (k === 'Backspace') { // автоповтор разрешён
    stop();
    if (s.fmenu) bpSFmenuClose(); else { bpSToKeysIf(); bpSErase(); }
    return;
  }
  if (k === 'Escape') { stop(); if (!e.repeat) { if (s.fmenu) bpSFmenuClose(); else bpSearchClose(); } return; }
  if (k === 'Tab') {
    stop();
    if (e.repeat || s.fmenu) return;
    const zones = ['keys', 'chips', ...(s.list.length ? ['results'] : [])];
    const i = zones.indexOf(s.zone);
    const next = zones[(i + (e.shiftKey ? zones.length - 1 : 1)) % zones.length];
    if (next === 'results') s.resFocus = Math.min(s.resFocus, s.list.length - 1);
    bpSZone(next);
    return;
  }
  if (k === 'Enter') {
    stop();
    if (e.repeat) return;
    if (s.fmenu || s.zone === 'results') bpSearchInput('a');
    else bpSToResults(false); // A на клавише не срабатывает: набранное с клавиатуры не должно вводить случайный символ
    return;
  }
  if (k === 'Delete') {
    stop();
    if (e.repeat) return;
    if (s.fmenu) bpSearchInput('x'); else { bpSToKeysIf(); bpSClear(); }
    return;
  }
  if (k === ' ' && (s.zone === 'results' || s.fmenu)) { stop(); if (!e.repeat) bpSearchInput(s.fmenu ? 'a' : 'x'); return; }
  if (Array.from(k).length === 1 && BP_CHAR.test(k)) {
    stop();
    if (e.repeat || s.fmenu) return;
    bpSToKeysIf();
    const low = k.toLowerCase();
    const m = s.keys.find((x) => x.k === (low === ' ' ? '@space' : low));
    if (m) bpSPress(m.el);
    bpSType(k);
  }
}

function bpSearchClick(t) {
  const s = bp.search;
  if (s.fmenu) {
    const it = t.closest('.bp-fitem');
    if (it) { s.fmenu.focus = Number(it.dataset.i); bpSFmenuToggle(s.fmenu.focus); } else if (t.id === 'bpFmenu') bpSFmenuClose();
    return null;
  }
  const key = t.closest('.bp-key');
  const chip = t.closest('.bp-chip');
  const card = t.closest('.bp-card');
  if (key) {
    const i = s.keys.findIndex((m) => m.el === key);
    if (i < 0) return null;
    s.kf = i;
    bpSZone('keys');
    return bpSPressKey(s.keys[i]);
  }
  if (chip) { s.chip = chip.dataset.f; bpSZone('chips'); return bpSChipActivate(s.chip); }
  if (t.closest('#bpSClear')) { bpSToKeysIf(); return bpSClear(); }
  if (card) { s.resFocus = Number(card.dataset.i); bpSZone('results'); return bpSearchInput('a'); }
  return null;
}

// Клик мышью не должен переносить DOM-фокус на кнопки: иначе Enter/Пробел активируют их ещё раз.
document.addEventListener('mousedown', (e) => {
  if (bp.active && e.target.closest && e.target.closest('#bpSearch, #bpFmenu')) e.preventDefault();
});

/* ---------- enter / exit ---------- */

// Часы тикают по началу каждой минуты.
function bpClock() {
  clearTimeout(bp.clock);
  if (!bp.active) return;
  $('#bpClock').textContent = new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  bp.clock = setTimeout(bpClock, 60000 - (Date.now() % 60000) + 50);
}

function bpEnter() {
  if (bp.active) return;
  document.querySelectorAll('.modal').forEach((m) => m.classList.add('hidden'));
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  bp.active = true;
  bp.screen = 'library';
  bpSReset();
  document.body.classList.add('bp-on');
  $('#bp').classList.remove('hidden');
  window.api.setFullScreen && window.api.setFullScreen(true);
  bpClock();
  bpRender();
}

function bpExit() {
  if (!bp.active) return;
  bp.active = false;
  bpSReset();
  clearTimeout(bp.clock);
  document.body.classList.remove('bp-on');
  $('#bp').classList.add('hidden');
  window.api.setFullScreen && window.api.setFullScreen(false);
  render();
}

// Пользователь вышел из полноэкранного режима сам (например, F11 / Alt+Enter) — выходим и из Big Picture.
if (window.api.onLeaveFullScreen) window.api.onLeaveFullScreen(() => { if (bp.active) bpExit(); });

$('#btnBigPicture').onclick = bpEnter;
// Chrome отдаёт геймпад только после первого нажатия — но если он уже виден, запускаем опрос сразу.
if (getPads().length) pollStart();
if (window.api.onEnterBigPicture) window.api.onEnterBigPicture(bpEnter); // пункт «Big Picture» в меню трея
if (localStorage.getItem('bpOnStart') === '1' || (window.api.startInBigPicture && window.api.startInBigPicture())) {
  // Автозапуск свёрнутым: окно скрыто — Big Picture откроем, когда main покажет окно (событие window-shown).
  // document.visibilityState для скрытого окна Electron не годится: он остаётся 'visible'.
  if (window.api.startHidden && window.api.startHidden() && window.api.onWindowShown) {
    let started = false;
    const go = () => { if (started) return; started = true; setTimeout(bpEnter, 50); };
    window.api.onWindowShown(go);
    if (window.api.isWindowVisible) window.api.isWindowVisible().then((v) => { if (v) go(); }).catch(() => {});
  } else {
    setTimeout(bpEnter, 50);
  }
}
