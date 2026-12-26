'use strict';
const fs = require('fs');
const path = require('path');
const egstore = require('../util/egstore');
const { createDiskGuard } = require('../pc/disk');
const { resolveGameExe } = require('../actions');
const { LIMITS } = require('./folders');

// Public OAuth client of the Epic Games Launcher (same one used by Legendary / Heroic).
const CLIENT_ID = '34a02cf8f4414e29b15921876da36f9a';
const CLIENT_SECRET = 'daafbccc737745039dffe53d94fc76cf';
const BASIC = Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64');
const OAUTH = 'https://account-public-service-prod03.ol.epicgames.com/account/api/oauth/token';
const LIBRARY = 'https://library-service.live.use1a.on.epicgames.com/library/api/public/items';
const CATALOG = 'https://catalog-public-service-prod06.ol.epicgames.com/catalog/api/shared/namespace';

const LOGIN_URL =
  'https://www.epicgames.com/id/login?redirectUrl=' +
  encodeURIComponent(`https://www.epicgames.com/id/api/redirect?clientId=${CLIENT_ID}&responseType=code`);

const MANIFESTS = path.join(process.env.ProgramData || 'C:\\ProgramData', 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests');

async function token(params) {
  const res = await fetch(OAUTH, {
    method: 'POST',
    headers: { Authorization: `Basic ${BASIC}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ...params, token_type: 'eg1' }).toString(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Epic: ${data.errorMessage || 'ошибка авторизации'} (HTTP ${res.status})`);
  return data;
}

const loginWithCode = (code) => token({ grant_type: 'authorization_code', code });
const refresh = (refreshToken) => token({ grant_type: 'refresh_token', refresh_token: refreshToken });

// encodeURIComponent не трогает ! ' ( ) * ~ — кодируем и их, чтобы ссылка проходила белый список (src/actions.js).
const enc = (s) => encodeURIComponent(String(s)).replace(/[!'()*~]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

function urls(ns, catalogId, appName) {
  const id = `${enc(ns)}%3A${enc(catalogId)}%3A${enc(appName)}`;
  return {
    launch: { type: 'url', url: `com.epicgames.launcher://apps/${id}?action=launch&silent=true` },
    install: { type: 'url', url: `com.epicgames.launcher://apps/${id}?action=install` },
    store: 'https://store.epicgames.com/library',
  };
}

function scanInstalled(manifestsDir = MANIFESTS) {
  const games = [];
  let files = [];
  try { files = fs.readdirSync(manifestsDir).filter((f) => f.toLowerCase().endsWith('.item')); } catch { return games; }
  for (const f of files) {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(manifestsDir, f), 'utf8'));
      if (m.bIsIncompleteInstall) continue;
      if (m.MainGameAppName && m.MainGameAppName !== m.AppName) continue; // DLC
      if ((m.AppCategories || []).some((c) => /plugins|engines/i.test(c))) continue;
      games.push({
        platform: 'epic',
        id: m.AppName,
        title: m.DisplayName || m.AppName,
        installed: true,
        owned: true,
        installPath: m.InstallLocation,
        size: Number(m.InstallSize) || null,
        ns: m.CatalogNamespace,
        catalogId: m.CatalogItemId,
        ...urls(m.CatalogNamespace, m.CatalogItemId, m.AppName),
      });
    } catch { /* broken manifest */ }
  }
  return games;
}

// Типичные места установки Epic-игр на каждом диске (когда Epic Launcher удалён и *.item нет).
const ROOT_SUBDIRS = ['EGS', 'Epic Games', 'Program Files\\Epic Games', 'Games\\Epic Games', 'Game\\Epic Games', 'Games'];

// drives — локальные несъёмные диски из PowerShell (['C:', 'D:']); если списка нет — только C: и D:.
function defaultRoots(drives, platform = process.platform) {
  const roots = [];
  if (platform !== 'win32') return roots;
  let letters = (Array.isArray(drives) ? drives : []).filter((d) => typeof d === 'string' && /^[A-Za-z]:$/.test(d));
  if (!letters.length) {
    letters = ['C:', 'D:'].filter((d) => { try { return fs.existsSync(`${d}\\`); } catch { return false; } });
  }
  for (const L of letters) for (const sub of ROOT_SUBDIRS) roots.push(`${L}\\${sub}`);
  return roots;
}

// Путь к exe Epic Games Launcher из команды обработчика протокола (`"C:\...\EpicGamesLauncher.exe" %1`), если файл существует.
function launcherExeFromCommand(cmd, exists = (p) => fs.existsSync(p)) {
  if (typeof cmd !== 'string') return null;
  const m = /^\s*"([^"]+\.exe)"/i.exec(cmd) || /^\s*(.+?\.exe)(?=\s|$)/i.exec(cmd);
  if (!m) return null;
  try { return exists(m[1]) ? m[1] : null; } catch { return null; }
}

