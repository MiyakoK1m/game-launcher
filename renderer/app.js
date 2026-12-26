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
  pc: { name: 'ПК', short: 'ПК' }, // игры без лаунчера (ADR 0004)
};
const pinfo = (p) => PLATFORMS[p] || { name: p, short: p.toUpperCase() };

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const FILTER_STATUSES = ['all', 'installed', 'notinstalled', 'fav', 'hidden'];
const STATUS_LABEL = { installed: 'Установленные', notinstalled: 'Не установленные', fav: 'Избранное', hidden: 'Скрытые' };
function loadFilters() {
  const f = { status: 'all', platforms: [], genres: [], features: [] };
  try {
    const s = JSON.parse(localStorage.getItem('filters') || 'null');
    if (s && typeof s === 'object') {
      if (FILTER_STATUSES.includes(s.status)) f.status = s.status;
      for (const k of ['platforms', 'genres', 'features']) {
        if (Array.isArray(s[k])) f[k] = [...new Set(s[k].filter((x) => typeof x === 'string' && x.length <= 40))].slice(0, 40);
      }
    } else {
      const old = localStorage.getItem('platform'); // миграция со старого одиночного выбора
      if (old && /^[\w-]{1,40}$/.test(old)) f.platforms = [old];
    }
  } catch { /* повреждённое значение — фильтры по умолчанию */ }
  return f;
}
const saveFilters = () => { try { localStorage.setItem('filters', JSON.stringify(state.filters)); } catch { /* ignore */ } };

const loadMarks = () => { try { return GLMarks.parse(localStorage.getItem('marks')); } catch { return GLMarks.empty(); } };

const state = {
  games: [],
  marks: loadMarks(), // «Избранное» и «Скрытые» (lib/marks.js), общие для обоих режимов
  gver: 0, // растёт при обновлении жанров на месте (сбрасывает кеш статистики)
  notes: [],
  scannedAt: null,
  settings: {},
  filters: loadFilters(),
  query: '',
  qSort: null, // сортировка, выбранная вручную при непустом запросе; null = «По релевантности»
  fbExpanded: false,
  sort: localStorage.getItem('sort') || 'title',
  view: localStorage.getItem('view') || 'grid',
  dismissed: new Set(JSON.parse(localStorage.getItem('dismissedNotes') || '[]')),
};
const recent = JSON.parse(localStorage.getItem('recent') || '{}');
const keyOf = (g) => `${g.platform}:${g.id}`;
const plural = (n, one, few, many) => {
  const a = Math.abs(n) % 100; const b = a % 10;
  return a > 10 && a < 20 ? many : b === 1 ? one : b >= 2 && b <= 4 ? few : many;
};

// Канонические жанры/признаки: подписи приходят из main (getGenresState), это запасной список в том же порядке.
const CANON_FALLBACK = [['action', 'Экшен'], ['shooter', 'Шутеры'], ['rpg', 'Ролевые'], ['adventure', 'Приключения'], ['strategy', 'Стратегии'], ['simulation', 'Симуляторы'],
  ['racing', 'Гонки'], ['sports', 'Спорт'], ['platformer', 'Платформеры'], ['puzzle', 'Головоломки'], ['fighting', 'Файтинги'], ['horror', 'Ужасы'],
  ['casual', 'Казуальные'], ['indie', 'Инди'], ['mmo', 'Онлайн (MMO)'], ['other', 'Другое']].map(([id, label]) => ({ id, label }));
const FEATURES_FALLBACK = [{ id: 'single', label: 'Одиночная' }, { id: 'coop', label: 'Кооператив' }, { id: 'multi', label: 'Мультиплеер' }, { id: 'controller', label: 'Геймпад' }];
const GENRE_TITLES = { rpg: 'Ролевые игры (RPG)' };
const genreState = { api: false, enabled: true, canon: CANON_FALLBACK, features: FEATURES_FALLBACK, progress: { state: 'idle', done: 0, total: 0 }, cache: { count: 0, bytes: 0 }, doneUntil: 0, busy: false };

function fmtSize(b) {
  if (!b) return null;
  const gb = b / 1024 ** 3;
  return gb >= 1 ? `${gb.toFixed(1)} ГБ` : `${Math.round(b / 1024 ** 2)} МБ`;
}
function fmtTime(min) {
  if (!min) return null;
  return min < 60 ? `${min} мин` : `${(min / 60).toFixed(min < 600 ? 1 : 0)} ч`;
}
// Подписи состояния и кнопки установки: общие для обычного режима и Big Picture.
const statusText = (g) => (g.installed ? 'Установлена' : g.downloading ? 'Скачивается' : 'Не установлена');
const opensClient = (g) => !!(g.install && g.install.type === 'openClient');
function installLabel(g) {
  const { name } = pinfo(g.platform);
  if (g.downloading) return 'Открыть загрузки Steam';
  return opensClient(g) ? `Открыть ${name} для установки` : `Установить в ${name}`;
}
// Игра та же после обновления библиотеки: по ключу. При установке номер записи Galaxy меняется - тогда по платформе и названию
// (только для пары «не была установлена -> установлена»).
const titleKey = (g) => `${g.platform}:${String(g.title).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()}`;
const awaitedKey = (g) => (g && !g.installed ? titleKey(g) : null);
const sameGame = (list, key, tkey) => list.find((g) => keyOf(g) === key) || (tkey ? list.find((g) => g.installed && titleKey(g) === tkey) : null);

