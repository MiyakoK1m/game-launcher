// Игры без лаунчера (платформа «ПК», ADR 0004): настройки, действия карточки и значки в обычном режиме.
// Глобальные имена из app.js (state, $, esc, toast, run, showModal, closeModal, keyOf …). Экраны Big Picture - в bigpicture.js.
// Все новые методы window.api вызываются только после проверки typeof.
'use strict';

const pcHas = (name) => typeof window.api[name] === 'function';
const PC_FOLDER_HINT = 'Добавьте папку, внутри которой лежат папки игр, например D:\\Games. Одна подпапка — одна игра. Если выбрать папку самой игры, она добавится как одна игра.';
const PC_REASONS = {
  missing: 'папка не найдена', timeout: 'диск не отвечает', denied: 'нет доступа', 'not-dir': 'это не папка', 'steam-library': 'это библиотека Steam',
  'limit-games': 'слишком много игр', 'limit-time': 'поиск занял слишком долго', 'limit-entries': 'слишком много файлов',
};
const PC_MANUAL_STATUS = { ok: 'в библиотеке', missing: 'файл не найден', unavailable: 'диск недоступен' };

function pcFolderStatus(f) {
  const why = PC_REASONS[f.reason] ? `: ${PC_REASONS[f.reason]}` : '';
  const found = `найдено игр: ${Number(f.found) || 0}`;
  switch (f.status) {
    case 'ok': return found;
    case 'partial': return `проверена не полностью${why}, ${found}`;
    case 'unavailable': return `недоступна${why}`;
    case 'skipped': return `не проверяется${why}`;
    default: return 'идёт поиск';
  }
}

const pcState = { data: { folders: [], hidden: [], manual: [] }, loaded: false, busy: false };

// Правки, при которых main пишет pc-games.json: сбой чтения/записи приходит исключением, а не { ok: false }.
const PC_WRITES = new Set(['addPcFolder', 'removePcFolder', 'addPcExe', 'setPcExe', 'hidePcGame', 'unhidePcGame', 'renamePcGame']);
// Тексты на случай отказа без message.
const PC_CODES = { FORBIDDEN: 'Этот путь добавить нельзя.', NOT_EXE: 'Нужен обычный файл программы (.exe), который есть на диске.' };
function pcErrorText(name, e) {
  const msg = ipcMsg(e);
  if (!PC_WRITES.has(name) || msg.startsWith('Не удалось')) return msg;
  return `Не удалось сохранить изменения: ${msg}`; // системная ошибка записи (EPERM, ENOSPC …) без пояснения непонятна
}

// Вызов метода window.api. Ожидаемый отказ { ok: false } и исключение показываются тостом (CANCELED - молча); успех - ответ, иначе null.
async function pcCall(name, arg) {
  if (!pcHas(name)) return null;
  let res;
  try {
    res = await (arg === undefined ? window.api[name]() : window.api[name](arg));
  } catch (e) {
    toast(pcErrorText(name, e), true);
    return null;
  }
  if (res && res.ok === false) {
    if (res.code !== 'CANCELED') toast(res.message || PC_CODES[res.code] || 'Не удалось выполнить действие.', true);
    return null;
  }
  return res || { ok: true };
}

/* ---------- настройки ---------- */

function pcApplyFolders(d) {
  if (!d || typeof d !== 'object') return;
  const arr = (x) => (Array.isArray(x) ? x : []);
  pcState.data = { folders: arr(d.folders), hidden: arr(d.hidden), manual: arr(d.manual) };
  pcState.loaded = true;
  pcRenderSettings();
  if (typeof bpPcFoldersChanged === 'function') bpPcFoldersChanged();
}

async function pcLoadFolders() {
  if (!pcHas('getPcFolders')) return;
  try { pcApplyFolders(await window.api.getPcFolders()); } catch (e) { toast(ipcMsg(e), true); }
}

