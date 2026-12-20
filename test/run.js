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
const autostart = require('../src/autostart');
const upd = require('../src/updater');
const { EventEmitter } = require('events');

// Временные папки теста удаляются при выходе.
const tmpDirs = [];
const mkTmp = (prefix) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); tmpDirs.push(d); return d; };
process.on('exit', () => { for (const d of tmpDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ } } });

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
    const root = mkTmp('steam-');
    const lib2 = mkTmp('lib2-');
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
    const dir = mkTmp('pd-');
    fs.mkdirSync(path.join(dir, 'GOG.com', 'Galaxy', 'storage'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'GOG.com', 'Galaxy', 'storage', 'galaxy-2.0.db'), Buffer.from(db.export()));
    // Путь к базе передаём параметром: без подмены process.env.ProgramData и сброса кэша require (тест не зависит от порядка и окружения).
    const gog = require('../src/scanners/gog');
    const r = await gog.scan({ galaxyDb: path.join(dir, 'GOG.com', 'Galaxy', 'storage', 'galaxy-2.0.db'), regGames: [{ _key: '1207658924', gameID: '1207658924', gameName: 'The Witcher 3', path: 'C:\\GOG\\W3', exe: 'C:\\GOG\\W3\\w3.exe' }] });
    assert.deepStrictEqual(r.notes, []);
    const all = merge([r], r.extra);
    const w3 = all.find((g) => g.platform === 'gog');
    assert.strictEqual(w3.installed, true);
    assert.strictEqual(w3.cover, 'https://img/w3.jpg');
    assert.strictEqual(w3.launch.type, 'exe');
    assert.ok(all.find((g) => g.platform === 'ubisoft'));
    assert.strictEqual(all.find((g) => g.platform === 'steam').launch.url, 'steam://rungameid/570');
    fs.rmSync(dir, { recursive: true, force: true });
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
    const dir = mkTmp('act-');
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

  // ---- Epic: .egstore ----
  const zlib = require('zlib');
  const egstore = require('../src/util/egstore');
  const fstr = (v, wide) => {
    if (!v) return Buffer.alloc(4);
    if (wide) { const b = Buffer.from(v + '\0', 'utf16le'); const h = Buffer.alloc(4); h.writeInt32LE(-(b.length / 2)); return Buffer.concat([h, b]); }
    const b = Buffer.from(v + '\0', 'utf8'); const h = Buffer.alloc(4); h.writeInt32LE(b.length); return Buffer.concat([h, b]);
  };
  const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const makeManifest = (app, build, exe, { wide = false, compress = true } = {}) => {
    const body = Buffer.concat([Buffer.from([0]), u32(18), Buffer.from([0]), u32(0), fstr(app, wide), fstr(build, wide), fstr(exe, wide), fstr('', wide), Buffer.alloc(64, 7)]);
    const meta = Buffer.concat([u32(body.length + 4), body]);
    const data = compress ? zlib.deflateSync(meta) : meta;
    const header = Buffer.concat([u32(0x44bec00c), u32(41), u32(meta.length), u32(data.length), Buffer.alloc(20), Buffer.from([compress ? 1 : 0]), u32(18)]);
    return Buffer.concat([header, data]);
  };

  await test('egstore: бинарный манифест (zlib, UTF-8 и UTF-16), JSON, мусор', () => {
    let m = egstore.parseManifestBuffer(makeManifest('9d2d0eb64d5c44529cece33fe2a46482', '1.0.3889.0_v1', 'PlayGTAV.exe'));
    assert.deepStrictEqual([m.appName, m.buildVersion, m.launchExe], ['9d2d0eb64d5c44529cece33fe2a46482', '1.0.3889.0_v1', 'PlayGTAV.exe']);
    m = egstore.parseManifestBuffer(makeManifest('App', 'в1', 'Игра.exe', { wide: true }));
    assert.deepStrictEqual([m.appName, m.buildVersion, m.launchExe], ['App', 'в1', 'Игра.exe']);
    m = egstore.parseManifestBuffer(makeManifest('Raw', '1', 'a.exe', { compress: false }));
    assert.strictEqual(m.appName, 'Raw');
    m = egstore.parseManifestBuffer(Buffer.from('{"AppNameString":"Old","LaunchExeString":"o.exe","BuildVersionString":"2"}'));
    assert.deepStrictEqual([m.appName, m.launchExe, m.buildVersion], ['Old', 'o.exe', '2']);
    assert.throws(() => egstore.parseManifestBuffer(Buffer.from('garbage-garbage-garbage')));
    assert.throws(() => egstore.parseManifestBuffer(makeManifest('A', 'b', 'c.exe').subarray(0, 60)));
  });

  const mkEgs = () => {
    const tmp = mkTmp('egs-');
    const gd = path.join(tmp, 'Games', 'GTAV');
    fs.mkdirSync(path.join(gd, '.egstore'), { recursive: true });
    fs.writeFileSync(path.join(gd, '.egstore', 'X.manifest'), makeManifest('9d2d0eb64d5c44529cece33fe2a46482', '1.0', 'PlayGTAV.exe'));
    fs.writeFileSync(path.join(gd, 'PlayGTAV.exe'), 'MZ');
    return { tmp, gd };
  };

  await test('Epic: установка без лаунчера находится по .egstore; merge с библиотекой аккаунта', async () => {
    const { tmp, gd } = mkEgs();
    fs.mkdirSync(path.join(tmp, 'Games', 'Empty'));
    const r = await epic.scan({ roots: [path.join(tmp, 'Games'), path.join(tmp, 'nope')], manifestsDir: path.join(tmp, 'no-manifests'), });
    assert.strictEqual(r.games.length, 1);
    const g = r.games[0];
    assert.strictEqual(g.id, '9d2d0eb64d5c44529cece33fe2a46482');
    assert.strictEqual(g.title, 'GTAV');
    assert.ok(g.installed);
    assert.deepStrictEqual(g.launch, { type: 'exe', path: path.join(gd, 'PlayGTAV.exe'), cwd: gd });
    assert.deepStrictEqual(actions.validateAction(actions.pickAction(merge([r]), { key: `epic:${g.id}`, kind: 'launch' })).type, 'exe');
    const account = { platform: 'epic', games: [{ platform: 'epic', id: g.id, title: 'Grand Theft Auto V', installed: false, owned: true, ns: 'n', catalogId: 'c', cover: 'u', ...epic.urls('n', 'c', g.id) }] };
    const merged = merge([r, account]);
    assert.strictEqual(merged.length, 1);
    assert.ok(merged[0].installed && merged[0].launch.type === 'exe' && merged[0].installPath === gd);
    assert.strictEqual(merged[0].title, 'Grand Theft Auto V');
    assert.strictEqual(merged[0].cover, 'u');
    assert.ok(!('titleGuess' in merged[0]));
    // порядок наоборот и пользовательская папка (сама папка игры)
    const r2 = await epic.scan({ roots: [], extraDirs: [gd], manifestsDir: path.join(tmp, 'x') });
    assert.strictEqual(r2.games.length, 1);
    const m2 = merge([account, r2]);
    assert.ok(m2.length === 1 && m2[0].installed && m2[0].title === 'Grand Theft Auto V');
  });

  await test('Epic: .mancpn даёт ns/catalogId; при установленном лаунчере запуск через URL; дубликат с .item убирается', async () => {
    const { tmp, gd } = mkEgs();
    fs.writeFileSync(path.join(gd, '.egstore', 'X.mancpn'), JSON.stringify({ AppName: '9d2d0eb64d5c44529cece33fe2a46482', CatalogNamespace: 'ns1', CatalogItemId: 'cat1' }));
    const launcher = path.join(tmp, 'Launcher');
    fs.mkdirSync(path.join(launcher, 'Data', 'Manifests'), { recursive: true });
    const cache = { 'ns1:cat1': { title: 'Grand Theft Auto V' } };
    let r = await epic.scan({ roots: [path.join(tmp, 'Games')], manifestsDir: path.join(launcher, 'Data', 'Manifests'), launcherInstalled: true, catalogCache: cache });
    assert.strictEqual(r.games.length, 1);
    assert.strictEqual(r.games[0].title, 'Grand Theft Auto V');
    assert.ok(r.games[0].launch.url.startsWith('com.epicgames.launcher://apps/ns1%3Acat1%3A'));
    assert.ok(actions.isAllowedUrl(r.games[0].launch.url));
    fs.writeFileSync(path.join(launcher, 'Data', 'Manifests', 'a.item'), JSON.stringify({ AppName: '9d2d0eb64d5c44529cece33fe2a46482', DisplayName: 'GTA from item', InstallLocation: gd, CatalogNamespace: 'ns1', CatalogItemId: 'cat1' }));
    r = await epic.scan({ roots: [], manifestsDir: path.join(launcher, 'Data', 'Manifests'), launcherInstalled: true, catalogCache: cache });
    assert.strictEqual(r.games.length, 1);
    assert.strictEqual(r.games[0].title, 'GTA from item');
  });

  await test('Настройки: sanitizeGameDirs', () => {
    assert.deepStrictEqual(actions.sanitizeGameDirs([' C:\\EGS\\ ', '"D:/Game/Epic Games"', '', 'c:\\egs']), ['C:\\EGS', 'D:\\Game\\Epic Games']);
    for (const bad of [['relative\\x'], ['\\\\srv\\share'], ['C:\\a\\..\\b'], ['C:\\a|b'], ['C:\\' + 'x'.repeat(300)], [5], 'x', [...Array(21)].map((_, i) => `C:\\g${i}`)]) assert.throws(() => actions.sanitizeGameDirs(bad), JSON.stringify(bad).slice(0, 30));
  });

  await test('Автозапуск: argv и path/args для setLoginItemSettings', () => {
    assert.deepStrictEqual(autostart.parseArgv(['a.exe', '--hidden']), { hidden: true, bigpicture: false });
    assert.deepStrictEqual(autostart.parseArgv(['a.exe', '--bigpicture']), { hidden: false, bigpicture: true });
    assert.deepStrictEqual(autostart.parseArgv(undefined), { hidden: false, bigpicture: false });
    assert.strictEqual(autostart.parseArgv(['--hidden-start']).hidden, false);
    const base = { execPath: 'C:\\App\\GL.exe' };
    assert.deepStrictEqual(autostart.loginItemOptions({ ...base, hidden: false }), { path: 'C:\\App\\GL.exe', args: [], portable: false });
    assert.deepStrictEqual(autostart.loginItemOptions({ ...base, hidden: true }), { path: 'C:\\App\\GL.exe', args: ['--hidden'], portable: false });
    // portable: путь к самому .exe, а не к временной распаковке
    const p = autostart.loginItemOptions({ execPath: 'C:\\Temp\\x\\GL.exe', portableFile: 'D:\\Games\\GL-Portable.exe', hidden: true, appPath: 'ignored' });
    assert.deepStrictEqual(p, { path: 'D:\\Games\\GL-Portable.exe', args: ['--hidden'], portable: true });
    assert.strictEqual(autostart.loginItemOptions({ ...base, portableFile: '  ', hidden: false }).portable, false);
    assert.deepStrictEqual(autostart.loginItemOptions({ execPath: 'electron.exe', appPath: 'C:\\src', hidden: true }).args, ['C:\\src', '--hidden']);
  });

  await test('Автозапуск: валидация запроса и объединение состояния', () => {
    assert.deepStrictEqual(autostart.validateRequest({ enabled: true, hidden: false }), { enabled: true, hidden: false });
    for (const bad of [null, undefined, 'x', [], {}, { enabled: 1, hidden: false }, { enabled: true }, { enabled: 'true', hidden: false }, { enabled: true, hidden: null }]) assert.throws(() => autostart.validateRequest(bad), JSON.stringify(bad));
    assert.deepStrictEqual(autostart.combineState(false, false), { enabled: false, hidden: false });
    assert.deepStrictEqual(autostart.combineState(true, false), { enabled: true, hidden: false });
    assert.deepStrictEqual(autostart.combineState(false, true), { enabled: true, hidden: true });
  });

  await test('автозапуск: interpretLoginSettings (форма данных Electron: args без ключей)', () => {
    const I0 = autostart.interpretLoginSettings;
    const EXE = 'C:\\Users\\Me\\AppData\\Local\\Programs\\Game Launcher\\Game Launcher.exe';
    const exp = { path: EXE, args: [] };
    const I = (s, o = exp) => I0(s, { name: 'GameLauncher', ...o });
    const off = { registered: false, blocked: false }, on = { registered: true, blocked: false };
    const item = (o = {}) => ({ name: 'GameLauncher', path: EXE, args: [], scope: 'user', enabled: true, ...o });
    // таблица: строка в реестре -> что вернёт Electron (path без кавычек, args — только позиционные)
    const table = [
      ['"EXE"', { args: [] }],
      ['"EXE" --hidden', { args: [] }],
      ['"EXE" /hidden', { args: [] }],
      ['"EXE" -x --hidden', { args: [] }],
    ];
    for (const [reg, el] of table) assert.deepStrictEqual(I({ launchItems: [item(el)] }), on, reg);
    assert.deepStrictEqual(autostart.loginItemOptions({ execPath: EXE, hidden: true }).args, ['--hidden']);
    // запрошенные args (plain или с --hidden) сравниваются без ключей
    assert.deepStrictEqual(I({ launchItems: [item()] }, { path: EXE, args: ['--hidden'] }), on);
    // регрессия: openAtLogin (под AppUserModelId) false, но наш пункт в launchItems есть
    assert.deepStrictEqual(I({ openAtLogin: false, executableWillLaunchAtLogin: true, launchItems: [item()] }), on);
    assert.deepStrictEqual(I({ openAtLogin: false, launchItems: [item({ name: 'gamelauncher' })] }), on);
    assert.deepStrictEqual(I({ openAtLogin: true, launchItems: [item({ name: 'Other' })] }), off);
    // путь: регистр, кавычки, слэши
    assert.deepStrictEqual(I({ launchItems: [item({ path: EXE.toUpperCase() })] }), on);
    assert.deepStrictEqual(I({ launchItems: [item({ path: '"' + EXE + '"' })] }), on);
    assert.deepStrictEqual(I({ launchItems: [item({ path: EXE.replace(/\\/g, '/') })] }), on);
    assert.deepStrictEqual(I({ launchItems: [item({ path: 'D:\\Other.exe' })] }), off);
    // отключено в Диспетчере задач
    assert.deepStrictEqual(I({ launchItems: [item({ enabled: false })] }), { registered: true, blocked: true });
    assert.deepStrictEqual(I({ launchItems: [item({ enabled: false }), item({ name: 'Other' })] }), { registered: true, blocked: true });
    assert.deepStrictEqual(I({ launchItems: [item({ scope: 'machine' })] }), off);
    // запасной путь: launchItems нет/пуст
    assert.deepStrictEqual(I({ openAtLogin: false }), off);
    assert.deepStrictEqual(I(null), off);
    assert.deepStrictEqual(I({ openAtLogin: true, launchItems: [] }), on);
    assert.deepStrictEqual(I({ openAtLogin: true, executableWillLaunchAtLogin: false }), { registered: true, blocked: true });
    assert.deepStrictEqual(I({ openAtLogin: true }), on);
    assert.deepStrictEqual(I({ openAtLogin: false, launchItems: [] }), off);
    // дубли: достаточно одного включённого
    assert.deepStrictEqual(I({ launchItems: [item({ enabled: false }), item()] }), on);
    // portable
    const PORT = 'D:\\Игры\\GL portable.exe';
    assert.deepStrictEqual(I({ launchItems: [item({ path: PORT })] }, { path: PORT, args: [] }), on);
    assert.deepStrictEqual(I({ launchItems: [item()] }, { path: PORT, args: [] }), off);
    assert.deepStrictEqual(I({ launchItems: [item({ path: PORT })] }), off);
    assert.deepStrictEqual(I({ launchItems: [item({ path: PORT.toUpperCase() })] }, { path: PORT, args: [] }), on);
    // запуск из исходников: позиционный аргумент appPath (ключ --hidden Electron не отдаёт)
    const SRC = { path: EXE, args: ['C:\\src\\game launcher'] };
    assert.deepStrictEqual(I({ launchItems: [item({ args: ['C:\\src\\game launcher'] })] }, SRC), on);
    assert.deepStrictEqual(I({ launchItems: [item({ args: ['"C:\\src\\game launcher"'] })] }, SRC), on);
    assert.deepStrictEqual(I({ launchItems: [item({ args: ['C:\\src\\game launcher'] })] }, { path: EXE, args: ['C:\\src\\game launcher', '--hidden'] }), on);
    assert.deepStrictEqual(I({ launchItems: [item({ args: ['C:\\src\\game', 'launcher'] })] }, SRC), off);
    assert.deepStrictEqual(I({ launchItems: [item({ args: [] })] }, SRC), off);
    assert.deepStrictEqual(I({ launchItems: [item({ args: ['C:\\src\\game launcher'] })] }), off);
    assert.deepStrictEqual(I({ launchItems: [item({ args: undefined })] }), on);
    assert.deepStrictEqual(I({ launchItems: [item({ args: null })] }), on);
    assert.deepStrictEqual(I({ launchItems: [item({ args: 'x' })] }), off);
    // мусор в launchItems
    const junk = [null, undefined, 0, '', 'GameLauncher', [], {}, { name: null }, { name: 5 }, { name: '' }, { path: EXE }, { enabled: true }];
    assert.deepStrictEqual(I({ openAtLogin: true, launchItems: junk }), off);
    assert.deepStrictEqual(I({ launchItems: [...junk, item()] }), on);
    assert.deepStrictEqual(I({ launchItems: [{ name: 'GameLauncher' }] }), off);
    assert.deepStrictEqual(I({ launchItems: [{ name: 'GameLauncher' }] }, {}), on);
    assert.deepStrictEqual(I({ launchItems: [{ name: 'GameLauncher', path: EXE, args: [] }] }), on);
    assert.deepStrictEqual(I({ launchItems: [item({ enabled: undefined })] }), on);
    assert.deepStrictEqual(I({ launchItems: [item({ enabled: null })] }), on);
    assert.deepStrictEqual(I({ launchItems: [item({ scope: '' })] }), off);
    assert.deepStrictEqual(I({ launchItems: [item({ name: ' GameLauncher ' })] }), off);
    for (const bad of [undefined, 0, '', 'x', [], true]) assert.deepStrictEqual(I(bad), off, String(bad));
    assert.deepStrictEqual(I({ launchItems: 'GameLauncher' }), off);
    assert.deepStrictEqual(I({ openAtLogin: true, launchItems: {} }), on);
    // пустые строки в path
    assert.deepStrictEqual(I({ launchItems: [item({ path: '' })] }), off);
    assert.deepStrictEqual(I({ launchItems: [item({ path: '' })] }, { path: '', args: [] }), on);
    assert.deepStrictEqual(I({ launchItems: [item({ args: [''] })] }), off);
    assert.deepStrictEqual(I({ launchItems: [item({ path: null })] }, { path: '', args: [] }), on);
    // чужое AUMID-значение при openAtLogin=true не делает наш пункт включённым
    assert.deepStrictEqual(I({ openAtLogin: true, executableWillLaunchAtLogin: true, launchItems: [item({ name: 'com.squirrel.GL' })] }), off);
    assert.strictEqual(autostart.LOGIN_ITEM_NAME, 'GameLauncher');
  });

  await test('автозапуск: computeAutostartState (hidden из settings.json)', () => {
    const C = autostart.computeAutostartState;
    const on = { registered: true, blocked: false }, off = { registered: false, blocked: false }, blk = { registered: true, blocked: true };
    // регрессия: после setAutostart({enabled:true, hidden:true}) read возвращает hidden:true (Electron ключ --hidden не отдаёт,
    // registered приходит из launchItems, hidden — из сохранённого settings.autostartHidden)
    const EXE = 'C:\\GL\\Game Launcher.exe';
    const req = autostart.validateRequest({ enabled: true, hidden: true });
    const opts = autostart.loginItemOptions({ execPath: EXE, hidden: req.enabled && req.hidden });
    assert.deepStrictEqual(opts.args, ['--hidden']);
    const electronItems = { launchItems: [{ name: 'GameLauncher', path: EXE, args: [], scope: 'user', enabled: true }] };
    const login = autostart.interpretLoginSettings(electronItems, { path: EXE, args: [] });
    assert.deepStrictEqual(C({ loginSettings: login, settingsHidden: req.enabled && req.hidden, supported: true, portable: false }),
      { supported: true, portable: false, enabled: true, hidden: true, blockedBySystem: false });
    assert.deepStrictEqual(C({ loginSettings: on, settingsHidden: false, supported: true }), { supported: true, portable: false, enabled: true, hidden: false, blockedBySystem: false });
    // записи в реестре нет — hidden сбрасывается, даже если в настройках true
    assert.deepStrictEqual(C({ loginSettings: off, settingsHidden: true, supported: true }), { supported: true, portable: false, enabled: false, hidden: false, blockedBySystem: false });
    // отключено в Диспетчере задач
    assert.deepStrictEqual(C({ loginSettings: blk, settingsHidden: true, supported: true }), { supported: true, portable: false, enabled: false, hidden: true, blockedBySystem: true });
    // не Windows
    assert.deepStrictEqual(C({ loginSettings: on, settingsHidden: true, supported: false }), { supported: false, portable: false, enabled: false, hidden: false, blockedBySystem: false });
    assert.strictEqual(C({ loginSettings: on, settingsHidden: true, supported: true, portable: true }).portable, true);
    // settingsHidden — строго true
    for (const v of [1, 'true', undefined, null]) assert.strictEqual(C({ loginSettings: on, settingsHidden: v, supported: true }).hidden, false, String(v));
    assert.deepStrictEqual(C(), { supported: false, portable: false, enabled: false, hidden: false, blockedBySystem: false });
    assert.deepStrictEqual(C({ loginSettings: null, supported: true }), { supported: true, portable: false, enabled: false, hidden: false, blockedBySystem: false });
  });

  // --- Автообновление (src/updater.js): чистая логика с фейковым autoUpdater ---
  const mkFake = () => {
    const au = new EventEmitter();
    au.checks = 0; au.installs = []; au.checkImpl = async () => ({ updateInfo: {} });
    au.checkForUpdates = () => { au.checks++; return au.checkImpl(); };
    au.quitAndInstall = (...a) => au.installs.push(a);
    return au;
  };
  const mkTimers = () => {
    const t = { list: [], next: 1 };
    t.setTimeout = (fn, ms) => { const id = { id: t.next++, fn, ms, cleared: false }; t.list.push(id); return id; };
    t.clearTimeout = (id) => { if (id) id.cleared = true; };
    t.pending = () => t.list.filter((x) => !x.cleared && !x.fired);
    t.fire = async () => { const x = t.pending()[0]; x.fired = true; await x.fn(); };
    return t;
  };
  const mkUpd = (over = {}) => {
    const au = mkFake(), timers = mkTimers(), sent = [];
    const ctx = { au, timers, sent, flags: { auto: true, before: 0 } };
    ctx.u = upd.createUpdater({ isPackaged: true, platform: 'win32', currentVersion: '0.1.0', getAutoUpdater: () => au, getAutoUpdate: () => ctx.flags.auto, onStatus: (s) => sent.push(s), onBeforeInstall: () => { ctx.flags.before++; }, timers, ...over });
    return ctx;
  };

  await test('Updater: поддержка только для упакованной установленной версии на Windows', () => {
    assert.deepStrictEqual(upd.decideSupport({ isPackaged: true, portableFile: undefined, platform: 'win32' }), { supported: true, reason: null });
    assert.deepStrictEqual(upd.decideSupport({ isPackaged: false, platform: 'win32' }), { supported: false, reason: 'dev' });
    assert.deepStrictEqual(upd.decideSupport({ isPackaged: true, portableFile: 'D:\\GL.exe', platform: 'win32' }), { supported: false, reason: 'portable' });
    assert.strictEqual(upd.decideSupport({ isPackaged: true, portableFile: '  ', platform: 'win32' }).supported, true);
    assert.strictEqual(upd.decideSupport({ isPackaged: true, portableFile: 5, platform: 'win32' }).supported, true);
    assert.deepStrictEqual(upd.decideSupport({ isPackaged: true, platform: 'linux' }), { supported: false, reason: 'platform' });
    assert.strictEqual(upd.decideSupport().supported, false);
  });

  await test('Updater: маппинг событий autoUpdater в статусы', () => {
    assert.deepStrictEqual(upd.mapEvent('checking-for-update'), { state: 'checking' });
    assert.deepStrictEqual(upd.mapEvent('update-available', { version: '1.2.3' }), { state: 'available', version: '1.2.3' });
    assert.deepStrictEqual(upd.mapEvent('update-not-available', {}), { state: 'not-available' });
    assert.deepStrictEqual(upd.mapEvent('download-progress', { percent: 42.6 }), { state: 'downloading', percent: 43 });
    assert.strictEqual(upd.mapEvent('download-progress', { percent: 400 }).percent, 100);
    assert.strictEqual(upd.mapEvent('download-progress', { percent: 'x' }).percent, 0);
    assert.deepStrictEqual(upd.mapEvent('update-downloaded', { version: '1.2.3' }), { state: 'downloaded', version: '1.2.3', percent: 100 });
    assert.strictEqual(upd.mapEvent('update-available', { version: { evil: 1 } }).version, null);
    assert.strictEqual(upd.mapEvent('something-else'), null);
    const net = upd.mapEvent('error', new Error('net::ERR_INTERNET_DISCONNECTED\n  at stack'));
    assert.strictEqual(net.state, 'error'); assert.ok(/GitHub/.test(net.message) && !/stack/.test(net.message));
    const other = upd.mapEvent('error', new Error('boom\n  at secret/path.js:1'));
    assert.ok(other.message.includes('boom') && !other.message.includes('secret'), other.message);
    assert.ok(upd.mapEvent('error', null).message.length > 0);
    assert.ok(upd.mapEvent('error', new Error('x'.repeat(500))).message.length < 200);
  });

  await test('Updater: валидация set-auto-update', () => {
    assert.deepStrictEqual(upd.validateAutoUpdateRequest({ enabled: false }), { enabled: false });
    assert.deepStrictEqual(upd.validateAutoUpdateRequest({ enabled: true, url: 'http://evil', feed: 'x' }), { enabled: true });
    for (const bad of [null, undefined, 1, 'true', true, [], () => {}, {}, { enabled: 1 }, { enabled: 'true' }, { enabled: null }, { enabled: new Boolean(true) }]) assert.throws(() => upd.validateAutoUpdateRequest(bad), JSON.stringify(bad));
  });

  await test('Updater: настройка autoUpdater и поток событий до downloaded', () => {
    const c = mkUpd();
    assert.strictEqual(c.au.autoDownload, true); assert.strictEqual(c.au.autoInstallOnAppQuit, false);
    assert.strictEqual(c.au.allowPrerelease, false); assert.strictEqual(c.au.allowDowngrade, false);
    c.au.emit('checking-for-update'); c.au.emit('update-available', { version: '0.2.0' });
    c.au.emit('download-progress', { percent: 10.2 }); c.au.emit('download-progress', { percent: 99.9 }); c.au.emit('update-downloaded', { version: '0.2.0' });
    assert.deepStrictEqual(c.sent.map((s) => s.state), ['checking', 'available', 'downloading', 'downloading', 'downloaded']);
    assert.strictEqual(c.sent[2].version, '0.2.0'); assert.strictEqual(c.sent[2].percent, 10); assert.strictEqual(c.sent[4].version, '0.2.0');
    c.au.emit('error', new Error('late')); c.au.emit('checking-for-update'); // позднее событие не затирает готовое обновление
    assert.strictEqual(c.u.getStatus().state, 'downloaded');
    const info = c.u.getInfo(); assert.strictEqual(info.currentVersion, '0.1.0'); assert.strictEqual(info.supported, true); assert.strictEqual(info.autoUpdate, true);
  });

  await test('Updater: unsupported (dev / portable) — autoUpdater не трогается, проверок нет', async () => {
    for (const [over, reason] of [[{ isPackaged: false }, 'dev'], [{ portableFile: 'D:\\GL.exe' }, 'portable']]) {
      let loaded = 0;
      const c = mkUpd({ ...over, getAutoUpdater: () => { loaded++; return mkFake(); } });
      assert.strictEqual(loaded, 0);
      assert.strictEqual(c.u.getStatus().state, 'unsupported'); assert.strictEqual(c.u.getStatus().reason, reason);
      c.u.start(); assert.strictEqual(c.timers.pending().length, 0);
      assert.strictEqual(c.sent.at(-1).state, 'unsupported');
      assert.strictEqual((await c.u.checkNow({ manual: true })).supported, false);
      await assert.rejects(() => c.u.install());
      assert.strictEqual(c.au.checks, 0);
    }
  });

  await test('Updater: расписание — старт через задержку, затем каждые 6 часов; учитывает настройку', async () => {
    const c = mkUpd();
    c.u.start({ initialDelayMs: 10000 });
    assert.deepStrictEqual(c.timers.pending().map((t) => t.ms), [10000]);
    await c.timers.fire();
    assert.strictEqual(c.au.checks, 1);
    assert.deepStrictEqual(c.timers.pending().map((t) => t.ms), [upd.CHECK_INTERVAL_MS]); assert.strictEqual(upd.CHECK_INTERVAL_MS, 6 * 3600 * 1000);
    await c.timers.fire(); assert.strictEqual(c.au.checks, 2);
    // выключили — таймер снят, проверка по таймеру не выполняется
    c.flags.auto = false; c.u.setAutoUpdate(false);
    assert.strictEqual(c.timers.pending().length, 0);
    // включили — проверка вскоре
    c.flags.auto = true; c.u.setAutoUpdate(true);
    assert.strictEqual(c.timers.pending().length, 1); await c.timers.fire(); assert.strictEqual(c.au.checks, 3);
    // отключено в настройках на момент срабатывания — не проверяем
    const d = mkUpd(); d.u.start({ initialDelayMs: 0 }); d.flags.auto = false; await d.timers.fire();
    assert.strictEqual(d.au.checks, 0); assert.strictEqual(d.timers.pending().length, 0);
    // автопроверка выключена с самого начала — таймера нет, ручная проверка работает
    const e = mkUpd(); e.flags.auto = false; e.u.start(); assert.strictEqual(e.timers.pending().length, 0);
    await e.u.checkNow({ manual: true }); assert.strictEqual(e.au.checks, 1);
    // повторный start не плодит таймеры
    const f = mkUpd(); f.u.start(); f.u.start(); assert.strictEqual(f.timers.pending().length, 1);
  });

  await test('Updater: ручная проверка — флаг manual, ошибки сети, защита от параллельных проверок', async () => {
    const c = mkUpd();
    c.au.checkImpl = async () => { c.au.emit('checking-for-update'); c.au.emit('update-not-available', {}); return {}; };
    await c.u.checkNow({ manual: true });
    assert.strictEqual(c.sent.at(-1).state, 'not-available'); assert.strictEqual(c.sent.at(-1).manual, true);
    await c.u.checkNow({ manual: false }); assert.strictEqual(c.sent.at(-1).manual, false);
    // ошибка: событие 'error' + reject — один статус error
    c.sent.length = 0;
    c.au.checkImpl = async () => { const e = new Error('net::ERR_NAME_NOT_RESOLVED'); c.au.emit('error', e); throw e; };
    await c.u.checkNow({ manual: false });
    assert.deepStrictEqual(c.sent.map((s) => s.state), ['error']); assert.strictEqual(c.sent[0].manual, false);
    // reject без события
    const d = mkUpd(); d.au.checkImpl = async () => { throw new Error('boom'); };
    await d.u.checkNow({ manual: true }); assert.strictEqual(d.sent.at(-1).state, 'error'); assert.strictEqual(d.sent.at(-1).manual, true);
    // updater неактивен (null) — не зависаем в checking
    const e = mkUpd(); e.au.checkImpl = async () => { e.au.emit('checking-for-update'); return null; };
    await e.u.checkNow(); assert.strictEqual(e.u.getStatus().state, 'not-available');
    // параллельная проверка игнорируется
    const g = mkUpd(); let release; g.au.checkImpl = () => new Promise((r) => { release = r; });
    const p1 = g.u.checkNow({ manual: true }); await g.u.checkNow({ manual: true }); assert.strictEqual(g.au.checks, 1);
    release({}); await p1;
    // во время загрузки и после неё новые проверки не стартуют
    g.au.emit('update-available', { version: '9.9.9' }); g.au.emit('download-progress', { percent: 5 });
    await g.u.checkNow({ manual: true }); assert.strictEqual(g.au.checks, 1);
  });

  // sha512 (base64) для фейковых установщиков
  const sha = (buf) => require('crypto').createHash('sha512').update(buf).digest('base64');
  const downloadedPayload = (version, buf, file = 'C:\\cache\\GameLauncher-Setup-' + version + '.exe') => ({ version, downloadedFile: file, files: [{ url: `GameLauncher-Setup-${version}.exe`, sha512: sha(buf), size: buf.length }] });

  await test('Updater: установка только после downloaded; перед quitAndInstall — проверка sha512 и onBeforeInstall', async () => {
    const buf = Buffer.from('installer-bytes');
    const c = mkUpd({ hashFile: async () => sha(buf) });
    await assert.rejects(() => c.u.install(), /не загружено/);
    c.au.emit('update-available', { version: '0.2.0' });
    await assert.rejects(() => c.u.install()); assert.strictEqual(c.au.installs.length, 0); assert.strictEqual(c.flags.before, 0);
    c.au.emit('update-downloaded', downloadedPayload('0.2.0', buf));
    let orderOk = false; const au = c.au; const orig = au.quitAndInstall; au.quitAndInstall = (...a) => { orderOk = c.flags.before === 1; return orig(...a); };
    assert.strictEqual(await c.u.install(), true);
    assert.ok(orderOk, 'onBeforeInstall должен вызываться до quitAndInstall'); assert.deepStrictEqual(au.installs, [[true, true]]);
    assert.strictEqual(c.u.isInstalling(), true);
  });

  await test('Updater: sha512 не совпал / нет контрольной суммы / файл не читается — установка отклонена, статус downloaded с сообщением', async () => {
    const buf = Buffer.from('good');
    for (const [hash, payload, re] of [
      [async () => sha(Buffer.from('evil')), downloadedPayload('0.2.0', buf), /контрольная сумма не совпала/],
      [async () => sha(buf), { version: '0.2.0', downloadedFile: 'C:\\x\\a.exe', files: [] }, /Нет контрольной суммы/],
      [async () => { throw new Error('EACCES'); }, downloadedPayload('0.2.0', buf), /Не удалось прочитать/],
    ]) {
      const c = mkUpd({ hashFile: hash, onInstallFailed: () => { c.failed = (c.failed || 0) + 1; } });
      c.au.emit('update-downloaded', payload);
      await assert.rejects(() => c.u.install(), re);
      assert.strictEqual(c.au.installs.length, 0); assert.strictEqual(c.flags.before, 0); assert.strictEqual(c.failed, 1);
      assert.strictEqual(c.u.getStatus().state, 'downloaded'); assert.ok(re.test(c.u.getStatus().message)); assert.strictEqual(c.u.isInstalling(), false);
    }
  });

  await test('Updater: expectedInstallerSha512 — выбор записи по имени файла, запасной sha512', () => {
    const h1 = sha(Buffer.from('1')), h2 = sha(Buffer.from('2'));
    const info = { files: [{ url: 'A-Setup-1.exe', sha512: h1 }, { url: 'B-Portable-1.exe', sha512: h2 }] };
    assert.strictEqual(upd.expectedInstallerSha512(info, 'C:\\cache\\B-Portable-1.exe'), h2);
    assert.strictEqual(upd.expectedInstallerSha512(info, 'C:\\cache\\other.exe'), null);
    assert.strictEqual(upd.expectedInstallerSha512({ sha512: h1 }, 'C:\\a.exe'), h1);
    assert.strictEqual(upd.expectedInstallerSha512({ files: [{ url: 'A.exe', sha512: 'not-base64' }] }, 'A.exe'), null);
    assert.strictEqual(upd.expectedInstallerSha512(null, 'A.exe'), null);
  });

  await test('Updater: сбой установки — quitAndInstall бросает или эмитит error: откат onInstallFailed, сообщение, кнопка снова доступна', async () => {
    const buf = Buffer.from('ok');
    for (const mode of ['throw', 'event', 'sync-event']) {
      const c = mkUpd({ hashFile: async () => sha(buf), onInstallFailed: () => { c.failed = (c.failed || 0) + 1; } });
      c.au.emit('update-downloaded', downloadedPayload('0.2.0', buf));
      if (mode === 'throw') { c.au.quitAndInstall = () => { throw new Error('spawn EACCES'); }; await assert.rejects(() => c.u.install(), /Не удалось запустить установку: spawn EACCES/); }
      else if (mode === 'sync-event') { c.au.quitAndInstall = () => { c.au.emit('error', new Error('No update filepath')); }; assert.strictEqual(await c.u.install(), false); }
      else { c.au.quitAndInstall = () => {}; assert.strictEqual(await c.u.install(), true); assert.strictEqual(c.u.isInstalling(), true); c.au.emit('error', new Error('Cannot run installer')); }
      assert.strictEqual(c.failed, 1, mode); assert.strictEqual(c.u.isInstalling(), false, mode);
      const st = c.u.getStatus(); assert.strictEqual(st.state, 'downloaded'); assert.strictEqual(st.version, '0.2.0'); assert.match(st.message, /Не удалось запустить установку/);
      assert.strictEqual(c.sent.at(-1).state, 'downloaded');
      c.au.quitAndInstall = (...a) => c.au.installs.push(a); // повторная попытка возможна
      assert.strictEqual(await c.u.install(), true); assert.strictEqual(c.au.installs.length, 1);
    }
  });

  await test('Updater: установка при выходе — перехэш, quitAndInstall(true,false); autoInstallOnAppQuit выключен', async () => {
    const buf = Buffer.from('quit-install');
    const c = mkUpd({ hashFile: async () => sha(buf) });
    assert.strictEqual(c.u.canInstallOnQuit(), false); assert.strictEqual(await c.u.installOnQuit(), false); // ещё не скачано
    c.au.emit('update-downloaded', downloadedPayload('0.2.0', buf));
    assert.strictEqual(c.u.canInstallOnQuit(), true);
    assert.strictEqual(await c.u.installOnQuit(), true);
    assert.deepStrictEqual(c.au.installs, [[true, false]]); assert.strictEqual(c.u.isInstalling(), true);
    assert.strictEqual(c.u.canInstallOnQuit(), false); // повторный before-quit от самого quitAndInstall: не зацикливаемся
    assert.strictEqual(await c.u.installOnQuit(), false); assert.strictEqual(c.au.installs.length, 1);
  });

  await test('Updater: установка при выходе — sha512 не совпал, подпись отклонена или проверка упала: не ставим, не бросаем, выходим', async () => {
    const buf = Buffer.from('q2'); const logs = [];
    for (const [hash, verifySig] of [
      [async () => sha(Buffer.from('evil')), null],
      [async () => sha(buf), async () => 'Подпись установщика недействительна (NotSigned)'],
      [async () => sha(buf), async () => { throw new Error('powershell'); }],
    ]) {
      const c = mkUpd({ hashFile: hash, log: (...a) => logs.push(a) });
      if (verifySig) c.au.verifySignature = verifySig;
      c.au.emit('update-downloaded', downloadedPayload('0.2.0', buf));
      assert.strictEqual(await c.u.installOnQuit(), false);
      assert.strictEqual(c.au.installs.length, 0); assert.strictEqual(c.flags.before, 0); assert.strictEqual(c.u.isInstalling(), false);
      assert.strictEqual(c.u.getStatus().state, 'downloaded');
    }
    assert.ok(logs.length >= 3);
  });

  await test('Updater: подпись проверяется и при установке по кнопке (когда у библиотеки есть publisherName)', async () => {
    const buf = Buffer.from('sig'); const seen = [];
    const c = mkUpd({ hashFile: async () => sha(buf) });
    c.au.verifySignature = async (f) => { seen.push(f); return null; };
    c.au.emit('update-downloaded', downloadedPayload('0.2.0', buf));
    assert.strictEqual(await c.u.install(), true); assert.deepStrictEqual(seen, ['C:\\cache\\GameLauncher-Setup-0.2.0.exe']);
    assert.deepStrictEqual(c.au.installs, [[true, true]]);
    const c2 = mkUpd({ hashFile: async () => sha(buf) });
    c2.au.verifySignature = async () => 'Установщик подписан другим издателем';
    c2.au.emit('update-downloaded', downloadedPayload('0.2.0', buf));
    await assert.rejects(() => c2.u.install(), /другим издателем/); assert.strictEqual(c2.au.installs.length, 0);
  });

  await test('Updater: quitAndInstall проигнорирован — через таймаут откат (failInstall), quitAndInstallCalled сброшен, повтор возможен', async () => {
    const buf = Buffer.from('to'); const c = mkUpd({ hashFile: async () => sha(buf), onInstallFailed: () => { c.failed = (c.failed || 0) + 1; } });
    c.au.emit('update-downloaded', downloadedPayload('0.2.0', buf));
    c.au.quitAndInstall = () => { c.au.quitAndInstallCalled = true; }; // молча ничего не делает
    assert.strictEqual(await c.u.install(), true); assert.strictEqual(c.u.isInstalling(), true);
    const t = c.timers.pending().find((x) => x.ms === upd.INSTALL_START_TIMEOUT_MS); assert.ok(t, 'таймаут установки взведён');
    t.fired = true; t.fn();
    assert.strictEqual(c.u.isInstalling(), false); assert.strictEqual(c.failed, 1); assert.strictEqual(c.au.quitAndInstallCalled, false);
    assert.match(c.u.getStatus().message, /Установка не запустилась/); assert.strictEqual(c.u.getStatus().state, 'downloaded');
    c.au.quitAndInstall = (...a) => c.au.installs.push(a); assert.strictEqual(await c.u.install(), true);
  });

  await test('Updater: после await проверки пришёл error — установка не запускается (installing сброшен)', async () => {
    const buf = Buffer.from('race'); let c;
    c = mkUpd({ hashFile: async () => { c.au.emit('error', new Error('x')); return sha(buf); } });
    c.au.emit('update-downloaded', downloadedPayload('0.2.0', buf));
    c.u.install().catch(() => {}); c.u.getStatus();
    // эмулируем: error во время перехэша при installing=true откатывает флаг, дальше quitAndInstall вызываться не должен
    await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
    assert.strictEqual(c.au.installs.length, 0); assert.strictEqual(c.u.isInstalling(), false);
  });

  await test('main.js: before-quit устанавливает через updater.installOnQuit, session-end отключает установку', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
    assert.ok(/installOnQuit\(\)/.test(src) && /event\.preventDefault\(\)/.test(src) && /sessionEnding = true/.test(src));
  });

  await test('Updater: getAutoUpdater бросает — состояние unsupported (reason error), без исключений', async () => {
    const logs = [];
    const c = mkUpd({ getAutoUpdater: () => { throw new Error("Cannot find module 'electron-updater'"); }, log: (...a) => logs.push(a) });
    const i = c.u.getInfo(); assert.strictEqual(i.supported, false); assert.strictEqual(i.reason, 'error'); assert.strictEqual(i.state, 'unsupported'); assert.strictEqual(i.message, upd.UNSUPPORTED_TEXT.error);
    c.u.start(); assert.strictEqual(c.timers.pending().length, 0); c.u.setAutoUpdate(true); assert.strictEqual(c.timers.pending().length, 0);
    assert.strictEqual((await c.u.checkNow({ manual: true })).state, 'unsupported'); await assert.rejects(() => c.u.install());
    assert.ok(logs.length >= 1);
    assert.strictEqual(upd.unsupportedInfo('error', '0.1.0').supported, false);
  });

  await test('Updater: настройка autoUpdater — disableWebInstaller, без setFeedURL, подпись подключена', () => {
    const c = mkUpd(); assert.strictEqual(c.au.disableWebInstaller, true); assert.strictEqual(c.au.autoDownload, true);
    assert.strictEqual(typeof c.au.verifyUpdateCodeSignature, 'function');
  });

  await test('Updater: тайминги — фоновая ошибка: повтор через 15 минут, затем 6 часов; успех сбрасывает', async () => {
    assert.strictEqual(upd.RETRY_AFTER_ERROR_MS, 15 * 60 * 1000); assert.strictEqual(upd.HIDDEN_START_DELAY_MS, 60 * 1000);
    const c = mkUpd(); c.au.checkImpl = async () => { const e = new Error('ENOTFOUND'); c.au.emit('error', e); throw e; };
    c.u.start({ initialDelayMs: 0 });
    await c.timers.fire(); assert.deepStrictEqual(c.timers.pending().map((t) => t.ms), [upd.RETRY_AFTER_ERROR_MS]);
    await c.timers.fire(); assert.deepStrictEqual(c.timers.pending().map((t) => t.ms), [upd.CHECK_INTERVAL_MS], 'второй сбой подряд — обычный интервал');
    c.au.checkImpl = async () => { c.au.emit('update-not-available', {}); return {}; };
    await c.timers.fire(); assert.deepStrictEqual(c.timers.pending().map((t) => t.ms), [upd.CHECK_INTERVAL_MS]);
  });

  await test('Updater: колбэк таймера не даёт unhandled rejection и всегда перепланируется', async () => {
    const c = mkUpd(); let boom = true; const orig = c.au.checkForUpdates;
    c.au.checkForUpdates = () => { if (boom) throw new Error('sync boom'); return orig(); };
    c.u.start({ initialDelayMs: 0 }); await c.timers.fire(); assert.strictEqual(c.timers.pending().length, 1);
    // getAutoUpdate бросает в колбэке
    const d = mkUpd(); let n = 0; const logs = []; d.flags.auto = true;
    const e = upd.createUpdater({ isPackaged: true, platform: 'win32', getAutoUpdater: () => d.au, getAutoUpdate: () => { if (++n === 2) throw new Error('settings'); return true; }, timers: d.timers, log: (...a) => logs.push(a) });
    e.start({ initialDelayMs: 0 }); await d.timers.fire(); assert.ok(logs.length >= 1);
  });

  await test('Updater: ручная проверка во время фоновой — manual выставляется, результат помечен manual', async () => {
    const c = mkUpd(); let release; c.au.checkImpl = () => new Promise((r) => { release = r; });
    const p = c.u.checkNow({ manual: false }); await c.u.checkNow({ manual: true }); assert.strictEqual(c.au.checks, 1);
    c.au.emit('update-not-available', {}); release({}); await p; assert.strictEqual(c.sent.at(-1).manual, true);
    c.au.checkImpl = async () => { c.au.emit('checking-for-update'); return {}; }; await c.u.checkNow({ manual: false }); assert.strictEqual(c.u.getStatus().manual, false);
  });

  await test('Updater: во время available (идёт загрузка) новые проверки не стартуют', async () => {
    const c = mkUpd(); c.au.emit('update-available', { version: '0.2.0' }); await c.u.checkNow({ manual: true }); assert.strictEqual(c.au.checks, 0);
  });

  await test('Updater: evaluateSignatureOutput — только Valid + CN издателя + ProductName', () => {
    const ok = JSON.stringify({ status: 'Valid', cn: 'SignPath Foundation', productName: 'Game Launcher' });
    const names = ['SignPath Foundation'];
    assert.strictEqual(upd.evaluateSignatureOutput(ok, names), null);
    assert.strictEqual(upd.evaluateSignatureOutput('\uFEFF' + ok + '\r\n', names), null);
    const bad = (o, n = names) => assert.ok(typeof upd.evaluateSignatureOutput(JSON.stringify(o), n) === 'string', JSON.stringify(o));
    bad({ status: 'NotSigned', cn: null, productName: 'Game Launcher' });
    bad({ status: 'HashMismatch', cn: 'SignPath Foundation', productName: 'Game Launcher' });
    bad({ status: 'UnknownError', cn: 'SignPath Foundation', productName: 'Game Launcher' });
    bad({ status: 'Valid', cn: 'Evil Corp', productName: 'Game Launcher' });
    bad({ status: 'Valid', cn: 'SignPath Foundation Evil', productName: 'Game Launcher' });
    bad({ status: 'Valid', cn: 'SignPath Foundation', productName: 'Other' });
    bad({ status: 'Valid', cn: 'SignPath Foundation' });
    bad({ status: 'Valid', cn: 'SignPath Foundation', productName: 'Game Launcher' }, []);
    bad({ status: 'Valid', cn: 'SignPath Foundation', productName: 'Game Launcher' }, null);
    bad({ status: 0, cn: 'SignPath Foundation', productName: 'Game Launcher' });
    for (const junk of ['', 'null', '[]', '42', 'not json', undefined, null]) assert.ok(typeof upd.evaluateSignatureOutput(junk, names) === 'string', String(junk));
  });

  await test('Updater: verifyInstallerSignature — путь через окружение, полный путь powershell, ошибка/таймаут = отказ', async () => {
    const ok = JSON.stringify({ status: 'Valid', cn: 'SignPath Foundation', productName: 'Game Launcher' });
    let call;
    const mk = (cb) => (cmd, args, opts, done) => { call = { cmd, args, opts }; cb(done); };
    assert.strictEqual(await upd.verifyInstallerSignature(['SignPath Foundation'], "C:\\t\\a';calc;'.exe", { execFile: mk((d) => d(null, ok, '')) }), null);
    assert.ok(/powershell\.exe$/i.test(call.cmd) && /[\\/]/.test(call.cmd)); assert.strictEqual(call.opts.env.GL_UPDATE_FILE, "C:\\t\\a';calc;'.exe");
    assert.ok(!call.args.join(' ').includes('calc'), 'имя файла не попадает в текст команды');
    assert.ok(call.opts.timeout > 0 && call.opts.windowsHide === true);
    assert.match(await upd.verifyInstallerSignature(['SignPath Foundation'], 'x.exe', { execFile: mk((d) => d(Object.assign(new Error('t'), { killed: true }), '', '')) }), /время/);
    assert.ok(await upd.verifyInstallerSignature(['SignPath Foundation'], 'x.exe', { execFile: mk((d) => d(new Error('exit 1'), '', '')) }));
    assert.ok(await upd.verifyInstallerSignature(['SignPath Foundation'], 'x.exe', { execFile: () => { throw new Error('ENOENT'); } }));
    assert.ok(await upd.verifyInstallerSignature(['SignPath Foundation'], '', { execFile: mk((d) => d(null, ok, '')) }));
    assert.ok(await upd.verifyInstallerSignature(['SignPath Foundation'], 'x.exe', { execFile: mk((d) => d(null, 'garbage', '')) }));
  });

  await test('Updater: конфигурация сборки — publish только github этого репозитория, без publisherName; nsis.perMachine=false; overrides semver', () => {
    const pkg = require('../package.json');
    assert.deepStrictEqual(pkg.build.publish, { provider: 'github', owner: 'MiyakoK1m', repo: 'game-launcher', releaseType: 'release' });
    assert.ok(pkg.dependencies['electron-updater']);
    assert.strictEqual(pkg.build.publish.publisherName, undefined, 'publisherName добавлять только после появления подписи SignPath');
    assert.strictEqual(pkg.build.win.publisherName, undefined);
    assert.strictEqual(pkg.build.nsis.perMachine, false); assert.strictEqual(pkg.build.nsis.oneClick, false);
    assert.strictEqual(pkg.build.nsis.allowElevation, false); assert.strictEqual(pkg.build.nsis.allowToChangeInstallationDirectory, true);
    assert.strictEqual(pkg.build.nsis.include, 'build/installer.nsh');
    const nsh = fs.readFileSync(path.join(__dirname, '..', 'build', 'installer.nsh'), 'utf8');
    assert.ok(/!macro customInstallMode\s+StrCpy \$isForceCurrentInstall "1"\s+!macroend/.test(nsh), 'installer.nsh принудительно включает установку для текущего пользователя');
    assert.strictEqual(pkg.overrides['electron-updater'].semver, '^7.8.6');
    assert.ok(/^\d+\.\d+\.\d+$/.test(pkg.devDependencies['electron-builder']), 'electron-builder закреплён точной версией');
    assert.ok(pkg.devDependencies['js-yaml'], 'js-yaml нужен scripts/update-info.js и тестам');
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'updater.js'), 'utf8');
    assert.ok(!/setFeedURL/.test(src.replace(/\/\/.*$/gm, '')), 'setFeedURL не должен вызываться');
  });

  // ---- Жанры (D1/D2): Galaxy meta, canon, merge, annotate ----
  await test('Жанры: парсер Galaxy meta устойчив к форматам', () => {
    const { parseMeta } = require('../src/scanners/gog');
    assert.deepStrictEqual(parseMeta('{"genres":["Shooter"," Adventure "],"themes":["Action"]}'), { genres: ['Shooter', 'Adventure'], themes: ['Action'] });
    assert.deepStrictEqual(parseMeta('{"genres":[{"name":"Shooter"},{"name":{"*":"Puzzle"}},{"name":{"en-US":"Racing","*":"x"}},{"slug":"platform"},{"name":{"ru-RU":"Файтинг"}}]}').genres,
      ['Shooter', 'Puzzle', 'Racing', 'platform', 'Файтинг']);
    assert.deepStrictEqual(parseMeta('{"genres":null,"themes":null}'), { genres: [], themes: [] });
    assert.deepStrictEqual(parseMeta('{"genres":[null,1,"",{},{"name":null},["x"],"RPG","rpg"]}').genres, ['RPG']);
    assert.deepStrictEqual(parseMeta('{"genres":"Racing"}').genres, ['Racing']);
    assert.deepStrictEqual(parseMeta('{"genres":{"a":1}}').genres, []);
    for (const bad of ['{oops', '', 'null', '[]', '5', null, undefined]) assert.strictEqual(parseMeta(bad), null);
    const many = parseMeta(JSON.stringify({ genres: Array.from({ length: 50 }, (_, i) => `G${i}`), themes: ['x'.repeat(200)] }));
    assert.strictEqual(many.genres.length, 20); assert.strictEqual(many.themes[0].length, 64);
  });

  await test('Жанры: Galaxy БД — meta, запасной originalMeta, битый JSON; перенос на запись Steam при merge', async () => {
    const initSqlJs = require('sql.js');
    const SQL = await initSqlJs();
    const db = new SQL.Database();
    db.run(`CREATE TABLE LibraryReleases (releaseKey TEXT, userId INT);
            CREATE TABLE GamePieceTypes (id INT, type TEXT);
            CREATE TABLE GamePieces (releaseKey TEXT, gamePieceTypeId INT, userId INT, value TEXT);
            INSERT INTO GamePieceTypes VALUES (1,'title'),(3,'meta'),(4,'originalMeta');
            INSERT INTO LibraryReleases VALUES ('gog_1',1),('gog_2',1),('gog_3',1),('steam_570',1),('uplay_635',1),('gog_5',1);
            INSERT INTO GamePieces VALUES
              ('gog_1',1,1,'{"title":"The Witcher 3"}'),
              ('gog_1',3,1,'{"genres":["Role-playing (RPG)","Adventure"],"themes":["Action","Fantasy"]}'),
              ('gog_1',4,1,'{"genres":["Racing"]}'),
              ('gog_2',1,1,'{"title":"Fallback"}'),
              ('gog_2',3,1,'{"genres":[],"themes":null}'),
              ('gog_2',4,1,'{"genres":[{"name":{"*":"Puzzle"}}]}'),
              ('gog_3',1,1,'{"title":"Broken"}'),
              ('gog_3',3,1,'{broken'),
              ('gog_5',1,1,'{"title":"No meta"}'),
              ('steam_570',1,1,'{"title":"Dota 2"}'),
              ('steam_570',3,1,'{"genres":["Strategy"],"themes":["Action"]}'),
              ('uplay_635',1,1,'{"title":"Far Cry 6"}'),
              ('uplay_635',3,1,'{"genres":["Shooter"],"themes":["Horror"]}');`);
    const dir = mkTmp('pd2-');
    const dbPath = path.join(dir, 'galaxy-2.0.db');
    fs.writeFileSync(dbPath, Buffer.from(db.export()));
    const gog = require('../src/scanners/gog');
    const r = await gog.scan({ galaxyDb: dbPath, regGames: [] });
    assert.deepStrictEqual(r.notes, []);
    const byId = Object.fromEntries(r.games.map((g) => [g.id, g]));
    assert.deepStrictEqual(byId['1'].rawGenres, { source: 'gog', genres: ['Role-playing (RPG)', 'Adventure'], themes: ['Action', 'Fantasy'] });
    assert.deepStrictEqual(byId['2'].rawGenres, { source: 'gog', genres: ['Puzzle'], themes: [] });
    assert.strictEqual(byId['3'].rawGenres, undefined);
    assert.strictEqual(byId['5'].rawGenres, undefined);
    assert.deepStrictEqual(r.extra.find((x) => x.id === '570').rawGenres.genres, ['Strategy']);
    // Установленная Steam-игра есть у Steam-сканера: Galaxy-дубликат пропускается, но жанры переносятся.
    const all = merge([{ games: [{ platform: 'steam', id: '570', title: 'Dota 2', installed: true, owned: true }] }, r], r.extra);
    assert.strictEqual(all.filter((g) => g.platform === 'steam').length, 1);
    assert.deepStrictEqual(all.find((g) => g.platform === 'steam').rawGenres, { source: 'gog', genres: ['Strategy'], themes: ['Action'] });
    assert.deepStrictEqual(all.find((g) => g.platform === 'ubisoft').rawGenres.themes, ['Horror']);
    // Дубликат по названию (другой id) тоже переносит жанры; свои жанры записи не перезаписываются.
    const m2 = merge([{ games: [{ platform: 'epic', id: 'a', title: 'Far Cry 6', installed: true, owned: true }, { platform: 'epic', id: 'b', title: 'Own', rawGenres: { source: 'gog', genres: ['Racing'], themes: [] } }] }],
      [{ platform: 'epic', id: 'x', title: 'Far Cry 6', rawGenres: { source: 'gog', genres: ['Shooter'], themes: [] } }, { platform: 'epic', id: 'y', title: 'Own', rawGenres: { source: 'gog', genres: ['Puzzle'], themes: [] } }]);
    assert.strictEqual(m2.length, 2);
    assert.deepStrictEqual(m2.find((g) => g.title === 'Far Cry 6').rawGenres.genres, ['Shooter']);
    assert.deepStrictEqual(m2.find((g) => g.title === 'Own').rawGenres.genres, ['Racing']);
    // Установленная GOG-игра из реестра получает жанры своей записи Galaxy.
    const r2 = await gog.scan({ galaxyDb: dbPath, regGames: [{ _key: '1', gameID: '1', gameName: 'The Witcher 3', path: 'C:\\W3', exe: 'C:\\W3\\w.exe' }] });
    const w3 = merge([r2], r2.extra).find((g) => g.platform === 'gog' && g.id === '1');
    assert.ok(w3.installed && w3.rawGenres.genres.length === 2);
  });

  await test('Жанры: canon — таблицы сопоставления', () => {
    const c = require('../src/genres/canon');
    assert.deepStrictEqual(c.CANON_IDS, ['action', 'shooter', 'rpg', 'adventure', 'strategy', 'simulation', 'racing', 'sports', 'platformer', 'puzzle', 'fighting', 'horror', 'casual', 'indie', 'mmo', 'other']);
    assert.ok(c.CANON.every((x) => x.id && x.label));
    const gogCases = { 'Shooter': 'shooter', 'Role-playing (RPG)': 'rpg', 'role-playing-rpg': 'rpg', 'Role-playing': 'rpg', 'Adventure': 'adventure', 'Point-and-click': 'adventure', 'Visual Novel': 'adventure',
      'Strategy': 'strategy', 'Real Time Strategy (RTS)': 'strategy', 'Turn-based strategy (TBS)': 'strategy', 'Tactical': 'strategy', 'MOBA': 'strategy', 'Simulator': 'simulation', 'Simulation': 'simulation',
      'Racing': 'racing', 'Sport': 'sports', 'Sports': 'sports', 'Puzzle': 'puzzle', 'Quiz/Trivia': 'puzzle', 'Platform': 'platformer', 'Platformer': 'platformer', 'Fighting': 'fighting',
      "Hack and slash/Beat 'em up": 'fighting', 'Indie': 'indie', 'Arcade': 'casual', 'Card & Board Game': 'casual', 'Pinball': 'casual', 'Music': 'casual', 'ACTION': 'action' };
    for (const [k, v] of Object.entries(gogCases)) assert.strictEqual(c.mapGogGenre(k), v, k);
    assert.strictEqual(c.mapGogGenre('Unknown thing'), null);
    assert.strictEqual(c.mapGogTheme('action'), 'action'); assert.strictEqual(c.mapGogTheme('Horror'), 'horror'); assert.strictEqual(c.mapGogTheme('Survival horror'), 'horror');
    assert.strictEqual(c.mapGogTheme('Fantasy'), null); assert.strictEqual(c.mapGogTheme('Open world'), null);
    const st = { 1: 'action', 2: 'strategy', 3: 'rpg', 4: 'casual', 9: 'racing', 18: 'sports', 23: 'indie', 25: 'adventure', 28: 'simulation', 29: 'mmo', 51: 'other', 60: 'other' };
    for (const [k, v] of Object.entries(st)) { assert.strictEqual(c.mapSteamGenre(k), v); assert.strictEqual(c.mapSteamGenre(String(k)), v, 'id-строка'); }
    for (const k of [37, 70, 71, 72, 73, 74]) { assert.strictEqual(c.mapSteamGenre(k), null); assert.ok(c.isSteamGenreIgnored(k)); }
    assert.strictEqual(c.mapSteamGenre(9999), null); assert.strictEqual(c.mapSteamGenre('abc'), null);
    const cat = { 2: 'single', 1: 'multi', 36: 'multi', 49: 'multi', 20: 'multi', 37: 'multi', 47: 'multi', 9: 'coop', 38: 'coop', 39: 'coop', 48: 'coop', 28: 'controller', 18: 'controller' };
    for (const [k, v] of Object.entries(cat)) assert.strictEqual(c.mapSteamCategory(k), v);
    assert.strictEqual(c.mapSteamCategory(999), null);
  });

  await test('Жанры: annotate — порядок, лимит 4, other, features, пустые', () => {
    const { annotate } = require('../src/genres');
    const raw = (genres, themes = []) => ({ source: 'gog', genres, themes });
    const cache = { 570: { t: 1, g: [1, 2, 37], c: [1, 9, 2] }, 10: { t: 1, miss: true }, 20: { t: 1, g: [70, 71, 37], c: [] }, 30: { t: 1, g: [58], c: [28] }, 40: { t: 1, g: [999], c: [] } };
    const games = annotate([
      { platform: 'steam', id: '570', title: 'Dota 2' },
      { platform: 'steam', id: '10', title: 'CS' },
      { platform: 'steam', id: '20', title: 'Ign' },
      { platform: 'steam', id: '30', title: 'Soft' },
      { platform: 'steam', id: '40', title: 'Unknown' },
      { platform: 'steam', id: '99', title: 'NotInCache' },
      { platform: 'gog', id: '1', title: 'W3', rawGenres: raw(['Role-playing (RPG)', 'Adventure'], ['Action', 'Fantasy']) },
      { platform: 'gog', id: '2', title: 'Odd', rawGenres: raw(['Weird genre'], ['Fantasy']) },
      { platform: 'gog', id: '3', title: 'ThemesOnly', rawGenres: raw([], ['Fantasy', 'Horror']) },
      { platform: 'gog', id: '4', title: 'Many', rawGenres: raw(['Shooter', 'Racing', 'Puzzle', 'Fighting', 'Indie', 'Sport']) },
      { platform: 'epic', id: 'e', title: 'Epic' },
      { platform: 'steam', id: 'galaxy-xyz', title: 'BadId' },
      { platform: 'gog', id: '5', title: 'BadRaw', rawGenres: 'oops' },
    ], { steamCache: cache });
    const by = Object.fromEntries(games.map((g) => [g.title, g]));
    assert.deepStrictEqual(by['Dota 2'].genres, ['action', 'strategy']);
    assert.deepStrictEqual(by['Dota 2'].features, ['single', 'coop', 'multi']);
    assert.deepStrictEqual(by.CS.genres, []); assert.deepStrictEqual(by.CS.features, []);
    assert.deepStrictEqual(by.Ign.genres, [], 'только не-жанры Steam = без жанра');
    assert.deepStrictEqual(by.Soft.genres, ['other']); assert.deepStrictEqual(by.Soft.features, ['controller']);
    assert.deepStrictEqual(by.Unknown.genres, ['other'], 'AC40: несопоставленное -> other');
    assert.deepStrictEqual(by.NotInCache.genres, []);
    assert.deepStrictEqual(by.W3.genres, ['action', 'rpg', 'adventure'], 'порядок канона');
    assert.deepStrictEqual(by.Odd.genres, ['other']);
    assert.deepStrictEqual(by.ThemesOnly.genres, ['horror']);
    assert.strictEqual(by.Many.genres.length, 4);
    assert.deepStrictEqual(by.Many.genres, ['shooter', 'racing', 'puzzle', 'fighting'], 'в 4 попадают первые по приоритету, выводятся в порядке канона');
    assert.deepStrictEqual(by.Epic.genres, []); assert.deepStrictEqual(by.BadId.genres, []); assert.deepStrictEqual(by.BadRaw.genres, []);
    // Galaxy раньше Steam, без повторов, other не добавляется к реальным жанрам.
    const mix = annotate([{ platform: 'steam', id: '570', title: 'M', rawGenres: raw(['Shooter', 'Strategy']) }], { steamCache: { v: 1, steam: { 570: { t: 1, g: [1, 2, 51, 3], c: [] } } } })[0];
    assert.deepStrictEqual(mix.genres, ['action', 'rpg', 'strategy', 'shooter'].sort((a, b) => ['action', 'shooter', 'rpg', 'adventure', 'strategy', 'simulation'].indexOf(a) - ['action', 'shooter', 'rpg', 'adventure', 'strategy', 'simulation'].indexOf(b)));
    // Кеш пустой/отсутствует/мусор: жанры только из Galaxy, без исключений.
    for (const sc of [undefined, null, {}, 'x', 5]) {
      const [a, b] = annotate([{ platform: 'steam', id: '570', title: 'a', rawGenres: raw(['Racing']) }, { platform: 'steam', id: '571', title: 'b' }], { steamCache: sc });
      assert.deepStrictEqual(a.genres, ['racing']); assert.deepStrictEqual(b.genres, []);
    }
    assert.deepStrictEqual(annotate([]), []); assert.doesNotThrow(() => annotate([{ title: 'no platform' }]));
    assert.deepStrictEqual(annotate([{ platform: 'steam', id: '1', title: 'p' }])[0].genres, [], 'без опций');
  });

  // ---- E1: Steam-жанры (steam.js, cache.js, queue.js) ----
  const gsteam = require('../src/genres/steam');
  const { GenreCache, TTL_MS } = require('../src/genres/cache');
  const { createQueue } = require('../src/genres/queue');
  const stream = (text, chunk = 1000) => {
    const buf = Buffer.from(text); let off = 0; let cancelled = false;
    return { cancelled: () => cancelled, getReader: () => ({
      read: async () => { if (off >= buf.length) return { done: true }; const v = new Uint8Array(buf.subarray(off, off + chunk)); off += v.length; return { done: false, value: v }; },
      cancel: async () => { cancelled = true; }, releaseLock() {},
    }) };
  };
  const resp = (status, body, extra = {}) => ({ status, ok: status >= 200 && status < 300, headers: { get: () => null }, body: stream(typeof body === 'string' ? body : JSON.stringify(body)), ...extra });
  const okBody = (id, data) => ({ [id]: { success: true, data } });

  await test('Steam genres: успешный ответ, URL без языка/ключа/cookies', async () => {
    let seen;
    const r = await gsteam.fetchAppGenres('570', { fetch: async (url, init) => { seen = { url, init }; return resp(200, okBody('570', { genres: [{ id: '1', description: 'Экшены' }, { id: '37', description: 'x' }], categories: [{ id: 2, description: 's' }, { id: 9, description: 'c' }] })); } });
    assert.deepStrictEqual(r, { g: ['1', '37'], c: [2, 9] });
    assert.strictEqual(seen.url, 'https://store.steampowered.com/api/appdetails?appids=570&filters=genres,categories');
    assert.ok(!/[?&]l=|key=|steamid|cookie/i.test(seen.url));
    assert.strictEqual(seen.init.redirect, 'error');
    assert.ok(!seen.init.headers.Cookie && !seen.init.headers.cookie);
    assert.ok(!JSON.stringify(r).includes('description'));
  });
  await test('Steam genres: success:false -> miss; data=[] -> пусто; нет жанров', async () => {
    assert.deepStrictEqual(await gsteam.fetchAppGenres('1', { fetch: async () => resp(200, { 1: { success: false } }) }), { miss: true });
    assert.deepStrictEqual(await gsteam.fetchAppGenres('2', { fetch: async () => resp(200, okBody('2', [])) }), { g: [], c: [] });
    assert.deepStrictEqual(await gsteam.fetchAppGenres('3', { fetch: async () => resp(200, okBody('3', {})) }), { g: [], c: [] });
  });
  await test('Steam genres: 429/403 -> rate, 400/500/сеть/таймаут -> net, редирект -> net', async () => {
    const kind = async (f, opts = {}) => { try { await gsteam.fetchAppGenres('570', { fetch: f, ...opts }); } catch (e) { assert.ok(e instanceof gsteam.GenreFetchError); return e.kind; } return 'none'; };
    assert.strictEqual(await kind(async () => resp(429, '')), 'rate');
    assert.strictEqual(await kind(async () => resp(403, '')), 'rate');
    assert.strictEqual(await kind(async () => resp(400, '')), 'net');
    assert.strictEqual(await kind(async () => resp(503, '')), 'net');
    assert.strictEqual(await kind(async () => { throw new TypeError('fetch failed'); }), 'net');
    assert.strictEqual(await kind(async (u, init) => { assert.strictEqual(init.redirect, 'error'); throw new TypeError('redirect mode is set to error'); }), 'net');
    assert.strictEqual(await kind((u, init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted')))), { timeoutMs: 20 }), 'net');
    const ac = new AbortController(); ac.abort();
    assert.strictEqual(await kind(async () => resp(200, '{}'), { signal: ac.signal }), 'abort');
  });
  await test('Steam genres: внешняя отмена прерывает запрос', async () => {
    const ac = new AbortController();
    const p = gsteam.fetchAppGenres('570', { signal: ac.signal, fetch: (u, init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new Error('x')))) });
    ac.abort();
    await assert.rejects(p, (e) => e.kind === 'abort');
  });
  await test('Steam genres: большой ответ обрывается, мусор отвергается', async () => {
    const big = resp(200, 'x'.repeat(gsteam.MAX_BODY + 10));
    await assert.rejects(gsteam.fetchAppGenres('570', { fetch: async () => big }), (e) => e.kind === 'net');
    const hdr = resp(200, '{}', { headers: { get: (h) => (h === 'content-length' ? String(gsteam.MAX_BODY + 1) : null) } });
    await assert.rejects(gsteam.fetchAppGenres('570', { fetch: async () => hdr }), (e) => e.kind === 'net');
    for (const body of ['not json', '[]', 'null', '{}', '{"570":null}', '{"570":{"success":"yes"}}', '{"570":{"success":true,"data":"x"}}', '{"571":{"success":true,"data":{}}}']) {
      await assert.rejects(gsteam.fetchAppGenres('570', { fetch: async () => resp(200, body) }), (e) => e.kind === 'net', body);
    }
    // мусорные id отбрасываются, не больше 20
    const r = await gsteam.fetchAppGenres('570', { fetch: async () => resp(200, okBody('570', { genres: [{ id: 'abc' }, { id: '3' }, null, { id: 1e9 }], categories: Array.from({ length: 30 }, (_, i) => ({ id: i })) })) });
    assert.deepStrictEqual(r.g, ['3']); assert.strictEqual(r.c.length, 20);
  });
  await test('Steam genres: неверный appid не доходит до fetch', async () => {
    let called = 0;
    for (const bad of ['', 'abc', '12345678901', '570&x=1', '570/../', '-1', '5.5', null, undefined, {}]) {
      await assert.rejects(gsteam.fetchAppGenres(bad, { fetch: async () => { called++; return resp(200, '{}'); } }), TypeError);
    }
    assert.strictEqual(called, 0);
    assert.throws(() => gsteam.buildUrl('1 2'), TypeError);
  });
  await test('set-genre-fetch: строгая валидация запроса', () => {
    assert.deepStrictEqual(gsteam.validateFetchRequest({ enabled: false }), { enabled: false });
    for (const bad of [null, undefined, 1, 'true', [], {}, { enabled: 1 }, { enabled: 'true' }, { enabled: true, extra: 1 }, { Enabled: true }, Object.create({ enabled: true })]) {
      assert.throws(() => gsteam.validateFetchRequest(bad), undefined, JSON.stringify(bad));
    }
  });

  await test('GenreCache: запись/чтение, TTL, miss, чистка', () => {
    const dir = mkTmp('gcache-'); const f = path.join(dir, 'sub', 'genres-cache.json');
    let t = 1_000_000_000_000;
    const c = new GenreCache(f, { now: () => t }).load();
    assert.strictEqual(c.count, 0);
    assert.ok(c.set('570', { g: ['1', '37'], c: [2] })); assert.ok(c.set('1', { miss: true }));
    assert.ok(!c.set('bad', { g: [], c: [] })); assert.ok(!c.set('5', { g: 'x', c: [] }));
    assert.ok(c.flush()); assert.ok(!c.flush(), 'без изменений не пишем');
    assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'sub')), ['genres-cache.json'], 'временных файлов не осталось');
    const raw = JSON.parse(fs.readFileSync(f, 'utf8'));
    assert.strictEqual(raw.v, 1); assert.deepStrictEqual(raw.steam['570'], { t, g: [1, 37], c: [2] }); assert.deepStrictEqual(raw.steam['1'], { t, miss: true });
    t += TTL_MS - 1000;
    const c2 = new GenreCache(f, { now: () => t }).load();
    assert.ok(c2.has('570') && c2.has('1'));
    t += 2000;
    const c3 = new GenreCache(f, { now: () => t }).load();
    assert.strictEqual(c3.count, 0, 'после 30 дней записи устарели');
    assert.ok(!c2.has('570'), 'get сам проверяет TTL');
    c2.clear(); assert.ok(!fs.existsSync(f)); assert.strictEqual(c2.count, 0);
    assert.doesNotThrow(() => c2.clear());
  });
  await test('GenreCache: мусор в файле отбрасывается', () => {
    const dir = mkTmp('gcache2-'); const f = path.join(dir, 'g.json');
    const now = 2_000_000_000_000;
    const load = (txt) => { fs.writeFileSync(f, txt); return new GenreCache(f, { now: () => now }).load(); };
    for (const txt of ['', '{', 'null', '[]', '"x"', '{"v":2,"steam":{}}', '{"v":1}', '{"v":1,"steam":[]}']) assert.strictEqual(load(txt).count, 0, txt);
    const c = load(JSON.stringify({ v: 1, steam: {
      '570': { t: now, g: [1], c: [2] }, 'x': { t: now, g: [], c: [] }, '123456789012': { t: now, g: [], c: [] },
      '2': { t: 'now', g: [], c: [] }, '3': { t: now, g: 'a', c: [] }, '4': { t: now, g: [1.5], c: [] }, '5': { t: now, g: Array(21).fill(1), c: [] },
      '6': { t: now + 10 * 24 * 3600 * 1000, g: [], c: [] }, '7': null, '8': 5, '9': { t: now, miss: true }, '10': { t: now, g: ['3'], c: [] },
      __proto__: { t: now, g: [], c: [] },
    } }));
    assert.deepStrictEqual(Object.keys(c.steam).sort(), ['10', '570', '9']);
    assert.deepStrictEqual(c.get('10').g, [3]);
    assert.strictEqual(c.get('toString'), null); assert.strictEqual(c.get('constructor'), null);
  });
  await test('GenreCache: ошибка записи не ломает старый файл', () => {
    const dir = mkTmp('gcache3-'); const f = path.join(dir, 'g.json');
    const c = new GenreCache(f).load(); c.set('1', { g: [], c: [] }); c.flush();
    const before = fs.readFileSync(f, 'utf8');
    const c2 = new GenreCache(f).load(); c2.set('2', { g: [], c: [] });
    const orig = fs.renameSync; fs.renameSync = () => { throw new Error('boom'); };
    try { assert.throws(() => c2.flush(), /boom/); } finally { fs.renameSync = orig; }
    assert.strictEqual(fs.readFileSync(f, 'utf8'), before, 'исходный файл цел');
    assert.deepStrictEqual(fs.readdirSync(dir), ['g.json'], 'временный файл удалён');
    assert.ok(c2.dirty, 'повторим запись позже');
  });

  // Фейковые часы и таймеры: advance(ms) двигает время и выполняет сработавшие таймеры.
  const fakeClock = () => {
    let t = 0; let seq = 0; const timers = new Map();
    const tick = () => new Promise((r) => setImmediate(r));
    return {
      now: () => t,
      setTimer: (fn, ms) => { const id = ++seq; timers.set(id, { at: t + ms, fn }); return id; },
      clearTimer: (id) => timers.delete(id),
      pending: () => timers.size,
      async advance(ms) {
        const end = t + ms;
        for (;;) {
          await tick();
          const due = [...timers.entries()].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
          if (!due) break;
          timers.delete(due[0]); t = Math.max(t, due[1].at); due[1].fn();
        }
        t = end; await tick();
      },
    };
  };
  const rateErr = () => Object.assign(new Error('429'), { kind: 'rate' });
  const netErr = () => Object.assign(new Error('net'), { kind: 'net' });
  const mkQueue = (clock, fetchOne, extra = {}) => {
    const stored = []; const batches = []; const progress = [];
    const q = createQueue({ fetchOne, store: (id, r) => stored.push([id, r]), onBatch: (ids) => batches.push(ids), onProgress: (p) => progress.push(p), now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, ...extra });
    return { q, stored, batches, progress };
  };

  await test('Queue: по умолчанию 1 запрос за раз и старты не чаще 1 раза в 3 с', async () => {
    assert.strictEqual(require('../src/genres/queue').DEFAULTS.concurrency, 1);
    assert.strictEqual(require('../src/genres/queue').DEFAULTS.intervalMs, 3000);
    const clock = fakeClock(); const starts = []; let active = 0; let maxActive = 0;
    const { q, stored } = mkQueue(clock, async (id) => {
      starts.push([id, clock.now()]); active++; maxActive = Math.max(maxActive, active);
      await new Promise((r) => clock.setTimer(r, 500)); active--; return { g: ['1'], c: [] };
    });
    q.start(['1', '2', '3', '4', '5']);
    await clock.advance(0);
    assert.deepStrictEqual(starts.map((s) => s[0]), ['1']);
    await clock.advance(2900); assert.strictEqual(starts.length, 1, 'до 3 с второго запроса нет');
    await clock.advance(200); assert.deepStrictEqual(starts.map((s) => s[0]), ['1', '2']);
    await clock.advance(60000);
    assert.strictEqual(starts.length, 5); assert.strictEqual(maxActive, 1);
    for (let i = 1; i < starts.length; i++) assert.ok(starts[i][1] - starts[i - 1][1] >= 3000, 'интервал между стартами');
    assert.strictEqual(stored.length, 5);
    const p = q.getProgress(); assert.strictEqual(p.state, 'done'); assert.strictEqual(p.done, 5); assert.strictEqual(p.total, 5);
  });
  await test('Queue: параметры concurrency/intervalMs переопределяются (2 параллельно, интервал 1.5 с)', async () => {
    const clock = fakeClock(); const starts = []; let active = 0; let maxActive = 0;
    const { q } = mkQueue(clock, async (id) => {
      starts.push([id, clock.now()]); active++; maxActive = Math.max(maxActive, active);
      await new Promise((r) => clock.setTimer(r, 4000)); active--; return { g: ['1'], c: [] };
    }, { concurrency: 2, intervalMs: 1500 });
    q.start(['1', '2', '3', '4', '5']);
    await clock.advance(0);
    assert.deepStrictEqual(starts.map((s) => s[0]), ['1']);
    await clock.advance(1500); assert.deepStrictEqual(starts.map((s) => s[0]), ['1', '2']);
    await clock.advance(1500); assert.strictEqual(starts.length, 2, '3 активных быть не может');
    await clock.advance(60000);
    assert.strictEqual(starts.length, 5); assert.ok(maxActive <= 2);
  });
  await test('Queue: дубли appid не добавляются, прогресс и пачки', async () => {
    const clock = fakeClock();
    const { q, batches, progress } = mkQueue(clock, async () => ({ miss: true }), { batchSize: 2, intervalMs: 10 });
    assert.strictEqual(q.start(['1', '2', '1', '3']), 3);
    assert.strictEqual(q.getProgress().total, 3);
    await clock.advance(1000);
    assert.deepStrictEqual(batches.flat().sort(), ['1', '2', '3'], 'все appid переданы колбэку');
    assert.ok(batches.length >= 2, 'пачки, а не одним вызовом');
    assert.strictEqual(progress.at(-1).state, 'done'); assert.strictEqual(progress.at(-1).done, 3);
    assert.ok(progress.some((p) => p.state === 'running'));
  });
  await test('Queue: 429 -> пауза 5 мин, затем 10 мин, повтор того же appid; успех сбрасывает счётчик', async () => {
    const clock = fakeClock(); const calls = []; let n = 0;
    const { q, stored } = mkQueue(clock, async (id) => { calls.push([id, clock.now()]); if (++n <= 2) throw rateErr(); return { g: [], c: [] }; }, { intervalMs: 1500 });
    q.start(['10', '20']);
    await clock.advance(1);
    assert.strictEqual(q.getProgress().paused, true); assert.strictEqual(q.getProgress().state, 'paused');
    await clock.advance(5 * 60 * 1000 - 100); assert.strictEqual(calls.length, 1, 'до конца паузы нет запросов');
    await clock.advance(200);
    assert.strictEqual(calls[1][0], '10', 'повтор того же appid'); assert.ok(calls[1][1] >= 5 * 60 * 1000);
    assert.strictEqual(q.getProgress().paused, true, 'вторая пауза');
    await clock.advance(10 * 60 * 1000 - 1000); assert.strictEqual(calls.length, 2);
    await clock.advance(5000 + 10 * 60 * 1000);
    assert.deepStrictEqual(stored.map((s) => s[0]), ['10', '20']);
    assert.strictEqual(q.getProgress().state, 'done');
  });
  await test('Queue: пауза удваивается до 30 минут', async () => {
    const clock = fakeClock(); const calls = [];
    const { q } = mkQueue(clock, async () => { calls.push(clock.now()); throw rateErr(); }, { maxFailures: 99 });
    q.start(['1']);
    const MIN = 60000;
    await clock.advance(0);
    for (const gap of [5, 10, 20, 30, 30]) {
      const before = calls.length;
      await clock.advance(gap * MIN - 2000); assert.strictEqual(calls.length, before, `в паузе ${gap} мин`);
      await clock.advance(2000); assert.strictEqual(calls.length, before + 1, `после паузы ${gap} мин`);
    }
    q.cancel();
  });
  await test('Queue: 3 неудачи подряд -> стоп до следующего запуска (rate и net)', async () => {
    let clock = fakeClock(); let calls = 0;
    let h = mkQueue(clock, async () => { calls++; throw rateErr(); });
    h.q.start(['1', '2', '3']);
    await clock.advance(60 * 60 * 1000);
    let p = h.q.getProgress();
    assert.strictEqual(calls, 3); assert.strictEqual(p.stopped, true); assert.strictEqual(p.error, 'rate'); assert.strictEqual(p.state, 'paused');
    assert.strictEqual(h.q.start(['4']), 0, 'после стопа новые appid не принимаются');
    assert.strictEqual(clock.pending(), 0, 'таймеров не осталось');
    assert.strictEqual(h.stored.length, 0, 'ошибки в кеш не пишутся');
    // сеть
    clock = fakeClock(); calls = 0;
    h = mkQueue(clock, async () => { calls++; throw netErr(); });
    h.q.start(['1', '2', '3', '4', '5']);
    await clock.advance(60000);
    p = h.q.getProgress();
    assert.strictEqual(calls, 3); assert.strictEqual(p.state, 'offline'); assert.strictEqual(p.error, 'net'); assert.strictEqual(h.stored.length, 0);
    // успех между неудачами обнуляет счётчик
    clock = fakeClock(); let k = 0;
    h = mkQueue(clock, async () => { k++; if (k % 3 !== 0) throw netErr(); return { miss: true }; });
    h.q.start(['1', '2', '3', '4', '5', '6', '7', '8', '9']);
    await clock.advance(60000);
    assert.ok(!h.q.getProgress().stopped, 'две неудачи, успех, две неудачи... не стоп');
    assert.strictEqual(h.q.getProgress().done, 3);
  });
  await test('Queue: cancel() прерывает запросы, очищает очередь, поздние результаты игнорируются', async () => {
    const clock = fakeClock(); let aborted = 0; const finish = [];
    const { q, stored, progress } = mkQueue(clock, (id, { signal }) => new Promise((res, rej) => {
      signal.addEventListener('abort', () => { aborted++; rej(Object.assign(new Error('abort'), { kind: 'abort' })); });
      finish.push(() => res({ g: [], c: [] }));
    }), { concurrency: 2, intervalMs: 1500 });
    q.start(['1', '2', '3', '4']);
    await clock.advance(1500);
    assert.strictEqual(finish.length, 2);
    q.cancel();
    assert.strictEqual(aborted, 2); assert.strictEqual(q.getProgress().state, 'off'); assert.strictEqual(q.getProgress().total, 0);
    finish.forEach((f) => f());
    await clock.advance(60000);
    assert.strictEqual(stored.length, 0); assert.strictEqual(finish.length, 2, 'новых запросов нет'); assert.strictEqual(clock.pending(), 0);
    assert.strictEqual(progress.at(-1).state, 'off');
    // после отмены можно запустить снова
    assert.strictEqual(q.start(['9']), 1);
    await clock.advance(10); assert.strictEqual(finish.length, 3);
    q.cancel();
  });
  await test('Queue: cancel() снимает стоп; cancel отдаёт накопленные результаты пачкой', async () => {
    const clock = fakeClock();
    const h = mkQueue(clock, async () => ({ miss: true }), { batchSize: 100, intervalMs: 10 });
    h.q.start(['1', '2', '3']);
    await clock.advance(25);
    assert.ok(h.stored.length >= 1);
    h.q.cancel();
    assert.deepStrictEqual(h.batches.flat(), h.stored.map((s) => s[0]), 'ничего не потеряно');
    const clock2 = fakeClock();
    const h2 = mkQueue(clock2, async () => { throw netErr(); });
    h2.q.start(['1', '2', '3']); await clock2.advance(10000);
    assert.ok(h2.q.getProgress().stopped); h2.q.cancel(); assert.ok(!h2.q.getProgress().stopped);
    assert.strictEqual(h2.q.start(['5']), 1);
    h2.q.cancel();
  });
  await test('Queue: start во время работы добавляет appid, после done — новый цикл', async () => {
    const clock = fakeClock();
    const { q, stored } = mkQueue(clock, async () => ({ g: [], c: [] }), { intervalMs: 10 });
    q.start(['1', '2']); q.start(['2', '3']);
    assert.strictEqual(q.getProgress().total, 3);
    await clock.advance(1000); assert.strictEqual(q.getProgress().state, 'done');
    q.start(['4']); await clock.advance(1000);
    assert.deepStrictEqual(stored.map((s) => s[0]), ['1', '2', '3', '4']);
    assert.strictEqual(q.getProgress().total, 1);
  });


  // ---- G2/G8: Retry-After, rateUntil, User-Agent ----
  const MIN = 60000;
  await test('Steam: parseRetryAfter — секунды, HTTP-дата, мусор, прошлое', () => {
    const now = Date.UTC(2026, 11, 20, 12, 0, 0);
    assert.strictEqual(gsteam.parseRetryAfter('120', now), 120000);
    assert.strictEqual(gsteam.parseRetryAfter(' 7 ', now), 7000);
    assert.strictEqual(gsteam.parseRetryAfter('Sun, 20 Dec 2026 12:10:00 GMT', now), 10 * MIN);
    assert.strictEqual(gsteam.parseRetryAfter('Sun, 20 Dec 2026 11:00:00 GMT', now), 0, 'дата в прошлом');
    for (const bad of [null, undefined, '', '-5', '1e3', '0', 'abc', '12 34', 'x'.repeat(100), 42]) assert.strictEqual(gsteam.parseRetryAfter(bad, now), 0, String(bad));
    assert.ok(gsteam.parseRetryAfter('999999999', now) <= 24 * 3600 * 1000, 'верхняя граница');
  });
  await test('Steam: 429/403 несёт retryAfterMs из Retry-After (секунды и дата); без заголовка поля нет', async () => {
    const now = () => Date.UTC(2026, 11, 20, 12, 0, 0);
    const hdr = (v) => ({ get: (h) => (h === 'retry-after' ? v : null) });
    for (const [status, v, ms] of [[429, '90', 90000], [403, '30', 30000], [429, 'Sun, 20 Dec 2026 12:20:00 GMT', 20 * MIN]]) {
      const e = await gsteam.fetchAppGenres('570', { now, fetch: async () => resp(status, '', { headers: hdr(v) }) }).then(() => null, (x) => x);
      assert.strictEqual(e.kind, 'rate'); assert.strictEqual(e.retryAfterMs, ms, `${status} ${v}`);
    }
    const e2 = await gsteam.fetchAppGenres('570', { fetch: async () => resp(429, '') }).then(() => null, (x) => x);
    assert.strictEqual(e2.kind, 'rate'); assert.ok(!('retryAfterMs' in e2));
    const e3 = await gsteam.fetchAppGenres('570', { fetch: async () => resp(429, '', { headers: hdr('мусор') }) }).then(() => null, (x) => x);
    assert.ok(!('retryAfterMs' in e3));
  });
  await test('Steam: заголовок User-Agent GameLauncher/<версия>; небезопасная версия не попадает в заголовок', async () => {
    let init;
    await gsteam.fetchAppGenres('570', { appVersion: '1.2.3', fetch: async (_u, i) => { init = i; return resp(200, okBody('570', { genres: [], categories: [] })); } });
    assert.strictEqual(init.headers['User-Agent'], 'GameLauncher/1.2.3');
    assert.strictEqual(gsteam.buildUserAgent('1.0.0-beta.1+5'), 'GameLauncher/1.0.0-beta.1+5');
    for (const bad of ['1.0\r\nX: y', 'a b', '', 'x'.repeat(40), null, 5]) assert.strictEqual(gsteam.buildUserAgent(bad), 'GameLauncher', String(bad));
  });
  await test('Queue: пауза = max(Retry-After, бэкофф), не больше 60 мин; onRateUntil получает время окончания', async () => {
    const withRa = (ms) => Object.assign(new Error('429'), { kind: 'rate', retryAfterMs: ms });
    // Retry-After больше бэкоффа (5 мин)
    let clock = fakeClock(); let calls = []; const untils = [];
    let h = mkQueue(clock, async () => { calls.push(clock.now()); throw withRa(12 * MIN); }, { maxFailures: 99, onRateUntil: (t) => untils.push(t) });
    h.q.start(['1']); await clock.advance(0);
    assert.strictEqual(calls.length, 1); assert.deepStrictEqual(untils, [12 * MIN]);
    await clock.advance(12 * MIN - 2000); assert.strictEqual(calls.length, 1, 'ждём полные 12 мин');
    await clock.advance(2000); assert.strictEqual(calls.length, 2);
    h.q.cancel();
    // Retry-After меньше бэкоффа: действует бэкофф
    clock = fakeClock(); calls = [];
    h = mkQueue(clock, async () => { calls.push(clock.now()); throw withRa(30000); }, { maxFailures: 99 });
    h.q.start(['1']); await clock.advance(0);
    await clock.advance(5 * MIN - 2000); assert.strictEqual(calls.length, 1);
    await clock.advance(2000); assert.strictEqual(calls.length, 2);
    await clock.advance(10 * MIN - 2000); assert.strictEqual(calls.length, 2, 'вторая пауза 10 мин');
    await clock.advance(2000); assert.strictEqual(calls.length, 3);
    h.q.cancel();
    // потолок 60 мин
    clock = fakeClock(); calls = [];
    h = mkQueue(clock, async () => { calls.push(clock.now()); throw withRa(5 * 3600 * 1000); }, { maxFailures: 99 });
    h.q.start(['1']); await clock.advance(0);
    await clock.advance(60 * MIN - 2000); assert.strictEqual(calls.length, 1);
    await clock.advance(2000); assert.strictEqual(calls.length, 2, 'не дольше 60 мин');
    h.q.cancel();
  });
  await test('Queue: пауза не сбрасывается выключением (cancel) и повторным запуском; setPausedUntil только продлевает', async () => {
    const clock = fakeClock(); let n = 0;
    const { q } = mkQueue(clock, async () => { n++; throw rateErr(); }, { maxFailures: 99 });
    q.start(['1']); await clock.advance(0);
    assert.strictEqual(n, 1);
    q.cancel();
    assert.strictEqual(q.getPausedUntil(), 5 * MIN);
    await clock.advance(1000);
    assert.strictEqual(q.start(['1']), 1);
    await clock.advance(4 * MIN); assert.strictEqual(n, 1, 'после выключения/включения запроса нет, пока идёт пауза');
    assert.strictEqual(q.getProgress().state, 'paused'); assert.strictEqual(q.getProgress().paused, true);
    q.setPausedUntil(1000); assert.strictEqual(q.getPausedUntil(), 5 * MIN, 'не сокращает');
    q.setPausedUntil(8 * MIN); assert.strictEqual(q.getPausedUntil(), 8 * MIN);
    await clock.advance(MIN + 1000); assert.strictEqual(n, 1, 'продлено до 8 мин');
    await clock.advance(3 * MIN); assert.strictEqual(n, 2, 'после паузы запрос идёт');
    q.cancel();
  });
  await test('Queue: восстановленная пауза (setPausedUntil до start) откладывает первый запрос', async () => {
    const clock = fakeClock(); let n = 0;
    const { q } = mkQueue(clock, async () => { n++; return { miss: true }; });
    q.setPausedUntil(20 * MIN);
    q.start(['1', '2']);
    assert.strictEqual(q.getProgress().state, 'paused');
    await clock.advance(20 * MIN - 1000); assert.strictEqual(n, 0);
    await clock.advance(2000); assert.strictEqual(n, 1);
    await clock.advance(10000); assert.strictEqual(q.getProgress().state, 'done');
  });

  // ---- G5/G6: кеш — rateUntil, лимиты, атомарная запись, чистка tmp ----
  const { writeFileAtomic, cleanStaleTmp, MAX_FILE_BYTES, MAX_ENTRIES } = require('../src/genres/cache');
  const mkdir = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
  await test('Cache: rateUntil сохраняется и восстанавливается; прошлое и далёкое будущее отбрасываются', () => {
    const dir = mkdir('gl-ru-'); const f = path.join(dir, 'genres-cache.json'); let t = 1_000_000_000_000;
    const c = new GenreCache(f, { now: () => t });
    c.set('570', { g: ['1'], c: [2] }); c.setRateUntil(t + 20 * MIN); assert.ok(c.flush());
    assert.strictEqual(JSON.parse(fs.readFileSync(f, 'utf8')).rateUntil, t + 20 * MIN);
    assert.strictEqual(new GenreCache(f, { now: () => t + 5 * MIN }).load().rateUntil, t + 20 * MIN, 'после «перезапуска»');
    assert.strictEqual(new GenreCache(f, { now: () => t + 21 * MIN }).load().rateUntil, 0, 'пауза истекла');
    for (const bad of ['"x"', '-1', 'null', '1e300', String(t + 5 * 3600 * 1000), '{}', '[1]']) {
      fs.writeFileSync(f, `{"v":1,"steam":{},"rateUntil":${bad}}`);
      assert.strictEqual(new GenreCache(f, { now: () => t }).load().rateUntil, 0, bad);
    }
    // clear() сохраняет активную паузу, но убирает жанры; без паузы файл удаляется
    c.clear(); const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    assert.deepStrictEqual(j.steam, {}); assert.strictEqual(j.rateUntil, t + 20 * MIN);
    t += 30 * MIN; c.clear(); assert.ok(!fs.existsSync(f), 'без активной паузы файл удалён');
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await test('Cache: файл больше 8 МБ считается пустым; не больше 100 000 записей', () => {
    const dir = mkdir('gl-lim-'); const f = path.join(dir, 'genres-cache.json'); const t = Date.now();
    const entry = { t, g: [1], c: [2] };
    fs.writeFileSync(f, JSON.stringify({ v: 1, steam: { 570: entry }, pad: 'x'.repeat(MAX_FILE_BYTES + 10) }));
    assert.ok(fs.statSync(f).size > MAX_FILE_BYTES);
    assert.strictEqual(new GenreCache(f).load().count, 0, 'большой файл не читается');
    const steam = {}; for (let i = 0; i < MAX_ENTRIES + 500; i++) steam[String(100 + i)] = entry;
    fs.writeFileSync(f, JSON.stringify({ v: 1, steam }));
    assert.ok(fs.statSync(f).size < MAX_FILE_BYTES, 'файл в пределах размера: ' + fs.statSync(f).size);
    const c = new GenreCache(f).load();
    assert.strictEqual(c.count, MAX_ENTRIES);
    assert.strictEqual(c.set('7', { miss: true }), false, 'новые записи сверх лимита отклоняются');
    assert.strictEqual(c.set('100', { miss: true }), true, 'существующую запись можно обновить');
    assert.strictEqual(c.count, MAX_ENTRIES);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await test('writeFileAtomic: без остатков tmp; при ошибке rename tmp удаляется, прежний файл цел', () => {
    const dir = mkdir('gl-at-'); const f = path.join(dir, 'a.json');
    writeFileAtomic(f, '{"a":1}'); writeFileAtomic(f, '{"a":2}');
    assert.strictEqual(fs.readFileSync(f, 'utf8'), '{"a":2}'); assert.deepStrictEqual(fs.readdirSync(dir), ['a.json']);
    const target = path.join(dir, 'isdir'); fs.mkdirSync(target); fs.writeFileSync(path.join(target, 'x'), '1'); // rename файла поверх непустого каталога падает
    assert.throws(() => writeFileAtomic(target, 'data'));
    assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['a.json', 'isdir'], 'tmp удалён');
    // fsync вызывается до rename
    const calls = []; const o = { f: fs.fsyncSync, r: fs.renameSync };
    fs.fsyncSync = (...a) => { calls.push('fsync'); return o.f(...a); }; fs.renameSync = (...a) => { calls.push('rename'); return o.r(...a); };
    try { writeFileAtomic(f, '{}'); } finally { fs.fsyncSync = o.f; fs.renameSync = o.r; }
    assert.deepStrictEqual(calls, ['fsync', 'rename']);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await test('writeFileAtomic: rename повторяется при EPERM/EBUSY/EACCES (до 5 попыток), затем бросает исходную ошибку и удаляет tmp', () => {
    const dir = mkdir('gl-rt-'); const f = path.join(dir, 'a.json');
    const orig = fs.renameSync;
    try {
      for (const code of ['EPERM', 'EBUSY', 'EACCES']) {
        let n = 0;
        fs.renameSync = (...a) => { if (++n <= 4) { const e = new Error(code + ' busy'); e.code = code; throw e; } return orig(...a); };
        writeFileAtomic(f, '{"ok":"' + code + '"}');
        assert.strictEqual(n, 5, code + ': 4 отказа и успех с 5-й попытки');
        assert.strictEqual(fs.readFileSync(f, 'utf8'), '{"ok":"' + code + '"}');
      }
      let n = 0; const err = Object.assign(new Error('locked'), { code: 'EPERM' });
      fs.renameSync = () => { n++; throw err; };
      assert.throws(() => writeFileAtomic(f, 'new'), (e) => e === err, 'бросается исходная ошибка');
      assert.strictEqual(n, 5, 'ровно 5 попыток');
      assert.deepStrictEqual(fs.readdirSync(dir), ['a.json'], 'tmp удалён');
      assert.strictEqual(fs.readFileSync(f, 'utf8'), '{"ok":"EACCES"}', 'прежний файл цел');
      n = 0; const other = Object.assign(new Error('nope'), { code: 'ENOSPC' });
      fs.renameSync = () => { n++; throw other; };
      assert.throws(() => writeFileAtomic(f, 'x'), (e) => e === other);
      assert.strictEqual(n, 1, 'прочие ошибки без повторов');
    } finally { fs.renameSync = orig; }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await test("writeFileAtomic: tmp открывается с 'wx'; существующий tmp (в т. ч. symlink) удаляется без перезаписи цели", () => {
    const dir = mkdir('gl-wx-'); const f = path.join(dir, 'a.json'); const tmp = `${f}.${process.pid}.tmp`;
    const flags = []; const origOpen = fs.openSync;
    fs.openSync = (p, fl, ...r) => { if (p === tmp) flags.push(fl); return origOpen(p, fl, ...r); };
    try {
      fs.writeFileSync(tmp, 'stale');
      writeFileAtomic(f, 'fresh');
      assert.deepStrictEqual(flags, ['wx', 'wx'], 'первая попытка EEXIST, повтор один раз');
      assert.strictEqual(fs.readFileSync(f, 'utf8'), 'fresh');
      assert.deepStrictEqual(fs.readdirSync(dir), ['a.json']);
      if (process.platform !== 'win32') {
        const victim = path.join(dir, 'victim.txt'); fs.writeFileSync(victim, 'secret');
        fs.symlinkSync(victim, tmp);
        writeFileAtomic(f, 'again');
        assert.strictEqual(fs.readFileSync(victim, 'utf8'), 'secret', 'цель symlink не тронута');
        assert.strictEqual(fs.readFileSync(f, 'utf8'), 'again');
      }
    } finally { fs.openSync = origOpen; }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await test('writeFileAtomic QA: tmp-каталог не удаляется и не ломает запись цели; пауза при отказах rename не дольше ~0,3 с', () => {
    const dir = mkdir('gl-qa-'); const f = path.join(dir, 'a.json'); const tmp = `${f}.${process.pid}.tmp`;
    fs.writeFileSync(f, 'old');
    fs.mkdirSync(tmp); fs.writeFileSync(path.join(tmp, 'keep.txt'), 'k');
    assert.throws(() => writeFileAtomic(f, 'new'), 'каталог с именем tmp: ошибка, не молчаливый успех');
    assert.strictEqual(fs.readFileSync(f, 'utf8'), 'old', 'прежний файл цел');
    assert.ok(fs.existsSync(path.join(tmp, 'keep.txt')), 'чужой каталог не тронут (tmp не создан нами)');
    fs.rmSync(tmp, { recursive: true, force: true });
    const orig = fs.renameSync; let n = 0;
    fs.renameSync = () => { n++; throw Object.assign(new Error('busy'), { code: 'EBUSY' }); };
    const t0 = Date.now();
    try { assert.throws(() => writeFileAtomic(f, 'x'), /busy/); } finally { fs.renameSync = orig; }
    const dt = Date.now() - t0;
    assert.strictEqual(n, 5);
    assert.ok(dt >= 250 && dt < 1500, 'блокировка главного потока ~4x75 мс, было ' + dt + ' мс');
    assert.deepStrictEqual(fs.readdirSync(dir), ['a.json']);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await test('cleanStaleTmp: удаляет только наши *.tmp, чужие файлы не трогает', () => {
    const dir = mkdir('gl-tmp-');
    const ours = ['settings.json.123.tmp', 'library-cache.json.4.tmp', 'epic-catalog.json.99999.tmp', 'ui-state.json.1.tmp', 'genres-cache.json.77.tmp'];
    const keep = ['settings.json', 'library-cache.json', 'other.tmp', 'settings.json.tmp', 'settings.json.x.tmp', 'notes.json.1.tmp', 'settings.json.1.tmp.bak', 'genres-cache.json'];
    for (const n of [...ours, ...keep]) fs.writeFileSync(path.join(dir, n), 'x');
    assert.strictEqual(cleanStaleTmp(dir), ours.length);
    assert.deepStrictEqual(fs.readdirSync(dir).sort(), [...keep].sort());
    assert.strictEqual(cleanStaleTmp(path.join(dir, 'nope')), 0, 'нет каталога — не ошибка');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  console.log(`\n${passed} passed`);
})();
