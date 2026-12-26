// Big Picture mode: full-screen, gamepad-first UI (also works with the keyboard).
// Uses globals from app.js: state, pinfo, esc, coverHtml, fmtSize, fmtTime, recent, keyOf, run, scan, toast; GLSearch from lib/search.js.
// Избранное и скрытые - тоже из app.js: visibleGames, hiddenGames, isFav, toggleMark, favLabel, hideLabel.
'use strict';

const BTN = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, BACK: 8, START: 9, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15, HOME: 16 };
const REPEAT_DELAY = 380;
const REPEAT_RATE = 95;

const bp = {
  active: false,
  screen: 'library', // library | detail | menu | search
  tab: 0,
  tabId: null, // id показанной вкладки: набор вкладок меняется (избранное, скрытые), номер - нет
  detailFrom: null, // откуда открыт экран игры: вкладка и соседи в списке и в выдаче поиска
  focus: 0,
  list: [],
  detailFocus: 0,
  detailActions: [],
  menuFocus: 0,
  game: null,
  held: {},
  padName: null,
  padSeen: false, // геймпад хотя бы раз был виден (после первого нажатия Chrome его «просыпается»)
  noticeOff: false, // пользователь уже пользуется клавиатурой/мышью: подсказку про геймпад скрываем
  hotkey: null, // вызов удержанием Start: { seen, since }, пока кнопку не отпустят
  blurred: false, // окно теряло фокус: зажатые тогда кнопки не считаются новым нажатием
  clock: null,
  launch: null, // оверлей запуска: { key, game, mode: 'wait' | 'error', hint, timer }
  pc: null, // оверлей игр «ПК»: { kind: 'cands' | 'confirm' | 'folders', title, text, items, focus, busy }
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
    ...(visibleGames().some(isFav) ? [{ id: 'fav', label: 'Избранное' }] : []),
    { id: 'installed', label: 'Установленные' },
    { id: 'all', label: 'Вся библиотека' },
    { id: 'notinstalled', label: 'Не установленные' },
  ];
  const platforms = [...new Set(visibleGames().map((g) => g.platform))];
  for (const p of Object.keys(PLATFORMS).filter((x) => platforms.includes(x))) tabs.push({ id: `p:${p}`, label: pinfo(p).name, platform: p });
  if (hiddenGames().length) tabs.push({ id: 'hidden', label: 'Скрытые' });
  return tabs;
}

const lastPlayedOf = (g) => Math.max(recent[keyOf(g)] || 0, g.lastPlayed || 0);