// Общий на все вызовы: пока обращение к диску не завершилось, новых к нему не делаем (не копим потоки libuv).
// Таймауты как у папок «ПК» (ADR 0004, 3.5): первый ответ диска ждём дольше (спящий HDD), дальше меньше.
const disk = createDiskGuard(fs, { timeoutMs: LIMITS.opTimeoutMs });
// Результаты прошлых проходов (только в памяти): папка из dirs -> найденные в ней установки.
const lastFound = new Map();

// Что нужно знать об установке; синхронно читается сразу после ответа диска. null - установки нет.
function readGameDir(dir) {
  const inst = egstore.readInstall(dir);
  if (!inst) return null;
  // exe — только строго внутри папки игры; иначе запуска напрямую нет.
  return { dir, inst, exe: inst.launchExe ? resolveGameExe(dir, inst.launchExe) : null };
}

// Установки (.egstore) в папках dirs и их подпапках первого уровня. Только асинхронный обход с таймаутом;
// диски проверяются параллельно, папки одного диска - по очереди. Если проход по папке прерван таймаутом,
// к найденному добавляется из прошлого прохода то, что в этом проверить не успели (без обращения к диску).
// -> [{ dir, inst, exe }] в порядке dirs.
async function findEgstoreGames(dirs, timeoutMs, firstTimeoutMs) {
  const out = dirs.map(() => []);
  const drives = new Map(); // диск -> номера папок
  const keyOf = (p) => path.resolve(p).toLowerCase();
  const keys = new Set();
  dirs.forEach((d, i) => {
    if (typeof d !== 'string' || !d) return;
    keys.add(keyOf(d));
    const drive = disk.driveOf(d);
    if (!drives.has(drive)) drives.set(drive, []);
    drives.get(drive).push(i);
  });
  // Папку убрали из списка: если её вернут, старый результат не показываем.
  for (const key of lastFound.keys()) if (!keys.has(key)) lastFound.delete(key);
  await Promise.all([...drives.values()].map(async (list) => {
    let wait = firstTimeoutMs;
    const call = (p, run) => disk.timed(p, run, wait).finally(() => { wait = timeoutMs; });
    const isDir = async (p) => (await call(p, (fsp) => fsp.stat(p))).isDirectory();
    // Что диск успел ответить в этом проходе: где установки точно нет и что лежит в прочитанных папках.
    const absent = new Set();
    const listed = new Map(); // папка -> её подпапки
    const gone = (dir) => {
      const k = keyOf(dir);
      const siblings = listed.get(path.dirname(k));
      return absent.has(k) || (!!siblings && !siblings.has(k));
    };
    const interrupted = new Set();
    const noEntry = (e) => e.code === 'ENOENT' || e.code === 'ENOTDIR';
    const check = async (dir, i) => {
      try {
        const game = (await isDir(path.join(dir, '.egstore'))) ? readGameDir(dir) : null;
        if (game) out[i].push(game); else absent.add(keyOf(dir));
      } catch (e) {
        if (e.code === 'ETIMEDOUT') throw e;
        if (noEntry(e)) absent.add(keyOf(dir));
      }
    };
    for (const i of list) {
      const d = dirs[i];
      try {
        if (!(await isDir(d))) { absent.add(keyOf(d)); continue; }
        await check(d, i);
        const subdirs = (await call(d, (fsp) => fsp.readdir(d, { withFileTypes: true })))
          .filter((e) => e.isDirectory() && e.name !== '.egstore').map((e) => path.join(d, e.name));
        listed.set(keyOf(d), new Set(subdirs.map(keyOf)));
        for (const sub of subdirs) await check(sub, i);
      } catch (e) {
        // после таймаута остальные папки диска отклонятся без обращения
        if (e.code === 'ETIMEDOUT') interrupted.add(i);
        else if (noEntry(e)) absent.add(keyOf(d));
        // иначе нет доступа: прошлый результат не нужен
      }
    }
    // После всех папок диска: ответ по одной папке действует и на кеш другой (корень и сама папка игры).
    for (const i of list) {
      const key = keyOf(dirs[i]);
      if (interrupted.has(i)) {
        const fresh = new Set(out[i].map((g) => g.dir));
        out[i].push(...(lastFound.get(key) || []).filter((g) => !fresh.has(g.dir) && !gone(g.dir)));
      }
      lastFound.set(key, out[i]);
    }
  }));
  return out.flat();
}

