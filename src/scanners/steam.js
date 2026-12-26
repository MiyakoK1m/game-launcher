'use strict';
const fs = require('fs');
const path = require('path');
const vdf = require('../util/vdf');

const CDN = 'https://cdn.cloudflare.steamstatic.com/steam/apps';
// Tools and runtimes that Steam installs alongside games.
const NOT_GAMES = new Set(['228980', '1070560', '1391110', '1628350', '1493710', '1826330', '250820', '1161040', '2180100']);

const DOWNLOADS_URL = 'steam://open/downloads';

function readText(p) {
  try { return fs.readFileSync(p, 'utf8'); } catch { return null; }
}

function findSteamPath(regPath) {
  const candidates = [
    regPath,
    'C:\\Program Files (x86)\\Steam',
    'C:\\Program Files\\Steam',
  ].filter(Boolean).map((p) => p.replace(/\//g, path.sep));
  return candidates.find((p) => fs.existsSync(path.join(p, 'steamapps'))) || null;
}

function libraryFolders(steamPath) {
  const folders = new Set([path.join(steamPath, 'steamapps')]);
  const txt = readText(path.join(steamPath, 'steamapps', 'libraryfolders.vdf'));
  if (txt) {
    const root = vdf.get(vdf.parse(txt), 'libraryfolders') || {};
    for (const v of Object.values(root)) {
      const p = typeof v === 'string' ? v : vdf.get(v, 'path');
      if (p && typeof p === 'string') folders.add(path.join(p.replace(/\\\\/g, '\\'), 'steamapps'));
    }
  }
  return [...folders];
}

// SteamID64 of the account that was signed in last.
function detectSteamId(steamPath) {
  const txt = steamPath && readText(path.join(steamPath, 'config', 'loginusers.vdf'));
  if (!txt) return null;
  const users = vdf.get(vdf.parse(txt), 'users') || {};
  const ids = Object.keys(users);
  return ids.find((id) => vdf.get(users[id], 'MostRecent') === '1') || ids[0] || null;
}

function cover(appid) {
  return { cover: `${CDN}/${appid}/library_600x900.jpg`, coverFallback: `${CDN}/${appid}/header.jpg` };
}

function launchInfo(appid) {
  return {
    launch: { type: 'url', url: `steam://rungameid/${appid}` },
    install: { type: 'url', url: `steam://install/${appid}` },
    store: `https://store.steampowered.com/app/${appid}`,
  };
}

// StateFlags: бит 4 - FullyInstalled. Нет значения или оно не число - считаем установленной.
function isDownloading(flags) {
  return typeof flags === 'string' && /^\d+$/.test(flags.trim()) && (Number(flags) & 4) === 0;
}

function scanInstalled(steamPath) {
  const games = [];
  if (!steamPath) return games;
  for (const dir of libraryFolders(steamPath)) {
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => /^appmanifest_\d+\.acf$/i.test(f)); } catch { continue; }
    for (const f of files) {
      const txt = readText(path.join(dir, f));
      if (!txt) continue;
      const st = vdf.get(vdf.parse(txt), 'AppState') || {};
      const appid = String(vdf.get(st, 'appid') || f.match(/\d+/)[0]);
      if (NOT_GAMES.has(appid)) continue;
      const name = vdf.get(st, 'name') || `Steam ${appid}`;
      if (/^(Steamworks|Proton|Steam Linux Runtime)/i.test(name)) continue;
      if (isDownloading(vdf.get(st, 'StateFlags'))) {
        games.push({
          platform: 'steam',
          id: appid,
          title: name,
          installed: false,
          downloading: true,
          owned: true,
          ...(vdf.get(st, 'installdir') ? { downloadPath: path.join(dir, 'common', vdf.get(st, 'installdir')) } : {}), // только для дедупликации с играми «ПК»
          ...cover(appid),
          ...launchInfo(appid),
          install: { type: 'url', url: DOWNLOADS_URL },
        });
        continue;
      }
      games.push({
        platform: 'steam',
        id: appid,
        title: name,
        installed: true,
        owned: true,
        installPath: path.join(dir, 'common', vdf.get(st, 'installdir') || ''),
        size: Number(vdf.get(st, 'SizeOnDisk')) || null,
        ...cover(appid),
        ...launchInfo(appid),
      });
    }
  }
  return games;
}

async function fetchOwned(apiKey, steamId) {
  if (!apiKey || !steamId) return { games: [], note: 'Для полной библиотеки Steam укажите Steam Web API Key в настройках.' };
  const url = `https://api.steampowered.com/IPlayerService/GetOwnedGames/v1/?key=${encodeURIComponent(apiKey)}&steamid=${encodeURIComponent(steamId)}&include_appinfo=1&include_played_free_games=1&format=json`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Steam API: HTTP ${res.status} (проверьте API Key)`);
  const data = await res.json();
  const list = (data.response && data.response.games) || [];
  if (!list.length) {
    return { games: [], note: 'Steam вернул пустую библиотеку. Проверьте, что в настройках приватности Steam «Игровая информация» открыта.' };
  }
  return {
    games: list.map((g) => ({
      platform: 'steam',
      id: String(g.appid),
      title: g.name || `Steam ${g.appid}`,
      installed: false,
      owned: true,
      playtime: g.playtime_forever || 0,
      lastPlayed: g.rtime_last_played ? g.rtime_last_played * 1000 : null,
      ...cover(g.appid),
      ...launchInfo(g.appid),
    })),
  };
}

async function scan({ regSteamPath, apiKey, steamId }) {
  const steamPath = findSteamPath(regSteamPath);
  const sid = steamId || detectSteamId(steamPath);
  const result = { platform: 'steam', found: !!steamPath, games: scanInstalled(steamPath), notes: [], steamId: sid };
  try {
    const owned = await fetchOwned(apiKey, sid);
    result.games.push(...owned.games);
    if (owned.note) result.notes.push(owned.note);
  } catch (e) {
    result.notes.push(String(e.message || e));
    result.ownedFailed = true; // библиотека аккаунта не получена: scanAll оставит прежние неустановленные игры
  }
  return result;
}

module.exports = { scan, detectSteamId, findSteamPath, launchInfo, cover };