function bpList(tab) {
  const byTitle = (a, b) => a.title.localeCompare(b.title, 'ru');
  const g = visibleGames();
  switch (tab.id) {
    case 'fav': return g.filter(isFav).sort(byTitle);
    case 'hidden': return [...hiddenGames()].sort(byTitle);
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

// Метка на обложке: «Не установлена» и «Скачивается» видны всегда (без обложки статус иначе не узнать), «Установлена» - только в фокусе.
const bpInstBadge = (g) => (g.installed ? '<span class="bp-inst">● Установлена</span>' : g.downloading ? '<span class="bp-inst bp-dl">Скачивается</span>' : '<span class="bp-inst bp-inst-no">Не установлена</span>');
// X сразу запускает игру; иначе X лишь открывает карточку, и подсказка «Играть» не показывается.
const bpCanPlay = (g) => !!(g && g.installed && g.launch);

function bpRender() {
  const root = $('#bp');
  const tabs = bpTabs();
  bp.tab = Math.min(bp.tab, tabs.length - 1);
  bp.tabId = tabs[bp.tab].id;
  bp.list = bpList(tabs[bp.tab]);
  bp.focus = Math.max(0, Math.min(bp.focus, bp.list.length - 1));

  $('#bpTabs').innerHTML = tabs.map((t, i) => `<div class="bp-tab${i === bp.tab ? ' active' : ''}" data-tab="${i}">${esc(t.label)}</div>`).join('');
  const grid = $('#bpGrid');
  grid.innerHTML = bp.list.map((g, i) => `
    <div class="bp-card${g.installed ? '' : ' not-installed'}" data-i="${i}" style="--c: var(--${esc(g.platform)}, #999)">
      <div class="bp-cover">${coverHtml(g)}${bpInstBadge(g)}</div>
      <div class="bp-name">${esc(g.title)}</div>
    </div>`).join('') ||
    (state.games.length && !visibleGames().length ? '<div class="bp-empty">Все игры скрыты. Вернуть их можно на вкладке «Скрытые».</div>' :
    state.loaded ? '<div class="bp-empty">Здесь пока пусто. Откройте меню (<b>Start</b> или <b>M</b>) → «Обновить библиотеку».</div>' : '<div class="bp-empty">Загрузка библиотеки…</div>');
  bpUpdateFocus(false);
  bpShowScreen();
  bpCenterTab(); // после bpShowScreen: при выходе из поиска панель вкладок до этого скрыта
}

// Активная вкладка по центру панели. Прокручиваем только саму панель: scrollIntoView двигает и всех предков (сдвигался весь #bp).
function bpCenterTab() {
  const bar = $('#bpTabs');
  const tab = bar.querySelector('.bp-tab.active');
  if (!tab) return;
  const b = bar.getBoundingClientRect();
  const t = tab.getBoundingClientRect();
  bar.scrollTo({ left: bar.scrollLeft + (t.left + t.width / 2) - (b.left + b.width / 2) });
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
  const onDetail = bp.screen === 'detail' || (bp.screen === 'menu' && bp.prevScreen === 'detail'); // меню поверх карточки: тоже обновляем её
  return {
    tabId: t && t.id, key: g ? keyOf(g) : null, detailKey: onDetail && bp.game ? keyOf(bp.game) : null,
    title: awaitedKey(g), detailTitle: onDetail ? awaitedKey(bp.game) : null,
    action: onDetail ? bpActionId(bp.detailActions[bp.detailFocus]) : null,
  };
}
const bpActionId = (a) => (a ? a.kind || a.mark || a.pc || (a.uninstall ? 'uninstall' : a.back ? 'back' : null) : null);
function bpAfterLibrary(snap) {
  const tabs = bpTabs();
  const ti = tabs.findIndex((t) => t.id === snap.tabId);
  bp.tab = ti >= 0 ? ti : 0;
  if (ti < 0) bp.focus = 0;
  bp.list = bpList(tabs[bp.tab]);
  const gi = snap.key ? bp.list.indexOf(sameGame(bp.list, snap.key, snap.title)) : -1;
  if (gi >= 0) bp.focus = gi;
  const underMenu = bp.screen === 'menu' && bp.prevScreen === 'detail';
  if (bp.screen === 'detail' || underMenu) {
    const g = sameGame(state.games, snap.detailKey, snap.detailTitle);
    if (g) {
      const f = bp.detailFocus;
      bpBuildDetail(g);
      const same = bp.detailActions.findIndex((a) => bpActionId(a) === snap.action); // то же действие, а не тот же номер
      bp.detailFocus = same >= 0 ? same : snap.action === 'uninstall' ? 0 : Math.min(f, bp.detailActions.length - 1); // игру удалили: на первую кнопку
    }
    else if (underMenu) bp.prevScreen = bp.search.open ? 'search' : 'library';
    else bp.screen = bp.search.open ? 'search' : 'library';
  }
  // выбор файла / подтверждение для игры, которой больше нет, закрываем
  if (bp.pc && bp.pc.key) {
    const g = state.games.find((x) => keyOf(x) === bp.pc.key);
    if (bp.pc.kind === 'uninstall' && !(g && g.installed)) bpPcBack(); // в «Память», если пришли оттуда
    else if (!g) bpPcClose();
  }
  bpRender();
  if (bp.screen === 'detail' || underMenu) bpDetailFocus();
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
       · ${statusText(g).toLowerCase()}${g.playtime ? ` · ${esc(fmtTime(g.playtime))}` : ''}${g.size ? ` · ${esc(fmtSize(g.size))}` : ''}</div>`
    : '';
  bpHints(); // «Играть» зависит от игры в фокусе
}

// Заполняет экран игры (без показа). kind — действие для window.api.run.
function bpBuildDetail(g) {
  bp.game = g;
  const p = pinfo(g.platform);
  const acts = [];
  if (g.installed && g.launch) acts.push({ label: '▶ Играть', cls: 'play', kind: 'launch' });
  if (hasExeFallback(g)) acts.push({ label: 'Запустить напрямую (exe)', kind: 'launchExe' });
  if (!g.installed && g.install) acts.push({ label: installLabel(g), cls: 'primary', kind: 'install' });
  if (g.installPath) acts.push({ label: 'Открыть папку', kind: 'folder' });
  if (g.store) acts.push({ label: 'Страница в магазине', kind: 'store' });
  for (const x of pcActions(g)) if (!x.normalOnly) acts.push({ label: x.label, pc: x.act }); // переименование - только в обычном режиме
  acts.push({ label: favLabel(g), mark: 'fav' });
  if (g.platform !== 'pc') acts.push({ label: hideLabel(g), mark: 'hid' });
  if (typeof stCanUninstall === 'function' && stCanUninstall(g)) acts.push({ label: 'Удалить игру', uninstall: true });
  acts.push({ label: 'Назад', back: true });
  bp.detailActions = acts;
  bp.detailFocus = 0;

  const d = $('#bp .bp-detail');
  d.querySelector('.bp-d-bg').style.backgroundImage = g.cover ? `url("${g.cover.replace(/"/g, '%22')}")` : 'none';
  d.querySelector('.bp-d-cover').innerHTML = coverHtml(g);
  const meta = [
    [p.name, ''],
    [statusText(g), ''],
    [fmtTime(g.playtime), 'в игре'],
    [fmtSize(g.size), ''],
    [lastPlayedOf(g) ? new Date(lastPlayedOf(g)).toLocaleDateString('ru-RU') : null, 'последний запуск'],
  ].filter(([v]) => v).map(([v, k]) => `<span>${esc(v)}${k ? ` <i>${esc(k)}</i>` : ''}</span>`).join('');
  d.querySelector('.bp-d-title').textContent = g.title;
  d.querySelector('.bp-d-meta').innerHTML = meta;
  d.querySelector('.bp-d-actions').innerHTML = acts.map((a, i) => `<button class="bp-btn ${a.cls || ''}" data-a="${i}">${esc(a.label)}</button>`).join('');
}

// Текущее место: вкладка и порядок игр вокруг фокуса (после «Скрыть» фокус достаётся соседней).
function bpWhere() {
  const s = bp.search;
  const t = bpTabs()[bp.tab];
  return { tabId: t && t.id, keys: bp.list.map(keyOf), at: bp.focus, sKeys: s.list.map(keyOf), sAt: s.resFocus };
}
// Номер в новом списке: игра на прежнем месте, иначе ближайшая следующая из старого порядка, иначе предыдущая.
function bpNear(keys, at, list) {
  const now = new Map(list.map((g, i) => [keyOf(g), i]));
  for (let k = at; k < keys.length; k++) if (now.has(keys[k])) return now.get(keys[k]);
  for (let k = Math.min(at, keys.length) - 1; k >= 0; k--) if (now.has(keys[k])) return now.get(keys[k]);
  return 0;
}

// «Избранное» на экране игры оставляет его открытым, «Скрыть»/«Вернуть» возвращают к списку или результатам поиска.
function bpToggleMark(kind) {
  const g = bp.game;
  const from = bp.detailFrom || bpWhere();
  const r = toggleMark(kind, g);
  if (!r) return;
  const tabs = bpTabs();
  const ti = tabs.findIndex((t) => t.id === from.tabId);
  bp.tab = ti >= 0 ? ti : 0;
  bp.list = bpList(tabs[bp.tab]);
  bp.focus = ti >= 0 ? bpNear(from.keys, from.at, bp.list) : 0;
  bpRender();
  const s = bp.search;
  if (s.open) {
    bpSUpdate(false);
    if (s.list.length) s.resFocus = bpNear(from.sKeys, from.sAt, s.list);
    bpSResFocus(false);
  }
  if (kind === 'fav') {
    bpBuildDetail(g);
    bp.detailFocus = bp.detailActions.findIndex((a) => a.mark === 'fav');
    bpDetailFocus();
    return;
  }
  bpBackToLibrary();
  if (r.saved) toast(r.on ? HIDDEN_TOAST : UNHIDDEN_TOAST);
}

function bpOpenDetail(g) {
  bp.detailFrom = bpWhere();
  bpBuildDetail(g);
  bp.screen = 'detail';
  bpShowScreen();
  bpDetailFocus();
}
function bpBackToLibrary() { bp.screen = bp.search.open ? 'search' : 'library'; bpShowScreen(); if (bp.search.open) bpSRenderInfo(); }

function bpDetailFocus() {
  $('#bp .bp-d-actions').querySelectorAll('.bp-btn').forEach((b, i) => b.classList.toggle('focused', i === bp.detailFocus));
}

// Меню Big Picture. state() возвращает подпись состояния пункта (или null); need — метод window.api, без которого пункта нет (старый preload).
const bpAutostartText = () => (autostartState.blockedBySystem ? 'отключён Windows' : autostartState.enabled ? 'вкл' : 'выкл');
const MENU_BASE = [
  { label: 'Обновить библиотеку', fn: () => { bpCloseMenu(); toast('Сканирую…'); scan(); } },
  { label: 'Обычный режим', fn: () => bpExit() },
  { label: 'Память', need: 'getStorage', fn: () => { bpCloseMenu(); stBpOpen(); } },
  { label: 'Игры без лаунчера', need: 'getPcFolders', fn: () => { bpCloseMenu(); bpPcOpenFolders(); } },
  ...MESSENGERS.map((m) => ({ label: m.name, need: 'openMessenger', icon: messengerIcon(m), fn: () => { bpCloseMenu(); openMessenger(m.id); } })),
  { label: 'Запуск с Windows', need: 'setAutostart', state: bpAutostartText, fn: () => {
    if (!autostartState.loaded) return toast('Состояние ещё загружается…');
    if (!autostartState.supported) return toast('Автозапуск доступен только в Windows', true);
    GLSound.play('select');
    changeAutostart(!autostartState.enabled).then(() => { if (bp.screen === 'menu') bpMenuRender(); });
    return bpMenuRender();
  } },
  { label: 'Звуки', state: () => GLSound.LABELS[GLSound.level()], fn: () => { GLSound.setLevel(GLSound.nextLevel(GLSound.level())); bpMenuRender(); } },
  { label: 'Страница релизов', need: 'openReleases', fn: () => { bpCloseMenu(); window.api.openReleases().catch((e) => toast(ipcMsg(e), true)); } },
  { label: 'Свернуть лаунчер', need: 'minimizeWindow', fn: () => { bpCloseMenu(); window.api.minimizeWindow().catch(() => {}); } },
  { label: 'Закрыть лаунчер', fn: () => (window.api.quitApp ? window.api.quitApp() : window.close()) },
].filter((m) => !m.need || typeof window.api[m.need] === 'function');
const menuItems = () => MENU_BASE;

function bpMenuRender() {
  const items = menuItems();
  if (bp.menuFocus >= items.length) bp.menuFocus = items.length - 1;
  $('#bp .bp-menu-list').innerHTML = items.map((m, i) => {
    const on = m.state ? `: ${m.state()}` : '';
    return `<button class="bp-btn${i === bp.menuFocus ? ' focused' : ''}" data-m="${i}">${m.icon || ''}${esc(m.label)}${on}</button>`;
  }).join('');
  $('#bp .bp-menu-list .focused')?.scrollIntoView({ block: 'nearest' });
}
function bpOpenMenu() { bp.prevScreen = bp.screen; bp.search.fmenu = null; bp.screen = 'menu'; bp.menuFocus = 0; bpShowScreen(); bpMenuRender(); }
function bpCloseMenu() { bp.screen = bp.prevScreen === 'detail' ? 'detail' : bp.prevScreen === 'search' && bp.search.open ? 'search' : 'library'; bpShowScreen(); }

// Подсказки внизу: кнопки геймпада, если он есть; иначе клавиши. Слева - уведомление про геймпад (bpNoticeText).
const BP_KEY_HINTS = {
  library: [['Enter', 'Открыть'], ['Пробел', 'Играть'], ['/', 'Поиск'], ['Tab', 'Раздел'], ['Esc', 'Меню'], ['F11', 'Обычный режим']],
  detail: [['Enter', 'Выбрать'], ['Esc', 'Назад'], ['M', 'Меню']],
  menu: [['Enter', 'Выбрать'], ['Esc', 'Закрыть']],
};
function bpNoticeText() {
  const all = anyPads().length;
  if (all && !getPads().length) return 'Геймпад не поддерживается: подключите Xbox-совместимый (XInput) или включите Steam Input';
  if (!all && !bp.padSeen && !bp.noticeOff) return 'Нажмите любую кнопку геймпада';
  return '';
}
function bpHints() {
  const pad = getPads().length > 0;
  const h = {
    library: [['A', 'Открыть'], ['X', 'Играть'], ['Y', 'Поиск'], ['LB', ''], ['RB', 'Раздел'], ['LT', ''], ['RT', 'Листать'], ['Start', 'Меню']],
    search: bpSearchHints(),
    detail: [['A', 'Выбрать'], ['B', 'Назад'], ['Start', 'Меню']],
    menu: [['A', 'Выбрать'], ['B', 'Закрыть']],
  }[bp.screen];
  let list = !pad && bp.screen !== 'search' ? BP_KEY_HINTS[bp.screen] : h;
  if (bp.screen === 'library' && !bpCanPlay(bp.list[bp.focus])) list = list.filter(([, t]) => t !== 'Играть');
  if (bp.pc) list = pad ? [['A', 'Выбрать'], ['B', 'Назад']] : [['Enter', 'Выбрать'], ['Esc', 'Назад']];
  if (bp.pc && bp.pc.kind === 'storage') list = stBpHints(pad);
  const notice = bpNoticeText();
  let html = notice ? `<span class="bp-notice" role="status">${esc(notice)}</span>` : '';
  html += list.map(([k, t]) => `<span class="bp-hint"><kbd class="k-${k.replace(/\W/g, '')}">${esc(k)}</kbd>${t ? ` ${esc(t)}` : ''}</span>`).join('');
  // Без геймпада на экране поиска показываем подсказку для клавиатуры вторым рядом.
  if (bp.screen === 'search' && !pad) html += '<span class="bp-hint-kb">Клавиатура: печатайте, Enter — к результатам, Esc — закрыть</span>';
  // Вызывается на каждый шаг фокуса: DOM меняем, только если подсказки стали другими.
  if (html !== bp.hintsHtml) { bp.hintsHtml = html; $('#bpHints').innerHTML = html; }
  $('#bpPad').textContent = pad ? '🎮' : '';
}

/* ---------- запуск игры: оверлей «Запускается…», ошибка, события game-state ---------- */

const BP_LAUNCH_HINT_MS = 15000; // игра не появилась за это время: предлагаем свернуть лаунчер

function bpLaunchRender() {
  const l = bp.launch;
  const root = $('#bpLaunch');
  root.classList.toggle('hidden', !l);
  if (!l) return;
  const err = l.mode === 'error';
  root.classList.toggle('error', err);
  $('#bpLaunchTitle').textContent = err ? l.title : 'Запускается…';
  $('#bpLaunchGame').textContent = err ? '' : l.game;
  $('#bpLaunchGame').classList.toggle('hidden', err);
  $('#bpLaunchMsg').textContent = l.msg || '';
  $('#bpLaunchMsg').classList.toggle('hidden', !l.msg);
  const pad = getPads().length > 0;
  const hide = `${pad ? 'B' : 'Esc'} — скрыть это окно`; // запуск не отменяется, поэтому не «Отмена»
  $('#bpLaunchHint').textContent = err ? `${pad ? 'A или B' : 'Enter или Esc'} — закрыть`
    : l.hint ? `Игра не появилась? ${pad ? 'A' : 'Enter'} — свернуть лаунчер, ${hide}` : hide;
}

function bpLaunchHide() {
  if (bp.launch) clearTimeout(bp.launch.timer);
  bp.launch = null;
  bpLaunchRender();
}

function bpLaunchShow(g) {
  if (bp.launch) clearTimeout(bp.launch.timer);
  const l = { key: keyOf(g), game: g.title, mode: 'wait', hint: false, timer: 0 };
  l.timer = setTimeout(() => { if (bp.launch === l) { l.hint = true; bpLaunchRender(); } }, BP_LAUNCH_HINT_MS);
  bp.launch = l;
  bpLaunchRender();
}

function bpLaunchError(g, kind, msg) {
  if (bp.launch) clearTimeout(bp.launch.timer);
  const game = kind === 'launch' || kind === 'launchExe';
  bp.launch = { key: keyOf(g), game: g.title, mode: 'error', title: game ? 'Не удалось запустить игру' : 'Не удалось выполнить действие', msg, timer: 0 };
  bpLaunchRender();
  GLSound.play('error');
}

// main ответил duplicate: игра уже запускается, этим нажатием оверлей не нужен.
function bpLaunchDuplicate(key) {
  if (bp.launch && bp.launch.key === key && bp.launch.mode === 'wait') bpLaunchHide();
}

// Ввод, пока оверлей на экране: всё остальное блокируется.
function bpLaunchInput(cmd) {
  const l = bp.launch;
  if (l.mode === 'error') { if (cmd === 'a' || cmd === 'b') bpLaunchHide(); return; }
  if (cmd === 'b') return bpLaunchHide();
  if (cmd === 'a' && l.hint) { bpLaunchHide(); if (typeof window.api.minimizeWindow === 'function') window.api.minimizeWindow().catch(() => {}); }
}

// События игры от main: away - окно потеряло фокус (игра на экране), returned - лаунчер снова в фокусе.
function bpOnGameState(ev) {
  if (!ev || typeof ev !== 'object') return;
  if (ev.state === 'away') {
    if (bp.launch && bp.launch.mode === 'wait') bpLaunchHide();
    bp.blurred = true; bp.held = {};
  } else if (ev.state === 'timeout') {
    // main: игра так и не забрала фокус за 20 с - сразу подсказка «свернуть лаунчер» (если оверлей этой игры ещё открыт)
    const l = bp.launch;
    if (l && l.mode === 'wait' && l.key === ev.key && !l.hint) { clearTimeout(l.timer); l.hint = true; bpLaunchRender(); }
  } else if (ev.state === 'exited') {
    // Прямой exe упал (код != 0 или сигнал), пока оверлей ждёт именно эту игру.
    const l = bp.launch;
    const sig = typeof ev.signal === 'string' && ev.signal ? ev.signal : '';
    const bad = sig || (typeof ev.code === 'number' && ev.code !== 0);
    if (bad && l && l.mode === 'wait' && l.key === ev.key) {
      clearTimeout(l.timer);
      bp.launch = { key: l.key, game: l.game, mode: 'error', title: 'Не удалось запустить игру', msg: sig ? `Игра завершилась с ошибкой (сигнал ${sig}).` : `Игра завершилась с ошибкой (код ${ev.code}).`, timer: 0 };
      bpLaunchRender();
      GLSound.play('error');
    }
  } else if (ev.state === 'returned') {
    bp.blurred = true; bp.held = {}; // кнопки, зажатые при возврате, новым нажатием не считаются (AC-18)
    if (bp.launch && bp.launch.mode === 'wait') bpLaunchHide();
    const g = ev.key && state.games.find((x) => keyOf(x) === ev.key);
    if (g) {
      recent[ev.key] = Date.now();
      localStorage.setItem('recent', JSON.stringify(recent));
      if (bp.active) {
        // «Недавние»: игра первая, фокус на ней (AC-19). Поиск закрываем (его запрос и фильтры не сохраняются, как при обычном закрытии);
        // карточка игры и меню остаются как были (AC-16).
        if (bp.search.open) { bpSearchClose(); }
        bp.tab = 0; bp.focus = 0; bp.detailFrom = null; bpRender();
      }
    }
  }
}
if (typeof window.api.onGameState === 'function') window.api.onGameState(bpOnGameState);

/* ---------- игры «ПК»: выбор файла запуска, подтверждение, папки (всё управляется геймпадом) ---------- */

function bpPcRender() {
  const m = bp.pc;
  const root = $('#bpPc');
  root.classList.toggle('hidden', !m);
  if (!m) return;
  root.dataset.kind = m.kind;
  if (m.kind === 'storage') { stBpRender(m); return; }
  $('#bpPcTitle').textContent = m.title;
  $('#bpPcText').textContent = m.text || '';
  $('#bpPcText').classList.toggle('hidden', !m.text);
  m.focus = Math.max(0, Math.min(m.focus, m.items.length - 1));
  $('#bpPcList').innerHTML = m.items.map((it, i) => `<button type="button" class="bp-btn${it.info ? ' info' : ''}${it.current ? ' current' : ''}${i === m.focus ? ' focused' : ''}" data-p="${i}" tabindex="-1">
    <span>${esc(it.label)}</span>${it.sub ? `<small>${esc(it.sub)}</small>` : ''}</button>`).join('');
  const el = $('#bpPcList .focused');
  if (el) el.scrollIntoView({ block: 'nearest' });
}

function bpPcOpen(m) {
  bp.pc = { text: '', items: [], focus: 0, busy: false, ...m };
  bpPcRender();
  bpHints();
  return bp.pc;
}

function bpPcClose() {
  if (!bp.pc) return;
  bp.pc = null;
  bpPcRender();
  if (bp.active) bpHints();
}

// B: из списка папок - назад в меню, из остального - на карточку игры.
function bpPcBack() {
  if (bp.pc.kind === 'storage') { stBpLeave(); return; }
  if (bp.pc.kind === 'uninstall' && bp.pc.from === 'storage') { stBpOpen(bp.pc.ret); return; }
  const folders = bp.pc.kind === 'folders';
  bpPcClose();
  if (!folders) return;
  bpOpenMenu();
  bp.menuFocus = Math.max(0, menuItems().findIndex((x) => x.need === 'getPcFolders'));
  bpMenuRender();
}

function bpPcInput(cmd) {
  const m = bp.pc;
  const n = m.items.length;
  if (cmd === 'b' || cmd === 'start') return bpPcBack();
  if (!n) return null;
  if (m.kind === 'storage') {
    if (cmd === 'pageup' || cmd === 'pagedown') return stBpPage(m, cmd);
    if (cmd !== 'a') m.moved = true;
  }
  if (cmd === 'up' || cmd === 'left') { m.focus = (m.focus + n - 1) % n; return bpPcRender(); }
  if (cmd === 'down' || cmd === 'right') { m.focus = (m.focus + 1) % n; return bpPcRender(); }
  const it = m.items[m.focus];
  if (cmd === 'a' && it && it.run && !m.busy) return it.run();
  return null;
}

function bpPcClick(t) {
  const b = t.closest('#bpPc [data-p]');
  if (!b) return null;
  bp.pc.focus = Number(b.dataset.p);
  bpPcRender();
  return bpPcInput('a');
}

async function bpPcOpenCands(g) {
  const key = keyOf(g);
  const m = bpPcOpen({ kind: 'cands', key, title: 'Выбрать файл запуска', text: 'Ищу файлы…' });
  const r = await pcCall('getPcCandidates', { key });
  if (bp.pc !== m) return; // пока ждали, закрыли или открыли другое
  if (!r) return bpPcClose();
  const choose = async (rel) => {
    m.busy = true;
    const ok = await pcCall('setPcExe', { key, rel });
    m.busy = false;
    if (!ok) return;
    if (bp.pc === m) { bpPcClose(); GLSound.play('back'); }
    toast('Файл запуска изменён');
  };
  const cands = Array.isArray(r.items) ? r.items : [];
  m.text = g.title;
  m.items = cands.map((c) => ({
    label: c.rel, current: !!c.current, run: () => choose(c.rel),
    sub: [pcSize(c.size), c.current ? '✓ выбран' : '', c.auto ? 'автовыбор' : ''].filter(Boolean).join(' · '),
  }));
  m.focus = Math.max(0, cands.findIndex((c) => c.current));
  m.items.push({ label: 'Автовыбор', run: () => choose(null) }, { label: 'Назад', run: bpPcBack });
  bpPcRender();
}

function bpPcOpenConfirm(g) {
  const key = keyOf(g);
  const t = pcHideText(g);
  const m = bpPcOpen({ kind: 'confirm', key, title: t.title, text: t.text });
  const yes = async () => {
    m.busy = true;
    const ok = await pcCall('hidePcGame', { key });
    m.busy = false;
    if (!ok) return;
    if (bp.active) GLSound.play('back'); // оверлей могло уже закрыть обновление библиотеки
    if (bp.pc === m) bpPcClose();
    if (bp.screen === 'detail' && bp.game && keyOf(bp.game) === key) bpBackToLibrary();
  };
  // фокус по умолчанию на «Отмена»: двойное нажатие A не скрывает игру
  m.items = [{ label: 'Отмена', run: bpPcBack }, { label: t.yes, run: yes }];
  bpPcRender();
}

// Список папок только для чтения: добавление требует мыши, поэтому переходим в обычный режим на нужный блок настроек.
function bpPcToSettings(buttonId) {
  bpExit();
  pcOpenSettings(buttonId);
}

function bpPcFolderItems() {
  const rows = pcState.data.folders.map((f) => ({ label: f.path, sub: pcFolderStatus(f), info: true }));
  return [...rows,
    { label: 'Добавить папку (нужна мышь)', run: () => bpPcToSettings('btnPcAddFolder') },
    { label: 'Добавить игру (нужна мышь)', run: () => bpPcToSettings('btnPcAddExe') },
    { label: 'Назад', run: bpPcBack }];
}

function bpPcFoldersChanged() {
  const m = bp.pc;
  if (!m || m.kind !== 'folders') return;
  const tail = m.items.length - m.focus; // позиция от конца: кнопки под списком не «уезжают» из-под фокуса
  const onAction = !(m.items[m.focus] && m.items[m.focus].info);
  const label = m.items[m.focus] && m.items[m.focus].label;
  m.items = bpPcFolderItems();
  const same = m.items.findIndex((x) => x.label === label);
  m.focus = same >= 0 ? same : onAction ? m.items.length - tail : 0;
  m.text = pcState.loaded && !pcState.data.folders.length ? PC_FOLDER_HINT : 'Папки с играми';
  bpPcRender();
}

function bpPcOpenFolders() {
  const m = bpPcOpen({ kind: 'folders', title: 'Игры без лаунчера', text: 'Папки с играми' });
  m.items = bpPcFolderItems();
  m.focus = m.items.length - 3; // «Добавить папку»
  if (pcState.loaded && !pcState.data.folders.length) m.text = PC_FOLDER_HINT;
  bpPcRender();
  pcLoadFolders();
}

// Значок пришёл после отрисовки: обновляем заглушки в сетке, выдаче поиска и на карточке.
function bpPcIcon(g, put) {
  const key = keyOf(g);
  const inList = (sel, list) => document.querySelectorAll(`${sel} .bp-card`).forEach((c) => {
    const x = list[Number(c.dataset.i)];
    if (x && keyOf(x) === key) put(c.querySelector('.bp-cover'));
  });
  inList('#bpGrid', bp.list);
  inList('#bpSGrid', bp.search.list);
  if (bp.game && keyOf(bp.game) === key) put($('#bp .bp-d-cover'));
}

/* ---------- звуки: снимок состояния до и после ввода, звук выбирается по разнице (lib/sound.js) ---------- */

// null - режим не активен. Ошибка здесь не должна ломать ввод.
function bpSoundState() {
  try {
    if (!bp.active) return null;
    const s = bp.search;
    const base = (screen) => (s.open ? 1 : 0) + (screen === 'detail' ? 1 : 0);
    const menu = bp.screen === 'menu';
    const st = { screen: bp.screen, depth: base(menu ? bp.prevScreen : bp.screen) + (menu ? 1 : 0), section: '', q: s.q, filters: JSON.stringify(s.f), focus: 0 };
    if (bp.screen === 'library') { st.section = bp.tabId; st.focus = bp.focus; }
    else if (bp.screen === 'detail') st.focus = bp.detailFocus;
    else if (menu) st.focus = bp.menuFocus;
    else if (s.fmenu) Object.assign(st, { screen: 'fmenu', depth: st.depth + 1, section: s.fmenu.kind, focus: s.fmenu.focus });
    else { st.section = `${s.lang}|${s.zone}`; st.focus = s.zone === 'keys' ? s.kf : s.zone === 'chips' ? s.chip : s.resFocus; }
    if (bp.pc) {
      // «Папки» и «Память» открываются из меню и возвращают в него; подтверждение из «Памяти» ещё глубже
      const { kind, from, focus } = bp.pc;
      const extra = kind === 'folders' || kind === 'storage' ? 2 : kind === 'uninstall' && from === 'storage' ? 3 : 1;
      Object.assign(st, { screen: `pc:${kind}`, depth: st.depth + extra, section: '', focus });
    }
    if (bp.launch) Object.assign(st, { screen: 'launch', depth: st.depth + 1, section: '', focus: 0 });
    return st;
  } catch { return null; }
}
// Обёртка обработчика ввода: результат обработчика не меняется; двойного звука нет (GLSound берёт один из запросов действия).
function bpSounded(handler, isRepeat) {
  return (...args) => {
    const before = bpSoundState();
    const result = handler(...args);
    try {
      const name = GLSound.soundForChange(before, bpSoundState());
      if (name) GLSound.play(name, { repeat: !!(isRepeat && isRepeat(...args)) });
    } catch { /* звук не обязателен */ }
    return result;
  };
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
  if (bp.launch) return bpLaunchInput(cmd);
  if (bp.pc) return bpPcInput(cmd);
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
      if (a.mark) return bpToggleMark(a.mark);
      if (a.uninstall) return stBpConfirm(bp.game, 'detail');
      if (a.pc) return a.pc === 'exe' ? bpPcOpenCands(bp.game) : bpPcOpenConfirm(bp.game);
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
      if (bpCanPlay(g)) return run(g, 'launch');
      if (g) return bpOpenDetail(g);
      return null;
    }
    case 'y': return bpSearchOpen();
    case 'b': return null; // с главного экрана B/Backspace ничего не закрывают (Esc открывает меню, см. keydown): выход — меню «Обычный режим», F11 или кнопка ✕ (AC-22)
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
  return anyPads().filter((p) => p.mapping === 'standard');
}
// Любые подключённые геймпады, в том числе с нестандартной раскладкой (для сообщения «не поддерживается»).
function anyPads() {
  return [...(navigator.getGamepads ? navigator.getGamepads() : [])].filter(Boolean);
}

