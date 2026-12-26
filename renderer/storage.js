// Удаление игр и экран «Память» (docs/design/uninstall-storage.md), оба режима.
// Глобальные имена из app.js (state, $, keyOf, toast, run …) и pc.js (pcDialog, pcHas); панель Big Picture - bpPc из bigpicture.js.
// Старый preload без новых методов: пунктов и кнопок просто нет.
'use strict';

const ST_TITLE = 'Память: место на дисках';
const ST_ASK = 'Удалить игру?';
const ST_CHECK = 'Проверяю, как удалить игру…';
const ST_FAIL = 'Не удалось удалить игру. Попробуйте ещё раз.';
const ST_DRIVES_FAIL = 'Не удалось прочитать диски. Закройте «Память» и откройте снова.';
const ST_MOUSE = 'Дальше понадобится мышь.';
const ST_NOTE = 'Игры без известного размера учтены в «Остальном».';
const ST_DANGER = new Set(['trash', 'steam', 'ubisoft', 'installer']); // удаляют сразу; epic и settings только открывают окно
const ST_PAGE = 5;

const stCanUninstall = (g) => !!g.installed && pcHas('getUninstallPlan') && pcHas('uninstallGame');
const stByKey = (key) => state.games.find((g) => keyOf(g) === key);
const stSize = (b) => fmtSize(b) || '0 МБ';

/* ---------- подтверждение: общий ход для обоих режимов ---------- */

// view: show(text), isOpen(), update({ title, text, close, extra, mouse }), dismiss()
async function stConfirm(g, view) {
  const key = keyOf(g);
  const call = async (name, extra) => {
    try { return (await window.api[name]({ key, ...extra })) || { ok: false }; } catch (e) { return { ok: false, message: ipcMsg(e) }; }
  };
  const fail = (text) => { GLSound.play('error'); view.update({ text, close: 'Закрыть' }); };
  // note - почему план показан заново (PLAN_CHANGED): нужно новое подтверждение
  const load = async (note) => {
    const plan = await call('getUninstallPlan');
    if (!view.isOpen()) return;
    if (!plan.ok) { fail(plan.message || ST_FAIL); return; }
    const text = note ? `${note} ${plan.text}` : plan.text;
    if (!plan.confirm) {
      const folder = g.installPath ? { label: 'Открыть папку', run: () => run(g, 'folder') } : null;
      view.update({ title: plan.title, text, close: 'Закрыть', extra: folder });
      return;
    }
    let sent = false;
    const go = async () => {
      if (sent) return;
      sent = true;
      GLSound.play('select');
      view.update({ text: plan.method === 'trash' ? 'Перемещаю в Корзину…' : 'Открываю…', close: 'Закрыть', refocus: true });
      const r = await call('uninstallGame', { token: plan.token });
      if (r.ok || r.code === 'CANCELLED') { // отказ UAC - не сбой
        if (view.isOpen()) view.dismiss();
        toast(r.message || (r.ok ? 'Готово' : 'Удаление отменено'));
      } else if (!view.isOpen()) toast(r.message || ST_FAIL, true);
      else if (r.code === 'PLAN_CHANGED') {
        GLSound.play('error');
        view.update({ text: ST_CHECK, close: 'Отмена' });
        await load(r.message);
      } else fail(r.message || ST_FAIL);
    };
    view.update({ title: plan.title, text, close: 'Отмена', mouse: plan.method !== 'trash', extra: { label: plan.confirm, run: go, danger: ST_DANGER.has(plan.method) } });
  };
  view.show(ST_ASK, ST_CHECK);
  await load();
}

/* ---------- обычный режим: окно подтверждения ---------- */

let stDlg = null; // { key, from: 'detail' | 'storage', index }