function toast(msg, err = false, quiet = false, ms = 4000) { // quiet: фоновая ошибка, без звука
  if (err && !quiet) GLSound.play('error');
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast${err ? ' err' : ''}`;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.add('hidden'), ms);
}

const ipcMsg = (e) => String((e && e.message) || e).replace(/^Error invoking remote method '[\w-]+': (Error: )?/, '');

// Значок exe (игры «ПК»): только PNG в data:-ссылке, всё остальное игнорируется.
const ICON_RE = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/;
const hasIcon = (g) => typeof g.icon === 'string' && ICON_RE.test(g.icon);
// Заглушка без названия игры (оно всегда показано рядом с обложкой): значок exe, иначе метка платформы.
function coverHtml(g) {
  const ph = !g.cover && hasIcon(g)
    ? `<div class="ph has-icon"><img class="gicon" src="${g.icon}" alt=""></div>`
    : `<div class="ph"><span class="ph-plat">${esc(pinfo(g.platform).short)}</span></div>`;
  if (!g.cover) return ph;
  const fb = g.coverFallback ? ` data-fallback="${esc(g.coverFallback)}"` : '';
  return `${ph}<img src="${esc(g.cover)}"${fb} loading="lazy" alt="">`;
}
// Broken images: try the fallback once, otherwise show the placeholder.
document.addEventListener('error', (e) => {
  const img = e.target;
  if (img.tagName !== 'IMG') return;
  if (img.dataset.fallback) { img.src = img.dataset.fallback; delete img.dataset.fallback; }
  else img.remove();
}, true);

// ---------- Фильтрация, поиск, сортировка ----------
const recentOf = (g) => Math.max(recent[keyOf(g)] || 0, g.lastPlayed || 0);
// Тайбрейк внутри одного ранга: установленные, затем недавно запущенные.
const tiebreak = (a, b) => ((b.installed ? 1 : 0) - (a.installed ? 1 : 0)) || (recentOf(b) - recentOf(a));
const SORTS = {
  title: (a, b) => a.title.localeCompare(b.title, 'ru'),
  platform: (a, b) => a.platform.localeCompare(b.platform) || a.title.localeCompare(b.title, 'ru'),
  size: (a, b) => (b.size || 0) - (a.size || 0),
  playtime: (a, b) => (b.playtime || 0) - (a.playtime || 0),
  recent: (a, b) => recentOf(b) - recentOf(a),
};
const hasQuery = () => state.query.trim() !== '';
const effectiveSort = () => (hasQuery() ? (state.qSort || 'relevance') : state.sort);
const activeCount = () => {
  const f = state.filters;
  return f.platforms.length + f.genres.length + f.features.length + (f.status !== 'all' ? 1 : 0) + (hasQuery() ? 1 : 0);
};

// ---------- Избранное и скрытые ----------
// state.games - всё, что есть (поиск игры по ключу); списки, вкладки, поиск и счётчики берут видимые.
// Массивы запоминаются: GLSearch.indexFor и libStats кешируют по ссылке на массив.
let splitMemo = null;
function splitGames() {
  if (!splitMemo || splitMemo.games !== state.games || splitMemo.hid !== state.marks.hid) {
    splitMemo = { games: state.games, hid: state.marks.hid, ...GLMarks.split(state.games, state.marks) };
  }
  return splitMemo;
}
const visibleGames = () => splitGames().visible;
const hiddenGames = () => splitGames().hidden;
const isFav = (g) => GLMarks.has(state.marks, 'fav', g);
const isHidden = (g) => GLMarks.has(state.marks, 'hid', g);

const favLabel = (g) => (isFav(g) ? '★ Убрать из избранного' : '☆ В избранное');
const hideLabel = (g) => (isHidden(g) ? 'Вернуть в библиотеку' : 'Скрыть');
const HIDDEN_TOAST = 'Игра скрыта. Вернуть: раздел „Скрытые“';
const UNHIDDEN_TOAST = 'Игра возвращена в библиотеку';

// kind: 'fav' | 'hid'. null - отметка не изменилась; saved: false - не записалась (действует до закрытия).
function toggleMark(kind, g) {
  const r = GLMarks.toggle(state.marks, kind, g);
  if (r.full) toast(`Список заполнен: не больше ${GLMarks.LIMIT} игр`, true);
  if (!r.changed) return null;
  state.marks = r.marks;
  GLSound.play(kind === 'fav' && r.on ? 'on' : 'select');
  let saved = true;
  try { localStorage.setItem('marks', GLMarks.serialize(state.marks)); } catch { saved = false; }
  if (!saved) toast('Не удалось сохранить отметку: она действует только до закрытия лаунчера', true);
  return { on: r.on, saved };
}

// Статистика по показываемому набору игр (для чипов и платформ); пересчитывается при смене набора/жанров.
let statsMemo = null;
function libStats() {
  const games = state.filters.status === 'hidden' ? hiddenGames() : visibleGames();
  if (statsMemo && statsMemo.games === games && statsMemo.gver === state.gver) return statsMemo;
  const st = { games, gver: state.gver, platform: {}, genre: {}, feature: {}, hasGenreData: false, hasFeatures: false };
  for (const g of games) {
    st.platform[g.platform] = (st.platform[g.platform] || 0) + 1;
    const gg = Array.isArray(g.genres) ? g.genres : [];
    if (gg.length) st.hasGenreData = true; else st.genre.none = (st.genre.none || 0) + 1;
    for (const x of gg) st.genre[x] = (st.genre[x] || 0) + 1;
    const ff = Array.isArray(g.features) ? g.features : [];
    if (ff.length) st.hasFeatures = true;
    for (const x of ff) st.feature[x] = (st.feature[x] || 0) + 1;
  }
  statsMemo = st;
  return st;
}

// Результат + фасетные счётчики: сколько игр останется при добавлении значения (своя группа не учитывается).
// «Скрытые» - отдельный набор: список и счётчики платформ/жанров берутся из него, остальные статусы - из видимых.
function compute() {
  const f = state.filters;
  const q = state.query.trim();
  const inHidden = f.status === 'hidden';
  let ranges = null;
  const found = (games) => {
    if (!q) return games;
    const hits = GLSearch.search(games, q, { tiebreak });
    if (!ranges) ranges = new Map();
    for (const h of hits) ranges.set(h.game, h.ranges);
    return hits.map((h) => h.game);
  };
  const visible = found(visibleGames());
  const hidden = found(hiddenGames());
  const pl = f.platforms.length ? new Set(f.platforms) : null;
  const fg = f.genres.length ? new Set(f.genres) : null;
  const okPlatform = (g) => !pl || pl.has(g.platform);
  const okGenre = (g) => {
    const gg = Array.isArray(g.genres) ? g.genres : [];
    return !fg || (gg.length ? gg.some((x) => fg.has(x)) : fg.has('none'));
  };
  const okFeature = (g) => !f.features.length || f.features.every((x) => (Array.isArray(g.features) ? g.features : []).includes(x));
  const okStatus = (g) => {
    if (f.status === 'fav') return isFav(g);
    return f.status === 'all' || inHidden || (f.status === 'installed') === !!g.installed;
  };
  const okOther = (g) => okPlatform(g) && okGenre(g) && okFeature(g);
  const facets = { status: { all: 0, installed: 0, notinstalled: 0, fav: 0, hidden: hidden.filter(okOther).length }, platform: {}, genre: {}, feature: {} };
  for (const g of visible) {
    if (!okOther(g)) continue;
    facets.status.all++;
    facets.status[g.installed ? 'installed' : 'notinstalled']++;
    if (isFav(g)) facets.status.fav++;
  }
  const list = [];
  for (const g of inHidden ? hidden : visible) {
    const gg = Array.isArray(g.genres) ? g.genres : [];
    const ff = Array.isArray(g.features) ? g.features : [];
    const okS = okStatus(g);
    const okP = okPlatform(g);
    const okG = okGenre(g);
    const okF = okFeature(g);
    if (okS && okG && okF) facets.platform[g.platform] = (facets.platform[g.platform] || 0) + 1;
    if (okS && okP && okF) {
      if (!gg.length) facets.genre.none = (facets.genre.none || 0) + 1;
      for (const x of gg) facets.genre[x] = (facets.genre[x] || 0) + 1;
    }
    if (okS && okP && okG) for (const x of ff) facets.feature[x] = (facets.feature[x] || 0) + 1;
    if (okS && okP && okG && okF) list.push(g);
  }
  const eff = effectiveSort();
  if (eff !== 'relevance') list.sort(SORTS[eff] || SORTS.title);
  return { list, facets, ranges, q };
}


// ---------- Отрисовка ----------
function renderSidebar(c) {
  const fs = c.facets.status;
  $('#cAll').textContent = fs.all;
  $('#cInstalled').textContent = fs.installed;
  $('#cNot').textContent = fs.notinstalled;
  $('#cFav').textContent = fs.fav;
  $('#cHid').textContent = fs.hidden;
  $('#navHid').classList.toggle('hidden', !hiddenGames().length && state.filters.status !== 'hidden');
  document.querySelectorAll('#statusFilters .nav-item').forEach((b) => {
    const on = b.dataset.status === state.filters.status;
    b.classList.toggle('active', on);
    b.dataset.fk = `status:${b.dataset.status}`;
  });
  const lib = libStats();
  const sel = new Set(state.filters.platforms);
  // выбранная платформа остаётся в списке, даже если её игр в наборе нет: иначе фильтр нечем снять
  const order = Object.keys(PLATFORMS).filter((p) => lib.platform[p] || sel.has(p)).concat(Object.keys(lib.platform).filter((p) => !PLATFORMS[p]));
  $('#platformFilters').innerHTML = order.map((p) =>
    `<button class="nav-item check-item${sel.has(p) ? ' active' : ''}" role="checkbox" aria-checked="${sel.has(p)}" data-platform="${esc(p)}" data-fk="platform:${esc(p)}">
       <span class="box" aria-hidden="true"></span>
       <span class="dot" style="--c: var(--${esc(p)}, #999)"></span>${esc(pinfo(p).name)}
       <span class="count">${c.facets.platform[p] || 0}</span>
     </button>`).join('') || (state.games.length ? '' : '<div class="scan-info">Пока ничего не найдено</div>');
  $('#scanInfo').textContent = state.scannedAt ? `Обновлено ${new Date(state.scannedAt).toLocaleString('ru-RU')}` : '';
}

function renderNotes() {
  $('#notes').innerHTML = state.notes
    .filter((n) => !state.dismissed.has(n.text))
    .map((n) => `<div class="note"><b>${esc(pinfo(n.platform).name)}:</b> ${esc(n.text)}<button data-dismiss="${esc(n.text)}" title="Скрыть">✕</button></div>`)
    .join('');
}

function chipHtml(group, id, label, n, on, cls = '') {
  const zero = n === 0 && !on;
  const full = group === 'genre' && GENRE_TITLES[id] ? GENRE_TITLES[id] : '';
  const title = zero ? 'Нет игр при текущих фильтрах' : full;
  const aria = `${full || label}, ${n} ${plural(n, 'игра', 'игры', 'игр')}, фильтр ${on ? 'включён' : 'выключен'}`;
  return `<button type="button" class="chip${zero ? ' zero' : ''}${cls}" data-group="${group}" data-id="${esc(id)}" data-fk="${group}:${esc(id)}" aria-pressed="${on}" aria-label="${esc(aria)}"${title ? ` title="${esc(title)}"` : ''}><span class="chip-l">${esc(label)}</span> <span class="chip-n">${n}</span></button>`;
}

function renderFilterbar(c) {
  const bar = $('#filterBar');
  const lib = libStats();
  const f = state.filters;
  const loading = genreState.progress.state === 'running';
  if (!lib.hasGenreData && !f.genres.length && !f.features.length) {
    // Жанров нет совсем: при идущей загрузке — одна строка, иначе панель скрыта целиком (AC22).
    if (loading && genreState.api && state.games.length) {
      bar.classList.remove('hidden');
      bar.innerHTML = `<div class="fb-loading"><span class="spinner"></span>Жанры загружаются: ${genreState.progress.done} из ${genreState.progress.total}. Фильтры появятся, как только будут данные.</div>`;
    } else { bar.classList.add('hidden'); bar.innerHTML = ''; }
    return;
  }
  const selG = new Set(f.genres);
  const gChips = [];
  for (const g of genreState.canon) {
    if ((lib.genre[g.id] || 0) > 0 || selG.has(g.id)) gChips.push(chipHtml('genre', g.id, g.label, c.facets.genre[g.id] || 0, selG.has(g.id)));
  }
  if (selG.has('none') || (lib.hasGenreData && (lib.genre.none || 0) > 0)) gChips.push(chipHtml('genre', 'none', 'Без жанра', c.facets.genre.none || 0, selG.has('none'), ' none'));
  const selF = new Set(f.features);
  const fChips = [];
  for (const g of genreState.features) {
    if ((lib.feature[g.id] || 0) > 0 || selF.has(g.id)) fChips.push(chipHtml('feature', g.id, g.label, c.facets.feature[g.id] || 0, selF.has(g.id)));
  }
  let html = '';
  if (gChips.length) {
    html += `<div class="fb-group" data-group="genres" role="group" aria-labelledby="fbLabelG"><span class="fb-label" id="fbLabelG">Жанры</span>
      <div class="fb-chips collapsed">${gChips.join('')}${loading ? '<span class="fb-more-loading">ещё загружаются…</span>' : ''}</div>
      <button type="button" class="chip chip-more hidden" data-fk="more" aria-expanded="false"></button></div>`;
  }
  if (fChips.length) {
    html += `<div class="fb-group" data-group="features" role="group" aria-labelledby="fbLabelF"><span class="fb-label" id="fbLabelF" title="Выбранные режимы действуют вместе (И)">Режим</span>
      <div class="fb-chips">${fChips.join('')}</div></div>`;
  }
  bar.classList.toggle('hidden', !html);
  bar.innerHTML = html;
  fitGenreChips();
}

// Сворачивание жанров в 2 строки (1 при малой высоте окна): скрытое уходит за «Ещё +N».
function fitGenreChips() {
  const box = document.querySelector('#filterBar [data-group="genres"] .fb-chips');
  if (!box) return;
  const more = document.querySelector('#filterBar .chip-more');
  const chips = [...box.querySelectorAll('.chip')];
  box.classList.add('collapsed');
  const H = box.clientHeight;
  const hiddenChips = chips.filter((ch) => ch.offsetTop + ch.offsetHeight > H + 1);
  if (hiddenChips.some((ch) => ch.getAttribute('aria-pressed') === 'true') && !state.fbExpanded) state.fbExpanded = true;
  if (state.fbExpanded) box.classList.remove('collapsed');
  else hiddenChips.forEach((ch) => { ch.tabIndex = -1; });
  more.classList.toggle('hidden', !hiddenChips.length);
  more.setAttribute('aria-expanded', String(state.fbExpanded));
  more.textContent = state.fbExpanded ? 'Свернуть ▴' : `Ещё +${hiddenChips.length} ▾`;
}

// Счётчик для скринридера обновляем не чаще раза в 400 мс.
const live = { t: 0, pending: null, last: 0 };
function announce(text) {
  const el = $('#resultLive');
  const now = Date.now();
  if (now - live.last >= 400) { el.textContent = text; live.last = now; live.pending = null; return; }
  live.pending = text;
  if (!live.t) live.t = setTimeout(() => { live.t = 0; if (live.pending != null) { el.textContent = live.pending; live.last = Date.now(); live.pending = null; } }, 400);
}

function renderResultbar(c) {
  const n = activeCount();
  const active = n > 0;
  $('#resultBar').classList.toggle('idle', !active);
  const total = libStats().games.length;
  $('#resultCount').innerHTML = active ? `Найдено: <b>${c.list.length}</b> из ${total}` : '';
  if (active) announce(`Найдено: ${c.list.length} из ${total}`);
  const first = c.list[0];
  const enter = $('#resultEnter');
  if (c.q && first) enter.textContent = `↵ ${first.installed && first.launch ? 'запустить' : 'открыть'}: ${first.title}`;
  else enter.textContent = '';
  const rb = $('#btnResetFilters');
  rb.classList.toggle('hidden', !n);
  rb.textContent = `Сбросить (${n})`;
}

function nameHtml(title, ranges) {
  if (!ranges || !ranges.length) return esc(title);
  const rs = ranges.map((r) => [Math.max(0, r[0] | 0), Math.min(title.length, r[1] | 0)]).filter((r) => r[1] > r[0]).sort((a, b) => a[0] - b[0]);
  let out = ''; let pos = 0;
  for (const [a, b] of rs) {
    if (b <= pos) continue;
    const s = Math.max(a, pos);
    out += `${esc(title.slice(pos, s))}<mark class="hl">${esc(title.slice(s, b))}</mark>`;
    pos = b;
  }
  return out + esc(title.slice(pos));
}

function cardHtml(g, i, rg) { // i и rg задают начальные значения; при повторном использовании карточки обновляются в appendCards
  const p = pinfo(g.platform);
  const sub = [p.name, statusText(g).toLowerCase(), fmtSize(g.size), fmtTime(g.playtime)].filter(Boolean).join(' · ');
  const aria = `${g.title}, ${p.name}, ${statusText(g).toLowerCase()}`;
  return `<div class="card${g.installed ? '' : ' not-installed'}" data-i="${i}" data-key="${esc(keyOf(g))}" role="button" tabindex="${i === 0 ? 0 : -1}" aria-label="${esc(aria)}" style="--c: var(--${esc(g.platform)}, #999)">
      <div class="cover">${coverHtml(g)}
        <span class="pbadge">${esc(p.short)}</span>
        ${g.installed ? '<span class="ibadge" title="Установлена"></span>' : ''}
        ${g.downloading ? '<span class="dbadge" aria-hidden="true">Скачивается</span>' : ''}
        ${g.installed && g.launch ? '<div class="play-overlay"><button class="btn play" data-play tabindex="-1">▶ Играть</button></div>' : ''}
      </div>
      <div class="name" title="${esc(g.title)}">${nameHtml(g.title, rg && rg.get(g))}</div>
      <div class="sub">${esc(sub)}</div>
    </div>`;
}

// Карточки переиспользуются: WeakMap игра -> DOM-элемент. При новом наборе игр (пересканирование) старые элементы уходят вместе с объектами.
// При вводе символа меняются только порядок, номер, подсветка названия; элементы вне выдачи просто отсоединяются.
const FIRST_CHUNK = 60; const CHUNK = 200;
const cardCache = new WeakMap();
let gridToken = 0;
const cardTpl = document.createElement('template');
function cardEls(games) {
  const missing = games.filter((g) => !cardCache.has(g));
  if (missing.length) {
    cardTpl.innerHTML = missing.map((g) => cardHtml(g, 0, null)).join('');
    const els = cardTpl.content.children;
    missing.forEach((g, k) => { els[k]._nh = nameHtml(g.title, null); cardCache.set(g, els[k]); }); // _nh = то, что уже записано в .name (без подсветки)
  }
  return games.map((g) => cardCache.get(g));
}
// Значок ★ и aria-label на переиспользуемой карточке: отметка могла измениться после её создания.
function syncFav(el, g) {
  const fav = isFav(g);
  if (!!el._fav === fav) return;
  el._fav = fav;
  if (fav) {
    el.querySelector('.cover').insertAdjacentHTML('beforeend', '<span class="fbadge" title="В избранном" aria-hidden="true">★</span>');
    el.setAttribute('aria-label', `${el.getAttribute('aria-label')}, в избранном`);
  } else {
    el.querySelector('.fbadge').remove();
    el.setAttribute('aria-label', el.getAttribute('aria-label').replace(/, в избранном$/, ''));
  }
}
function appendCards(grid, n) {
  const list = grid._list;
  const from = grid._n;
  const to = Math.min(list.length, from + n);
  if (to <= from) return;
  const els = cardEls(list.slice(from, to));
  const frag = document.createDocumentFragment();
  for (let k = 0; k < els.length; k++) {
    const i = from + k; const el = els[k]; const g = list[i];
    el.dataset.i = i;
    el.tabIndex = i === 0 ? 0 : -1;
    const html = nameHtml(g.title, grid._rg && grid._rg.get(g));
    if (el._nh !== html) { el.querySelector('.name').innerHTML = html; el._nh = html; }
    syncFav(el, g);
    frag.appendChild(el);
  }
  grid.appendChild(frag);
  grid._n = to;
}
// Дорисовать карточки до индекса i включительно (фокус, End/PgDn).
function ensureCards(i) {
  const grid = $('#grid');
  if (i >= grid._n) appendCards(grid, i + 1 - grid._n);
}

function renderGrid(c) {
  const grid = $('#grid');
  const list = c.list;
  // Сначала все чтения геометрии: после смены класса они вызвали бы пересчёт стилей и раскладки по всем карточкам старой выдачи.
  const act = document.activeElement;
  const keepCard = act && grid.contains(act) ? act.closest('.card') : null;
  const keepKey = keepCard ? keepCard.dataset.key : null;
  const keepAt = keepCard ? Number(keepCard.dataset.i) : 0;
  const keepGame = keepCard && grid._list ? grid._list[keepAt] : null;
  const scroll = grid.scrollTop;
  // Сколько карточек нужно сразу: первая порция, при прокрутке - чтобы покрыть прежнее положение, при фокусе - до сфокусированной.
  let need = FIRST_CHUNK;
  const first = grid.firstElementChild;
  if (scroll > 0 && first) {
    const h = first.offsetHeight || 1;
    need = Math.max(need, (Math.ceil((scroll + grid.clientHeight) / h) + 1) * gridCols());
  }
  const token = ++gridToken;
  grid._list = list; grid._rg = c.ranges; grid._n = 0;
  grid.replaceChildren(); // старые карточки уходят до смены класса: стили пересчитываются только для новых
  grid.className = `grid${state.view === 'list' ? ' list' : ''}${c.q ? ' searching' : ''}`;
  $('#viewGrid').classList.toggle('active', state.view === 'grid');
  $('#viewList').classList.toggle('active', state.view === 'list');
  let keepIdx = -1;
  if (keepKey) {
    const same = sameGame(list, keepKey, awaitedKey(keepGame));
    // игра ушла из выдачи (например, установилась при фильтре «Не установленные»): фокус достаётся соседней
    keepIdx = same ? list.indexOf(same) : Math.min(keepAt, list.length - 1);
    if (keepIdx >= 0) need = Math.max(need, keepIdx + 1);
  }
  appendCards(grid, need);
  if (grid._n < list.length) {
    const more = () => {
      if (token !== gridToken || grid._n >= list.length) return;
      appendCards(grid, CHUNK);
      if (grid._n < list.length) setTimeout(more, 0);
    };
    setTimeout(more, 0);
  }
  if (scroll) grid.scrollTop = scroll;
  if (keepIdx >= 0) focusCard(keepIdx, false);
  renderEmpty(c);
}

function activeChips(c) {
  const f = state.filters;
  const out = [];
  if (c.q) out.push({ rm: 'q', label: `Запрос: ${c.q}` });
  if (f.status !== 'all') out.push({ rm: 'status', label: STATUS_LABEL[f.status] });
  for (const p of f.platforms) out.push({ rm: `platform:${p}`, label: pinfo(p).name });
  for (const g of f.genres) out.push({ rm: `genre:${g}`, label: g === 'none' ? 'Без жанра' : (genreState.canon.find((x) => x.id === g) || { label: g }).label });
  for (const g of f.features) out.push({ rm: `feature:${g}`, label: (genreState.features.find((x) => x.id === g) || { label: g }).label });
  return out;
}

function renderEmpty(c) {
  const empty = $('#empty');
  const show = c.list.length === 0;
  empty.classList.toggle('hidden', !show);
  if (!show) return;
  if (!state.games.length) {
    empty.innerHTML = 'Библиотека пуста. Нажмите <b>⟳ Обновить</b>, чтобы найти игры на компьютере, и загляните в <b>⚙ Настройки</b>, чтобы подключить аккаунты Steam и Epic.';
    return;
  }
  const f = state.filters;
  const hasF = f.status !== 'all' || f.platforms.length || f.genres.length || f.features.length;
  const layout = 'Проверьте раскладку или попробуйте часть названия.';
  let title; let hint; let actions = '';
  if (f.status === 'fav' && !visibleGames().some(isFav)) {
    title = 'В избранном пока пусто'; hint = 'Откройте карточку игры и нажмите «☆ В избранное».';
  } else if (f.status === 'hidden' && !hiddenGames().length) {
    title = 'Скрытых игр нет'; hint = 'Скрыть игру можно в её карточке.';
  } else if (f.status !== 'hidden' && !visibleGames().length) {
    title = 'Все игры скрыты'; hint = 'Вернуть игру можно в разделе «Скрытые».';
  } else if (c.q && !hasF) {
    title = `Ничего не найдено по запросу «${c.q}»`; hint = layout;
    actions = '<button type="button" class="btn" id="emptyClearQ">Очистить поиск</button>';
  } else if (!c.q) {
    title = 'Нет игр, подходящих под выбранные фильтры'; hint = 'Снимите один из фильтров или сбросьте все.';
  } else {
    title = 'Ничего не найдено'; hint = `Нет игр по запросу «${c.q}» с выбранными фильтрами. ${layout}`;
  }
  if (hasF) actions = '<button type="button" class="btn primary" id="emptyResetAll">Сбросить всё</button>';
  const chips = hasF ? activeChips(c).map((a) => `<button type="button" class="chip removable" data-rm="${esc(a.rm)}" aria-label="${esc(`Снять фильтр: ${a.label}`)}">${esc(a.label)} ✕</button>`).join('') : '';
  empty.innerHTML = `<div class="empty-title">${esc(title)}</div><div class="empty-hint">${esc(hint)}</div>${chips ? `<div class="empty-chips">${chips}</div>` : ''}<div class="empty-actions">${actions}</div>`;
}

function syncSearchUi() {
  document.querySelector('.search-box').classList.toggle('has-text', $('#search').value !== '');
  const sel = $('#sort');
  const rel = sel.querySelector('option[value="relevance"]');
  rel.hidden = !hasQuery(); rel.disabled = !hasQuery();
  sel.value = effectiveSort();
}

// chromeOnly: обновить только сайдбар, панель фильтров и строку результатов (счётчики), сетку не трогать.
function render(chromeOnly) {
  const keepFk = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.fk : null;
  const c = compute();
  renderSidebar(c); renderFilterbar(c); renderResultbar(c);
  if (!chromeOnly) { renderGrid(c); syncSearchUi(); }
  if (keepFk && (!document.activeElement || document.activeElement === document.body)) {
    const el = [...document.querySelectorAll('[data-fk]')].find((x) => x.dataset.fk === keepFk);
    if (el) el.focus();
  }
}
// Пересчёт не чаще раза за кадр (быстрый набор не создаёт очередь перерисовок).
let rafId = 0;
function scheduleRender() {
  if (rafId) return;
  rafId = requestAnimationFrame(() => { rafId = 0; render(); });
}
// Если отрисовка отложена до следующего кадра, выполнить её сейчас: Enter и ↓ должны видеть выдачу по тому, что уже в поле.
function flushPendingRender() {
  if (!rafId) return;
  cancelAnimationFrame(rafId); rafId = 0;
  render();
}
function renderAll() { render(); renderNotes(); }

// Roving tabindex и перемещение фокуса по карточкам.
function focusCard(i, scrollIntoView = true) {
  const grid = $('#grid');
  if (!grid._list.length) return;
  i = Math.max(0, Math.min(grid._list.length - 1, i));
  ensureCards(i);
  const prev = grid.querySelector('.card[tabindex="0"]');
  if (prev) prev.tabIndex = -1;
  const card = grid.children[i];
  if (!card) return;
  card.tabIndex = 0;
  card.focus({ preventScroll: true });
  if (scrollIntoView) card.scrollIntoView({ block: 'nearest' });
}
function gridCols() {
  const cs = $('#grid').children;
  if (state.view === 'list' || !cs.length) return 1;
  const top = cs[0].offsetTop; let n = 0;
  for (const c of cs) { if (c.offsetTop !== top) break; n++; }
  return Math.max(1, n);
}

// Enter в поле и на карточке: установленная с launch запускается, иначе открывается карточка.
function activate(g) {
  if (g.installed && g.launch) run(g, 'launch'); else openDetail(g);
}


// Запасной запуск exe показываем, только если основной запуск — через клиент платформы (url или GOG Galaxy), а не прямой exe.
const hasExeFallback = (g) => !!(g.installed && g.launch && g.launch.type !== 'exe' && g.launchExeFallback);

// kind: 'launch' | 'launchExe' | 'install' | 'folder' | 'store'. Само действие main берёт из своей копии библиотеки.
// main отвечает { ok: true, duplicate? } или { ok: false, code, message } (ожидаемые ошибки — объектом, не исключением).
const runPending = new Set(); // ключи игр, по которым запрос run ещё без ответа (повторное нажатие не шлёт второй run)
async function run(g, kind) {
  const key = keyOf(g);
  const isGame = kind === 'launch' || kind === 'launchExe';
  if (isGame && runPending.has(key)) return;
  if (isGame) {
    runPending.add(key);
    GLSound.play('launch');
    if (typeof bp !== 'undefined' && bp.active) bpLaunchShow(g); // индикатор сразу, не дожидаясь ответа main (AC-10)
  }
  let res;
  try {
    res = await window.api.run({ key, kind });
  } catch (e) {
    res = { ok: false, code: 'FAILED', message: ipcMsg(e) };
  } finally {
    runPending.delete(key);
  }
  const inBp = typeof bp !== 'undefined' && bp.active;
  if (res && res.ok === false) {
    const msg = res.message || (isGame ? 'Не удалось запустить игру.' : 'Не удалось выполнить действие.');
    if (inBp) bpLaunchError(g, kind, msg); else toast(msg, true);
    return;
  }
  if (isGame) {
    if (res && res.duplicate) { // игра уже запускается: оверлей не нужен, но молча не игнорируем
      if (inBp) bpLaunchDuplicate(key);
      toast('Игра уже запускается');
      return;
    }
    recent[key] = Date.now();
    localStorage.setItem('recent', JSON.stringify(recent));
    if (!inBp) toast(`Запускаю «${g.title}»…`);
  }
  // Клиент открыт без указания игры: подсказываем, что сделать в нём.
  if (kind === 'install' && opensClient(g) && !(res && res.duplicate)) toast(`Найдите «${g.title}» в ${pinfo(g.platform).name} и нажмите «Установить»`, false, false, 10000);
}

let detailOpener = null; // ключ карточки, с которой открыли подробности (для возврата фокуса)
let detailIndex = 0; // её место в сетке: если карточка ушла из списка, фокус достаётся соседней
function openDetail(g, refresh = false) { // refresh: перерисовать уже открытую карточку, сохранив фокус
  const act = document.activeElement;
  const keepAct = refresh && act && $('#dActions').contains(act) ? act.dataset.act : null;
  if (!refresh) {
    const op = act && act.closest ? act.closest('.card') : null;
    detailOpener = op ? op.dataset.key : null;
    detailIndex = op ? Number(op.dataset.i) : 0;
  }
  $('#detail').dataset.key = keyOf(g);
  const p = pinfo(g.platform);
  $('#dCover').innerHTML = coverHtml(g);
  $('#dTitle').textContent = g.title;
  $('#dBadges').innerHTML = `<span class="tag" style="--c: var(--${esc(g.platform)})">${esc(p.name)}</span>
    <span class="tag ${g.installed ? 'ok' : g.downloading ? 'busy' : ''}">${statusText(g)}</span>`;
  const meta = [
    ['Размер', fmtSize(g.size)],
    ['Время в игре', fmtTime(g.playtime)],
    ['Последний запуск', g.lastPlayed || recent[keyOf(g)] ? new Date(Math.max(g.lastPlayed || 0, recent[keyOf(g)] || 0)).toLocaleDateString('ru-RU') : null],
    ['Папка', g.installPath],
    ['ID', g.platform === 'pc' ? null : g.id], // у игр «ПК» это внутренний хэш
  ].filter(([, v]) => v);
  $('#dMeta').innerHTML = meta.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');

  const acts = [];
  if (g.installed && g.launch) acts.push(['▶ Играть', 'btn play', 'launch']);
  if (hasExeFallback(g)) acts.push(['Запустить напрямую (exe)', 'btn', 'launchExe']);
  if (!g.installed && g.install) acts.push([installLabel(g), 'btn primary', 'install']);
  if (g.installPath) acts.push(['Открыть папку', 'btn', 'folder']);
  if (g.store) acts.push(['Страница в магазине', 'btn', 'store']);
  const box = $('#dActions');
  box.innerHTML = '';
  for (const [label, cls, kind] of acts) {
    const b = document.createElement('button');
    b.className = cls;
    b.textContent = label;
    b.dataset.act = kind;
    b.onclick = () => run(g, kind);
    box.appendChild(b);
  }
  const extra = typeof pcActions === 'function' ? pcActions(g) : [];
  for (const x of extra) {
    const b = document.createElement('button');
    b.className = 'btn';
    b.textContent = x.label;
    b.dataset.act = x.act;
    b.onclick = () => PC_DIALOGS[x.act](g);
    box.appendChild(b);
  }
  if (!acts.length && !extra.length) box.innerHTML = `<span class="muted">Откройте ${esc(p.name)}, чтобы установить игру.</span>`;
  const marks = [['fav', favLabel(g)]];
  if (g.platform !== 'pc') marks.push(['mark-hide', hideLabel(g)]);
  for (const [act, label] of marks) {
    const b = document.createElement('button');
    b.className = 'btn';
    b.textContent = label;
    b.dataset.act = act;
    b.onclick = () => markFromDetail(act === 'fav' ? 'fav' : 'hid', g);
    box.appendChild(b);
  }
  if (typeof stDetailButton === 'function') stDetailButton(g, box);
  if (refresh) {
    const b = keepAct && (box.querySelector(`[data-act="${keepAct}"]`) || box.querySelector('button')); // кнопки могло не стать
    if (b) b.focus();
    return;
  }
  showModal($('#detail'), box.querySelector('button') || $('#detail .close'));
}

// «Избранное» оставляет карточку открытой (фокус на той же кнопке), «Скрыть»/«Вернуть» закрывают её.
function markFromDetail(kind, g) {
  const r = toggleMark(kind, g);
  if (!r) return;
  render();
  if (kind === 'fav') { openDetail(g, true); return; }
  closeModal($('#detail'));
  if (r.saved) toast(r.on ? HIDDEN_TOAST : UNHIDDEN_TOAST);
}

let installedSeq = 0; // пришло «Игра установлена»: итог сканирования не должен затереть это сообщение
function onGamesInstalled(p) {
  const titles = p && Array.isArray(p.titles) ? p.titles.filter((t) => typeof t === 'string') : [];
  if (!titles.length) return;
  installedSeq++;
  toast(titles.map((t) => `Игра «${t}» установлена`).join('\n'), false, false, 6000);
}
if (window.api.onGameInstalled) window.api.onGameInstalled(onGamesInstalled);

async function scan(silent = false) { // silent: фоновый скан при старте без тоста с итогом
  const seq = installedSeq;
  $('#btnScan').disabled = true;
  $('#progress').classList.remove('hidden');
  $('#progressText').textContent = 'Сканирую…';
  try {
    applyLibrary(await window.api.scan());
    if (!silent) GLSound.play('done');
    if (!silent && seq === installedSeq) toast(`Найдено игр: ${visibleGames().length}, установлено: ${visibleGames().filter((g) => g.installed).length}`);
  } catch (e) {
    toast(`Ошибка сканирования: ${e.message || e}`, true, silent);
  } finally {
    $('#btnScan').disabled = false;
    $('#progress').classList.add('hidden');
  }
}

function applyLibrary(lib) {
  if (!lib) return;
  const snap = typeof bp !== 'undefined' && bp.active ? bpSnapshot() : null; // вкладка и фокус до пересканирования
  const openKey = $('#detail').classList.contains('hidden') ? null : $('#detail').dataset.key;
  const openGame = openKey && state.games.find((g) => keyOf(g) === openKey);
  state.games = lib.games || [];
  state.notes = lib.notes || [];
  state.scannedAt = lib.scannedAt;
  state.loaded = true;
  if (lib.detectedSteamId) $('#sSteamId').placeholder = lib.detectedSteamId;
  renderAll();
  if (snap) bpAfterLibrary(snap);
  if (openGame && openGame.platform !== 'pc') refreshDetail(openGame); // игры «ПК» обновляет pcAfterLibrary
  if (typeof pcAfterLibrary === 'function') pcAfterLibrary();
  warmSearchIndex();
}
// Открытая карточка после обновления библиотеки: новые кнопки и статус, фокус остаётся в ней.
function refreshDetail(old) {
  if ($('#detail').classList.contains('hidden')) return;
  const g = sameGame(state.games, keyOf(old), awaitedKey(old));
  if (!g) return; // игры больше нет в библиотеке: решит pcAfterLibrary
  if (detailOpener === keyOf(old)) detailOpener = keyOf(g);
  openDetail(g, true);
}
// Индекс поиска строим в простое: первый символ запроса не платит за его построение.
let warmT = 0;
function warmSearchIndex() {
  const games = visibleGames();
  const run = () => { try { if (games === visibleGames() && games.length) GLSearch.indexFor(games); } catch { /* индекс построится при первом запросе */ } };
  clearTimeout(warmT);
  if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 1500 });
  else warmT = setTimeout(run, 50);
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
const autostartState = { enabled: false, supported: true, portable: false, blockedBySystem: false, retargeted: false, loaded: false, busy: false };
const AUTOSTART_HINT = 'При включённом автозапуске закрытие окна сворачивает лаунчер в трей; выйти можно из меню значка в трее.';
const AUTOSTART_BLOCKED_HINT = 'Windows отключила автозапуск: включите его в Диспетчере задач (вкладка «Автозагрузка») или переключите здесь заново.';
const AUTOSTART_BLOCKED_TOAST = 'Windows отключила автозапуск: включите в Диспетчере задач';
const AUTOSTART_RETARGETED_TOAST = 'Автозапуск перенастроен на этот файл';
function renderAutostart() {
  const a = autostartState;
  $('#sAutostart').checked = a.enabled;
  $('#sAutostart').disabled = !a.supported || a.busy;
  $('#autostartPortable').classList.toggle('hidden', !a.portable);
  $('#autostartHint').textContent = !a.supported ? 'Автозапуск доступен только в Windows.' : a.blockedBySystem ? AUTOSTART_BLOCKED_HINT : AUTOSTART_HINT;
}
let retargetedShown = false;
async function loadAutostart() {
  if (!window.api.getAutostart) return;
  try { Object.assign(autostartState, await window.api.getAutostart(), { loaded: true }); } catch { /* ignore */ }
  renderAutostart();
  if (autostartState.retargeted && !retargetedShown) { retargetedShown = true; toast(AUTOSTART_RETARGETED_TOAST); } // один раз за запуск
}
async function changeAutostart(enabled) {
  if (autostartState.busy) return; // пока идёт предыдущий вызов — переключатель заблокирован
  autostartState.busy = true;
  renderAutostart();
  try {
    Object.assign(autostartState, await window.api.setAutostart({ enabled }), { loaded: true });
    if (enabled && autostartState.blockedBySystem) toast(AUTOSTART_BLOCKED_TOAST, true);
    else if (enabled && !autostartState.enabled) toast('Не удалось включить автозапуск', true);
  } catch (e) {
    toast(ipcMsg(e), true);
  }
  autostartState.busy = false;
  renderAutostart();
}
$('#sAutostart').onchange = (e) => changeAutostart(e.target.checked);

// Вызов удержанием Start (ADR 0005): применяется сразу, без «Сохранить».
const padHotkeyState = { enabled: false, available: null, loaded: false, busy: false };
const PAD_HOTKEY_HINT = 'Работает, пока лаунчер запущен (при включённом автозапуске крестик сворачивает его в трей). Только Xbox-совместимые геймпады (XInput).';
const PAD_HOTKEY_UNAVAILABLE = 'Недоступно на этом компьютере';
function renderPadHotkey() {
  const p = padHotkeyState;
  const off = p.available === false;
  $('#sPadHotkey').checked = p.enabled && !off;
  $('#sPadHotkey').disabled = off || !p.loaded || p.busy;
  $('#padHotkeyHint').textContent = off ? PAD_HOTKEY_UNAVAILABLE : PAD_HOTKEY_HINT;
}
async function loadPadHotkey() {
  if (!window.api.getPadHotkey) return;
  $('#padHotkeyBlock').classList.remove('hidden');
  try { Object.assign(padHotkeyState, await window.api.getPadHotkey(), { loaded: true }); } catch { /* переключатель останется неактивным */ }
  renderPadHotkey();
}
async function changePadHotkey(enabled) {
  if (padHotkeyState.busy) return;
  padHotkeyState.busy = true;
  renderPadHotkey();
  try {
    Object.assign(padHotkeyState, await window.api.setPadHotkey({ enabled }));
  } catch (e) {
    toast(ipcMsg(e), true);
  }
  padHotkeyState.busy = false;
  renderPadHotkey();
}
$('#sPadHotkey').onchange = (e) => changePadHotkey(e.target.checked);

// ---------- О программе: версия и страница релизов (фоновых обращений к сети нет) ----------
async function loadAppInfo() {
  let v = '—';
  if (typeof window.api.getAppInfo === 'function') {
    try { const i = await window.api.getAppInfo(); if (i && i.version) v = String(i.version); } catch { /* ignore */ }
  }
  $('#aVersion').textContent = v;
  $('#btnReleases').classList.toggle('hidden', typeof window.api.openReleases !== 'function');
}
$('#btnReleases').onclick = async () => {
  try { await window.api.openReleases(); } catch (e) { toast(ipcMsg(e), true); }
};

// ---------- Связь: Discord, Telegram, WhatsApp (общее для обоих режимов) ----------
// Значки: Simple Icons (CC0), цвет бренда. Адреса знает только main.
const MESSENGERS = [
  { id: 'discord', name: 'Discord', color: '#5865F2', path: 'M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189Z' },
  { id: 'telegram', name: 'Telegram', color: '#26A5E4', path: 'M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z' },
  { id: 'whatsapp', name: 'WhatsApp', color: '#25D366', path: 'M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z' },
];
const messengerIcon = (m) => `<svg class="m-icon" viewBox="0 0 24 24" fill="${m.color}" aria-hidden="true" focusable="false"><path d="${m.path}"/></svg>`;
const messengerBusy = new Set();
async function openMessenger(id) {
  const m = MESSENGERS.find((x) => x.id === id);
  if (!m || messengerBusy.has(id)) return;
  messengerBusy.add(id);
  try {
    const r = await window.api.openMessenger(id);
    if (!r.ok) toast(r.message, true);
    else if (r.target === 'web') toast(r.appFailed ? `Не удалось открыть приложение ${m.name}, открываю в браузере` : `${m.name} не установлен, открываю в браузере`);
  } catch (e) {
    toast(ipcMsg(e), true);
  } finally {
    messengerBusy.delete(id);
  }
}
if (typeof window.api.openMessenger === 'function') {
  $('#messengers').innerHTML = MESSENGERS.map((m) => `<button type="button" class="messenger" data-messenger="${m.id}" title="Открыть ${m.name}">${messengerIcon(m)}<span>${m.name}</span></button>`).join('');
  $('#messengerBlock').classList.remove('hidden');
  $('#messengers').onclick = (e) => {
    const b = e.target.closest('[data-messenger]');
    if (b) openMessenger(b.dataset.messenger);
  };
}

// ---------- Пометка Windows «файл из интернета» (Zone.Identifier): снимается только по кнопке, только с файла лаунчера ----------
const unblockState = { supported: false, marked: false, busy: false, result: null };
function renderUnblock() {
  const u = unblockState;
  $('#unblockBlock').classList.toggle('hidden', !u.supported);
  $('#unblockStatus').textContent = u.marked ? 'Файл помечен как скачанный из интернета' : 'Пометки нет';
  $('#btnUnblock').disabled = u.busy || !u.marked;
  const r = $('#unblockResult');
  r.textContent = u.result ? u.result.text : '';
  r.classList.toggle('err', !!(u.result && u.result.err));
  r.classList.toggle('hidden', !u.result);
}
async function loadUnblock() {
  if (typeof window.api.getUnblockState !== 'function') { unblockState.supported = false; renderUnblock(); return; }
  try {
    const s = await window.api.getUnblockState();
    Object.assign(unblockState, { supported: !!(s && s.supported), marked: !!(s && s.marked) });
  } catch { unblockState.supported = false; }
  renderUnblock();
}
$('#btnUnblock').onclick = async () => {
  if (unblockState.busy || typeof window.api.unblockSelf !== 'function') return;
  unblockState.busy = true; unblockState.result = null; renderUnblock();
  try {
    const r = await window.api.unblockSelf();
    if (r && r.ok) unblockState.result = { text: 'Готово: пометка снята.' };
    else unblockState.result = { text: (r && r.message) || 'Не удалось снять пометку. Свойства файла → Разблокировать.', err: true };
  } catch (e) {
    unblockState.result = { text: ipcMsg(e), err: true };
  }
  unblockState.busy = false;
  await loadUnblock();
};

// ---------- Жанры: состояние из main (get-genres-state, события genres-progress / genres-updated) ----------
const fmtBytes = (b) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1).replace('.', ',')} МБ` : `${Math.max(b > 0 ? 1 : 0, Math.round(b / 1024))} КБ`);
const validId = (x) => typeof x === 'string' && x.length > 0 && x.length <= 40;

