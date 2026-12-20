// Разметка игр жанрами и признаками. Чистые функции, без сети и ввода-вывода.
//   game.rawGenres = { source: 'gog', genres: [...], themes: [...] }   (из GOG Galaxy, сырые строки IGDB)
//   steamCache     = { "570": { t, g: [steam genre ids], c: [steam category ids] } | { t, miss: true } }
//                    (допустим и целый файл кеша { v, steam: {...} })
//   -> game.genres (канонические id, до 4, порядок канона), game.features
'use strict';
const canon = require('./canon');

const APPID_RE = /^\d{1,10}$/;

function steamEntry(steamCache, game) {
  if (!steamCache || typeof steamCache !== 'object') return null;
  if (game.platform !== 'steam' || !APPID_RE.test(String(game.id))) return null;
  const map = steamCache.steam && typeof steamCache.steam === 'object' ? steamCache.steam : steamCache;
  const e = Object.prototype.hasOwnProperty.call(map, String(game.id)) ? map[String(game.id)] : null;
  return e && typeof e === 'object' && !e.miss ? e : null;
}

const list = (v) => (Array.isArray(v) ? v : []);

// Возвращает { genres, features } для одной игры.
function classify(game, steamCache) {
  const ordered = []; // приоритет: Galaxy, затем Steam
  let hasUnmapped = false;
  const add = (id) => { if (id && !ordered.includes(id)) ordered.push(id); };

  const raw = game && game.rawGenres;
  if (raw && typeof raw === 'object') {
    for (const n of list(raw.genres)) { const id = canon.mapGogGenre(n); if (id) add(id); else if (typeof n === 'string' && n.trim()) hasUnmapped = true; }
    for (const n of list(raw.themes)) add(canon.mapGogTheme(n)); // несопоставленные темы игнорируются
  }

  const features = new Set();
  const e = steamEntry(steamCache, game);
  if (e) {
    for (const gid of list(e.g)) {
      if (canon.isSteamGenreIgnored(gid)) continue;
      const id = canon.mapSteamGenre(gid);
      if (id) add(id); else hasUnmapped = true;
    }
    for (const cid of list(e.c)) { const f = canon.mapSteamCategory(cid); if (f) features.add(f); }
  }

  let genres = ordered.filter((id) => id !== 'other');
  const hadOther = ordered.includes('other');
  if (!genres.length && (hadOther || hasUnmapped)) genres = ['other'];
  genres = genres.slice(0, canon.MAX_GENRES).sort((a, b) => canon.CANON_ORDER.get(a) - canon.CANON_ORDER.get(b));
  return { genres, features: [...features].sort((a, b) => canon.FEATURE_ORDER.get(a) - canon.FEATURE_ORDER.get(b)) };
}

// Проставляет genres/features каждой игре (на месте) и возвращает тот же массив.
function annotate(games, { steamCache } = {}) {
  for (const g of games || []) {
    const r = classify(g, steamCache);
    g.genres = r.genres;
    g.features = r.features;
  }
  return games;
}

module.exports = { annotate, classify, canon };