function stOpenConfirm(g, from = 'detail', index = 0) {
  const m = $('#pcDialog');
  stDlg = { key: keyOf(g), from, index };
  let token = 0;
  stConfirm(g, {
    show(title, text) {
      token = pcDialog('uninstall', title, '<p class="hint" id="stCText" role="status"></p><div class="actions"><button type="button" class="btn" data-first data-no>Отмена</button></div>');
      $('#stCText').textContent = text;
      $('#pcDBody').onclick = (e) => { if (e.target.closest('[data-no]')) closeModal(m); };
    },
    isOpen: () => pcDialogOpen(token),
    update({ title, text, close, extra, refocus }) {
      if (title) $('#pcDTitle').textContent = title;
      $('#stCText').textContent = text;
      const no = $('#pcDBody [data-no]'); // узел не пересоздаём: на нём фокус
      no.textContent = close;
      const old = $('#pcDBody [data-go]');
      const hadFocus = old && old === document.activeElement;
      if (old) old.remove();
      if (extra) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `btn${extra.danger ? ' danger' : ''}`;
        b.dataset.go = '';
        b.textContent = extra.label;
        b.onclick = (e) => { if (e.detail <= 1) extra.run(); }; // второй щелчок двойного клика не подтверждает
        no.after(b);
      }
      if (refocus || hadFocus) no.focus();
    },
    dismiss: () => closeModal(m),
  });
}

// Из pcDialogClosed: вернуть фокус туда, откуда открыли (кнопку могли перерисовать, поэтому по ключу).
function stDialogClosed() {
  if (!stDlg) return;
  const { key, from, index } = stDlg;
  stDlg = null;
  if (from === 'storage') {
    if ($('#storage').classList.contains('hidden')) return;
    const rows = [...$('#stList').children];
    const row = rows.find((x) => x.dataset.key === key) || rows[Math.min(index, rows.length - 1)];
    stFocusRow(row);
  } else if (!$('#detail').classList.contains('hidden')) {
    const b = $('#dActions [data-act="uninstall"]') || $('#dActions button');
    if (b) b.focus();
  }
}

// Кнопка в карточке игры (из openDetail).
function stDetailButton(g, box) {
  if (!stCanUninstall(g)) return;
  const sep = document.createElement('div');
  sep.className = 'act-sep';
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'btn';
  b.dataset.act = 'uninstall';
  b.textContent = 'Удалить игру';
  b.onclick = () => stOpenConfirm(g);
  box.append(sep, b);
}

/* ---------- данные «Памяти» ---------- */

const st = { open: false, gen: 0, data: null, failed: false, order: [], sorted: false, said: '' };

const stCompare = (a, b) => {
  const x = a.state === 'known' || a.state === 'partial' ? a.size || 0 : 0;
  const y = b.state === 'known' || b.state === 'partial' ? b.size || 0 : 0;
  return (y - x) || String(a.title).localeCompare(String(b.title), 'ru');
};

// Что показывать сейчас. До ответа getStorage - установленные игры из библиотеки.
function stView() {
  const installed = new Map(state.games.filter((g) => g.installed).map((g) => [keyOf(g), g]));
  const d = st.data;
  let games;
  if (d) games = d.games.filter((x) => installed.has(x.key));
  else {
    games = [...installed].map(([key, g]) => ({
      key, title: g.title, platform: g.platform, size: g.size > 0 ? g.size : null,
      drive: /^[A-Za-z]:/.test(g.installPath || '') ? g.installPath.slice(0, 2).toUpperCase() : null,
      state: g.size > 0 ? 'known' : st.failed ? 'unknown' : 'counting',
    }));
  }
  const scanning = d ? !!d.scanning : !st.failed;
  // Пока идёт подсчёт, строки не переезжают; по окончании сортируем один раз.
  const byKey = new Map(games.map((x) => [x.key, x]));
  if (!scanning || !st.sorted) st.order = [...games].sort(stCompare).map((x) => x.key);
  else {
    const have = new Set(st.order);
    st.order = st.order.filter((k) => byKey.has(k)).concat(games.filter((x) => !have.has(x.key)).sort(stCompare).map((x) => x.key));
  }
  st.sorted = !!d;
  games = st.order.map((k) => byKey.get(k));

  let total = d ? d.total : 0;
  if (!d) for (const x of games) total += x.size || 0;
  const left = d ? games.filter((x) => x.state === 'counting').length : 0;
  let summary = games.length ? `Установлено игр: ${games.length}, занимают ${stSize(total)}` : 'Установленных игр нет.';
  if (left) summary += `. Считаем размер, осталось: ${left}`;
  const note = games.some((x) => x.state === 'unknown') ? ST_NOTE : '';
  const drives = (d && d.drives) || [];
  const driveMsg = st.failed || (d && d.drivesError) ? ST_DRIVES_FAIL : d ? '' : 'Читаю диски…';
  return { games, summary, note, drives, driveMsg, scanning: !!(d && d.scanning) };
}