function renderGenreProgress() {
  const p = genreState.progress;
  const box = $('#genreProgress');
  let text = null; let bar = false; let striped = false; let title = '';
  if (genreState.api && genreState.enabled) {
    if (p.state === 'running') { text = `Жанры: ${p.done} из ${p.total}`; bar = true; }
    else if (p.state === 'paused') { text = 'Жанры: пауза'; bar = true; striped = true; title = 'Steam временно ограничил запросы. Загрузка продолжится позже.'; }
    else if (p.state === 'offline') { text = 'Жанры: нет сети'; title = 'Загрузка продолжится при следующем запуске.'; }
    else if (p.state === 'done' && Date.now() < genreState.doneUntil) text = 'Жанры загружены';
  }
  box.classList.toggle('hidden', text === null);
  if (text === null) return;
  box.title = title;
  box.querySelector('.gp-text').textContent = text;
  const barEl = box.querySelector('.gp-bar');
  barEl.classList.toggle('hidden', !bar);
  barEl.classList.toggle('paused', striped);
  barEl.setAttribute('aria-valuemax', String(p.total || 0));
  barEl.setAttribute('aria-valuenow', String(p.done || 0));
  box.querySelector('.gp-fill').style.width = `${p.total ? Math.min(100, Math.round((p.done / p.total) * 100)) : 0}%`;
}

