'use strict';
const { readRegistry } = require('./util/registry');
const steam = require('./scanners/steam');
const epic = require('./scanners/epic');
const gog = require('./scanners/gog');
const others = require('./scanners/others');

const norm = (s) => String(s || '').toLowerCase().replace(/[™®©:’'`".,!?\-–—_]/g, ' ').replace(/\s+/g, ' ').trim();

function mergeInto(a, b) {
  a.installed = a.installed || b.installed;
  a.owned = a.owned || b.owned;
  for (const k of ['installPath', 'size', 'launch']) if (b.installed && b[k]) a[k] = b[k];
  for (const [k, v] of Object.entries(b)) if (a[k] === undefined || a[k] === null) a[k] = v;
  if (b.playtime) a.playtime = Math.max(a.playtime || 0, b.playtime);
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
  // Games known only from GOG Galaxy integrations.
  for (const x of extra) {
    if (x.platform === 'steam' && /^\d+$/.test(x.id) && byId.has(`steam:${x.id}`)) continue;
    const tkey = `${x.platform}:${norm(x.title)}`;
    if (byTitle.has(tkey)) continue;
    const g = { ...x, id: `galaxy-${x.id}` };
    if (x.platform === 'steam' && /^\d+$/.test(x.id)) Object.assign(g, { id: x.id }, steam.cover(x.id), steam.launchInfo(x.id), x.cover ? { cover: x.cover } : {});
    byTitle.set(tkey, g);
  }
  return [...byTitle.values()].sort((a, b) => a.title.localeCompare(b.title, 'ru'));
}

async function scanAll(settings, { catalogCache, saveEpicAuth, log = () => {} }) {
  log('Читаю реестр Windows…');
  const registry = await readRegistry();
  log('Steam…');
  const [s, e, g] = await Promise.all([
    steam.scan({ regSteamPath: registry.steamPath, apiKey: settings.steamApiKey, steamId: settings.steamId }),
    epic.scan({ auth: settings.epicAuth, catalogCache, saveAuth: saveEpicAuth }),
    gog.scan({ regGames: registry.gog }),
  ]);
  const o = others.scan({ registry });
  const groups = [s, e, g, ...o];
  const games = merge(groups, g.extra);
  return {
    games,
    notes: groups.flatMap((x) => x.notes.map((n) => ({ platform: x.platform, text: n }))),
    detectedSteamId: s.steamId,
    scannedAt: Date.now(),
  };
}

module.exports = { scanAll, merge, norm };
