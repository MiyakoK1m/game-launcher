// Ubisoft Connect, EA app and Battle.net — installed games from the Windows registry.
'use strict';
const path = require('path');

function exeFromIcon(icon) {
  if (!icon) return null;
  const p = icon.replace(/^"|"$/g, '').replace(/,\s*-?\d+$/, '').replace(/^"|"$/g, '');
  return /\.exe$/i.test(p) ? p : null;
}

function scanUbisoft(regInstalls) {
  return regInstalls
    .filter((g) => g.InstallDir)
    .map((g) => {
      const dir = g.InstallDir.replace(/[\\/]+$/, '');
      return {
        platform: 'ubisoft',
        id: String(g._key),
        title: path.win32.basename(dir),
        installed: true,
        owned: true,
        installPath: dir,
        launch: { type: 'url', url: `uplay://launch/${g._key}/0` },
        store: 'https://store.ubisoft.com',
      };
    });
}

const LAUNCHERS = /^(EA app|EA Desktop|Origin|Battle\.net|Blizzard Battle\.net|Ubisoft Connect|Uplay)\b/i;

function scanUninstall(entries) {
  const games = [];
  for (const e of entries) {
    const name = e.DisplayName;
    if (!name || LAUNCHERS.test(name) || e.SystemComponent === '1') continue;
    const pub = e.Publisher || '';
    let platform = null;
    if (/Blizzard/i.test(pub)) platform = 'battlenet';
    else if (/Electronic Arts|^EA\b|EA Swiss/i.test(pub) || /EA Games/i.test(e.InstallLocation || '')) platform = 'ea';
    if (!platform) continue;
    const exe = exeFromIcon(e.DisplayIcon);
    const dir = e.InstallLocation || (exe ? path.win32.dirname(exe) : null);
    games.push({
      platform,
      id: String(e._key),
      title: name,
      installed: true,
      owned: true,
      installPath: dir,
      size: e.EstimatedSize ? Number(e.EstimatedSize) * 1024 : null,
      launch: exe ? { type: 'exe', path: exe, cwd: path.win32.dirname(exe) } : dir ? { type: 'folder', path: dir } : null,
    });
  }
  return games;
}

function scan({ registry }) {
  return [
    { platform: 'ubisoft', found: registry.ubisoft.length > 0, games: scanUbisoft(registry.ubisoft), notes: [] },
    { platform: 'others', found: true, games: scanUninstall(registry.uninstall), notes: [] },
  ];
}

module.exports = { scan };
