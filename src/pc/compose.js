// Сборка игр «ПК» из результатов обхода и выбора пользователя (ADR 0004, раздел 5). Без обращения к диску.
'use strict';
const { classifyExe, normName, cleanTitle, normPath, within, pathFor, joinRel, gameId } = require('../scanners/folders');
const { annotate } = require('../genres');
const { isRelExe, ID_RE, MAX_MANUAL, MAX_PATH } = require('./store');

const SERVICE_DIRS = ['bin', 'bin64', 'binaries', 'win64', 'win32', 'x64', 'x86', 'release', 'shipping', 'game'];
const STATUSES = ['ok', 'partial', 'unavailable', 'skipped'];

const sameRel = (a, b) => typeof b === 'string' && a.normalize('NFC').toLowerCase() === b.replace(/\//g, '\\').normalize('NFC').toLowerCase();
const nameOf = (c) => c.rel.split('\\').pop();
const byDepth = (a, b) => a.depth - b.depth;
const bySize = (a, b) => b.size - a.size;
const byRel = (a, b) => (a.rel.toLowerCase() < b.rel.toLowerCase() ? -1 : a.rel.toLowerCase() > b.rel.toLowerCase() ? 1 : 0);
const first = (list, ...orders) => [...list].sort((a, b) => orders.reduce((r, o) => r || o(a, b), 0))[0] || null;

// Спека 6.4: выбор пользователя, совпадение имени с папкой, крупнейший основной, вспомогательный.
function pickMainExe(cands, dirName, userRel) {
  const user = userRel && cands.find((c) => sameRel(c.rel, userRel));
  if (user) return user;
  const want = normName(dirName);
  const named = cands.filter((c) => want && normName(nameOf(c).slice(0, -4)) === want);
  if (named.length) return first(named, byDepth, bySize, byRel);
  const main = cands.filter((c) => !c.helper);
  return main.length ? first(main, bySize, byDepth, byRel) : first(cands, byDepth, bySize, byRel);
}

// Абсолютные пути установленных и скачиваемых игр платформ и клиента Galaxy: там записей «ПК» не бывает.
function platformPaths(platformLib) {
  const games = (platformLib && platformLib.games) || [];
  const out = games.filter((g) => g.platform !== 'pc' && g.installed && typeof g.installPath === 'string').map((g) => g.installPath);
  out.push(...games.filter((g) => g.downloading && typeof g.downloadPath === 'string').map((g) => g.downloadPath));
  const client = platformLib && platformLib.galaxyClient;
  if (typeof client === 'string' && client) out.push(pathFor(client).dirname(client));
  return out.filter((p) => /^([A-Za-z]:[\\/]|\/)/.test(p) && !/^([A-Za-z]:)?[\\/]*$/.test(p));
}

// Игры из выбранных папок после дедупликации: { id, root, gameDir, cands }.
function folderGames({ scans, roots, platformLib, log = () => {} }) {
  const platform = platformPaths(platformLib).map(normPath);
  const onPlatform = (p) => platform.some((base) => within(base, p));
  const chosen = roots.map(normPath);
  const seen = new Set();
  const out = [];
  for (const root of roots) {
    const nRoot = normPath(root);
    const scan = scans[nRoot];
    if (!scan || scan.status === 'unavailable' || scan.status === 'skipped') continue;
    const inner = chosen.filter((r) => r !== nRoot && within(nRoot, r)); // FS-33
    for (const g of scan.games) {
      const gameDir = joinRel(root, g.rel);
      const nDir = normPath(gameDir);
      if (seen.has(nDir) || onPlatform(nDir) || inner.some((r) => within(nDir, r) || within(r, nDir))) continue;
      const cands = g.cands.filter((c) => {
        const p = normPath(joinRel(gameDir, c.rel));
        return !onPlatform(p) && !inner.some((r) => within(r, p));
      });
      if (!cands.length) continue;
      const id = gameId(root, g.rel);
      if (out.some((x) => x.id === id)) { log('Совпал id игры «ПК»', id); continue; }
      seen.add(nDir);
      out.push({ id, root, gameDir, cands });
    }
  }
  return out;
}

const exeRecord = (id, exe, dir, titleAuto, own, pc) => {
  const P = pathFor(exe);
  return {
    platform: 'pc', id, title: (own && own.title) || titleAuto, titleAuto,
    installed: true, owned: true, size: null, installPath: dir,
    launch: { type: 'exe', path: exe, cwd: P.dirname(exe) }, pc,
  };
};

// Название ручной игры: имя папки exe; служебные имена пропускаются, не больше 3 уровней вверх.
function manualTitle(exePath) {
  const P = pathFor(exePath);
  let dir = P.dirname(exePath);
  for (let i = 0; i < 3 && SERVICE_DIRS.includes(P.basename(dir).toLowerCase()); i++) dir = P.dirname(dir);
  return cleanTitle(P.basename(dir) || P.basename(exePath).replace(/\.exe$/i, ''));
}

// manualStatus: { id: 'ok'|'missing'|'unavailable' }; неизвестный статус считается 'ok' (только что добавлен).
function composePcGames({ scans, store, platformLib, manualStatus = {}, iconFor = () => null, log }) {
  const games = [];
  const manual = store.manual.filter((m) => (manualStatus[m.id] || 'ok') === 'ok');
  const manualPaths = manual.map((m) => normPath(m.path));
  for (const g of folderGames({ scans, roots: store.roots, platformLib, log })) {
    const own = store.games[g.id];
    const nDir = normPath(g.gameDir);
    if ((own && own.hidden) || manualPaths.some((p) => within(nDir, p))) continue; // FS-27, FS-57
    const P = pathFor(g.gameDir);
    const pick = pickMainExe(g.cands, P.basename(g.gameDir), own && own.exe);
    games.push(exeRecord(g.id, joinRel(g.gameDir, pick.rel), g.gameDir, cleanTitle(P.basename(g.gameDir)), own, { root: g.root, manual: false, cands: g.cands.length }));
  }
  for (const m of manual) {
    games.push(exeRecord(m.id, m.path, pathFor(m.path).dirname(m.path), manualTitle(m.path), store.games[m.id], { root: null, manual: true, cands: 1 }));
  }
  for (const g of games) { const icon = iconFor(g.id); if (icon) g.icon = icon; }
  return annotate(games);
}

// Список для «Выбрать файл запуска» (FS-18) или null, если это не игра из папки.
function candidatesFor(id, { scans, store, platformLib }) {
  const g = folderGames({ scans, roots: store.roots, platformLib }).find((x) => x.id === id);
  if (!g) return null;
  const dirName = pathFor(g.gameDir).basename(g.gameDir);
  const auto = pickMainExe(g.cands, dirName);
  const current = pickMainExe(g.cands, dirName, store.games[id] && store.games[id].exe);
  return g.cands.map((c) => ({ rel: c.rel, size: c.size, current: c === current, auto: c === auto }));
}

// pc-scan-cache.json: всё лишнее и небезопасное отбрасывается, повреждённый файл даёт пустой кеш.
const CONTROL = /[\u0000-\u001f\u007f]/;
const isShort = (v) => typeof v === 'string' && v.length <= MAX_PATH && !CONTROL.test(v);

// Кандидат из кеша проходит те же правила имён, что и при обходе: правленый кеш не сделает кандидатом setup.exe.
function cachedCandidate(c) {
  if (!c || !isRelExe(c.rel) || !Number.isFinite(c.size) || !Number.isInteger(c.depth)) return null;
  const segs = c.rel.split(/[\\/]/);
  const name = segs.pop();
  const cls = classifyExe(name, segs);
  return cls === 'never' ? null : { rel: c.rel, size: c.size, depth: c.depth, helper: cls === 'helper' };
}

function sanitizeScanCache(raw) {
  const out = { roots: Object.create(null), manual: Object.create(null) }; // без прототипа: ключ __proto__ - обычный ключ
  if (!raw || typeof raw !== 'object' || raw.version !== 1) return out;
  for (const [k, v] of Object.entries(raw.roots || {}).slice(0, 20)) {
    if (!isShort(k) || k === '__proto__' || !v || !STATUSES.includes(v.status) || !Array.isArray(v.games)) continue;
    const games = [];
    for (const g of v.games.slice(0, 500)) {
      if (!g || !isShort(g.rel) || /[\\/:]/.test(g.rel) || g.rel === '..' || g.rel === '.' || !Array.isArray(g.cands)) continue;
      const cands = g.cands.slice(0, 50).map(cachedCandidate).filter(Boolean);
      if (cands.length) games.push({ rel: g.rel, cands });
    }
    // Папки установок Epic: только внутри своей выбранной папки.
    const egstoreDirs = (Array.isArray(v.egstoreDirs) ? v.egstoreDirs : []).slice(0, 500)
      .filter((d) => isShort(d) && !d.split(/[\\/]/).includes('..') && within(k, normPath(d)));
    out.roots[k] = { status: v.status, reason: typeof v.reason === 'string' ? v.reason.slice(0, 20) : undefined, games, scannedAt: Number(v.scannedAt) || 0, ...(egstoreDirs.length ? { egstoreDirs } : {}) };
  }
  let n = 0;
  for (const [id, s] of Object.entries(raw.manual || {})) {
    if (n >= MAX_MANUAL) break;
    if (ID_RE.test(id) && ['ok', 'missing', 'unavailable'].includes(s)) { out.manual[id] = s; n++; }
  }
  return out;
}

module.exports = { pickMainExe, platformPaths, composePcGames, candidatesFor, manualTitle, sanitizeScanCache };