// Ищет установки по .egstore. dirs — папки, которые могут быть как корнем (с играми внутри), так и самой папкой игры.
// Глубже первого уровня не заходит. timeoutMs - ожидание обращения к диску, firstTimeoutMs - первого обращения;
// если задан только timeoutMs, он действует и на первое.
async function scanEgstore(dirs, { launcherInstalled = false, catalogCache = {}, timeoutMs, firstTimeoutMs } = {}) {
  const seenDirs = new Set();
  const games = [];
  const addGame = ({ dir, inst, exe }) => {
    const key = path.resolve(dir).toLowerCase();
    if (seenDirs.has(key)) return;
    seenDirs.add(key);
    const cached = inst.ns && inst.catalogId && catalogCache[`${inst.ns}:${inst.catalogId}`];
    if (cached && cached.dlc) return; // DLC — не отдельная игра
    const g = {
      platform: 'epic',
      id: inst.appName,
      title: (cached && cached.title) || path.basename(dir),
      titleGuess: !(cached && cached.title),
      installed: true,
      owned: true,
      installPath: dir,
      source: 'egstore',
      size: null,
      ns: inst.ns,
      catalogId: inst.catalogId,
      store: 'https://store.epicgames.com/library',
    };
    const direct = exe ? { type: 'exe', path: exe, cwd: dir } : null;
    if (launcherInstalled && inst.ns && inst.catalogId) {
      Object.assign(g, urls(inst.ns, inst.catalogId, inst.appName));
      if (direct) g.launchExeFallback = direct;
    } else if (direct) {
      g.launch = direct;
    }
    games.push(g);
  };
  const found = await findEgstoreGames(dirs, timeoutMs ?? LIMITS.opTimeoutMs, firstTimeoutMs ?? timeoutMs ?? LIMITS.firstOpTimeoutMs);
  found.forEach(addGame);
  return games;
}

function pickImage(images = []) {
  const order = ['DieselGameBoxTall', 'OfferImageTall', 'DieselStoreFrontTall', 'Thumbnail', 'DieselGameBox', 'OfferImageWide'];
  for (const t of order) {
    const img = images.find((i) => i.type === t);
    if (img) return img.url;
  }
  return images[0] ? images[0].url : null;
}

