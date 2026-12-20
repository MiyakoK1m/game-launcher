'use strict';
const PLATFORMS = {
  steam: { name: 'Steam', short: 'STEAM' },
  epic: { name: 'Epic Games', short: 'EPIC' },
  gog: { name: 'GOG', short: 'GOG' },
  ubisoft: { name: 'Ubisoft Connect', short: 'UBISOFT' },
  ea: { name: 'EA app', short: 'EA' },
  battlenet: { name: 'Battle.net', short: 'BNET' },
  xbox: { name: 'Xbox', short: 'XBOX' },
  amazon: { name: 'Amazon Games', short: 'AMAZON' },
  rockstar: { name: 'Rockstar', short: 'R★' },
};
const pinfo = (p) => PLATFORMS[p] || { name: p, short: p.toUpperCase() };

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const state = {
  games: [],
  notes: [],
  scannedAt: null,
  settings: {},
  status: 'all',
  platform: null,
  query: '',
  sort: localStorage.getItem('sort') || 'title',
  view: localStorage.getItem('view') || 'grid',
  dismissed: new Set(JSON.parse(localStorage.getItem('dismissedNotes') || '[]')),
};
const recent = JSON.parse(localStorage.getItem('recent') || '{}');
const keyOf = (g) => `${g.platform}:${g.id}`;