function genreStatusText() {
  const p = genreState.progress;
  if (!genreState.enabled || p.state === 'off') return 'Загрузка выключена. Показаны жанры только из GOG Galaxy.';
  switch (p.state) {
    case 'running': return `Загружаю: ${p.done} из ${p.total}`;
    case 'paused': return 'Пауза: Steam ограничил число запросов. Продолжу автоматически.';
    case 'offline': return 'Нет связи со Steam. Повторю при следующем запуске.';
    case 'done': return `Загружено: ${p.done} из ${p.total}`;
    default: return 'Данные актуальны';
  }
}

function renderGenreSettings() {
  $('#genreBlock').classList.toggle('hidden', !genreState.api);
  if (!genreState.api) return;
  const cb = $('#sGenreFetch');
  cb.checked = genreState.enabled;
  cb.disabled = genreState.busy;
  $('#genreStatus').textContent = genreStatusText();
  const c = genreState.cache;
  $('#genreCache').textContent = c.count ? `В кеше: ${c.count.toLocaleString('ru-RU')} ${plural(c.count, 'игра', 'игры', 'игр')}, ${fmtBytes(c.bytes)}` : 'Кеш пуст';
  const btn = $('#btnClearGenres');
  btn.disabled = !c.count || genreState.busy;
  if (!genreClear.armed) btn.textContent = 'Очистить кеш жанров';
}

