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
const actions = require('../src/actions');
const epic = require('../src/scanners/epic');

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

  await test('Actions: белый список URL', () => {
    const ok = ['steam://rungameid/570', 'steam://install/1091500', 'goggalaxy://openGameView/gog_1207658924', 'uplay://launch/635/0',
      'com.epicgames.launcher://apps/ns%3Aid%3AFortnite?action=launch&silent=true', 'com.epicgames.launcher://apps/a%3Ab%3Ac?action=install',
      'https://store.steampowered.com/app/570', 'https://steamcommunity.com/dev/apikey', 'https://store.epicgames.com/library',
      'https://www.gog.com/account', 'https://store.ubisoft.com', 'https://store.ubisoft.com/ru/'];
    for (const u of ok) assert.ok(actions.isAllowedUrl(u), u);
    const bad = ['', null, undefined, 42, 'http://store.steampowered.com/app/1', 'https://evil.com/', 'https://store.steampowered.com.evil.com/',
      'https://store.steampowered.com@evil.com/', 'steam://rungameid/570 --foo', 'steam://run/570', 'steam://rungameid/abc', 'steam://rungameid/1/../x',
      'file:///C:/Windows/System32/calc.exe', 'javascript:alert(1)', 'ms-msdt:/id', 'com.epicgames.launcher://apps/x?action=launch&cmd=1',
      'com.epicgames.launcher://apps/x y?action=launch', 'goggalaxy://openGameView/gog_1;calc', 'uplay://launch/1/1', 'https://store.ubisoft.com.evil.com/'];
    for (const u of bad) assert.ok(!actions.isAllowedUrl(u), String(u));
  });

  await test('Actions: pickAction берёт действие из библиотеки, а не из запроса', () => {
    const games = [
      { platform: 'steam', id: '570', installed: true, launch: { type: 'url', url: 'steam://rungameid/570' }, installPath: 'C:\\g', store: 'https://store.steampowered.com/app/570' },
      { platform: 'steam', id: '10', installed: false, install: { type: 'url', url: 'steam://install/10' } },
    ];
    assert.deepStrictEqual(actions.pickAction(games, { key: 'steam:570', kind: 'launch' }), games[0].launch);
    assert.deepStrictEqual(actions.pickAction(games, { key: 'steam:570', kind: 'folder' }), { type: 'folder', path: 'C:\\g' });
    assert.deepStrictEqual(actions.pickAction(games, { key: 'steam:570', kind: 'store' }), { type: 'url', url: 'https://store.steampowered.com/app/570' });
    assert.strictEqual(actions.pickAction(games, { key: 'steam:10', kind: 'install' }).url, 'steam://install/10');
    // действие, присланное renderer-ом, игнорируется
    assert.deepStrictEqual(actions.pickAction(games, { key: 'steam:570', kind: 'launch', action: { type: 'exe', path: 'C:\\evil.exe' } }), games[0].launch);
    for (const bad of [null, 'x', {}, { key: 'steam:570' }, { key: 'steam:570', kind: 'exe' }, { key: 'steam:999', kind: 'launch' },
      { key: 'steam:10', kind: 'launch' }, { key: 'steam:570', kind: 'install' }, { key: 'steam:10', kind: 'folder' }, { key: 'steam:10', kind: 'store' },
      { key: { toString: () => 'steam:570' }, kind: 'launch' }]) {
      assert.throws(() => actions.pickAction(games, bad), Error, JSON.stringify(bad));
    }
    assert.throws(() => actions.pickAction(null, { key: 'steam:570', kind: 'launch' }));
  });

  await test('Actions: validateAction (папка, exe, URL)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'act-'));
    const exe = path.join(dir, 'game.exe');
    const txt = path.join(dir, 'readme.txt');
    const dirExe = path.join(dir, 'fake.exe');
    fs.writeFileSync(exe, 'MZ'); fs.writeFileSync(txt, 'x'); fs.mkdirSync(dirExe);
    assert.deepStrictEqual(actions.validateAction({ type: 'folder', path: dir }), { type: 'folder', path: dir });
    assert.throws(() => actions.validateAction({ type: 'folder', path: exe }), /Папка/); // файл — не каталог
    assert.throws(() => actions.validateAction({ type: 'folder', path: path.join(dir, 'nope') }), /Папка/);
    assert.throws(() => actions.validateAction({ type: 'folder' }));
    assert.deepStrictEqual(actions.validateAction({ type: 'exe', path: exe, cwd: dir }), { type: 'exe', path: exe, cwd: dir });
    assert.strictEqual(actions.validateAction({ type: 'exe', path: exe, cwd: path.join(dir, 'nope') }).cwd, dir); // плохой cwd → каталог exe
    assert.throws(() => actions.validateAction({ type: 'exe', path: txt }), /\.exe/);
    assert.throws(() => actions.validateAction({ type: 'exe', path: path.join(dir, 'missing.exe') }), /не найден/);
    assert.throws(() => actions.validateAction({ type: 'exe', path: dirExe }), /не найден/); // каталог с именем *.exe
    assert.ok(actions.validateAction({ type: 'url', url: 'steam://rungameid/1' }));
    assert.throws(() => actions.validateAction({ type: 'url', url: 'https://evil.com/' }), /ссылка/);
    assert.throws(() => actions.validateAction({ type: 'shell', cmd: 'calc' }));
    assert.throws(() => actions.validateAction(null));
  });

  await test('Actions: ссылки Epic кодируются и проходят белый список; справка и хосты Epic', () => {
    const u = epic.urls('ns', 'cat', 'Fortnite');
    assert.ok(actions.isAllowedUrl(u.launch.url) && actions.isAllowedUrl(u.install.url) && actions.isAllowedUrl(u.store));
    const weird = epic.urls('n s&x', "c'a(t)*", 'a/b?c=d&action=launch#x~');
    assert.ok(actions.isAllowedUrl(weird.launch.url), weird.launch.url);
    assert.ok(actions.isAllowedUrl(weird.install.url), weird.install.url);
    assert.ok(!/[ &#'()*~\/](?=[^?]*\?)/.test(weird.launch.url.replace('com.epicgames.launcher://apps/', '').split('?')[0]));
    assert.strictEqual(actions.helpUrl('steam-apikey'), 'https://steamcommunity.com/dev/apikey');
    for (const k of ['https://evil.com', '__proto__', 'constructor', 'toString', undefined, null]) assert.strictEqual(actions.helpUrl(k), null, String(k));
    assert.ok(actions.isEpicHost('https://www.epicgames.com/id/login') && actions.isEpicHost('https://epicgames.com/') && actions.isEpicHost('https://x.y.epicgames.com/'));
    for (const h of ['http://www.epicgames.com/', 'https://epicgames.com.evil.com/', 'https://evilepicgames.com/', 'https://evil.com/?https://www.epicgames.com/', 'x', 'javascript:1']) assert.ok(!actions.isEpicHost(h), h);
    assert.ok(actions.isEpicRedirect('https://www.epicgames.com/id/api/redirect?clientId=x&responseType=code'));
    for (const h of ['https://evil.com/id/api/redirect', 'https://www.epicgames.com.evil.com/id/api/redirect', 'https://www.epicgames.com/id/login?x=/id/api/redirect',
      'https://www.epicgames.com/id/api/redirect/x', 'http://www.epicgames.com/id/api/redirect', 'https://store.epicgames.com/id/api/redirect', '']) assert.ok(!actions.isEpicRedirect(h), h);
  });

  await test('Actions: все ссылки сканеров проходят белый список', () => {
    const urls = [];
    const steamG = steam.launchInfo('570');
    urls.push(steamG.launch.url, steamG.install.url, steamG.store);
    const [ubi] = others.scan({ registry: { ubisoft: [{ _key: '635', InstallDir: 'C:/G/AC/' }], uninstall: [] } });
    urls.push(ubi.games[0].launch.url, ubi.games[0].store);
    for (const u of urls) assert.ok(actions.isAllowedUrl(u), u);
  });

  console.log(`\n${passed} passed`);
})();
