// Игры «ПК»: выбор пользователя в pc-games.json, правила выбранных папок и файлов, валидаторы IPC (ADR 0004, разделы 6, 7, 12).
'use strict';
const fs = require('fs');
const path = require('path');
const { sanitizeGameDirs, sanitizeGameDirsLenient } = require('../actions');
const { normPath, within, manualId } = require('../scanners/folders');

const MAX_ROOTS = 20, MAX_GAMES = 2000, MAX_MANUAL = 200, MAX_PATH = 260;
// Автоматическое название - имя папки (до 255 символов): его укороченная правка тоже должна сохраняться. То же значение - maxlength в renderer/pc.js.
const MAX_TITLE = 260;
// Больше этого свой pc-games.json не бывает даже при всех занятых лимитах: такой файл считается повреждённым.
const MAX_STORE_BYTES = 4 * 1024 * 1024;
const KEEP_BAD = 3;
const ID_RE = /^[dm][0-9a-f]{16}$/;
const KEY_RE = /^pc:[dm][0-9a-f]{16}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/g;

const emptyState = () => ({ version: 1, roots: [], games: {}, manual: [] });
const no = (code, message) => ({ ok: false, code, message });
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// Относительный путь к exe внутри папки игры: без «..», диска и ведущего слеша.
const isRelExe = (v) => typeof v === 'string' && v.length <= MAX_PATH && /\.exe$/i.test(v) && !/[:\u0000-\u001f]/.test(v)
  && !/^[\\/]/.test(v) && !v.split(/[\\/]/).includes('..');