function pcRowHtml(list, i, name, status, action, label) {
  return `<li><div class="pc-row-text"><div class="pc-name">${esc(name)}</div>${status ? `<div class="pc-status">${esc(status)}</div>` : ''}</div>
    <button type="button" class="btn" data-pc="${list}" data-i="${i}" data-pfk="${list}:${esc(name)}" aria-label="${esc(`${action}: ${name}`)}">${esc(label)}</button></li>`;
}

function pcRenderSettings() {
  $('#pcBlock').classList.toggle('hidden', !pcHas('getPcFolders'));
  const box = $('#pcBlock');
  const a = document.activeElement;
  const fk = a && box.contains(a) ? a.dataset.pfk : null;
  const { folders, hidden, manual } = pcState.data;
  $('#pcEmpty').classList.toggle('hidden', !pcState.loaded || folders.length > 0);
  $('#pcFolders').innerHTML = folders.map((f, i) => pcRowHtml('folder', i, f.path, pcFolderStatus(f), 'Удалить папку', 'Удалить')).join('');
  $('#pcManualWrap').classList.toggle('hidden', !manual.length);
  $('#pcManual').innerHTML = manual.map((m, i) => pcRowHtml('manual', i, m.title || m.path, `${PC_MANUAL_STATUS[m.status] || ''} · ${m.path}`, 'Убрать', 'Убрать')).join('');
  $('#pcExcludedWrap').classList.toggle('hidden', !hidden.length);
  $('#pcExcluded').innerHTML = hidden.map((h, i) => pcRowHtml('hidden', i, h.title || 'Без названия', '', 'Вернуть', 'Вернуть')).join('');
  if (fk && !box.contains(document.activeElement)) {
    const el = [...box.querySelectorAll('[data-pfk]')].find((x) => x.dataset.pfk === fk) || $('#btnPcAddFolder');
    el.focus({ preventScroll: true });
  }
}

// Диалоги открывает main; пока один вызов не закончился, повторные нажатия игнорируются.
async function pcSettingsAction(fn) {
  if (pcState.busy) return;
  pcState.busy = true;
  try { await fn(); } finally { pcState.busy = false; }
}

$('#btnPcAddFolder').onclick = () => pcSettingsAction(async () => {
  const r = await pcCall('addPcFolder');
  if (r) pcApplyFolders(r.folders);
});
$('#btnPcAddExe').onclick = () => pcSettingsAction(async () => {
  const r = await pcCall('addPcExe');
  if (!r) return;
  toast('Игра добавлена в библиотеку');
  await pcLoadFolders();
});
$('#pcBlock').addEventListener('click', (e) => {
  const b = e.target.closest('[data-pc]');
  if (!b) return;
  const i = Number(b.dataset.i);
  const { folders, hidden, manual } = pcState.data;
  pcSettingsAction(async () => {
    let r = null;
    if (b.dataset.pc === 'folder' && folders[i]) r = await pcCall('removePcFolder', { path: folders[i].path }); // ровно строка из списка
    else if (b.dataset.pc === 'manual' && manual[i]) r = await pcCall('hidePcGame', { key: manual[i].key });
    else if (b.dataset.pc === 'hidden' && hidden[i]) r = await pcCall('unhidePcGame', { id: hidden[i].id });
    if (!r) return;
    if (r.folders) pcApplyFolders(r.folders); else await pcLoadFolders();
  });
});

// Открыть настройки сразу на блоке «Игры без лаунчера» (переход из меню Big Picture).
function pcOpenSettings(buttonId) {
  openSettings($(`#${buttonId}`));
  $('#pcBlock').scrollIntoView({ block: 'start' });
}

/* ---------- действия карточки игры ---------- */