// Журнал старта (ADR 0003 5.4): каждое событие один раз; main пишет его только при запуске вместе с Windows.
const bpLogged = new Set();
function bpLogStartup(code, data) {
  if (bpLogged.has(code) || typeof window.api.logStartup !== 'function') return;
  bpLogged.add(code);
  try { Promise.resolve(window.api.logStartup(code, data)).catch(() => {}); } catch { /* журнал не мешает работе */ }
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
  bpLogStartup('first-poll', { hasFocus: document.hasFocus(), visible: document.visibilityState === 'visible' });
  if (!document.hasFocus()) { bp.held = {}; bp.blurred = true; if (bp.hotkey) bp.hotkey.since = null; return; }
  const now = {};
  for (const p of pads) {
    const s = readPad(p);
    for (const k in s) now[k] = now[k] || s[k];
  }
  if (bp.hotkey) bpSwallowStart(now, ts);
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
      onPadPress(k, true);
    } else if (!now[k]) {
      delete bp.held[k];
    }
  }
}

// Лаунчер вызван удержанием Start (ADR 0005 5.6): это нажатие меню не открывает, пока Start не отпустят.
// Зажатая кнопка может появиться в данных геймпада не с первого кадра с фокусом, поэтому одного bp.blurred мало.
const HOTKEY_GRACE_MS = 500; // столько ждём появления зажатого Start; не появился - уже отпущен
function bpSwallowStart(now, ts) {
  const h = bp.hotkey;
  if (h.since === null) h.since = ts;
  if (now.start) { h.seen = true; now.start = false; } else if (h.seen || ts - h.since >= HOTKEY_GRACE_MS) bp.hotkey = null;
}
function bpOnPadHotkey() {
  bp.blurred = true; bp.held = {}; // и остальные зажатые сейчас кнопки не новое нажатие
  bp.hotkey = { seen: false, since: null };
}

