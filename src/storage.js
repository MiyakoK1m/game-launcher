// Место на дисках (ADR 0006). Без Electron: fsApi, runPowershell, now передаются параметрами.
'use strict';
const { normPath, within, pathFor } = require('./scanners/folders');
const { createDiskGuard } = require('./pc/disk');

const LIMITS = { opTimeoutMs: 5000, firstOpTimeoutMs: 20000, maxEntries: 200000, gameTimeMs: 120000, batch: 32, emitMs: 500 };
const DRIVES_TIMEOUT_MS = 15000;
const DRIVES_SCRIPT = `$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Select-Object DeviceID, VolumeName, Size, FreeSpace)
`;

function parseDrives(out) {
  const data = JSON.parse(String(out).replace(/^\uFEFF/, '').trim());
  return [].concat(data).filter((d) => d && /^[A-Za-z]:$/.test(d.DeviceID) && Number(d.Size) > 0).map((d) => ({
    id: d.DeviceID.toUpperCase(), label: typeof d.VolumeName === 'string' ? d.VolumeName : '', total: Number(d.Size), free: Math.max(0, Number(d.FreeSpace) || 0),
  }));
}

const folderOf = (g) => (typeof g.installPath === 'string' && /^([A-Za-z]:[\\/]|\/(?!\/))/.test(g.installPath) ? g.installPath : null);
const storeSize = (g) => (Number.isFinite(g.size) && g.size > 0 ? g.size : null);
const isDriveRoot = (n) => /^([a-z]:)?\\$/.test(n);