const isExePath = (v) => typeof v === 'string' && v.length <= MAX_PATH && /^[A-Za-z]:[\\/]/.test(v) && /\.exe$/i.test(v)
  && !/[<>"|?*\u0000-\u001f]/.test(v) && !v.slice(2).includes(':') && !v.split(/[\\/]/).includes('..');
const isTitle = (v) => typeof v === 'string' && v.length > 0 && v.length <= MAX_TITLE && v.replace(CONTROL_RE, '') === v;

// Плохая запись отбрасывается по одной, остальное сохраняется.
function sanitizeStore(raw) {
  const out = emptyState();
  if (!isObject(raw)) return out;
  out.roots = sanitizeGameDirsLenient(raw.roots);
  let n = 0;
  for (const [id, e] of Object.entries(isObject(raw.games) ? raw.games : {})) {
    if (n >= MAX_GAMES) break;
    if (!ID_RE.test(id) || !isObject(e)) continue;
    const g = {};
    if (isRelExe(e.exe)) g.exe = e.exe;
    if (isTitle(e.title)) g.title = e.title;
    if (e.hidden === true) g.hidden = true;
    if (g.hidden && isTitle(e.hiddenTitle)) g.hiddenTitle = e.hiddenTitle;
    if (Object.keys(g).length) { out.games[id] = g; n++; }
  }
  for (const m of Array.isArray(raw.manual) ? raw.manual : []) {
    if (out.manual.length >= MAX_MANUAL) break;
    if (!isObject(m) || !isExePath(m.path)) continue;
    const id = manualId(m.path); // id всегда пересчитывается из пути
    if (out.manual.some((x) => x.id === id)) continue;
    out.manual.push({ id, path: m.path, addedAt: Number.isFinite(m.addedAt) ? m.addedAt : 0 });
  }
  return out;
}

// Оставляем только KEEP_BAD самых свежих копий <файл>.bad-<время>.
function pruneBad(filePath, fsApi) {
  try {
    const dir = path.dirname(filePath);
    const prefix = `${path.basename(filePath)}.bad-`;
    const time = (n) => Number(n.slice(prefix.length));
    const old = fsApi.readdirSync(dir).filter((n) => n.startsWith(prefix) && /^\d+$/.test(n.slice(prefix.length)))
      .sort((a, b) => time(b) - time(a)).slice(KEEP_BAD);
    for (const n of old) fsApi.unlinkSync(path.join(dir, n));
  } catch { /* уборка не обязательна */ }
}

// Чтение pc-games.json. Повреждённый или слишком большой файл переименовывается. locked: писать нельзя, чтобы не затереть непрочитанное.
function loadStore(filePath, { now = Date.now, log = () => {}, fsApi = fs } = {}) {
  let text = null; // null - слишком большой, читать не стали
  try {
    if (!fsApi.statSync || fsApi.statSync(filePath).size <= MAX_STORE_BYTES) text = fsApi.readFileSync(filePath, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return { state: emptyState(), locked: false };
    log('pc-games.json не прочитан', e.code);
    return { state: emptyState(), locked: true };
  }
  try {
    if (text === null) throw new Error('слишком большой файл');
    const raw = JSON.parse(text);
    if (!isObject(raw)) throw new Error('не объект');
    return { state: sanitizeStore(raw), locked: false };
  } catch (e) {
    log('pc-games.json повреждён', e.message);
    try { fsApi.renameSync(filePath, `${filePath}.bad-${now()}`); } catch { return { state: emptyState(), locked: true }; }
    pruneBad(filePath, fsApi);
    return { state: emptyState(), locked: false };
  }
}

// ---- Мутации: каждая возвращает новое состояние, прежнее не меняется ----
const addRoot = (s, p) => ({ ...s, roots: [...s.roots, p] });
const removeRoot = (s, p) => ({ ...s, roots: s.roots.filter((r) => r !== p) });
// patch: { exe?, title?, hidden?, hiddenTitle? }; пустое значение удаляет поле, запись без полей удаляется.
function editGame(s, id, patch) {
  const g = { ...s.games[id], ...patch };
  for (const [k, v] of Object.entries(g)) if (!v) delete g[k];
  const games = { ...s.games };
  if (Object.keys(g).length) games[id] = g; else delete games[id];
  return { ...s, games };
}
const addManual = (s, exePath, addedAt) => ({ ...s, manual: [...s.manual, { id: manualId(exePath), path: exePath, addedAt }] });
const removeManual = (s, id) => ({ ...editGame(s, id, { exe: null, title: null, hidden: false, hiddenTitle: null }), manual: s.manual.filter((m) => m.id !== id) });

// ---- Правила папок и файлов ----
// sys из окружения Windows; realpath необязателен и подставляется main.
function sysDirsFromEnv(env, { tmpdir, self = [], realpath } = {}) {
  const list = (...v) => v.filter((x) => typeof x === 'string' && x);
  const parent = (p) => (p ? path.win32.dirname(p) : '');
  return {
    windows: list(env.SystemRoot, env.windir),
    general: list(env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramW6432, env.ProgramData, env.USERPROFILE, parent(env.USERPROFILE), env.APPDATA, env.LOCALAPPDATA, parent(env.APPDATA)),
    temp: list(tmpdir, env.LOCALAPPDATA && path.win32.join(env.LOCALAPPDATA, 'Temp')),
    self: list(...self),
    realpath,
  };
}

const stripLong = (p) => p.replace(/^\\\\\?\\(?=[A-Za-z]:)/, '');
// Путь как выбран и он же после раскрытия ссылок: папка-junction в C:\Windows тоже отклоняется.
function variants(p, sys) {
  const out = [p];
  if (typeof sys.realpath === 'function') { try { out.push(stripLong(sys.realpath(p))); } catch { /* остаётся путь из диалога */ } }
  return out;
}
const isNetwork = (p) => /^[\\/]{2}/.test(p);

function systemReason(p, sys) {
  const n = normPath(p);
  if (/^[a-z]:\\$/.test(n)) return 'Нельзя выбрать диск целиком: сложите игры в папку, например D:\\Games';
  if ((sys.windows || []).some((d) => within(normPath(d), n))) return 'Это системная папка Windows';
  if ((sys.temp || []).some((d) => within(normPath(d), n))) return 'Временная папка не подходит';
  if ((sys.general || []).some((d) => normPath(d) === n)) return 'Слишком общая папка: выберите конкретную папку с играми';
  return null;
}

// -> { ok: true, path } | { ok: false, code, message }
function checkRoot(p, sys) {
  if (typeof p !== 'string' || !p) return no('FORBIDDEN', 'Папка не выбрана');
  const all = variants(p, sys);
  if (all.some(isNetwork)) return no('NETWORK', 'Сетевые папки не поддерживаются');
  for (const v of all) {
    const reason = systemReason(v, sys);
    if (reason) return no('FORBIDDEN', reason);
  }
  try { return { ok: true, path: sanitizeGameDirs([p])[0] }; } catch { return no('FORBIDDEN', 'Нужна папка на диске этого компьютера, например D:\\Games'); }
}
function checkNewRoot(state, p, sys) {
  const r = checkRoot(p, sys);
  if (!r.ok) return r;
  if (state.roots.some((x) => normPath(x) === normPath(r.path))) return no('DUPLICATE', 'Эта папка уже в списке');
  if (state.roots.length >= MAX_ROOTS) return no('LIMIT', `Не больше ${MAX_ROOTS} папок`);
  return r;
}

// Файл для ручного добавления (FS-51, FS-52). Существование и тип файла проверяет service.
function checkNewExe(state, p, sys) {
  if (typeof p !== 'string' || !/\.exe$/i.test(p)) return no('NOT_EXE', 'Нужен файл программы (.exe)');
  const all = variants(p, sys);
  if (all.some(isNetwork)) return no('FORBIDDEN', 'Сетевые папки не поддерживаются');
  if (!all.every(isExePath)) return no('FORBIDDEN', 'Этот путь не подходит');
  for (const v of all) {
    const n = normPath(v);
    if ((sys.windows || []).some((d) => within(normPath(d), n))) return no('FORBIDDEN', 'Это системный файл Windows');
    if ((sys.temp || []).some((d) => within(normPath(d), n))) return no('FORBIDDEN', 'Файл из временной папки не подходит');
    const name = path.win32.basename(v);
    if (/^(gamelauncher-portable-.*|game launcher)\.exe$/i.test(name) || (sys.self || []).some((s) => normPath(s) === n)) return no('FORBIDDEN', 'Это сам лаунчер');
  }
  if (state.manual.some((m) => m.id === manualId(p))) return no('DUPLICATE', 'Эта игра уже добавлена');
  if (state.manual.length >= MAX_MANUAL) return no('LIMIT', `Не больше ${MAX_MANUAL} добавленных игр`);
  return { ok: true, path: p };
}

// ---- Валидаторы запросов IPC: неверный формат - это чужой отправитель, поэтому throw ----
function field(req, name, ok) {
  if (!isObject(req) || !ok(req[name])) throw new Error(`Некорректный запрос: ${name}`);
  return req[name];
}
const reqKey = (req) => field(req, 'key', (v) => typeof v === 'string' && KEY_RE.test(v)).slice(3);
const reqId = (req) => field(req, 'id', (v) => typeof v === 'string' && ID_RE.test(v));
const reqPath = (req) => field(req, 'path', (v) => typeof v === 'string' && v.length <= MAX_PATH);
const reqRel = (req) => field(req, 'rel', (v) => v === null || (typeof v === 'string' && v.length <= MAX_PATH));
const reqTitle = (req) => field(req, 'title', (v) => typeof v === 'string' && v.length <= MAX_TITLE).replace(CONTROL_RE, '').trim();

module.exports = {
  emptyState, sanitizeStore, loadStore, addRoot, removeRoot, editGame, addManual, removeManual, sysDirsFromEnv,
  checkRoot, checkNewRoot, checkNewExe, isRelExe, isExePath, reqKey, reqId, reqPath, reqRel, reqTitle, ID_RE, MAX_MANUAL, MAX_PATH, MAX_TITLE,
};