function applyGenresState(s) {
  if (!s || typeof s !== 'object') return;
  genreState.api = true;
  genreState.enabled = s.enabled !== false;
  if (Array.isArray(s.canon) && s.canon.length) genreState.canon = s.canon.filter((x) => x && validId(x.id) && typeof x.label === 'string');
  if (Array.isArray(s.features) && s.features.length) genreState.features = s.features.filter((x) => x && validId(x.id) && typeof x.label === 'string');
  if (s.progress) applyGenresProgress(s.progress, true);
  if (s.cache && Number.isFinite(s.cache.count)) genreState.cache = { count: s.cache.count, bytes: Number(s.cache.bytes) || 0 };
  renderGenreSettings();
  renderGenreProgress();
  scheduleRender();
}

function applyGenresProgress(p, silent) {
  if (!p || typeof p !== 'object') return;
  const prev = genreState.progress.state;
  const stt = ['off', 'idle', 'running', 'paused', 'offline', 'done'].includes(p.state) ? p.state : 'idle';
  genreState.progress = { state: stt, done: Number(p.done) || 0, total: Number(p.total) || 0 };
  if (stt === 'done' && prev !== 'done' && !silent) {
    genreState.doneUntil = Date.now() + 5000;
    setTimeout(renderGenreProgress, 5100);
  }
  if (silent) return;
  renderGenreProgress();
  renderGenreSettings();
  if (prev === 'running' || stt === 'running') { if (!rafId) render(true); } // строка «Жанры загружаются» в панели фильтров
}