function onPadPress(k, repeat) {
  return bpSounded(bpPadPress, () => repeat)(k);
}
function bpPadPress(k) {
  if (!bp.active) {
    // In normal mode: Start or Guide opens Big Picture.
    if (k === 'start' || k === 'home') bpEnter();
    return;
  }
  if (k === 'back') return null; // Back на экране Big Picture никуда не выходит
  if (k === 'home' && bp.pc && !bp.launch) return bpInput('b');
  if (k === 'home') return bp.launch ? null : bp.screen === 'menu' ? bpCloseMenu() : bpOpenMenu(); // под оверлеем запуска/ошибки меню не открываем
  bpInput(k);
}

window.addEventListener('gamepadconnected', (e) => {
  bpLogStartup('gamepad-connected', { mapping: e.gamepad.mapping === 'standard' ? 'standard' : false });
  if (e.gamepad.mapping === 'standard') {
    bp.padName = e.gamepad.id;
    bp.padSeen = true;
    pollStart();
    if (!bp.active) toast('Геймпад подключён — нажмите Start, чтобы открыть режим Big Picture');
  }
  if (bp.active) { bpHints(); bpLaunchRender(); }
});
window.addEventListener('gamepaddisconnected', () => {
  if (bp.active) { bpHints(); bpLaunchRender(); }
});

