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
  game: null,
  held: {},
  padName: null,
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
  root.querySelector('.bp-detail').classList.toggle('hidden', bp.screen !== 'detail');
  root.querySelector('.bp-menu').classList.toggle('hidden', bp.screen !== 'menu');
  bpHints();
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

function bpOpenDetail(g) {
  bp.game = g;
  bp.screen = 'detail';
  const p = pinfo(g.platform);
  const acts = [];
  if (g.installed && g.launch) acts.push({ label: '▶ Играть', cls: 'play', action: g.launch });
  if (!g.installed && g.install) acts.push({ label: `Установить в ${p.name}`, cls: 'primary', action: g.install });
  if (g.installPath) acts.push({ label: 'Открыть папку', action: { type: 'folder', path: g.installPath } });
  if (g.store) acts.push({ label: 'Страница в магазине', action: { type: 'url', url: g.store } });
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
  bpRender();
  bpDetailFocus();
}

function bpDetailFocus() {
  $('#bp .bp-d-actions').querySelectorAll('.bp-btn').forEach((b, i) => b.classList.toggle('focused', i === bp.detailFocus));
}

const MENU = [
  { label: 'Обновить библиотеку', fn: () => { bpCloseMenu(); scan().then(bpRender); } },
  { label: 'Обычный режим', fn: () => bpExit() },
  { label: 'Big Picture при запуске', toggle: true, fn: () => { localStorage.setItem('bpOnStart', localStorage.getItem('bpOnStart') === '1' ? '0' : '1'); bpMenuRender(); } },
  { label: 'Закрыть лаунчер', fn: () => window.close() },
];

function bpMenuRender() {
  $('#bp .bp-menu-list').innerHTML = MENU.map((m, i) => {
    const on = m.toggle ? (localStorage.getItem('bpOnStart') === '1' ? ': вкл' : ': выкл') : '';
    return `<button class="bp-btn${i === bp.menuFocus ? ' focused' : ''}" data-m="${i}">${esc(m.label)}${on}</button>`;
  }).join('');
}
function bpOpenMenu() { bp.prevScreen = bp.screen; bp.screen = 'menu'; bp.menuFocus = 0; bpMenuRender(); bpRender(); }
function bpCloseMenu() { bp.screen = bp.prevScreen === 'detail' ? 'detail' : 'library'; bpRender(); }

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
    if (cmd === 'up') bp.menuFocus = (bp.menuFocus + MENU.length - 1) % MENU.length;
    else if (cmd === 'down') bp.menuFocus = (bp.menuFocus + 1) % MENU.length;
    else if (cmd === 'a') return MENU[bp.menuFocus].fn();
    else if (cmd === 'b' || cmd === 'start') return bpCloseMenu();
    return bpMenuRender();
  }
  if (cmd === 'start') return bpOpenMenu();

  if (bp.screen === 'detail') {
    const n = bp.detailActions.length;
    if (cmd === 'up' || cmd === 'left') bp.detailFocus = (bp.detailFocus + n - 1) % n;
    else if (cmd === 'down' || cmd === 'right') bp.detailFocus = (bp.detailFocus + 1) % n;
    else if (cmd === 'b') { bp.screen = 'library'; return bpRender(); }
    else if (cmd === 'a' || (cmd === 'x' && bp.game.installed)) {
      const a = cmd === 'x' ? bp.detailActions[0] : bp.detailActions[bp.detailFocus];
      if (a.back) { bp.screen = 'library'; return bpRender(); }
      return run(a.action, bp.game);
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
    case 'down': return bp.focus + cols < len ? move(bp.focus + cols) : move(len - 1);
    case 'pageup': return move(bp.focus - cols * 3);
    case 'pagedown': return move(bp.focus + cols * 3);
    case 'lb': bp.tab = (bp.tab + tabs - 1) % tabs; bp.focus = 0; return bpRender();
    case 'rb': bp.tab = (bp.tab + 1) % tabs; bp.focus = 0; return bpRender();
    case 'a': return bp.list[bp.focus] && bpOpenDetail(bp.list[bp.focus]);
    case 'x': {
      const g = bp.list[bp.focus];
      if (g && g.installed && g.launch) return run(g.launch, g);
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

function poll(ts) {
  requestAnimationFrame(poll);
  const pads = [...(navigator.getGamepads ? navigator.getGamepads() : [])].filter(Boolean);
  if (!pads.length || !document.hasFocus()) { bp.held = {}; return; }
  const now = {};
  for (const p of pads) {
    const s = readPad(p);
    for (const k in s) now[k] = now[k] || s[k];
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
  bp.padName = e.gamepad.id;
  $('#bpPad').textContent = '🎮';
  if (!bp.active) toast('Геймпад подключён — нажмите Start, чтобы открыть режим Big Picture');
});
window.addEventListener('gamepaddisconnected', () => {
  const left = [...navigator.getGamepads()].filter(Boolean).length;
  $('#bpPad').textContent = left ? '🎮' : '';
});

document.addEventListener('keydown', (e) => {
  if (!bp.active) {
    if (e.key === 'F11') { e.preventDefault(); bpEnter(); }
    return;
  }
  const map = {
    ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
    Enter: 'a', ' ': 'x', Escape: 'b', Backspace: 'b', Tab: e.shiftKey ? 'lb' : 'rb',
    q: 'lb', e: 'rb', PageUp: 'pageup', PageDown: 'pagedown', m: 'start', F11: 'exit',
  };
  const cmd = map[e.key];
  if (!cmd) return;
  e.preventDefault();
  e.stopImmediatePropagation();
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

function bpClock() {
  if (!bp.active) return;
  $('#bpClock').textContent = new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

function bpEnter() {
  if (bp.active) return;
  document.querySelectorAll('.modal').forEach((m) => m.classList.add('hidden'));
  bp.active = true;
  bp.screen = 'library';
  document.body.classList.add('bp-on');
  $('#bp').classList.remove('hidden');
  window.api.setFullScreen && window.api.setFullScreen(true);
  bpClock();
  bp.clock = setInterval(bpClock, 15000);
  bpRender();
}

function bpExit() {
  if (!bp.active) return;
  bp.active = false;
  clearInterval(bp.clock);
  document.body.classList.remove('bp-on');
  $('#bp').classList.add('hidden');
  window.api.setFullScreen && window.api.setFullScreen(false);
  render();
}

$('#btnBigPicture').onclick = bpEnter;
requestAnimationFrame(poll);
if (localStorage.getItem('bpOnStart') === '1' || (window.api.startInBigPicture && window.api.startInBigPicture())) {
  setTimeout(bpEnter, 50);
}