async function fetchLibrary(accessToken) {
  const records = [];
  let cursor = null;
  for (let page = 0; page < 50; page++) {
    const url = `${LIBRARY}?includeMetadata=true${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const res = await fetch(url, { headers: { Authorization: `bearer ${accessToken}` } });
    if (!res.ok) throw new Error(`Epic library: HTTP ${res.status}`);
    const data = await res.json();
    records.push(...(data.records || []));
    cursor = data.responseMetadata && data.responseMetadata.nextCursor;
    if (!cursor) break;
  }
  return records.filter((r) => r.namespace && r.namespace !== 'ue' && r.catalogItemId && r.appName);
}

// catalogCache: { "<ns>:<id>": {title, image, dlc} } — persisted between runs.
async function fillCatalog(accessToken, records, catalogCache) {
  const missing = {};
  for (const r of records) {
    if (!catalogCache[`${r.namespace}:${r.catalogItemId}`]) (missing[r.namespace] = missing[r.namespace] || []).push(r.catalogItemId);
  }
  const jobs = Object.entries(missing);
  const worker = async () => {
    while (jobs.length) {
      const [ns, ids] = jobs.shift();
      for (let i = 0; i < ids.length; i += 40) {
        const chunk = ids.slice(i, i + 40);
        const qs = chunk.map((id) => `id=${encodeURIComponent(id)}`).join('&');
        try {
          const res = await fetch(`${CATALOG}/${encodeURIComponent(ns)}/bulk/items?${qs}&includeDLCDetails=true&includeMainGameDetails=true&country=US&locale=ru`, {
            headers: { Authorization: `bearer ${accessToken}` },
          });
          if (!res.ok) continue;
          const data = await res.json();
          for (const [id, item] of Object.entries(data)) {
            const cats = (item.categories || []).map((c) => c.path);
            catalogCache[`${ns}:${id}`] = {
              title: item.title,
              image: pickImage(item.keyImages),
              dlc: !!item.mainGameItem || cats.some((c) => /addons|digitalextras|plugins|engines/i.test(c)),
            };
          }
        } catch { /* network hiccup: skip */ }
      }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
}

// opts.roots — переопределение корней (для тестов), opts.drives — локальные диски, opts.launcherInstalled — установлен ли
// Epic Games Launcher (обработчик протокола в реестре указывает на существующий exe), opts.manifestsDir — каталог *.item.
async function scan({ auth, catalogCache, saveAuth, extraDirs = [], rockstarDirs = [], roots, drives, launcherInstalled = false, manifestsDir = MANIFESTS }) {
  catalogCache = catalogCache || {};
  const items = scanInstalled(manifestsDir);
  const itemRoots = items.map((g) => g.installPath).filter((p) => typeof p === 'string' && p)
    .map((p) => path.dirname(p)).filter((p) => path.parse(p).root !== p);
  const dirs = [...(roots || defaultRoots(drives)), ...extraDirs, ...rockstarDirs, ...itemRoots];
  const known = new Set(items.map((g) => g.id));
  const fromStore = [];
  for (const g of await scanEgstore(dirs, { launcherInstalled, catalogCache })) {
    if (known.has(g.id)) continue;
    known.add(g.id);
    fromStore.push(g);
  }
  const result = { platform: 'epic', found: fs.existsSync(manifestsDir) || fromStore.length > 0, games: [...items, ...fromStore], notes: [] };
  if (!auth || !auth.refresh_token) {
    result.notes.push('Войдите в Epic Games в настройках, чтобы видеть неустановленные игры.');
  } else {
    try {
      const t = await refresh(auth.refresh_token);
      await saveAuth({ refresh_token: t.refresh_token, displayName: t.displayName, account_id: t.account_id });
      const records = await fetchLibrary(t.access_token);
      await fillCatalog(t.access_token, [...records, ...result.games.filter((g) => g.ns).map((g) => ({ namespace: g.ns, catalogItemId: g.catalogId }))], catalogCache);
      for (const r of records) {
        const c = catalogCache[`${r.namespace}:${r.catalogItemId}`];
        if (c && c.dlc) continue;
        result.games.push({
          platform: 'epic',
          id: r.appName,
          title: (c && c.title) || r.appName,
          installed: false,
          owned: true,
          ns: r.namespace,
          catalogId: r.catalogItemId,
          cover: c && c.image,
          ...urls(r.namespace, r.catalogItemId, r.appName),
        });
      }
    } catch (e) {
      result.notes.push(String(e.message || e));
      if (/invalid_grant|refresh/i.test(String(e.message))) await saveAuth(null);
      else result.ownedFailed = true; // сбой сети, а не отзыв входа: scanAll оставит прежние неустановленные игры
    }
  }
  // После обращения к каталогу: убираем DLC, найденные по .egstore, и подставляем настоящие названия вместо имени папки.
  result.games = result.games.filter((g) => {
    const c = g.ns && catalogCache[`${g.ns}:${g.catalogId}`];
    return !(c && c.dlc && g.source === 'egstore');
  });
  for (const g of result.games) {
    const c = g.ns && catalogCache[`${g.ns}:${g.catalogId}`];
    if (!c) continue;
    if (!g.cover) g.cover = c.image;
    if (g.titleGuess && c.title) { g.title = c.title; delete g.titleGuess; }
  }
  return result;
}

module.exports = { scan, scanInstalled, scanEgstore, defaultRoots, launcherExeFromCommand, loginWithCode, LOGIN_URL, urls };