// Патчи [{ key, genres, features }] применяются к играм на месте: названия не меняются, индекс поиска остаётся действительным.
function applyGenresUpdated(list) {
  if (!Array.isArray(list) || !list.length) return;
  const byKey = new Map(state.games.map((g) => [keyOf(g), g]));
  let changed = false;
  for (const p of list) {
    if (!p || typeof p.key !== 'string') continue;
    const g = byKey.get(p.key);
    if (!g) continue;
    if (Array.isArray(p.genres)) g.genres = p.genres.filter(validId).slice(0, 8);
    if (Array.isArray(p.features)) g.features = p.features.filter(validId).slice(0, 8);
    changed = true;
  }
  if (!changed) return;
  state.gver++;
  // Выдача зависит от жанров только при активных фильтрах по жанру/признаку; иначе обновляем лишь счётчики.
  const f = state.filters;
  if (f.genres.length || f.features.length) scheduleRender();
  else if (!rafId) render(true);
  if (typeof bpRefreshSearch === 'function') bpRefreshSearch();
}

async function loadGenres() {
  if (!window.api.getGenresState) return;
  try { applyGenresState(await window.api.getGenresState()); } catch { /* жанры недоступны: блок скрыт */ }
}

$('#sGenreFetch').onchange = async (e) => {
  if (genreState.busy) return;
  const enabled = e.target.checked;
  genreState.busy = true; renderGenreSettings();
  try { applyGenresState(await window.api.setGenreFetch({ enabled })); } catch (err) { toast(ipcMsg(err), true); }
  genreState.busy = false; renderGenreSettings();
};