const stSizeText = (x) => (x.state === 'counting' ? 'считаем размер…' : x.state === 'partial' ? `не меньше ${stSize(x.size)}` : x.state === 'known' ? stSize(x.size) : 'размер неизвестен');
const stPlace = (x) => [pinfo(x.platform).name, x.drive].filter(Boolean).join(' · ');
const stDriveName = (d) => (d.label ? `${d.id} (${d.label})` : d.id);
const stDriveText = (d) => `Игры ${stSize(d.games)} · Остальное ${stSize(d.other)} · Свободно ${stSize(d.free)} из ${stSize(d.total)}`;
const stBarHtml = (d) => `<span class="st-bar" aria-hidden="true">${[['g', d.games], ['o', d.other], ['f', d.free]]
  .filter(([, v]) => v > 0).map(([c, v]) => `<i class="st-${c}" style="flex-grow: ${Math.max(Number(v) / (d.total || 1), 0.0001)}"></i>`).join('')}</span>`;
const stSetText = (el, text) => { if (el.textContent !== text) el.textContent = text; };
const stSetHtml = (el, html) => { if (el._html !== html) { el.innerHTML = html; el._html = html; } };

// Скринридеру - только начало и конец подсчёта.
function stSay(el, v) {
  const text = v.scanning ? 'Считаем размеры игр' : st.said === 'Считаем размеры игр' ? 'Размеры посчитаны' : st.said;
  st.said = text;
  stSetText(el, text);
}

function stStart() {
  Object.assign(st, { open: true, gen: st.gen + 1, data: null, failed: false, order: [], sorted: false, said: '' });
}
async function stRequest() {
  const gen = st.gen;
  let data = null;
  try { data = await window.api.getStorage(); } catch (e) { console.error(e); }
  if (gen !== st.gen || !st.open) return;
  if (data && Array.isArray(data.games)) { st.failed = false; st.data = data; } else if (!st.data) st.failed = true;
  stRender();
}
function stClosed() {
  stDlg = null; // окно подтверждения закрывают и без «Памяти» (вход в Big Picture)
  if (!st.open) return;
  st.open = false;
  st.gen++;
  if (pcHas('stopStorage')) Promise.resolve(window.api.stopStorage()).catch(() => {});
}
function stRender() {
  if (!st.open) return;
  if (typeof bp !== 'undefined' && bp.active) { if (bp.pc && bp.pc.kind === 'storage') stBpSync(bp.pc); } else stRenderModal();
}

// Из pcAfterLibrary.
function stAfterLibrary() {
  if (stDlg && !(stByKey(stDlg.key) || {}).installed && !$('#pcDialog').classList.contains('hidden')) closeModal($('#pcDialog'), true); // фон: без звука
  if (!st.open) return;
  stRender();
  stRequest();
}

/* ---------- обычный режим: #storage ---------- */

function stOpen() {
  stStart();
  $('#stList').textContent = '';
  stRenderModal();
  showModal($('#storage'), $('#storage .close'));
  stRequest();
}

function stFocusRow(row) {
  const b = (row && row.querySelector('button')) || $('#storage .close');
  b.focus({ preventScroll: true });
  if (row) b.scrollIntoView({ block: 'nearest' });
}