const KEY_BY_CODE = { KeyQ: 'lb', KeyE: 'rb', KeyM: 'start' }; // физические клавиши: работает в любой раскладке, с Caps Lock и Shift
const KEY_BY_KEY = {
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
  Enter: 'a', ' ': 'x', Escape: 'b', Backspace: 'b', PageUp: 'pageup', PageDown: 'pagedown', F11: 'exit',
};
const REPEATABLE = ['up', 'down', 'left', 'right', 'pageup', 'pagedown'];

// Пользователь работает с клавиатурой или мышью: подсказку «Нажмите любую кнопку геймпада» больше не показываем.
function bpDismissNotice() {
  if (bp.noticeOff) return;
  bp.noticeOff = true;
  if (bp.active) bpHints();
}
document.addEventListener('keydown', bpSounded((e) => {
  // Клавиша без назначения (0xE8 = 232): так main забирает передний план (ADR 0003 5.1). Это не ввод пользователя.
  if (e.key === 'Unidentified' || e.keyCode === 232) return;
  if (bp.active && !e.repeat) bpDismissNotice();
  if (!bp.active) {
    if (e.key === 'F11') { e.preventDefault(); bpEnter(); }
    return;
  }
  // Ctrl+F и «/»: на экране библиотеки открывают поиск; в остальных экранах поле поиска обычного режима не трогаем.
  if ((e.ctrlKey && !e.altKey && !e.metaKey && e.code === 'KeyF') || (e.key === '/' && !e.ctrlKey && !e.altKey && !e.metaKey)) {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (bp.screen === 'library' && !bp.launch && !bp.pc) bpSearchOpen();
    return;
  }
  if (bp.launch) { // оверлей запуска: только Enter/Esc (и F11 для выхода)
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const c = KEY_BY_KEY[e.key];
    if (!c && e.key !== 'Tab') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.repeat) return;
    if (c === 'exit') bpExit(); else if (c === 'a' || c === 'b') bpInput(c);
    return;
  }
  if (bp.screen === 'search' && !bp.pc) return bpSearchKey(e);
  if (e.ctrlKey || e.altKey || e.metaKey) return; // системные сочетания не трогаем
  let cmd = KEY_BY_CODE[e.code] || (e.key === 'Tab' ? (e.shiftKey ? 'lb' : 'rb') : KEY_BY_KEY[e.key]);
  if (e.key === 'Escape' && bp.screen === 'library' && !bp.pc) cmd = 'start'; // с главного экрана возвращаться некуда: Esc открывает меню (второй Esc закроет)
  if (!cmd) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  if (e.repeat && !REPEATABLE.includes(cmd)) return; // автоповтор — только для направлений и PageUp/PageDown
  if (cmd === 'exit') bpExit(); else bpInput(cmd);
}, (e) => e.repeat), true);