// «Очистить кеш жанров»: двухшаговое подтверждение на месте, 5 секунд, Esc/потеря фокуса — отмена.
const genreClear = { armed: false, t: 0 };
function disarmClear() {
  clearTimeout(genreClear.t);
  genreClear.armed = false;
  const b = $('#btnClearGenres');
  b.classList.remove('confirm');
  b.textContent = 'Очистить кеш жанров';
}
$('#btnClearGenres').onclick = async () => {
  const b = $('#btnClearGenres');
  if (!genreClear.armed) {
    genreClear.armed = true;
    b.classList.add('confirm');
    b.textContent = 'Точно очистить?';
    genreClear.t = setTimeout(disarmClear, 5000);
    return;
  }
  disarmClear();
  genreState.busy = true; renderGenreSettings();
  try {
    applyGenresState(await window.api.clearGenreCache());
    toast('Кеш жанров очищен');
  } catch (err) { toast(ipcMsg(err), true); }
  genreState.busy = false; renderGenreSettings();
};
$('#btnClearGenres').onblur = disarmClear;

if (window.api.onGenresProgress) window.api.onGenresProgress((p) => applyGenresProgress(p));
if (window.api.onGenresUpdated) window.api.onGenresUpdated(applyGenresUpdated);


// ---------- События ----------
const toggleIn = (arr, id) => { const i = arr.indexOf(id); if (i >= 0) arr.splice(i, 1); else arr.push(id); };
const changed = () => { GLSound.play('select'); saveFilters(); render(); };

$('#statusFilters').onclick = (e) => {
  const b = e.target.closest('[data-status]');
  if (!b) return;
  if (b.dataset.status === state.filters.status) { saveFilters(); render(); return; }
  state.filters.status = b.dataset.status; changed();
};
$('#platformFilters').onclick = (e) => {
  const b = e.target.closest('[data-platform]');
  if (b) { toggleIn(state.filters.platforms, b.dataset.platform); changed(); }
};
$('#filterBar').onclick = (e) => {
  if (e.target.closest('.chip-more')) { state.fbExpanded = !state.fbExpanded; render(); return; }
  const ch = e.target.closest('.chip[data-group]');
  if (!ch) return;
  toggleIn(ch.dataset.group === 'genre' ? state.filters.genres : state.filters.features, ch.dataset.id);
  changed();
};

function setQuery(v, focus) {
  const inp = $('#search');
  inp.value = v;
  state.query = v;
  state.qSort = null;
  if (focus) inp.focus();
  scheduleRender();
}
function resetAllFilters() {
  GLSound.play('select');
  state.filters = { status: 'all', platforms: [], genres: [], features: [] };
  saveFilters();
  setQuery('', false);
  render();
}
$('#btnResetFilters').onclick = resetAllFilters;
$('#empty').onclick = (e) => {
  if (e.target.closest('#emptyClearQ')) { GLSound.play('select'); setQuery('', true); return; }
  if (e.target.closest('#emptyResetAll')) { resetAllFilters(); return; }
  const rm = e.target.closest('[data-rm]');
  if (!rm) return;
  const [kind, id] = rm.dataset.rm.split(/:(.+)/);
  const f = state.filters;
  if (kind === 'q') { setQuery('', false); } else if (kind === 'status') f.status = 'all';
  else if (kind === 'platform') f.platforms = f.platforms.filter((x) => x !== id);
  else if (kind === 'genre') f.genres = f.genres.filter((x) => x !== id);
  else if (kind === 'feature') f.features = f.features.filter((x) => x !== id);
  changed();
};

const searchEl = $('#search');
// Звук «фокус перешёл»: только если стрелка действительно перенесла фокус.
const moveSound = (before, repeat) => { if (document.activeElement !== before) GLSound.play('move', { repeat }); };
searchEl.oninput = (e) => {
  const was = hasQuery();
  state.query = e.target.value;
  if (was !== hasQuery()) state.qSort = null; // новый запрос: снова «По релевантности»
  document.querySelector('.search-box').classList.toggle('has-text', e.target.value !== '');
  scheduleRender();
};
searchEl.onkeydown = (e) => {
  if (e.isComposing) return;
  if (e.key === 'Enter') {
    e.preventDefault();
    flushPendingRender();
    const first = $('#grid')._list[0];
    if (first && hasQuery()) activate(first);
  } else if (e.key === 'ArrowDown') {
    flushPendingRender();
    if ($('#grid')._list.length) { e.preventDefault(); focusCard(0); moveSound(searchEl, e.repeat); }
  }
};
$('#searchClear').onclick = () => { GLSound.play('select'); setQuery('', true); };

