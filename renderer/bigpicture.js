// Big Picture mode: full-screen, gamepad-first UI (also works with the keyboard).
// Uses globals from app.js: state, pinfo, esc, coverHtml, fmtSize, fmtTime, recent, keyOf, run, scan, toast.
'use strict';

const BTN = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, BACK: 8, START: 9, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15, HOME: 16 };
const REPEAT_DELAY = 380;
const REPEAT_RATE = 95;

const bp = {
  active: false,
  screen: 'library', // library | detail | menu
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
    else bp.screen = 'library';
  }
  bpRender();
  if (bp.screen === 'detail') bpDetailFocus();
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
function bpBackToLibrary() { bp.screen = 'library'; bpShowScreen(); }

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
function bpOpenMenu() { bp.prevScreen = bp.screen; bp.screen = 'menu'; bp.menuFocus = 0; bpMenuRender(); bpShowScreen(); }
function bpCloseMenu() { bp.screen = bp.prevScreen === 'detail' ? 'detail' : 'library'; bpShowScreen(); }

function bpHints() {
  const h = {
    library: [['A', 'Открыть'], ['X', 'Играть'], ['LB', ''], ['RB', 'Раздел'], ['LT', ''], ['RT', 'Листать'], ['Start', 'Меню'], ['B', 'Выйти']],
    detail: [['A', 'Выбрать'], ['B', 'Назад'], ['Start', 'Меню']],
    menu: [['A', 'Выбрать'], ['B', 'Закрыть']],
  }[bp.screen];
  $('#bpHints').innerHTML = h.map(([k, t]) => `<span class="bp-hint"><kbd class="k-${k}">${k}</kbd>${t ? ` ${esc(t)}` : ''}</span>`).join('');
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
  if (cmd === 'start') return bpOpenMenu();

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
    case 'b': return bpExit();
    default: return null;
  }
}

// Gamepad polling with auto-repeat for directions.
const DIRS = ['up', 'down', 'left', 'right', 'pageup', 'pagedown'];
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
    } else if (now[k] && was && DIRS.includes(k) && ts >= was.next) {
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
  if (!bp.active) toast('Геймпад подключён — нажмите Start, чтобы открыть режим Big Picture');
});
window.addEventListener('gamepaddisconnected', () => {
  $('#bpPad').textContent = getPads().length ? '🎮' : '';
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
  // Поиск в этом режиме не нужен: не даём сфокусировать скрытое поле.
  if ((e.ctrlKey && !e.altKey && !e.metaKey && e.code === 'KeyF') || (e.key === '/' && !e.ctrlKey && !e.altKey && !e.metaKey)) {
    e.preventDefault();
    e.stopImmediatePropagation();
    return;
  }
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
  if (tab) { bp.tab = Number(tab.dataset.tab); bp.focus = 0; return bpRender(); }
  if (card) { bp.focus = Number(card.dataset.i); bpUpdateFocus(); return bpInput('a'); }
  if (act) { bp.detailFocus = Number(act.dataset.a); return bpInput('a'); }
  if (m) { bp.menuFocus = Number(m.dataset.m); return bpInput('a'); }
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
  document.body.classList.add('bp-on');
  $('#bp').classList.remove('hidden');
  window.api.setFullScreen && window.api.setFullScreen(true);
  bpClock();
  bpRender();
}

function bpExit() {
  if (!bp.active) return;
  bp.active = false;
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