// Mouse support inside Big Picture.
document.addEventListener('click', bpSounded((e) => {
  if (!bp.active) return;
  // второй щелчок двойного клика не подтверждает удаление
  if (bp.pc && bp.pc.kind === 'uninstall' && e.detail > 1) return;
  bpDismissNotice();
  const t = e.target;
  const tab = t.closest('.bp-tab');
  const card = t.closest('.bp-card');
  const act = t.closest('[data-a]');
  const m = t.closest('[data-m]');
  if (t.closest('#bpExitBtn')) return bpExit();
  if (bp.launch) return bpLaunchInput('a'); // клик по оверлею = A
  if (bp.pc) return bpPcClick(t);
  if (bp.search.open && (t.closest('#bpSearch') || t.closest('#bpFmenu'))) return bpSearchClick(t);
  if (tab) { bp.tab = Number(tab.dataset.tab); bp.focus = 0; return bpRender(); }
  if (card) { bp.focus = Number(card.dataset.i); bpUpdateFocus(); return bpInput('a'); }
  if (act) { bp.detailFocus = Number(act.dataset.a); return bpInput('a'); }
  if (m) { bp.menuFocus = Number(m.dataset.m); return bpInput('a'); }
}));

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
const bpSHasGenres = () => visibleGames().some((g) => Array.isArray(g.genres) && g.genres.length);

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
  return (s.queryGames || visibleGames()).filter((g) => GLSearch.matchFilters(g, f));
}