$('#sort').value = state.sort;
$('#sort').onchange = (e) => {
  const v = e.target.value;
  GLSound.play('select');
  if (hasQuery()) {
    state.qSort = v;
    if (v === 'relevance') { render(); return; }
  }
  state.sort = v;
  localStorage.setItem('sort', v);
  render();
};
const viewSound = (v) => { if (state.view !== v) GLSound.play('select'); };
$('#viewGrid').onclick = () => { viewSound('grid'); state.view = 'grid'; localStorage.setItem('view', 'grid'); render(); };
$('#viewList').onclick = () => { viewSound('list'); state.view = 'list'; localStorage.setItem('view', 'list'); render(); };

$('#grid').onclick = (e) => {
  const card = e.target.closest('.card');
  if (!card) return;
  const g = $('#grid')._list[Number(card.dataset.i)];
  if (!g) return;
  if (e.target.closest('[data-play]')) run(g, 'launch');
  else openDetail(g);
};
$('#grid').onkeydown = (e) => {
  const card = e.target.closest('.card');
  if (!card || e.target !== card) return;
  if (document.querySelector('.modal:not(.hidden)')) return; // за открытым окном клавиши сетки не работают
  const grid = $('#grid');
  const i = Number(card.dataset.i);
  const cols = gridCols();
  const rows3 = cols * 3;
  const list = state.view === 'list';
  let to = null;
  switch (e.key) {
    case 'ArrowRight': if (!list) to = i + 1; break;
    case 'ArrowLeft': if (!list) to = i - 1; break;
    case 'ArrowDown': to = i + cols; break;
    case 'ArrowUp':
      if (i - cols < 0) { e.preventDefault(); searchEl.focus(); moveSound(card, e.repeat); return; }
      to = i - cols; break;
    case 'Home': to = 0; break;
    case 'End': to = grid._list.length - 1; break;
    case 'PageDown': to = Math.min(i + rows3, grid._list.length - 1); break;
    case 'PageUp': to = Math.max(i - rows3, 0); break;
    case 'Enter': e.preventDefault(); activate(grid._list[i]); return;
    case ' ': e.preventDefault(); openDetail(grid._list[i]); return;
    default:
      if (e.key === '/' && !e.ctrlKey && !e.altKey && !e.metaKey) { // как «Ctrl+F»: в поле с выделением, символ в запрос не попадает
        e.preventDefault();
        searchEl.focus(); searchEl.select();
      } else if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) { // печатаем где угодно: символ уходит в поле поиска
        e.preventDefault();
        searchEl.focus();
        setQuery((searchEl.value + e.key).slice(0, searchEl.maxLength > 0 ? searchEl.maxLength : 60), false);
      }
      return;
  }
  e.preventDefault();
  if (to !== null && to >= 0) { focusCard(to); moveSound(card, e.repeat); }
};
$('#notes').onclick = (e) => {
  const b = e.target.closest('[data-dismiss]');
  if (!b) return;
  state.dismissed.add(b.dataset.dismiss);
  localStorage.setItem('dismissedNotes', JSON.stringify([...state.dismissed]));
  renderNotes();
};

// Закрытие модалок: из карточки игры фокус возвращается на ту же карточку.
function closeModal(m, quiet) { // quiet: закрытие не по действию пользователя
  if (m.classList.contains('hidden')) return;
  if (!quiet) GLSound.play('back');
  m.classList.add('hidden');
  let back = null;
  if (m.id === 'detail' && detailOpener) {
    const key = detailOpener; detailOpener = null;
    const i = $('#grid')._list.findIndex((g) => keyOf(g) === key);
    const n = $('#grid')._list.length;
    if (i >= 0 || n) { focusCard(i >= 0 ? i : Math.min(detailIndex, n - 1), false); back = document.activeElement; }
    else { $('#search').focus(); back = document.activeElement; }
  }
  if (!back || back === document.body) {
    const r = m._returnTo; // иначе - туда, где был фокус до открытия (поле поиска, кнопка «Настройки»)
    if (r && r.isConnected && typeof r.focus === 'function') r.focus();
  }
  m._returnTo = null;
  if (m.id === 'settings') disarmClear();
  if (m.id === 'storage' && typeof stClosed === 'function') stClosed();
  if (m.id === 'pcDialog' && typeof pcDialogClosed === 'function') pcDialogClosed(m);
}
// Модальное окно: фокус внутрь, role=dialog, Tab не уходит за окно (ловушка фокуса в keydown/focusin ниже).
const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';
const modalFocusables = (m) => [...m.querySelectorAll(FOCUSABLE)].filter((x) => !x.disabled && x.offsetParent !== null);
function showModal(m, focusEl) {
  if (!m.getAttribute('role')) { m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true'); }
  const a = document.activeElement;
  m._returnTo = a && a !== document.body && !m.contains(a) ? a : (m._returnTo || null);
  if (m.classList.contains('hidden')) GLSound.play('open');
  m.classList.remove('hidden');
  const t = focusEl || modalFocusables(m)[0] || m.querySelector('.modal-card');
  if (t) { if (!t.matches(FOCUSABLE)) t.tabIndex = -1; t.focus({ preventScroll: true }); }
}
document.addEventListener('focusin', (e) => {
  const m = [...document.querySelectorAll('.modal:not(.hidden)')].pop();
  if (m && !m.contains(e.target)) { const t = modalFocusables(m)[0]; if (t) t.focus({ preventScroll: true }); }
});
document.querySelectorAll('.modal').forEach((m) => {
  m.addEventListener('click', (e) => { if (e.target === m || e.target.closest('[data-close]')) closeModal(m); });
});
const isTextField = (el) => !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
document.addEventListener('keydown', (e) => {
  const open = [...document.querySelectorAll('.modal')].filter((m) => !m.classList.contains('hidden'));
  if (e.key === 'Escape') {
    if (genreClear.armed) { disarmClear(); return; } // Esc отменяет подтверждение очистки кеша
    if (open.length) { closeModal(open[open.length - 1]); return; } // только верхнее окно
    if (typeof bp !== 'undefined' && bp.active) return;
    const a = document.activeElement;
    if (a === searchEl) { if (searchEl.value) setQuery('', false); else searchEl.blur(); } else if (a && a.classList && a.classList.contains('card')) searchEl.focus();
  }
  if (e.key === 'Tab' && open.length) {
    const m = open[open.length - 1];
    const f = modalFocusables(m);
    const a = document.activeElement;
    if (!f.length) e.preventDefault();
    else if (!m.contains(a)) { e.preventDefault(); f[0].focus(); }
    else if (e.shiftKey && a === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
    else if (!e.shiftKey && a === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
  }
  if (e.key === 'F5') { e.preventDefault(); scan(); }
  if (typeof bp !== 'undefined' && bp.active) return; // поиск Big Picture обрабатывает bigpicture.js
  if (!open.length && ((e.ctrlKey && !e.shiftKey && !e.altKey && (e.key === 'f' || e.key === 'F' || e.code === 'KeyF')) || (e.key === '/' && !e.ctrlKey && !e.altKey && !e.metaKey && !isTextField(document.activeElement)))) {
    e.preventDefault(); searchEl.focus(); searchEl.select();
  }
});
document.addEventListener('click', (e) => {
  const a = e.target.closest('[data-help]');
  if (a) {
    e.preventDefault();
    window.api.openHelp(a.dataset.help).catch((err) => toast(String(err.message || err).replace(/^Error invoking remote method '[\w-]+': (Error: )?/, ''), true));
  }
});

let resizeT = 0;
window.addEventListener('resize', () => { clearTimeout(resizeT); resizeT = setTimeout(() => { if (!$('#filterBar').classList.contains('hidden')) fitGenreChips(); }, 120); });

$('#btnScan').onclick = () => scan();
function openSettings(focusEl) {
  if (typeof pcRenderSettings === 'function') { pcRenderSettings(); pcLoadFolders(); }
  $('#sSound').value = GLSound.level();
  showModal($('#settings'), focusEl);
  loadAutostart(); loadPadHotkey(); loadAppInfo(); loadUnblock(); loadGenres();
}
$('#btnSettings').onclick = () => openSettings();
$('#sSound').value = GLSound.level();
$('#sSound').onchange = (e) => GLSound.setLevel(e.target.value); // действует сразу, без «Сохранить»
$('#btnSaveSettings').onclick = async () => {
  const patch = { steamId: $('#sSteamId').value, extraGameDirs: $('#sGameDirs').value.split(/\r?\n/) };
  if ($('#sApiKey').value.trim()) patch.steamApiKey = $('#sApiKey').value;
  try {
    applySettings(await window.api.saveSettings(patch));
  } catch (e) {
    return toast(ipcMsg(e), true);
  }
  closeModal($('#settings'));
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
  loadGenres();
  applyLibrary(library);
  renderAll();
  scan(true); // refresh in the background on every start
})();