const isPcManual = (g) => !!(g.pc && g.pc.manual);
// Дополнительные действия игры «ПК»: для ручной записи нет выбора файла, вместо «Это не игра» - «Убрать из библиотеки».
function pcActions(g) {
  const out = [];
  if (g.platform !== 'pc') return out;
  if (!isPcManual(g) && pcHas('getPcCandidates') && pcHas('setPcExe')) out.push({ act: 'exe', label: 'Выбрать файл запуска' });
  if (pcHas('renamePcGame')) out.push({ act: 'rename', label: 'Переименовать', normalOnly: true });
  if (pcHas('hidePcGame')) out.push({ act: 'hide', label: isPcManual(g) ? 'Убрать из библиотеки' : 'Это не игра' });
  return out;
}

const pcSize = (b) => (b >= 1024 * 1024 ? fmtSize(b) : fmtBytes(Number(b) || 0));
const pcHideText = (g) => (isPcManual(g)
  ? { title: 'Убрать из библиотеки?', text: `«${g.title}» исчезнет из библиотеки. Файл на диске не удаляется.`, yes: 'Убрать' }
  : { title: 'Это не игра?', text: `«${g.title}» исчезнет из библиотеки. Файлы на диске не удаляются. Вернуть можно в настройках, в блоке «Игры без лаунчера».`, yes: 'Скрыть' });

/* ---------- окно поверх карточки (обычный режим) ---------- */

let pcDialogToken = 0;
function pcDialog(act, title, bodyHtml) {
  const m = $('#pcDialog');
  m._act = act;
  $('#pcDTitle').textContent = title;
  $('#pcDBody').innerHTML = bodyHtml;
  showModal(m, m.querySelector('[data-first]') || m.querySelector('.close'));
  return ++pcDialogToken;
}
const pcDialogOpen = (token) => token === pcDialogToken && !$('#pcDialog').classList.contains('hidden');
// Вызывается из closeModal: если кнопка, открывшая окно, перерисована, фокус возвращается на такое же действие.
function pcDialogClosed(m) {
  if (m._act === 'uninstall' && typeof stDialogClosed === 'function') { stDialogClosed(); return; }
  if ($('#pcDialog').contains(document.activeElement) || !document.activeElement || document.activeElement === document.body) {
    const b = $(`#dActions [data-act="${m._act}"]`);
    if (b) b.focus();
  }
}

async function pcOpenExeDialog(g) {
  const key = keyOf(g);
  const token = pcDialog('exe', 'Выбрать файл запуска', '<p class="hint">Ищу файлы…</p>');
  const r = await pcCall('getPcCandidates', { key });
  if (!pcDialogOpen(token)) return;
  if (!r) { closeModal($('#pcDialog')); return; }
  const items = Array.isArray(r.items) ? r.items : [];
  const body = $('#pcDBody');
  body.innerHTML = `<p class="hint">${esc(g.title)}: путь внутри папки игры и размер файла.</p>
    <ul class="pc-cands">${items.map((c, i) => `<li><button type="button" class="btn${c.current ? ' current' : ''}" data-i="${i}" aria-pressed="${!!c.current}">
      <span class="pc-name">${esc(c.rel)}</span><span class="pc-status">${esc([pcSize(c.size), c.current ? 'выбран' : '', c.auto ? 'автовыбор' : ''].filter(Boolean).join(' · '))}</span></button></li>`).join('')}</ul>
    <div class="actions"><button type="button" class="btn" data-auto>Автовыбор</button></div>`;
  (body.querySelector('.current') || body.querySelector('button')).focus();
  const choose = async (rel) => {
    if (!(await pcCall('setPcExe', { key, rel }))) return;
    if (pcDialogOpen(token)) closeModal($('#pcDialog'));
    toast('Файл запуска изменён');
  };
  body.onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.hasAttribute('data-auto')) choose(null);
    else if (items[Number(b.dataset.i)]) choose(items[Number(b.dataset.i)].rel);
  };
}