function bpSCompute() {
  const s = bp.search;
  const q = s.q.trim();
  s.queryGames = q ? GLSearch.search(visibleGames(), q, { tiebreak: bpTiebreak }).map((r) => r.game) : null;
  if (!q && !bpSFilterN()) {
    s.mode = 'recent';
    s.list = visibleGames().filter((g) => lastPlayedOf(g)).sort((a, b) => lastPlayedOf(b) - lastPlayedOf(a)).slice(0, 12);
  } else {
    s.mode = 'results';
    s.list = bpSFilter(null);
    if (!q) s.list.sort(bpSByTitle);
  }
}

// Полное обновление: пересчёт выдачи и перерисовка всех частей. reset — фокус результатов в начало.
function bpSUpdate(reset) {
  const s = bp.search;
  const keep = (!reset && s.zone === 'results' && s.list[s.resFocus]) || null;
  bpSCompute();
  if (s.zone === 'results') {
    const i = keep ? s.list.indexOf(sameGame(s.list, keyOf(keep), awaitedKey(keep))) : -1;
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
  return s.mode === 'results' ? `Найдено ${s.list.length} из ${visibleGames().length}` : '';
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
        ? `<div class="bp-s-empty"><div class="bp-s-empty-t">Начните вводить название</div><div class="bp-s-empty-h">Всего игр: ${visibleGames().length}</div></div>`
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
        <div class="bp-cover">${coverHtml(g)}${bpInstBadge(g)}</div>
        <div class="bp-name">${esc(g.title)}</div></div>`;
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
  bpHints(); // «Играть» зависит от игры в фокусе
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
       · ${statusText(g).toLowerCase()}${g.playtime ? ` · ${esc(fmtTime(g.playtime))}` : ''}</div>`
    : '';
  $('#bpBg').style.backgroundImage = g && g.cover ? `url("${g.cover.replace(/"/g, '%22')}")` : 'none';
}

function bpSearchHints() {
  const s = bp.search;
  if (s.fmenu) return [['A', 'Отметить'], ['X', 'Сбросить'], ['B', 'Готово']];
  if (s.zone === 'chips') return [['A', 'Выбрать'], ['X', 'Сбросить'], ['RT', 'Результаты'], ['B', 'Клавиатура'], ['Start', 'Меню']];
  if (s.zone === 'results') return [['A', 'Подробнее'], ...(bpCanPlay(s.list[s.resFocus]) ? [['X', 'Играть']] : []), ['LT', ''], ['RT', 'Листать'], ['Y', 'Клавиатура'], ['B', 'Закрыть'], ['Start', 'Меню']];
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
      if (bpCanPlay(g)) return run(g, 'launch'); // поиск остаётся открытым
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
    items = Object.keys(PLATFORMS).filter((p) => visibleGames().some((g) => g.platform === p) || s.f.platforms.includes(p))
      .map((p) => ({ id: p, label: pinfo(p).name, count: cnt[p] || 0, on: s.f.platforms.includes(p) }));
  } else {
    const cnt = {};
    for (const g of rows) {
      const gg = Array.isArray(g.genres) ? g.genres : [];
      if (!gg.length) cnt.none = (cnt.none || 0) + 1;
      for (const id of gg) cnt[id] = (cnt[id] || 0) + 1;
    }
    const total = {};
    for (const g of visibleGames()) for (const id of Array.isArray(g.genres) ? g.genres : []) total[id] = 1;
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
  if (bp.active && e.target.closest && e.target.closest('#bpSearch, #bpFmenu, #bpPc')) e.preventDefault();
});

