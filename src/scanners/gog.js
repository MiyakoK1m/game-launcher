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

const CLIENT_EXE = 'GalaxyClient.exe';

// Путь к GalaxyClient.exe из значения реестра (папка клиента или сам exe). null - клиента нет или файл не найден.
function resolveGalaxyClient(value, fsApi = fs) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) return null;
  const v = value.trim().replace(/^"+|"+$/g, '');
  if (!path.win32.isAbsolute(v) && !path.isAbsolute(v)) return null;
  const exe = path.basename(v).toLowerCase() === CLIENT_EXE.toLowerCase() ? v : path.join(v, CLIENT_EXE);
  try { return fsApi.statSync(exe).isFile() ? exe : null; } catch { return null; }
}

// Запуск через клиент Galaxy: GalaxyClient.exe /command=runGame /gameId=<id> /path=<папка игры> (ADR 8).
// goggalaxy://openGameView/... только открывает страницу игры. Аргументы собирает сканер, main их перепроверяет (validateAction).
function gogUrls(id, exe, dir, client, gameDir) {
  const view = { type: 'url', url: `goggalaxy://openGameView/gog_${id}` };
  const viaClient = client && gameDir && /^\d+$/.test(String(id));
  return {
    launch: viaClient ? { type: 'client', exe: client, args: ['/command=runGame', `/gameId=${id}`, `/path=${gameDir}`], cwd: path.dirname(client) }
      : exe ? { type: 'exe', path: exe, cwd: dir } : view,
    ...(viaClient && exe ? { launchExeFallback: { type: 'exe', path: exe, cwd: dir } } : {}), // «Запустить напрямую (exe)»
    install: view,
    store: 'https://www.gog.com/account',
  };
}

function scanInstalled(regGames, client) {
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
        ...gogUrls(id, g.exe, g.workingDir || g.path, client, g.path),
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

// sql-wasm.wasm читается с диска один раз (при старте приложения) и дальше берётся из памяти: повторный запуск того же
// portable-файла перезаписывает папку распаковки, и файл на диске может исчезнуть (ADR 6.2).
let wasmBinary = null;
let sqlPromise = null;
const defaultWasmPath = () => path.join(path.dirname(require.resolve('sql.js')), 'sql-wasm.wasm');
function preloadWasm(wasmPath = defaultWasmPath()) {
  if (!wasmBinary) wasmBinary = fs.readFileSync(wasmPath);
  return wasmBinary.length;
}
function getSql() {
  if (!sqlPromise) {
    sqlPromise = (async () => {
      preloadWasm();
      return require('sql.js')({ wasmBinary });
    })();
    sqlPromise.catch(() => { sqlPromise = null; }); // сбой не кешируем
  }
  return sqlPromise;
}
const resetSqlForTests = () => { wasmBinary = null; sqlPromise = null; };

async function readGalaxy(dbPath) {
  if (!fs.existsSync(dbPath)) return [];
  const SQL = await getSql();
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
// galaxyClient - значение реестра GalaxyClient\paths\client (папка клиента).
async function scan({ regGames, galaxyDb = GALAXY_DB, galaxyClient = null }) {
  const client = resolveGalaxyClient(galaxyClient);
  const result = { platform: 'gog', found: regGames.length > 0 || fs.existsSync(galaxyDb), games: scanInstalled(regGames, client), extra: [], notes: [], galaxyClient: client };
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

module.exports = { scan, parseMeta, resolveGalaxyClient, preloadWasm, resetSqlForTests };
