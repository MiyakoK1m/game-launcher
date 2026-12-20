// GOG: installed games from the registry, owned games from the GOG Galaxy 2.0 database.
// Galaxy also stores games from other stores you linked in it (Ubisoft, EA, Battle.net, Xbox…),
// so its library is used to fill in those platforms too.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const GALAXY_DB = path.join(process.env.ProgramData || 'C:\\ProgramData', 'GOG.com', 'Galaxy', 'storage', 'galaxy-2.0.db');

const PREFIX_TO_PLATFORM = {
  gog: 'gog', steam: 'steam', epic: 'epic', uplay: 'ubisoft', origin: 'ea', ea: 'ea',
  battlenet: 'battlenet', xboxone: 'xbox', amazon: 'amazon', rockstar: 'rockstar',
};

function gogUrls(id, exe, dir) {
  return {
    launch: exe ? { type: 'exe', path: exe, cwd: dir } : { type: 'url', url: `goggalaxy://openGameView/gog_${id}` },
    install: { type: 'url', url: `goggalaxy://openGameView/gog_${id}` },
    store: 'https://www.gog.com/account',
  };
}

function scanInstalled(regGames) {
  return regGames
    .filter((g) => g.gameName && (g.path || g.exe))
    .map((g) => {
      const id = g.gameID || g._key;
      return {
        platform: 'gog',
        id: String(id),
        title: g.gameName,
        installed: true,
        owned: true,
        installPath: g.path,
        ...gogUrls(id, g.exe, g.workingDir || g.path),
      };
    });
}

const MAX_META_VALUES = 20;
const MAX_META_LEN = 64;

// Одно значение жанра/темы из любого известного формата: строка, {name}, {name:{"en-US"|"*"|любой язык}}, {slug}.
function metaName(item) {
  const str = (x) => (typeof x === 'string' && x.trim() ? x.trim() : '');
  if (typeof item === 'string') return str(item);
  if (!item || typeof item !== 'object' || Array.isArray(item)) return '';
  const n = item.name;
  if (typeof n === 'string' && str(n)) return str(n);
  if (n && typeof n === 'object' && !Array.isArray(n)) {
    const v = str(n['en-US']) || str(n['*']) || Object.values(n).map(str).find(Boolean);
    if (v) return v;
  }
  return str(item.slug);
}

function metaList(v) {
  if (typeof v === 'string') v = [v];
  if (!Array.isArray(v)) return [];
  const out = [];
  const seen = new Set();
  for (const item of v) {
    const name = metaName(item).slice(0, MAX_META_LEN);
    const k = name.toLowerCase();
    if (!name || seen.has(k)) continue;
    seen.add(k);
    out.push(name);
    if (out.length >= MAX_META_VALUES) break;
  }
  return out;
}

// value — JSON-строка GamePieces 'meta'/'originalMeta'. Возвращает { genres, themes } (всегда массивы) или null для битого JSON.
function parseMeta(value) {
  let v;
  try { v = typeof value === 'string' ? JSON.parse(value) : value; } catch { return null; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  return { genres: metaList(v.genres), themes: metaList(v.themes) };
}

const RELEASE_KEY_RE = /^[a-z0-9]+_[\w.-]{1,64}$/i;

async function readGalaxy(dbPath) {
  if (!fs.existsSync(dbPath)) return [];
  const initSqlJs = require('sql.js');
  const SQL = await initSqlJs({ locateFile: (f) => path.join(path.dirname(require.resolve('sql.js')), f) });
  let buf;
  try {
    buf = fs.readFileSync(dbPath);
  } catch {
    // Galaxy may hold the file open — read a copy.
    const tmp = path.join(os.tmpdir(), `galaxy-${Date.now()}.db`);
    fs.copyFileSync(dbPath, tmp);
    buf = fs.readFileSync(tmp);
    fs.unlinkSync(tmp);
  }
  const db = new SQL.Database(new Uint8Array(buf));
  try {
    const rows = db.exec(`
      SELECT gp.releaseKey, gpt.type, gp.value
      FROM GamePieces gp
      JOIN GamePieceTypes gpt ON gp.gamePieceTypeId = gpt.id
      WHERE gp.releaseKey IN (SELECT releaseKey FROM LibraryReleases)
        AND gpt.type IN ('title', 'originalTitle', 'originalImages', 'meta', 'originalMeta')`);
    // Ключи приходят из чужой БД: словарь без прототипа и белый список формата (защита от __proto__/constructor).
    const byKey = Object.create(null);
    const has = (k) => Object.prototype.hasOwnProperty.call(byKey, k);
    for (const [key, type, value] of (rows[0] && rows[0].values) || []) {
      if (typeof key !== 'string' || !RELEASE_KEY_RE.test(key)) continue;
      if (!has(key)) byKey[key] = {};
      const o = byKey[key];
      if (type === 'meta' || type === 'originalMeta') {
        const m = parseMeta(value);
        if (m && (m.genres.length || m.themes.length)) o[type] = m;
        continue;
      }
      try {
        const v = JSON.parse(value);
        if (type === 'title' && v.title) o.title = v.title;
        if (type === 'originalTitle' && v.title && !o.title) o.title = v.title;
        if (type === 'originalImages') o.cover = v.verticalCover || v.squareIcon || v.background;
      } catch { /* ignore */ }
    }
    return Object.entries(byKey)
      .filter(([, v]) => v.title)
      .map(([key, v]) => {
        const i = key.indexOf('_');
        // meta приоритетнее originalMeta; originalMeta — запасной, если в meta нет ни жанров, ни тем.
        const m = v.meta || v.originalMeta;
        const rawGenres = m ? { source: 'gog', genres: m.genres, themes: m.themes } : undefined;
        return { prefix: key.slice(0, i), id: key.slice(i + 1), title: v.title, cover: v.cover, rawGenres };
      });
  } finally {
    db.close();
  }
}

// galaxyDb — путь к базе Galaxy (по умолчанию из %ProgramData%; параметр нужен тестам, чтобы не подменять process.env).
async function scan({ regGames, galaxyDb = GALAXY_DB }) {
  const result = { platform: 'gog', found: regGames.length > 0 || fs.existsSync(galaxyDb), games: scanInstalled(regGames), extra: [], notes: [] };
  try {
    for (const g of await readGalaxy(galaxyDb)) {
      const platform = Object.prototype.hasOwnProperty.call(PREFIX_TO_PLATFORM, g.prefix) ? PREFIX_TO_PLATFORM[g.prefix] : undefined;
      if (!platform) continue;
      if (platform === 'gog') {
        result.games.push({ platform, id: g.id, title: g.title, installed: false, owned: true, cover: g.cover, ...(g.rawGenres ? { rawGenres: g.rawGenres } : {}), ...gogUrls(g.id) });
      } else {
        result.extra.push({ platform, id: g.id, title: g.title, installed: false, owned: true, cover: g.cover, ...(g.rawGenres ? { rawGenres: g.rawGenres } : {}) });
      }
    }
  } catch (e) {
    result.notes.push(`GOG Galaxy: ${e.message || e}`);
  }
  if (!fs.existsSync(galaxyDb) && regGames.length) {
    result.notes.push('Установите GOG Galaxy 2.0, чтобы видеть неустановленные игры GOG.');
  }
  return result;
}

module.exports = { scan, parseMeta };