function stRenderModal() {
  const v = stView();
  stSetHtml($('#stDrives'), (v.driveMsg ? `<div class="set-block"><p class="hint">${esc(v.driveMsg)}</p></div>` : '') + v.drives.map((d) =>
    `<div class="set-block"><h3>${esc(stDriveName(d))}</h3>${stBarHtml(d)}<p class="hint">${esc(stDriveText(d))}</p></div>`).join(''));
  stSetText($('#stTotal'), v.summary);
  stSetText($('#stNote'), v.note);
  $('#stNote').classList.toggle('hidden', !v.note);
  stSay($('#stLive'), v);

  const list = $('#stList');
  const card = $('#storage .modal-card');
  const active = document.activeElement;
  const row = list.contains(active) ? active.closest('li') : null;
  const at = row ? [...list.children].indexOf(row) : -1;
  const top = row ? row.getBoundingClientRect().top : 0;

  const have = new Map([...list.children].map((li) => [li.dataset.key, li]));
  const keep = new Set(v.games.map((x) => x.key));
  for (const [key, li] of have) if (!keep.has(key)) li.remove();
  v.games.forEach((x, i) => {
    let li = have.get(x.key);
    if (!li) {
      li = document.createElement('li');
      li.dataset.key = x.key;
      li.innerHTML = '<div class="pc-row-text"><div class="pc-name"></div><div class="pc-status"></div></div><span class="st-size"></span>';
      if (pcHas('getUninstallPlan') && pcHas('uninstallGame')) li.insertAdjacentHTML('beforeend', '<button type="button" class="btn">Удалить</button>');
    }
    stSetText(li.querySelector('.pc-name'), x.title);
    stSetText(li.querySelector('.pc-status'), stPlace(x));
    stSetText(li.querySelector('.st-size'), stSizeText(x));
    const b = li.querySelector('button');
    if (b) b.setAttribute('aria-label', `Удалить игру: ${x.title}`);
    if (list.children[i] !== li) list.insertBefore(li, list.children[i] || null);
  });

  if (!row) return;
  // Перестановка снимает фокус: возвращаем по ключу и держим строку на том же месте экрана.
  if (row.isConnected) {
    if (document.activeElement !== active) active.focus({ preventScroll: true });
    card.scrollTop += row.getBoundingClientRect().top - top;
  } else stFocusRow(list.children[Math.min(at, list.children.length - 1)]);
}

