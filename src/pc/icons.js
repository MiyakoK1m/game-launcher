// Значки exe как обложки игр «ПК» (ADR 0004, раздел 9). Без Electron: getFileIcon внедряется (app.getFileIcon).
'use strict';
const { normPath } = require('../scanners/folders');

const PREFIX = 'data:image/png;base64,';
const MAX_PNG = 8 * 1024;
const MAX_ENTRIES = 1000;
const PARALLEL = 2;
const TIMEOUT_MS = 3000;
const SAME_IS_DEFAULT = 3; // одинаковый значок у 3+ разных exe - стандартный значок Windows

const PNG_RE = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;
const validPng = (v) => v === null || (typeof v === 'string' && v.length <= PREFIX.length + Math.ceil(MAX_PNG / 3) * 4 && PNG_RE.test(v));
const exeOf = (sig) => sig.split(':').slice(2).join(':');

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

// deps: file(name), readJson(name, def), writeAtomic, getFileIcon(path, opts), stat(path) - lstat, plain(path), log, timeoutMs.
function createIcons(deps) {
  const { file, readJson, writeAtomic, getFileIcon, stat, plain } = deps;
  const timeoutMs = deps.timeoutMs || TIMEOUT_MS;
  const log = deps.log || (() => {});
  const cache = new Map(); // id -> { sig, png }
  let aborted = false;

  function load() {
    cache.clear();
    const raw = readJson('pc-icons.json', null);
    for (const [id, e] of Object.entries(raw && typeof raw === 'object' ? raw : {}).slice(0, MAX_ENTRIES)) {
      if (/^[dm][0-9a-f]{16}$/.test(id) && e && typeof e.sig === 'string' && validPng(e.png)) cache.set(id, { sig: e.sig, png: e.png });
    }
  }

  // Что отдавать сейчас: id -> png без стандартных значков.
  function visible() {
    const users = new Map(); // png -> разные exe
    for (const e of cache.values()) if (e.png) users.set(e.png, (users.get(e.png) || new Set()).add(exeOf(e.sig)));
    const out = new Map();
    for (const [id, e] of cache) if (e.png && users.get(e.png).size < SAME_IS_DEFAULT) out.set(id, e.png);
    return out;
  }
  let shown = null; // кеш visible(); сбрасывается при изменении
  const get = (id) => (shown || (shown = visible())).get(id) || null;

  async function fetchOne({ id, exe }) {
    let sig;
    try {
      const st = await stat(exe);
      if (!st.isFile() || st.isSymbolicLink()) return cache.delete(id);
      sig = `${st.size}:${Math.round(st.mtimeMs)}:${normPath(exe)}`;
    } catch { return false; }
    const old = cache.get(id);
    if (old && old.sig === sig) return false;
    try {
      // Ссылки и облачные заглушки не открываем (получение значка скачало бы файл). Не запоминаем: файл могут скачать позже.
      if (!(await plain(exe))) return cache.delete(id);
      const img = await withTimeout(getFileIcon(exe, { size: 'normal' }), timeoutMs); // на Windows 32x32
      const buf = img && !img.isEmpty() ? img.toPNG() : null;
      cache.delete(id);
      cache.set(id, { sig, png: buf && buf.length && buf.length <= MAX_PNG ? PREFIX + buf.toString('base64') : null });
    } catch (e) {
      log('Значок игры:', e.message); // зависание или сбой не запоминаем: попробуем в следующий раз
      return cache.delete(id); // старый значок от другого файла не оставляем
    }
    return true;
  }

  // items: [{ id, exe }]. -> [{ id, icon }] только изменившиеся.
  async function update(items) {
    const before = visible();
    const queue = [...items];
    let dirty = false;
    const worker = async () => {
      while (queue.length && !aborted) if (await fetchOne(queue.shift())) { dirty = true; shown = null; }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));
    if (!dirty || aborted) return [];
    if (cache.size > MAX_ENTRIES) {
      const current = new Set(items.map((x) => x.id));
      for (const id of [...cache.keys()].sort((a, b) => current.has(a) - current.has(b))) {
        if (cache.size <= MAX_ENTRIES) break;
        cache.delete(id);
      }
    }
    shown = null;
    try { writeAtomic(file('pc-icons.json'), JSON.stringify(Object.fromEntries(cache))); } catch (e) { log('Кеш значков:', e.message); }
    const after = visible();
    return [...new Set([...before.keys(), ...after.keys()])].filter((id) => before.get(id) !== after.get(id)).map((id) => ({ id, icon: after.get(id) || null }));
  }

  // Отложенный запуск. getGames() - игры, объекты которых лежат в библиотеке: им ставится icon, onChange - событие для UI.
  let timer = null;
  let running = false;
  let again = null;
  function schedule(delayMs, getGames, onChange) {
    if (timer || aborted) return;
    timer = setTimeout(() => { timer = null; apply(delayMs, getGames, onChange); }, delayMs);
    if (timer.unref) timer.unref();
  }
  async function apply(delayMs, getGames, onChange) {
    if (running) { again = [delayMs, getGames, onChange]; return; }
    running = true;
    try {
      const list = await update(getGames().map((g) => ({ id: g.id, exe: g.launch.path })));
      if (list.length && !aborted) {
        for (const g of getGames()) {
          const icon = get(g.id);
          if (icon) g.icon = icon; else delete g.icon;
        }
        onChange(list.map(({ id, icon }) => ({ key: `pc:${id}`, icon })));
      }
    } catch (e) { log('Значки:', e.message); }
    running = false;
    if (again) { const next = again; again = null; schedule(...next); }
  }
  function abort() {
    aborted = true;
    clearTimeout(timer);
    timer = null;
  }

  return { load, get, update, schedule, abort };
}

module.exports = { createIcons, SAME_IS_DEFAULT };
