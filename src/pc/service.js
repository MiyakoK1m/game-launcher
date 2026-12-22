// Игры «ПК»: очередь обхода папок, состояние, IPC и системные диалоги (ADR 0004, разделы 10-12). Без require('electron').
'use strict';
const { scanRoot, normPath, within, LIMITS } = require('../scanners/folders');
const store = require('./store');
const { createDiskGuard } = require('./disk');
const { createIcons } = require('./icons');
const { createPicker, no } = require('./picker');
const { composePcGames, candidatesFor, platformPaths, manualTitle, sanitizeScanCache } = require('./compose');

const PARALLEL_ROOTS = 2;
const AUTOSTART_SCAN_DELAY_MS = 30000;
const AUTOSTART_ICONS_DELAY_MS = 60000; // первое открытие exe вызывает проверку Defender - не во время входа в Windows
const RETRY_DELAY_MS = 60000; // перепроверка «недоступных» папок и файлов
const MAX_RETRIES = 5;        // подряд; счётчик сбрасывают успех и «Обновить библиотеку»
const NOT_FOUND_GAME = () => no('INVALID', 'Игра не найдена. Обновите библиотеку.');

// deps: fsApi (original-fs), file(name), readJson(name, def), writeAtomic, sysDirs, getPlatformLib, dialog, getWindow,
// beforeDialog, isBigPicture, onLibraryChanged(lib), onFoldersChanged(folders), onIcons(list), getFileIcon,
// onEpicDirsChanged() - нужен новый платформенный скан (установки Epic в папках «ПК»),
// log, autostart, now, limits, iconTimeoutMs, retryDelayMs.
function createPcService(deps) {
  const { fsApi, file, readJson, writeAtomic, sysDirs, getPlatformLib, autostart = false } = deps;
  const now = deps.now || Date.now;
  const log = deps.log || (() => {});
  const limits = { ...LIMITS, ...deps.limits };

  let state = store.emptyState();
  let locked = false;         // pc-games.json не прочитан: не перезаписываем
  let scans = {};             // normPath(root) -> { status, reason, games, scannedAt }
  let manualStatus = {};      // id -> ok | missing | unavailable
  let pcGames = [];           // игры «ПК» из последней сборки
  const jobs = new Map();     // normPath(root) -> задание обхода
  let queue = [];
  let running = 0;
  const disk = createDiskGuard(fsApi, { timeoutMs: limits.opTimeoutMs });
  const icons = createIcons({ file, readJson, writeAtomic, getFileIcon: deps.getFileIcon, stat: disk.stat, plain: disk.isPlainFile, log, timeoutMs: deps.iconTimeoutMs });
  let firstScanAt = null;
  let delayTimer = null;
  let manualCheck = null;
  let stopped = false; // выход из приложения
  const retries = new Map(); // normPath(root) | '' (ручные игры) -> { count, timer }
  let epicSeen = '';         // папки Epic, переданные в последний платформенный скан
  let epicAsked = '';        // ненайденные папки, ради которых уже просили повторный скан

  // ---- Перепроверка недоступного ----
  function retryLater(key, run) {
    const r = retries.get(key) || { count: 0, timer: null };
    retries.set(key, r);
    if (stopped || r.timer || r.count >= MAX_RETRIES) return;
    r.count++;
    r.timer = setTimeout(() => { r.timer = null; run(); }, deps.retryDelayMs || RETRY_DELAY_MS);
    if (r.timer.unref) r.timer.unref();
  }
  function forgetRetry(key) {
    const r = retries.get(key);
    if (r) clearTimeout(r.timer);
    retries.delete(key);
  }
  const forgetRetries = () => [...retries.keys()].forEach(forgetRetry);

  // ---- Установки Epic (.egstore) в выбранных папках: их показывает платформенный скан ----
  const foundEpicDirs = () => state.roots.flatMap((r) => (scans[normPath(r)] && scans[normPath(r)].egstoreDirs) || []);
  function takeEpicDirs() {
    const dirs = foundEpicDirs();
    epicSeen = dirs.join('\n');
    return dirs;
  }
  // Папки игр платформ при обходе пропускаются, кроме установок по .egstore: иначе найденная папка пропала бы из списка
  // для Epic в следующем проходе, игра - из библиотеки, и так по кругу.
  function skipPlatformDirs(key) {
    const lib = getPlatformLib();
    const games = ((lib && lib.games) || []).filter((g) => g.source !== 'egstore');
    const mine = new Set(((scans[key] && scans[key].egstoreDirs) || []).map(normPath));
    return platformPaths(lib && { ...lib, games }).filter((p) => !mine.has(normPath(p)));
  }
  // Обход закончен: набор изменился или какой-то установки нет в библиотеке (скан не дождался диска) - просим скан.
  function checkEpicDirs() {
    if (stopped || running || queue.length) return;
    const dirs = foundEpicDirs();
    const lib = getPlatformLib();
    const known = new Set(((lib && lib.games) || []).filter((g) => g.platform === 'epic' && g.installed && g.installPath).map((g) => normPath(g.installPath)));
    const missing = lib ? dirs.filter((d) => !known.has(normPath(d))).join('\n') : '';
    const changedSet = dirs.join('\n') !== epicSeen;
    if (!changedSet && (!missing || missing === epicAsked)) return;
    epicSeen = dirs.join('\n');
    epicAsked = missing;
    if (deps.onEpicDirsChanged) deps.onEpicDirsChanged();
  }

  // ---- Сборка и события ----
  const buildGames = (platformLib) => composePcGames({ scans, store: state, platformLib, manualStatus, iconFor: icons.get, log });
  // Библиотека = платформенные игры + игры «ПК»; без обращения к диску.
  function compose(platformLib) {
    pcGames = buildGames(platformLib);
    const own = (platformLib && platformLib.games) || [];
    const base = own.filter((g) => g.platform !== 'pc');
    if (!pcGames.length && base.length === own.length) return platformLib;
    const games = [...base, ...pcGames];
    if (pcGames.length) games.sort((a, b) => String(a.title).localeCompare(String(b.title), 'ru'));
    return { notes: [], scannedAt: 0, ...platformLib, games };
  }
  function folders() {
    const games = buildGames(getPlatformLib());
    return {
      folders: state.roots.map((root) => {
        const key = normPath(root);
        const s = jobs.get(key) || scans[key] || { status: 'pending' };
        return { path: root, status: s.status, found: games.filter((g) => g.pc.root === root).length, ...(s.reason ? { reason: s.reason } : {}) };
      }),
      hidden: Object.entries(state.games).filter(([, g]) => g.hidden).map(([id, g]) => ({ id, title: g.hiddenTitle || '' })),
      manual: state.manual.map((m) => ({
        id: m.id, key: `pc:${m.id}`, title: (state.games[m.id] && state.games[m.id].title) || manualTitle(m.path), path: m.path, status: manualStatus[m.id] || 'ok',
      })),
      scanning: running > 0 || queue.length > 0,
    };
  }
  const notifyFolders = () => deps.onFoldersChanged(folders());
  function changed() {
    deps.onLibraryChanged(compose(getPlatformLib()) || { games: [], notes: [], scannedAt: 0 });
    notifyFolders();
    scheduleIcons();
  }

  // Значки после обхода папок; при входе в Windows не раньше чем через 60 с.
  function scheduleIcons() {
    if (stopped || running || queue.length || !pcGames.length) return;
    const delay = autostart ? Math.max(0, (firstScanAt === null ? now() : firstScanAt) + AUTOSTART_ICONS_DELAY_MS - now()) : 0;
    icons.schedule(delay, () => pcGames, deps.onIcons);
  }

  function saveCache() {
    try { writeAtomic(file('pc-scan-cache.json'), JSON.stringify({ version: 1, roots: scans, manual: manualStatus })); } catch (e) { log('Кеш обхода:', e.message); }
  }
  // Правка пользователя: сначала атомарная запись, потом состояние в памяти.
  function commit(next) {
    if (locked) throw new Error('Не удалось сохранить: файл pc-games.json недоступен. Перезапустите лаунчер.');
    writeAtomic(file('pc-games.json'), JSON.stringify(next, null, 2));
    state = next;
  }

  // ---- Очередь обхода: не больше 2 папок, одна и та же папка не идёт параллельно сама с собой ----
  function enqueue(root) {
    const key = normPath(root);
    let job = jobs.get(key);
    if (!job) { job = { root, status: 'pending' }; jobs.set(key, job); }
    if (job.running) { job.again = true; return; }
    if (queue.includes(job)) return;
    job.status = 'pending';
    job.reason = undefined;
    queue.push(job);
    pump();
  }
  function pump() {
    while (running < PARALLEL_ROOTS && queue.length) runJob(queue.shift());
  }
  async function runJob(job) {
    const key = normPath(job.root);
    running++;
    job.running = true;
    job.status = 'scanning';
    job.controller = new AbortController();
    try {
      notifyFolders();
      let r = { status: 'unavailable', reason: 'timeout', games: [] };
      if (!disk.isHung(job.root)) {
        const t = disk.tracked(job.root);
        const inner = state.roots.filter((x) => normPath(x) !== key && within(key, normPath(x)));
        r = await scanRoot(job.root, { fsApi: t.api, skipDirs: [...inner, ...skipPlatformDirs(key)], signal: job.controller.signal, limits });
        if (r.reason === 'timeout') t.markHung();
      }
      if (jobs.get(key) !== job || r.status === 'aborted') return; // папку удалили или выходим
      job.status = r.status;
      job.reason = r.reason;
      scans[key] = { status: r.status, reason: r.reason, games: r.games, scannedAt: now(), ...(r.egstoreDirs && r.egstoreDirs.length ? { egstoreDirs: r.egstoreDirs } : {}) };
      saveCache();
      changed();
      if (r.status === 'unavailable') retryLater(key, () => enqueue(job.root)); else forgetRetry(key);
    } catch (e) {
      log('Обход папки:', e.message);
    } finally {
      running--;
      job.running = false;
      if (job.again && jobs.get(key) === job) { job.again = false; enqueue(job.root); }
      pump();
      if (!running && !queue.length && !stopped) { notifyFolders(); scheduleIcons(); checkEpicDirs(); } // и после отмены прохода удалённой папки
    }
  }

  function checkManual() {
    if (manualCheck || !state.manual.length) return;
    manualCheck = (async () => {
      const found = {};
      const woken = new Set(); // первое обращение к диску за проход ждём дольше
      for (const m of [...state.manual]) {
        const drive = disk.driveOf(m.path);
        found[m.id] = await disk.fileStatus(m.path, woken.has(drive) ? limits.opTimeoutMs : limits.firstOpTimeoutMs);
        woken.add(drive);
      }
      let differs = false;
      for (const m of state.manual) {
        if (!found[m.id] || found[m.id] === (manualStatus[m.id] || 'ok')) continue;
        manualStatus[m.id] = found[m.id];
        differs = true;
      }
      if (differs) { saveCache(); changed(); } else scheduleIcons();
      if (state.manual.some((m) => manualStatus[m.id] === 'unavailable')) retryLater('', checkManual); else forgetRetry('');
    })().catch((e) => log('Проверка добавленных игр:', e.message)).finally(() => { manualCheck = null; });
  }

  function startAll() {
    state.roots.forEach(enqueue);
    checkManual();
  }
  // При входе в Windows диск занят: первый проход не раньше чем через 30 с после первого запроса.
  function rescanAll({ delayMs } = {}) {
    if (firstScanAt === null) firstScanAt = now();
    forgetRetries();
    if (!state.roots.length && !state.manual.length) return;
    const delay = delayMs !== undefined ? delayMs : autostart ? Math.max(0, firstScanAt + AUTOSTART_SCAN_DELAY_MS - now()) : 0;
    if (!delay) { startAll(); return; }
    if (delayTimer) return;
    delayTimer = setTimeout(() => { delayTimer = null; startAll(); }, delay);
    if (delayTimer.unref) delayTimer.unref();
  }
  function abortAll() {
    stopped = true;
    clearTimeout(delayTimer);
    delayTimer = null;
    forgetRetries();
    icons.abort();
    for (const job of jobs.values()) if (job.controller) job.controller.abort();
    jobs.clear();
    queue = [];
  }

  function load() {
    ({ state, locked } = store.loadStore(file('pc-games.json'), { now, log }));
    const cache = sanitizeScanCache(readJson('pc-scan-cache.json', null));
    const keys = state.roots.map(normPath);
    scans = Object.fromEntries(Object.entries(cache.roots).filter(([k]) => keys.includes(k)));
    manualStatus = cache.manual;
    icons.load();
  }

  // ---- Действия пользователя ----
  const pick = createPicker(deps);

  async function addFolder() {
    const chosen = await pick({ title: 'Папка с играми без лаунчера', properties: ['openDirectory'] });
    if (chosen.error) return chosen.error;
    const check = store.checkNewRoot(state, chosen.path, sysDirs);
    if (!check.ok) return check;
    commit(store.addRoot(state, check.path));
    enqueue(check.path);
    changed();
    return { ok: true, folders: folders() };
  }
  function removeFolder(req) {
    const p = store.reqPath(req);
    if (!state.roots.includes(p)) return no('INVALID', 'Такой папки нет в списке');
    const key = normPath(p);
    commit(store.removeRoot(state, p));
    const job = jobs.get(key);
    jobs.delete(key);
    queue = queue.filter((x) => x !== job);
    if (job && job.controller) job.controller.abort();
    delete scans[key];
    forgetRetry(key);
    saveCache();
    changed();
    state.roots.filter((r) => within(normPath(r), key)).forEach(enqueue); // внешняя папка раньше пропускала удалённую
    checkEpicDirs();
    return { ok: true, folders: folders() };
  }
  async function addExe() {
    const chosen = await pick({ title: 'Игра (.exe)', properties: ['openFile'], filters: [{ name: 'Программы', extensions: ['exe'] }] });
    if (chosen.error) return chosen.error;
    let check = store.checkNewExe(state, chosen.path, sysDirs);
    if (!check.ok) return check;
    try {
      const st = await disk.stat(chosen.path);
      if (!st.isFile() || st.isSymbolicLink()) return no('NOT_EXE', 'Нужен обычный файл программы (.exe), не ссылка');
    } catch { return no('NOT_EXE', 'Файл не найден или недоступен'); }
    check = store.checkNewExe(state, chosen.path, sysDirs); // состояние могло измениться за время проверки
    if (!check.ok) return check;
    commit(store.addManual(state, check.path, now()));
    const { id } = state.manual[state.manual.length - 1];
    manualStatus[id] = 'ok';
    saveCache();
    changed();
    return { ok: true, key: `pc:${id}` };
  }

  const candidates = (id) => candidatesFor(id, { scans, store: state, platformLib: getPlatformLib() });
  function getCandidates(req) {
    const items = candidates(store.reqKey(req));
    return items ? { ok: true, items } : NOT_FOUND_GAME();
  }
  function setExe(req) {
    const id = store.reqKey(req);
    const rel = store.reqRel(req);
    const items = candidates(id);
    if (!items) return NOT_FOUND_GAME();
    if (rel !== null && !items.some((x) => x.rel === rel)) return no('INVALID', 'Этого файла нет в списке. Обновите библиотеку.');
    commit(store.editGame(state, id, { exe: rel }));
    changed();
    return { ok: true };
  }
  function hide(req) {
    const id = store.reqKey(req);
    if (state.manual.some((m) => m.id === id)) { // FS-53: ручная запись удаляется, файл не трогаем
      commit(store.removeManual(state, id));
      delete manualStatus[id];
      saveCache();
    } else {
      const game = pcGames.find((g) => g.id === id);
      if (!game) return NOT_FOUND_GAME();
      commit(store.editGame(state, id, { hidden: true, hiddenTitle: game.title.slice(0, 100) }));
    }
    changed();
    return { ok: true };
  }
  function unhide(req) {
    const id = store.reqId(req);
    if (!state.games[id] || !state.games[id].hidden) return NOT_FOUND_GAME();
    commit(store.editGame(state, id, { hidden: false, hiddenTitle: null }));
    changed();
    return { ok: true };
  }
  function rename(req) {
    const id = store.reqKey(req);
    const title = store.reqTitle(req);
    const game = pcGames.find((g) => g.id === id);
    const manual = state.manual.find((m) => m.id === id);
    if (!game && !manual) return NOT_FOUND_GAME();
    commit(store.editGame(state, id, { title }));
    changed();
    return { ok: true, title: title || (game ? game.titleAuto : manualTitle(manual.path)) };
  }

  function registerIpc(handle) {
    handle('get-pc-folders', () => folders());
    handle('add-pc-folder', () => addFolder());
    handle('remove-pc-folder', (_e, req) => removeFolder(req));
    handle('add-pc-exe', () => addExe());
    handle('get-pc-candidates', (_e, req) => getCandidates(req));
    handle('set-pc-exe', (_e, req) => setExe(req));
    handle('hide-pc-game', (_e, req) => hide(req));
    handle('unhide-pc-game', (_e, req) => unhide(req));
    handle('rename-pc-game', (_e, req) => rename(req));
  }

  return {
    load, compose, rescanAll, abortAll, registerIpc,
    epicDirs: takeEpicDirs,
    roots: () => [...state.roots],
    ctxForValidate: () => ({
      roots: [...state.roots], manual: state.manual.map((m) => m.path),
      isHung: disk.isHung,
      checkExe: (real) => store.checkNewExe(store.emptyState(), real, sysDirs).ok,
    }),
  };
}

module.exports = { createPcService, AUTOSTART_SCAN_DELAY_MS };