function pcOpenHide(g) {
  const t = pcHideText(g);
  const token = pcDialog('hide', t.title, `<p class="hint">${esc(t.text)}</p>
    <div class="actions"><button type="button" class="btn" data-first data-no>Отмена</button><button type="button" class="btn primary" data-yes>${esc(t.yes)}</button></div>`);
  $('#pcDBody').onclick = async (e) => {
    if (e.target.closest('[data-no]')) { closeModal($('#pcDialog')); return; }
    if (!e.target.closest('[data-yes]')) return;
    if (!(await pcCall('hidePcGame', { key: keyOf(g) }))) return;
    GLSound.play('back'); // окна могло уже закрыть обновление библиотеки
    if (pcDialogOpen(token)) closeModal($('#pcDialog'));
    closeModal($('#detail'));
    pcLoadFolders();
  };
}

function pcOpenRename(g) {
  const token = pcDialog('rename', 'Переименовать', `<form id="pcRenameForm">
      <label>Название в библиотеке<input id="pcTitleInput" type="text" maxlength="260" autocomplete="off" spellcheck="false" data-first /></label>
      <p class="hint">Пустое поле вернёт автоматическое название.</p>
      <div class="actions"><button type="submit" class="btn primary">Сохранить</button><button type="button" class="btn" data-no>Отмена</button></div></form>`);
  const input = $('#pcTitleInput');
  input.value = g.title;
  input.select();
  $('#pcDBody').onclick = (e) => { if (e.target.closest('[data-no]')) closeModal($('#pcDialog')); };
  $('#pcRenameForm').onsubmit = async (e) => {
    e.preventDefault();
    let title = input.value.trim();
    if (title === g.titleAuto) title = ''; // автоматическое название не закрепляем как своё
    if (!(await pcCall('renamePcGame', { key: keyOf(g), title }))) return;
    if (pcDialogOpen(token)) closeModal($('#pcDialog'));
  };
}

const PC_DIALOGS = { exe: pcOpenExeDialog, hide: pcOpenHide, rename: pcOpenRename };

// Библиотека обновилась: открытая карточка игры перерисовывается по новым данным или закрывается, если игры больше нет.
function pcAfterLibrary() {
  if (typeof stAfterLibrary === 'function') stAfterLibrary();
  const d = $('#detail');
  const key = d.dataset.key || '';
  if (d.classList.contains('hidden') || !key) return;
  // смена id при пересканировании: та же игра находится по платформе и названию, только если совпадение одно.
  // Для «ПК» не ищем: там названия повторяются, и «Удалить» досталось бы другой папке.
  let g = state.games.find((x) => keyOf(x) === key);
  if (!g && !key.startsWith('pc:')) {
    const same = state.games.filter((x) => key.startsWith(`${x.platform}:`) && x.title === $('#dTitle').textContent);
    if (same.length === 1) g = same[0];
  }
  if (g) { openDetail(g, true); return; }
  if (!$('#pcDialog').classList.contains('hidden')) closeModal($('#pcDialog'), true);
  closeModal(d, true);
}

// Значки приходят позже библиотеки: обновляем заглушки на месте, без перерисовки списков.
function pcApplyIcons(list) {
  if (!Array.isArray(list)) return;
  const byKey = new Map(state.games.map((g) => [keyOf(g), g]));
  for (const p of list) {
    const g = p && typeof p.key === 'string' ? byKey.get(p.key) : null;
    if (!g || g.cover) continue;
    if (p.icon === null) delete g.icon; // значка больше нет: обычная заглушка
    else if (ICON_RE.test(String(p.icon))) g.icon = p.icon;
    else continue;
    const put = (cover) => { const ph = cover && cover.querySelector('.ph'); if (ph) ph.outerHTML = coverHtml(g); };
    const cached = cardCache.get(g);
    if (cached) put(cached.querySelector('.cover'));
    if ($('#detail').dataset.key === p.key) put($('#dCover'));
    if (typeof bpPcIcon === 'function') bpPcIcon(g, put);
  }
}

if (pcHas('onPcFolders')) window.api.onPcFolders(pcApplyFolders);
if (pcHas('onLibraryUpdated')) window.api.onLibraryUpdated((lib) => applyLibrary(lib));
if (pcHas('onGameIcons')) window.api.onGameIcons(pcApplyIcons);