$('#btnStorage').classList.toggle('hidden', !pcHas('getStorage'));
$('#btnStorage').onclick = stOpen;
$('#stList').onclick = (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const li = b.closest('li');
  const g = stByKey(li.dataset.key);
  if (g) stOpenConfirm(g, 'storage', [...$('#stList').children].indexOf(li));
};
$('#storage').addEventListener('keydown', (e) => {
  if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
  const all = [...$('#stList').querySelectorAll('button')];
  if (!all.length) return;
  e.preventDefault();
  const i = all.indexOf(document.activeElement);
  const to = e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : i < 0 ? (e.key === 'ArrowDown' ? 0 : -1) : Math.max(0, Math.min(all.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
  const before = document.activeElement;
  if (all[to]) stFocusRow(all[to].closest('li'));
  moveSound(before, e.repeat);
});
if (pcHas('onStorage')) {
  window.api.onStorage((data) => {
    if (!st.open || !data || !Array.isArray(data.games)) return;
    st.data = data;
    stRender();
  });
}

/* ---------- Big Picture ---------- */

function stBpConfirm(g, from, ret) {
  let m = null;
  stConfirm(g, {
    show(title, text) {
      m = bpPcOpen({ kind: 'uninstall', key: keyOf(g), from, ret, title, text });
      m.items = [{ label: 'Отмена', run: bpPcBack }];
      bpPcRender();
    },
    isOpen: () => bp.pc === m,
    update({ title, text, close, extra, mouse, refocus }) {
      if (title) m.title = title;
      m.text = mouse ? `${text} ${ST_MOUSE}` : text;
      m.items[0].label = close;
      m.items = extra ? [m.items[0], { label: extra.label, run: extra.run }] : [m.items[0]];
      if (refocus) m.focus = 0;
      bpPcRender();
      bpHints();
    },
    dismiss: () => { GLSound.play('back'); bpPcBack(); }, // не из обработчика ввода: звук сам не появится
  });
}

// ret - куда вернуться из подтверждения: { id, gi, scroll }.
function stBpOpen(ret) {
  if (!ret) stStart();
  const m = bpPcOpen({ kind: 'storage', title: ST_TITLE, ret });
  if (!ret) stRequest();
  return m;
}

// B на «Памяти»: в меню, на пункт «Память».
function stBpLeave() {
  stClosed();
  bpPcClose();
  bpOpenMenu();
  bp.menuFocus = Math.max(0, menuItems().findIndex((x) => x.need === 'getStorage'));
  bpMenuRender();
}

function stBpItems(m, v) {
  const canRemove = pcHas('getUninstallPlan') && pcHas('uninstallGame');
  const drives = v.drives.map((d) => ({ id: `d:${d.id}`, label: stDriveName(d), bar: stBarHtml(d), sub: stDriveText(d), info: true }));
  if (v.driveMsg) drives.unshift({ id: 'd:msg', label: v.driveMsg, info: true });
  const games = v.games.map((x, gi) => {
    const it = { id: `g:${x.key}`, label: x.title, sub: `${stSizeText(x)} · ${stPlace(x)}`, gi };
    if (canRemove) {
      it.run = () => {
        const g = stByKey(x.key);
        if (g) stBpConfirm(g, 'storage', { id: it.id, gi: it.gi, scroll: $('#bpPcList').scrollTop });
      };
    }
    return it;
  });
  return [...drives, ...games, { id: 'back', label: 'Назад', run: stBpLeave }];
}

// Полное обновление строк по id: узлы переиспользуются, фокус - по id.
function stBpSync(m) {
  const v = stView();
  const list = $('#bpPcList');
  const first = !m.built;
  const old = first ? m.ret : m.items[m.focus];
  if (first) list.textContent = '';
  const oldTop = !first && list.querySelector('.focused') ? list.querySelector('.focused').offsetTop : null;
  const scroll = first ? (m.ret && m.ret.scroll) || 0 : list.scrollTop;

  m.items = stBpItems(m, v);
  m.built = true;
  m.text = v.note ? `${v.summary}. ${v.note}` : v.summary;
  stSetText($('#bpPcText'), m.text);
  $('#bpPcText').classList.remove('hidden');

  const games = m.items.filter((x) => x.gi !== undefined);
  let at = old ? m.items.findIndex((x) => x.id === old.id) : -1;
  if (at < 0) {
    const gi = old && old.gi !== undefined ? old.gi : 0;
    const next = games[gi] || games[gi - 1];
    at = next ? m.items.indexOf(next) : m.items.length - 1;
  }
  m.focus = at;

  const have = new Map([...list.children].map((el) => [el.dataset.id, el]));
  const keep = new Set(m.items.map((x) => x.id));
  for (const [id, el] of have) if (!keep.has(id)) el.remove();
  m.items.forEach((it, i) => {
    let el = have.get(it.id);
    if (!el) {
      el = document.createElement('button');
      el.type = 'button';
      el.tabIndex = -1;
      el.className = `bp-btn${it.info ? ' info' : ''}`;
      el.dataset.id = it.id;
      el.innerHTML = '<span></span><span class="st-slot"></span><small></small>';
    }
    el.dataset.p = i;
    stSetText(el.children[0], it.label);
    stSetHtml(el.children[1], it.bar || '');
    stSetText(el.children[2], it.sub || '');
    if (list.children[i] !== el) list.insertBefore(el, list.children[i] || null);
  });
  list.scrollTop = scroll;
  const cur = list.children[at];
  // держим строку на том же месте экрана (пересортировка, пришли диски)
  if (cur && oldTop !== null && (scroll > 0 || m.moved)) list.scrollTop = scroll + cur.offsetTop - oldTop;
  stSay($('#bpPcLive'), v);
  stBpFocus(m);
}

// Движение: только переставить класс, список не пересобирать.
function stBpFocus(m) {
  const list = $('#bpPcList');
  const prev = list.querySelector('.focused');
  const el = list.children[m.focus];
  if (prev && prev !== el) prev.classList.remove('focused');
  if (el) {
    el.classList.add('focused');
    // прокручиваем, только если строка не видна (offsetTop без увеличения фокуса: при обновлениях список не дрожит)
    const hidden = el.offsetTop < list.scrollTop || el.offsetTop + el.offsetHeight > list.scrollTop + list.clientHeight;
    if (m.focus === 0) list.scrollTop = 0; else if (hidden) el.scrollIntoView({ block: 'nearest' });
  }
  bpHints();
}

// Из bpPcRender для kind 'storage'.
function stBpRender(m) {
  $('#bpPcTitle').textContent = m.title;
  if (!m.built) stBpSync(m); else stBpFocus(m);
}

function stBpPage(m, cmd) {
  m.focus = Math.max(0, Math.min(m.items.length - 1, m.focus + (cmd === 'pageup' ? -ST_PAGE : ST_PAGE)));
  m.moved = true;
  return bpPcRender();
}

function stBpHints(pad) {
  const it = bp.pc.items[bp.pc.focus];
  const a = it && it.run ? [[pad ? 'A' : 'Enter', it.id === 'back' ? 'Выбрать' : 'Удалить']] : [];
  return [...a, ...(pad ? [['LT', ''], ['RT', 'Листать'], ['B', 'Назад']] : [['PgUp', ''], ['PgDn', 'Листать'], ['Esc', 'Назад']])];
}