// deps: fsApi, runPowershell, now, getGames, onUpdate(state), limits.
function createStorage(deps) {
  const { fsApi, runPowershell, getGames, onUpdate = () => {} } = deps;
  const now = deps.now || Date.now;
  const lim = { ...LIMITS, ...deps.limits };
  const disk = createDiskGuard(fsApi, { timeoutMs: lim.opTimeoutMs });
  const sizes = new Map(); // normPath -> { size, state: 'known'|'partial' }
  const failed = new Set(); // не посчитались в этом проходе
  let drives = [];
  let drivesError = null;
  let job = null;      // AbortController идущего подсчёта
  let generation = 0;  // растёт при stop(): запрос, начатый раньше, подсчёт не запускает
  let lastEmit = null;
  let emitTimer = null;
  let drivesRequest = null; // один общий запрос дисков на все одновременные get()

  const installed = () => (getGames() || []).filter((g) => g.installed);
  // Первая папка без размера (у записей одной папки размер может дать любая).
  function nextFolder() {
    const games = installed();
    const sized = new Set(games.filter((g) => folderOf(g) && storeSize(g)).map((g) => normPath(folderOf(g))));
    for (const g of games) {
      const dir = folderOf(g);
      if (!dir) continue;
      const n = normPath(dir);
      if (!sized.has(n) && !sizes.has(n) && !failed.has(n) && !isDriveRoot(n)) return { dir, n };
    }
    return null;
  }

  function snapshot() {
    const games = installed();
    const fromStore = new Map();
    for (const g of games) if (folderOf(g) && storeSize(g)) fromStore.set(normPath(folderOf(g)), storeSize(g));
    const units = new Map(); // папка (или ключ без папки) -> { n, drive, size }
    const list = games.map((g) => {
      const key = `${g.platform}:${g.id}`;
      const dir = folderOf(g);
      const n = dir && normPath(dir);
      const drive = n && /^[a-z]:/.test(n) ? n.slice(0, 2).toUpperCase() : null;
      let size = n ? fromStore.get(n) || null : storeSize(g);
      let state = size ? 'known' : 'unknown';
      if (!size && n) {
        const c = sizes.get(n);
        if (c) ({ size, state } = c);
        else if (job && !failed.has(n) && !isDriveRoot(n)) state = 'counting';
      }
      if (size) units.set(n || key, { n, drive, size });
      return { key, title: g.title, platform: g.platform, drive, size, state };
    });
    list.sort((a, b) => (b.size || 0) - (a.size || 0) || String(a.title).localeCompare(String(b.title), 'ru'));
    // Вложенная папка другой игры не прибавляется дважды.
    const counted = [];
    for (const u of [...units.values()].sort((a, b) => (a.n || '').length - (b.n || '').length)) {
      if (!u.n || !counted.some((c) => c.n && within(c.n, u.n))) counted.push(u);
    }
    return {
      drives: drives.map((d) => {
        const used = Math.max(0, d.total - d.free);
        const mine = Math.min(used, counted.reduce((s, u) => s + (u.drive === d.id ? u.size : 0), 0));
        return { ...d, games: mine, other: used - mine };
      }),
      drivesError,
      games: list,
      total: counted.reduce((s, u) => s + u.size, 0),
      scanning: !!job,
    };
  }

  function emit(force) {
    const wait = lastEmit === null ? 0 : lastEmit + lim.emitMs - now();
    if (wait > 0 && wait <= lim.emitMs) {
      if (!emitTimer) emitTimer = setTimeout(() => { emitTimer = null; emit(true); }, wait);
      return;
    }
    if (emitTimer && !force) return;
    clearTimeout(emitTimer);
    emitTimer = null;
    lastEmit = now();
    onUpdate(snapshot());
  }

  // Обход без ссылок и junction. null - посчитать не удалось или отменено.
  async function measure(root, signal) {
    const P = pathFor(root);
    const started = now();
    const queue = [root];
    let total = 0;
    let count = 0;
    let partial = false;
    let wait = lim.firstOpTimeoutMs;
    const call = async (p, run) => { const r = await disk.timed(p, run, wait); wait = lim.opTimeoutMs; return r; };
    try {
      const top = await call(root, (fsp) => fsp.lstat(root));
      if (top.isSymbolicLink() || !top.isDirectory()) return null;
    } catch { return null; }
    for (let i = 0; i < queue.length; i++) {
      if (signal.aborted) return null;
      if (count >= lim.maxEntries || now() - started >= lim.gameTimeMs) { partial = true; break; }
      let entries;
      try { entries = await call(queue[i], (fsp) => fsp.readdir(queue[i], { withFileTypes: true })); } catch (e) {
        if (i === 0) return null;
        partial = true;
        if (e.code === 'ETIMEDOUT') break;
        continue;
      }
      if (count + entries.length > lim.maxEntries) { entries = entries.slice(0, lim.maxEntries - count); partial = true; }
      count += entries.length;
      const rest = [];
      for (const e of entries) if (e.isDirectory()) queue.push(P.join(queue[i], e.name)); else rest.push(P.join(queue[i], e.name));
      // lstat для всего остального: на Windows readdir называет ссылкой и сжатый файл, и файл OneDrive.
      for (let j = 0; j < rest.length && !signal.aborted; j += lim.batch) {
        await Promise.all(rest.slice(j, j + lim.batch).map(async (p) => {
          try {
            const st = await call(p, (fsp) => fsp.lstat(p));
            if (st.isSymbolicLink()) return;
            if (st.isDirectory()) queue.push(p); else if (st.isFile()) total += st.size;
          } catch { partial = true; }
        }));
      }
    }
    if (signal.aborted || (partial && !total)) return null;
    return { size: total, state: partial ? 'partial' : 'known' };
  }

  async function count() {
    const mine = job = new AbortController();
    try {
      for (let next = nextFolder(); next && !mine.signal.aborted; next = nextFolder()) {
        const r = await measure(next.dir, mine.signal);
        if (mine.signal.aborted) return;
        if (r) sizes.set(next.n, r); else failed.add(next.n);
        prune(); // игру могли удалить, пока считали
        emit();
      }
    } catch (e) {
      console.error('Подсчёт размеров:', e);
    } finally {
      if (job === mine) { job = null; if (!mine.signal.aborted) emit(); }
    }
  }

  // Посчитанное для игр, переставших быть установленными, забываем: в той же папке может оказаться другое.
  function prune() {
    if (!getGames()) return;
    const have = new Set(installed().map(folderOf).filter(Boolean).map(normPath));
    for (const n of sizes.keys()) if (!have.has(n)) sizes.delete(n);
    for (const n of failed) if (!have.has(n)) failed.delete(n);
  }

  async function readDrives() {
    try {
      drives = parseDrives(await runPowershell(DRIVES_SCRIPT, { timeout: DRIVES_TIMEOUT_MS }));
      drivesError = drives.length ? null : 'Не удалось получить список дисков.';
    } catch (e) {
      console.error('Диски:', e && e.message);
      drives = [];
      drivesError = 'Не удалось получить список дисков.';
    }
  }

  async function get() {
    const asked = generation;
    if (!drivesRequest) drivesRequest = readDrives().finally(() => { drivesRequest = null; });
    await drivesRequest;
    prune();
    if (asked === generation && !job) {
      failed.clear(); // новый проход: то, что не посчиталось, пробуем ещё раз
      if (nextFolder()) count();
    }
    return snapshot();
  }

  function stop() {
    generation++;
    if (job) job.abort();
    job = null;
    failed.clear();
    for (const [n, c] of sizes) if (c.state === 'partial') sizes.delete(n); // неполный размер при следующем открытии считаем заново
    clearTimeout(emitTimer);
    emitTimer = null;
    return true;
  }

  // Папка удалена или изменилась: размер считать заново.
  function forget(dir) { if (typeof dir === 'string') { sizes.delete(normPath(dir)); failed.delete(normPath(dir)); } }

  return { get, stop, forget, prune };
}

module.exports = { createStorage, parseDrives };