function fmtSize(b) {
  if (!b) return null;
  const gb = b / 1024 ** 3;
  return gb >= 1 ? `${gb.toFixed(1)} ГБ` : `${Math.round(b / 1024 ** 2)} МБ`;
}
function fmtTime(min) {
  if (!min) return null;
  return min < 60 ? `${min} мин` : `${(min / 60).toFixed(min < 600 ? 1 : 0)} ч`;
}
function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast${err ? ' err' : ''}`;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.add('hidden'), 4000);
}

const ipcMsg = (e) => String((e && e.message) || e).replace(/^Error invoking remote method '[\w-]+': (Error: )?/, '');

function coverHtml(g) {
  const ph = `<div class="ph">${esc(g.title)}</div>`;
  if (!g.cover) return ph;
  const fb = g.coverFallback ? ` data-fallback="${esc(g.coverFallback)}"` : '';
  return `${ph}<img src="${esc(g.cover)}"${fb} loading="lazy" alt="">`;
}
// Broken images: try the fallback once, otherwise show the title placeholder.
document.addEventListener('error', (e) => {
  const img = e.target;
  if (img.tagName !== 'IMG') return;
  if (img.dataset.fallback) { img.src = img.dataset.fallback; delete img.dataset.fallback; }
  else img.remove();
}, true);

function filtered() {
  const q = state.query.trim().toLowerCase();
  let list = state.games.filter((g) =>
    (state.status === 'all' || (state.status === 'installed') === !!g.installed) &&
    (!state.platform || g.platform === state.platform) &&
    (!q || g.title.toLowerCase().includes(q)));
  const by = {
    title: (a, b) => a.title.localeCompare(b.title, 'ru'),
    platform: (a, b) => a.platform.localeCompare(b.platform) || a.title.localeCompare(b.title, 'ru'),
    size: (a, b) => (b.size || 0) - (a.size || 0),
    playtime: (a, b) => (b.playtime || 0) - (a.playtime || 0),
    recent: (a, b) => Math.max(recent[keyOf(b)] || 0, b.lastPlayed || 0) - Math.max(recent[keyOf(a)] || 0, a.lastPlayed || 0),
  };
  return list.sort(by[state.sort] || by.title);
}

function renderSidebar() {
  const g = state.games;
  $('#cAll').textContent = g.length;
  $('#cInstalled').textContent = g.filter((x) => x.installed).length;
  $('#cNot').textContent = g.filter((x) => !x.installed).length;
  document.querySelectorAll('#statusFilters .nav-item').forEach((b) => b.classList.toggle('active', b.dataset.status === state.status));

  const counts = {};
  for (const x of g) {
    const c = (counts[x.platform] = counts[x.platform] || { all: 0, inst: 0 });
    c.all++;
    if (x.installed) c.inst++;
  }
  const order = Object.keys(PLATFORMS).filter((p) => counts[p]).concat(Object.keys(counts).filter((p) => !PLATFORMS[p]));
  $('#platformFilters').innerHTML = order.map((p) =>
    `<button class="nav-item${state.platform === p ? ' active' : ''}" data-platform="${esc(p)}">
       <span class="dot" style="--c: var(--${esc(p)}, #999)"></span>${esc(pinfo(p).name)}
       <span class="count" title="установлено / всего">${counts[p].inst} / ${counts[p].all}</span>
     </button>`).join('') || '<div class="scan-info">Пока ничего не найдено</div>';
  $('#scanInfo').textContent = state.scannedAt ? `Обновлено ${new Date(state.scannedAt).toLocaleString('ru-RU')}` : '';
}

function renderNotes() {
  $('#notes').innerHTML = state.notes
    .filter((n) => !state.dismissed.has(n.text))
    .map((n) => `<div class="note"><b>${esc(pinfo(n.platform).name)}:</b> ${esc(n.text)}<button data-dismiss="${esc(n.text)}" title="Скрыть">✕</button></div>`)
    .join('');
}

function renderGrid() {
  const list = filtered();
  const grid = $('#grid');
  grid.className = `grid${state.view === 'list' ? ' list' : ''}`;
  $('#viewGrid').classList.toggle('active', state.view === 'grid');
  $('#viewList').classList.toggle('active', state.view === 'list');
  grid.innerHTML = list.map((g, i) => {
    const p = pinfo(g.platform);
    const sub = [p.name, g.installed ? 'установлена' : 'не установлена', fmtSize(g.size), fmtTime(g.playtime)].filter(Boolean).join(' · ');
    return `<div class="card${g.installed ? '' : ' not-installed'}" data-i="${i}" style="--c: var(--${esc(g.platform)}, #999)">
      <div class="cover">${coverHtml(g)}
        <span class="pbadge">${esc(p.short)}</span>
        ${g.installed ? '<span class="ibadge" title="Установлена"></span>' : ''}
        ${g.installed && g.launch ? '<div class="play-overlay"><button class="btn play" data-play>▶ Играть</button></div>' : ''}
      </div>
      <div class="name" title="${esc(g.title)}">${esc(g.title)}</div>
      <div class="sub">${esc(sub)}</div>
    </div>`;
  }).join('');
  grid._list = list;

  const empty = $('#empty');
  empty.classList.toggle('hidden', list.length > 0);
  if (!list.length) {
    empty.innerHTML = state.games.length
      ? 'Ничего не найдено по этому фильтру.'
      : 'Библиотека пуста. Нажмите <b>⟳ Обновить</b>, чтобы найти игры на компьютере, и загляните в <b>⚙ Настройки</b>, чтобы подключить аккаунты Steam и Epic.';
  }
}

function render() { renderSidebar(); renderNotes(); renderGrid(); }

// Запасной запуск exe показываем, только если основной запуск — через URL лаунчера.
const hasExeFallback = (g) => !!(g.installed && g.launch && g.launch.type === 'url' && g.launchExeFallback);

// kind: 'launch' | 'launchExe' | 'install' | 'folder' | 'store'. Само действие main берёт из своей копии библиотеки.
async function run(g, kind) {
  try {
    await window.api.run({ key: keyOf(g), kind });
    if (kind === 'launch' || kind === 'launchExe') {
      recent[keyOf(g)] = Date.now();
      localStorage.setItem('recent', JSON.stringify(recent));
      toast(`Запускаю «${g.title}»…`);
    }
  } catch (e) {
    toast(ipcMsg(e), true);
  }
}

function openDetail(g) {
  const p = pinfo(g.platform);
  $('#dCover').innerHTML = coverHtml(g);
  $('#dTitle').textContent = g.title;
  $('#dBadges').innerHTML = `<span class="tag" style="--c: var(--${esc(g.platform)})">${esc(p.name)}</span>
    <span class="tag ${g.installed ? 'ok' : ''}">${g.installed ? 'Установлена' : 'Не установлена'}</span>`;
  const meta = [
    ['Размер', fmtSize(g.size)],
    ['Время в игре', fmtTime(g.playtime)],
    ['Последний запуск', g.lastPlayed || recent[keyOf(g)] ? new Date(Math.max(g.lastPlayed || 0, recent[keyOf(g)] || 0)).toLocaleDateString('ru-RU') : null],
    ['Папка', g.installPath],
    ['ID', g.id],
  ].filter(([, v]) => v);
  $('#dMeta').innerHTML = meta.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');

  const acts = [];
  if (g.installed && g.launch) acts.push(['▶ Играть', 'btn play', 'launch']);
  if (hasExeFallback(g)) acts.push(['Запустить напрямую (exe)', 'btn', 'launchExe']);
  if (!g.installed && g.install) acts.push([`Установить в ${p.name}`, 'btn primary', 'install']);
  if (g.installPath) acts.push(['Открыть папку', 'btn', 'folder']);
  if (g.store) acts.push(['Страница в магазине', 'btn', 'store']);
  const box = $('#dActions');
  box.innerHTML = '';
  for (const [label, cls, kind] of acts) {
    const b = document.createElement('button');
    b.className = cls;
    b.textContent = label;
    b.onclick = () => run(g, kind);
    box.appendChild(b);
  }
  if (!acts.length) box.innerHTML = `<span class="muted">Откройте ${esc(p.name)}, чтобы установить игру.</span>`;
  $('#detail').classList.remove('hidden');
}

async function scan() {
  $('#btnScan').disabled = true;
  $('#progress').classList.remove('hidden');
  $('#progressText').textContent = 'Сканирую…';
  try {
    applyLibrary(await window.api.scan());
    toast(`Найдено игр: ${state.games.length}, установлено: ${state.games.filter((g) => g.installed).length}`);
  } catch (e) {
    toast(`Ошибка сканирования: ${e.message || e}`, true);
  } finally {
    $('#btnScan').disabled = false;
    $('#progress').classList.add('hidden');
  }
}

function applyLibrary(lib) {
  if (!lib) return;
  const snap = typeof bp !== 'undefined' && bp.active ? bpSnapshot() : null; // вкладка и фокус до пересканирования
  state.games = lib.games || [];
  state.notes = lib.notes || [];
  state.scannedAt = lib.scannedAt;
  if (lib.detectedSteamId) $('#sSteamId').placeholder = lib.detectedSteamId;
  render();
  if (snap) bpAfterLibrary(snap);
}

function applySettings(s) {
  state.settings = s;
  $('#sSteamId').value = s.steamId || '';
  $('#sGameDirs').value = (s.extraGameDirs || []).join('\n');
  $('#sApiKey').value = '';
  $('#sApiKey').placeholder = s.steamApiKeySet ? 'ключ сохранён — введите новый, чтобы заменить' : 'вставьте ключ';
  $('#epicStatus').textContent = s.epicUser ? `Подключено: ${s.epicUser}` : 'Не подключено';
  $('#btnEpicLogin').classList.toggle('hidden', !!s.epicUser);
  $('#btnEpicLogout').classList.toggle('hidden', !s.epicUser);
}

// Автозапуск: состояние читаем из системы (main -> getLoginItemSettings), не из settings.json.
const autostartState = { enabled: false, hidden: false, supported: true, portable: false, blockedBySystem: false, loaded: false, busy: false };
const AUTOSTART_HINT = 'При включённом автозапуске закрытие окна сворачивает лаунчер в трей; выйти можно из меню значка в трее.';
const AUTOSTART_BLOCKED_HINT = 'Автозапуск отключён в Диспетчере задач. Включите переключатель заново, чтобы вернуть.';
const lastAutostartHidden = () => localStorage.getItem('autostartHidden') === '1'; // подсказка для повторного включения; источник истины — ответ main
function renderAutostart() {
  const a = autostartState;
  $('#sAutostart').checked = a.enabled;
  $('#sAutostart').disabled = !a.supported || a.busy;
  $('#sAutostartHidden').checked = a.enabled && a.hidden;
  $('#sAutostartHidden').disabled = !a.supported || !a.enabled || a.busy;
  $('#sAutostartHidden').closest('.check').classList.toggle('off', !a.enabled);
  $('#autostartPortable').classList.toggle('hidden', !a.portable);
  $('#autostartHint').textContent = !a.supported ? 'Автозапуск доступен только в Windows.' : a.blockedBySystem ? AUTOSTART_BLOCKED_HINT : AUTOSTART_HINT;
  if (typeof bpMenuRefresh === 'function') bpMenuRefresh();
}
async function loadAutostart() {
  if (!window.api.getAutostart) return;
  try { Object.assign(autostartState, await window.api.getAutostart(), { loaded: true }); } catch { /* ignore */ }
  renderAutostart();
}
async function changeAutostart(enabled, hidden) {
  if (autostartState.busy) return; // пока идёт предыдущий вызов — переключатели заблокированы
  autostartState.busy = true;
  renderAutostart();
  try {
    Object.assign(autostartState, await window.api.setAutostart({ enabled, hidden }), { loaded: true });
    if (enabled && autostartState.enabled) localStorage.setItem('autostartHidden', autostartState.hidden ? '1' : '0'); // запоминаем только применённое main значение
    if (enabled && !autostartState.enabled && !autostartState.blockedBySystem) toast('Не удалось включить автозапуск', true);
    else if (enabled && autostartState.blockedBySystem) toast('Автозапуск отключён в Диспетчере задач', true);
    else if (enabled && hidden && autostartState.enabled && !autostartState.hidden) toast('Не удалось включить запуск свёрнутым', true);
  } catch (e) {
    toast(ipcMsg(e), true);
  }
  autostartState.busy = false;
  renderAutostart();
}
$('#sAutostart').onchange = (e) => changeAutostart(e.target.checked, e.target.checked && lastAutostartHidden());
$('#sAutostartHidden').onchange = (e) => changeAutostart(true, e.target.checked);

// Обновления: состояние приходит из main (get-update-state + событие update-status), URL и канал renderer задать не может.
const updateState = { state: 'idle', version: null, percent: null, message: null, supported: true, reason: null, currentVersion: null, autoUpdate: true, loaded: false, busy: false };
const UPDATE_UNSUPPORTED = { dev: 'Режим разработки', portable: 'Портативная версия', platform: 'Не Windows', error: 'Модуль обновления недоступен' };
function updateText(u) {
  switch (u.state) {
    case 'checking': return 'Проверяю обновления…';
    case 'available': return u.version ? `Доступна версия ${u.version}, загрузка…` : 'Доступна новая версия, загрузка…';
    case 'downloading': return `Загрузка${u.version ? ` версии ${u.version}` : ''}: ${u.percent == null ? 0 : u.percent}%`;
    case 'downloaded': return u.message || (u.version ? `Версия ${u.version} загружена, готова к установке` : 'Обновление загружено, готово к установке');
    case 'not-available': return u.message || 'У вас последняя версия';
    case 'error': return u.message || 'Не удалось проверить обновления';
    case 'unsupported': return UPDATE_UNSUPPORTED[u.reason] || u.message || 'Автообновление недоступно';
    default: return 'Ещё не проверялось';
  }
}
function renderUpdate() {
  const u = updateState, ready = u.state === 'downloaded', off = !u.supported;
  $('#uVersion').textContent = u.currentVersion || '—';
  $('#uStatus').textContent = updateText(u);
  $('#sAutoUpdate').checked = !!u.autoUpdate;
  $('#sAutoUpdate').disabled = off || u.busy;
  $('#uAutoRow').classList.toggle('hidden', off);
  $('#uPrivacy').classList.toggle('hidden', off);
  $('#uUnsupported').classList.toggle('hidden', !off);
  $('#btnCheckUpdate').classList.toggle('hidden', off || ready);
  $('#btnCheckUpdate').disabled = u.busy || ['checking', 'available', 'downloading'].includes(u.state);
  $('#btnInstallUpdate').classList.toggle('hidden', !ready);
  $('#btnUpdateBadge').classList.toggle('hidden', !ready);
  $('#btnUpdateBadge').textContent = ready ? `⬆ Обновление${u.version ? ` ${u.version}` : ''} готово — перезапустить` : '';
  if (typeof bpMenuRefresh === 'function') bpMenuRefresh();
}
function applyUpdateStatus(st) {
  if (!st) return;
  const was = updateState.state;
  Object.assign(updateState, { state: st.state, version: st.version ?? null, percent: st.percent ?? null, message: st.message ?? null });
  if (st.reason) updateState.reason = st.reason;
  if (st.state === 'downloaded' && st.message) toast(st.message, true); // установка не запустилась: кнопка остаётся доступной
  else if (st.state === 'downloaded' && was !== 'downloaded') toast(`Обновление${st.version ? ` ${st.version}` : ''} готово — перезапустите лаунчер`);
  else if (st.state === 'error' && st.manual) toast(updateText(updateState), true); // ошибки фоновой проверки не навязываем — только строка статуса
  else if (st.state === 'not-available' && st.manual) toast(st.message || 'У вас последняя версия');
  renderUpdate();
}
async function loadUpdate() {
  if (!window.api.getUpdateState) return;
  try { Object.assign(updateState, await window.api.getUpdateState(), { loaded: true }); } catch { /* ignore */ }
  renderUpdate();
}
async function installUpdate() {
  try { await window.api.installUpdate(); } catch (e) { toast(ipcMsg(e), true); }
}
$('#sAutoUpdate').onchange = async (e) => {
  if (updateState.busy) return;
  const enabled = e.target.checked; // читаем до renderUpdate(), который перерисует переключатель
  updateState.busy = true; renderUpdate();
  try { Object.assign(updateState, await window.api.setAutoUpdate({ enabled })); } catch (err) { toast(ipcMsg(err), true); }
  updateState.busy = false; renderUpdate();
};
$('#btnCheckUpdate').onclick = async () => {
  if (updateState.busy) return;
  updateState.busy = true; updateState.state = 'checking'; renderUpdate();
  try { Object.assign(updateState, await window.api.checkForUpdates()); } catch (err) { updateState.state = 'error'; updateState.message = ipcMsg(err); toast(ipcMsg(err), true); }
  updateState.busy = false; renderUpdate();
};
$('#btnInstallUpdate').onclick = installUpdate;
$('#btnUpdateBadge').onclick = installUpdate;
if (window.api.onUpdateStatus) window.api.onUpdateStatus(applyUpdateStatus);

// Events
$('#statusFilters').onclick = (e) => {
  const b = e.target.closest('[data-status]');
  if (b) { state.status = b.dataset.status; render(); }
};
$('#platformFilters').onclick = (e) => {
  const b = e.target.closest('[data-platform]');
  if (b) { state.platform = state.platform === b.dataset.platform ? null : b.dataset.platform; render(); }
};
$('#search').oninput = (e) => { state.query = e.target.value; renderGrid(); };
$('#sort').value = state.sort;
$('#sort').onchange = (e) => { state.sort = e.target.value; localStorage.setItem('sort', state.sort); renderGrid(); };
$('#viewGrid').onclick = () => { state.view = 'grid'; localStorage.setItem('view', 'grid'); renderGrid(); };
$('#viewList').onclick = () => { state.view = 'list'; localStorage.setItem('view', 'list'); renderGrid(); };
$('#grid').onclick = (e) => {
  const card = e.target.closest('.card');
  if (!card) return;
  const g = $('#grid')._list[Number(card.dataset.i)];
  if (e.target.closest('[data-play]')) run(g, 'launch');
  else openDetail(g);
};
$('#notes').onclick = (e) => {
  const b = e.target.closest('[data-dismiss]');
  if (!b) return;
  state.dismissed.add(b.dataset.dismiss);
  localStorage.setItem('dismissedNotes', JSON.stringify([...state.dismissed]));
  renderNotes();
};
document.querySelectorAll('.modal').forEach((m) => {
  m.addEventListener('click', (e) => { if (e.target === m || e.target.closest('[data-close]')) m.classList.add('hidden'); });
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') document.querySelectorAll('.modal').forEach((m) => m.classList.add('hidden'));
  if (e.key === 'F5') { e.preventDefault(); scan(); }
  if (typeof bp !== 'undefined' && bp.active) return; // в Big Picture поиска нет
  if ((e.ctrlKey && e.key === 'f') || (e.key === '/' && document.activeElement.tagName !== 'INPUT')) { e.preventDefault(); $('#search').focus(); }
});
document.addEventListener('click', (e) => {
  const a = e.target.closest('[data-help]');
  if (a) {
    e.preventDefault();
    window.api.openHelp(a.dataset.help).catch((err) => toast(String(err.message || err).replace(/^Error invoking remote method '[\w-]+': (Error: )?/, ''), true));
  }
});

$('#btnScan').onclick = scan;
$('#btnSettings').onclick = () => { $('#settings').classList.remove('hidden'); loadAutostart(); loadUpdate(); };
$('#btnSaveSettings').onclick = async () => {
  const patch = { steamId: $('#sSteamId').value, extraGameDirs: $('#sGameDirs').value.split(/\r?\n/) };
  if ($('#sApiKey').value.trim()) patch.steamApiKey = $('#sApiKey').value;
  try {
    applySettings(await window.api.saveSettings(patch));
  } catch (e) {
    return toast(ipcMsg(e), true);
  }
  $('#settings').classList.add('hidden');
  scan();
};
$('#btnEpicLogin').onclick = async () => {
  try {
    applySettings(await window.api.epicLogin());
    toast('Epic Games подключён');
  } catch (e) {
    toast(ipcMsg(e), true);
  }
};
$('#btnEpicLogout').onclick = async () => {
  try { applySettings(await window.api.epicLogout()); } catch (e) { toast(ipcMsg(e), true); }
};
window.api.onProgress((m) => { $('#progressText').textContent = m; });

(async () => {
  const { library, settings } = await window.api.getState();
  applySettings(settings);
  loadAutostart();
  loadUpdate();
  applyLibrary(library);
  render();
  scan(); // refresh in the background on every start
})();