/* ---------- enter / exit ---------- */

// Часы тикают по началу каждой минуты.
function bpClock() {
  clearTimeout(bp.clock);
  if (!bp.active) return;
  $('#bpClock').textContent = new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  bp.clock = setTimeout(bpClock, 60000 - (Date.now() % 60000) + 50);
}

function bpEnter(auto) { // auto === true: автоматический вход при старте, без звука (из кнопки сюда приходит событие)
  if (bp.active) return;
  if (auto !== true) GLSound.play('open');
  if (typeof stClosed === 'function') stClosed(); // «Память» обычного режима закрывается вместе с остальными окнами
  document.querySelectorAll('.modal').forEach((m) => m.classList.add('hidden'));
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  bp.active = true;
  bp.screen = 'library';
  bpSReset();
  bpPcClose();
  // пока были в обычном режиме, отметки могли изменить набор вкладок и список: ищем прежние вкладку и игру
  if (bp.tabId) {
    const tabs = bpTabs();
    const ti = tabs.findIndex((t) => t.id === bp.tabId);
    const old = bp.list.map(keyOf);
    bp.tab = ti >= 0 ? ti : 0;
    // первая в «Недавних» остаётся первой: там игра, запущенная последней
    const top = bp.tabId === 'recent' && bp.focus === 0;
    bp.focus = ti >= 0 && !top ? bpNear(old, bp.focus, bpList(tabs[bp.tab])) : 0;
  }
  document.body.classList.add('bp-on');
  $('#bp').classList.remove('hidden');
  window.api.setFullScreen && window.api.setFullScreen(true);
  bpClock();
  bpRender();
}

function bpExit() {
  if (!bp.active) return;
  GLSound.play('back');
  bp.active = false;
  bpLaunchHide();
  bpPcClose();
  if (typeof stClosed === 'function') stClosed();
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
if (getPads().length) { bp.padSeen = true; pollStart(); }
if (window.api.onEnterBigPicture) window.api.onEnterBigPicture(bpEnter); // main просит Big Picture (из трея, второй запуск)
if (window.api.onPadHotkey) window.api.onPadHotkey(bpOnPadHotkey);
// Приложение всегда стартует в Big Picture (AC-5); старое значение localStorage bpOnStart игнорируется.
bpEnter(true);
