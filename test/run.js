// Offline tests for the parsers and merge logic (run with: npm test).
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vdf = require('../src/util/vdf');
const steam = require('../src/scanners/steam');
const others = require('../src/scanners/others');
const { merge } = require('../src/library');

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('✓', name); } catch (e) { console.error('✗', name, '\n ', e); process.exitCode = 1; }
};

(async () => {
  await test('VDF parser', () => {
    const o = vdf.parse(`"libraryfolders"\n{\n\t"0"\n\t{\n\t\t"path"\t\t"D:\\\\SteamLibrary"\n\t\t"apps" { "570" "123" }\n\t}\n}`);
    assert.strictEqual(vdf.get(o, 'LibraryFolders', '0', 'path'), 'D:\\SteamLibrary');
    assert.strictEqual(vdf.get(o, 'libraryfolders', '0', 'apps', '570'), '123');
  });

  await test('Steam: installed games from appmanifest + library folders', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steam-'));
    const lib2 = fs.mkdtempSync(path.join(os.tmpdir(), 'lib2-'));
    fs.mkdirSync(path.join(root, 'steamapps'));
    fs.mkdirSync(path.join(root, 'config'));
    fs.mkdirSync(path.join(lib2, 'steamapps'));
    fs.writeFileSync(path.join(root, 'steamapps', 'libraryfolders.vdf'),
      `"libraryfolders" { "0" { "path" "${root.replace(/\\/g, '\\\\')}" } "1" { "path" "${lib2.replace(/\\/g, '\\\\')}" } }`);
    fs.writeFileSync(path.join(root, 'steamapps', 'appmanifest_570.acf'), `"AppState" { "appid" "570" "name" "Dota 2" "installdir" "dota 2 beta" "SizeOnDisk" "40000000000" }`);
    fs.writeFileSync(path.join(lib2, 'steamapps', 'appmanifest_1091500.acf'), `"AppState" { "appid" "1091500" "name" "Cyberpunk 2077" "installdir" "Cyberpunk 2077" }`);
    fs.writeFileSync(path.join(lib2, 'steamapps', 'appmanifest_228980.acf'), `"AppState" { "appid" "228980" "name" "Steamworks Common Redistributables" }`);
    fs.writeFileSync(path.join(root, 'config', 'loginusers.vdf'), `"users" { "76561190000000001" { "MostRecent" "0" } "76561190000000002" { "MostRecent" "1" } }`);
    const r = await steam.scan({ regSteamPath: root });
    assert.deepStrictEqual(r.games.map((g) => g.title).sort(), ['Cyberpunk 2077', 'Dota 2']);
    assert.strictEqual(r.steamId, '76561190000000002');
    assert.ok(r.notes[0].includes('API Key'));
    assert.strictEqual(r.games.find((g) => g.id === '570').launch.url, 'steam://rungameid/570');
  });

  await test('Ubisoft / EA / Battle.net from registry data', () => {
    const [ubi, oth] = others.scan({ registry: {
      ubisoft: [{ _key: '635', InstallDir: 'C:/Games/Assassin\'s Creed Origins/' }],
      uninstall: [
        { _key: 'x1', DisplayName: 'Battlefield 2042', Publisher: 'Electronic Arts', DisplayIcon: '"C:\\EA\\BF2042\\bf.exe",0', InstallLocation: 'C:\\EA\\BF2042' },
        { _key: 'x2', DisplayName: 'Battle.net', Publisher: 'Blizzard Entertainment' },
        { _key: 'x3', DisplayName: 'Diablo IV', Publisher: 'Blizzard Entertainment', InstallLocation: 'D:\\Diablo IV' },
        { _key: 'x4', DisplayName: '7-Zip', Publisher: 'Igor Pavlov' },
      ],
    } });
    assert.strictEqual(ubi.games[0].title, "Assassin's Creed Origins");
    assert.strictEqual(ubi.games[0].launch.url, 'uplay://launch/635/0');
    assert.deepStrictEqual(oth.games.map((g) => `${g.platform}:${g.title}`), ['ea:Battlefield 2042', 'battlenet:Diablo IV']);
    assert.strictEqual(oth.games[0].launch.path, 'C:\\EA\\BF2042\\bf.exe');
  });

  await test('Merge: installed + owned collapse into one entry; Galaxy extras fill gaps', () => {
    const games = merge([
      { games: [
        { platform: 'steam', id: '570', title: 'Dota 2', installed: true, owned: true, installPath: 'C:/x', size: 10 },
        { platform: 'steam', id: '570', title: 'Dota 2', installed: false, owned: true, playtime: 600, cover: 'c' },
        { platform: 'steam', id: '10', title: 'Counter-Strike', installed: false, owned: true },
        { platform: 'epic', id: 'Fortnite', title: 'Fortnite®', installed: true, owned: true },
      ] },
    ], [
      { platform: 'steam', id: '570', title: 'Dota 2' },
      { platform: 'epic', id: 'xyz', title: 'Fortnite' },
      { platform: 'ubisoft', id: '1', title: 'Far Cry 6' },
    ]);
    assert.strictEqual(games.length, 4);
    const dota = games.find((g) => g.id === '570');
    assert.strictEqual(dota.installed, true);
    assert.strictEqual(dota.playtime, 600);
    assert.strictEqual(dota.installPath, 'C:/x');
    assert.ok(games.find((g) => g.title === 'Far Cry 6' && !g.installed));
  });

  await test('GOG Galaxy database reader', async () => {
    const initSqlJs = require('sql.js');
    const SQL = await initSqlJs();
    const db = new SQL.Database();
    db.run(`CREATE TABLE LibraryReleases (releaseKey TEXT, userId INT);
            CREATE TABLE GamePieceTypes (id INT, type TEXT);
            CREATE TABLE GamePieces (releaseKey TEXT, gamePieceTypeId INT, userId INT, value TEXT);
            INSERT INTO GamePieceTypes VALUES (1,'title'),(2,'originalImages'),(3,'meta');
            INSERT INTO LibraryReleases VALUES ('gog_1207658924',1),('uplay_635',1),('steam_570',1);
            INSERT INTO GamePieces VALUES ('gog_1207658924',1,1,'{"title":"The Witcher 3"}'),
              ('gog_1207658924',2,1,'{"verticalCover":"https://img/w3.jpg"}'),
              ('uplay_635',1,1,'{"title":"Assassin''s Creed Origins"}'),
              ('steam_570',1,1,'{"title":"Dota 2"}');`);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-'));
    fs.mkdirSync(path.join(dir, 'GOG.com', 'Galaxy', 'storage'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'GOG.com', 'Galaxy', 'storage', 'galaxy-2.0.db'), Buffer.from(db.export()));
    process.env.ProgramData = dir;
    delete require.cache[require.resolve('../src/scanners/gog')];
    const gog = require('../src/scanners/gog');
    const r = await gog.scan({ regGames: [{ _key: '1207658924', gameID: '1207658924', gameName: 'The Witcher 3', path: 'C:\\GOG\\W3', exe: 'C:\\GOG\\W3\\w3.exe' }] });
    assert.deepStrictEqual(r.notes, []);
    const all = merge([r], r.extra);
    const w3 = all.find((g) => g.platform === 'gog');
    assert.strictEqual(w3.installed, true);
    assert.strictEqual(w3.cover, 'https://img/w3.jpg');
    assert.strictEqual(w3.launch.type, 'exe');
    assert.ok(all.find((g) => g.platform === 'ubisoft'));
    assert.strictEqual(all.find((g) => g.platform === 'steam').launch.url, 'steam://rungameid/570');
  });

  console.log(`\n${passed} passed`);
})();
