'use strict';
const { readRegistry } = require('./util/registry');
const steam = require('./scanners/steam');
const epic = require('./scanners/epic');
const gog = require('./scanners/gog');
const others = require('./scanners/others');
const { annotate } = require('./genres');
const { sanitizeCovers } = require('./covers');
const { findClients, hasClient } = require('./clients');

const norm = (s) => String(s || '').toLowerCase().replace(/[™®©:’'`".,!?\-–—_]/g, ' ').replace(/\s+/g, ' ').trim();

function mergeInto(a, b) {
  const wasInstalled = !!a.installed;
  // Запуск берём только у установленной записи: у неустановленной (из библиотеки аккаунта)
  // launch — это URL Epic Launcher, которого может не быть на компьютере.
  if (b.installed && !wasInstalled) { delete a.launch; delete a.launchExeFallback; }
  a.installed = a.installed || b.installed;
  a.owned = a.owned || b.owned;
  for (const k of ['installPath', 'size', 'launch', 'launchExeFallback', 'source']) if (b.installed && b[k]) a[k] = b[k];
  // Название «по имени папки» (установка без каталога) заменяем настоящим.
  if (a.titleGuess && !b.titleGuess && b.title) { a.title = b.title; delete a.titleGuess; }
  for (const [k, v] of Object.entries(b)) {
    if (k === 'titleGuess') continue;
    if ((k === 'launch' || k === 'launchExeFallback') && a.installed && !b.installed) continue;
    if (a[k] === undefined || a[k] === null) a[k] = v;
  }
  if (b.playtime) a.playtime = Math.max(a.playtime || 0, b.playtime);
  // «Скачивается»: реальная установка снимает статус, иначе он и его действие переживают слияние с записью из API.
  if (a.installed) {
    if (a.downloading) { delete a.downloading; if (b.install && !b.downloading) a.install = b.install; }
  } else if (b.downloading) { a.downloading = true; a.install = b.install; }
  return a;
}

// Combine scanner outputs into one list: one entry per game per platform.
function merge(groups, extra = []) {
  const byId = new Map();
  for (const g of groups.flatMap((x) => x.games)) {
    const key = `${g.platform}:${g.id}`;
    byId.set(key, byId.has(key) ? mergeInto(byId.get(key), g) : { ...g });
  }
  const byTitle = new Map();
  for (const g of byId.values()) {
    const key = `${g.platform}:${norm(g.title)}`;
    byTitle.set(key, byTitle.has(key) ? mergeInto(byTitle.get(key), g) : g);
  }
  // Игра из Galaxy-дубликата пропускается, но её сырые жанры переносим на существующую запись.
  const inheritGenres = (target, x) => { if (target && x.rawGenres && !target.rawGenres) target.rawGenres = x.rawGenres; };
  // Games known only from GOG Galaxy integrations.
  for (const x of extra) {
    const tkey = `${x.platform}:${norm(x.title)}`;
    if (x.platform === 'steam' && /^\d+$/.test(x.id) && byId.has(`steam:${x.id}`)) {
      const e = byId.get(`steam:${x.id}`);
      inheritGenres(e, x);
      // запись по id могла быть слита с другой по названию — тогда живая запись в byTitle
      inheritGenres(byTitle.get(`${e.platform}:${norm(e.title)}`), x);
      continue;
    }
    if (byTitle.has(tkey)) { inheritGenres(byTitle.get(tkey), x); continue; }
    const g = { ...x, id: `galaxy-${x.id}` };
    if (x.platform === 'steam' && /^\d+$/.test(x.id)) Object.assign(g, { id: x.id }, steam.cover(x.id), steam.launchInfo(x.id), x.cover ? { cover: x.cover } : {});
    byTitle.set(tkey, g);
  }
  for (const g of byTitle.values()) {
    delete g.titleGuess;
    // Команды установки конкретной игры у этих магазинов нет: кнопка открывает клиент.
    if (!g.installed && hasClient(g.platform)) g.install = { type: 'openClient' };
  }
  return [...byTitle.values()].sort((a, b) => a.title.localeCompare(b.title, 'ru'));
}

// Магазин не ответил: неустановленные игры берём из прошлой библиотеки, иначе один скан без сети убрал бы их из списка.
function keepOwned(groups, previous) {
  const games = previous && Array.isArray(previous.games) ? previous.games : [];
  for (const group of groups.filter((x) => x.ownedFailed)) {
    for (const g of games) {
      if (!g || g.platform !== group.platform) continue;
      if (g.installed) { // время в игре приходит только из библиотеки аккаунта
        const cur = group.games.find((x) => x.id === g.id);
        if (cur) { cur.playtime ??= g.playtime; cur.lastPlayed ??= g.lastPlayed; }
        continue;
      }
      const { downloading, downloadPath, ...rest } = g; // загрузку подтверждает только свежий appmanifest
      group.games.push({ ...rest, ...(downloading ? steam.launchInfo(g.id) : {}) });
    }
  }
}

// previous — прошлая библиотека платформ (см. keepOwned).
// steamCache — кеш жанров Steam (см. src/genres/index.js); по умолчанию пустой: жанры только из Galaxy.
async function scanAll(settings, { catalogCache, saveEpicAuth, log = () => {}, steamCache, pcEpicDirs = [], previous = null } = {}) {
  log('Читаю реестр Windows…');
  const registry = await readRegistry();
  const rockstarDirs = (registry.rockstar || []).map((r) => r.InstallFolderEpic).filter((p) => typeof p === 'string' && /^[A-Za-z]:[\\/]/.test(p));
  log('Steam…');
  const [s, e, g] = await Promise.all([
    steam.scan({ regSteamPath: registry.steamPath, apiKey: settings.steamApiKey, steamId: settings.steamId }),
    epic.scan({
      auth: settings.epicAuth, catalogCache, saveAuth: saveEpicAuth, extraDirs: [...(settings.extraGameDirs || []), ...pcEpicDirs], rockstarDirs,
      drives: registry.drives, launcherInstalled: !!epic.launcherExeFromCommand(registry.epicCommand),
    }),
    gog.scan({ regGames: registry.gog, galaxyClient: registry.galaxyClient }),
  ]);
  const o = others.scan({ registry });
  const groups = [s, e, g, ...o];
  keepOwned(groups, previous);
  // До слияния: негодная обложка из Galaxy не должна вытеснить обложку Steam CDN.
  for (const list of [...groups.map((x) => x.games), g.extra]) sanitizeCovers(list);
  const games = annotate(merge(groups, g.extra), { steamCache });
  return {
    games,
    notes: groups.flatMap((x) => x.notes.map((n) => ({ platform: x.platform, text: n }))),
    detectedSteamId: s.steamId,
    clients: findClients(registry), // клиенты Ubisoft, EA, Battle.net: validateAction запускает только их
    galaxyClient: g.galaxyClient || null, // путь к GalaxyClient.exe из этого скана: validateAction принимает только его
    scannedAt: Date.now(),
  };
}

module.exports = { scanAll, merge, keepOwned, norm };
