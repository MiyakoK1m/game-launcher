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

  await test('автозапуск: interpretLoginSettings/combineSettings (отключение в Диспетчере задач)', () => {
    const I = autostart.interpretLoginSettings, C = autostart.combineSettings;
    // имя записи в реестре сравнивается без учёта регистра; элементы без name игнорируются
    assert.deepStrictEqual(I({ openAtLogin: true, launchItems: [{ name: 'gamelauncher', enabled: false }, { enabled: true }] }), { registered: true, blocked: true });
    assert.deepStrictEqual(I({ openAtLogin: true, launchItems: [{ enabled: false }], executableWillLaunchAtLogin: true }), { registered: true, blocked: false });
    const off = { registered: false, blocked: false };
    assert.deepStrictEqual(I({ openAtLogin: false }), off);
    assert.deepStrictEqual(I(null), off);
    assert.deepStrictEqual(I({ openAtLogin: true, executableWillLaunchAtLogin: true, launchItems: [{ name: 'GameLauncher', enabled: true }] }), { registered: true, blocked: false });
    assert.deepStrictEqual(I({ openAtLogin: true, executableWillLaunchAtLogin: false, launchItems: [{ name: 'GameLauncher', enabled: false }] }), { registered: true, blocked: true });
    // чужой элемент с тем же exe не влияет, если наш включён
    assert.deepStrictEqual(I({ openAtLogin: true, launchItems: [{ name: 'Other', enabled: false }, { name: 'GameLauncher', enabled: true }] }), { registered: true, blocked: false });
    // нет launchItems — смотрим executableWillLaunchAtLogin
    assert.deepStrictEqual(I({ openAtLogin: true, executableWillLaunchAtLogin: false }), { registered: true, blocked: true });
    assert.deepStrictEqual(I({ openAtLogin: true }), { registered: true, blocked: false });
    assert.deepStrictEqual(C(off, off), { enabled: false, hidden: false, blockedBySystem: false });
    assert.deepStrictEqual(C({ registered: true, blocked: false }, off), { enabled: true, hidden: false, blockedBySystem: false });
    assert.deepStrictEqual(C(off, { registered: true, blocked: false }), { enabled: true, hidden: true, blockedBySystem: false });
    assert.deepStrictEqual(C({ registered: true, blocked: true }, off), { enabled: false, hidden: false, blockedBySystem: true });
    assert.deepStrictEqual(C(off, { registered: true, blocked: true }), { enabled: false, hidden: true, blockedBySystem: true });
    assert.strictEqual(autostart.LOGIN_ITEM_NAME, 'GameLauncher');
  });

  await test('QA автозапуск: краевые случаи argv/path/args/combineState/validateRequest', () => {
    assert.strictEqual(autostart.parseArgv(['a.exe', '--bigpicture', '--hidden']).hidden, true); // не первым
    assert.strictEqual(autostart.parseArgv(['--hidden', 'x']).hidden, true);
    assert.strictEqual(autostart.parseArgv(['--HIDDEN']).hidden, true); // L-1: регистр не важен
    assert.strictEqual(autostart.parseArgv(['x', '--BigPicture']).bigpicture, true);
    for (const a of [['-hidden'], ['--hidden=1'], [' --hidden'], ['--hidden '], [''], [null], [{}]]) assert.strictEqual(autostart.parseArgv(a).hidden, false, JSON.stringify(a)); 
    for (const a of [null, 'x', 5, {}, []]) assert.deepStrictEqual(autostart.parseArgv(a), { hidden: false, bigpicture: false });
    assert.deepStrictEqual(autostart.parseArgv(['--hidden', '--bigpicture']), { hidden: true, bigpicture: true });
    const E = 'C:\\Users\\Олег Ким\\AppData\\Local\\Game Launcher\\Game Launcher.exe';
    assert.strictEqual(autostart.loginItemOptions({ execPath: E, hidden: false }).path, E); // кириллица и пробелы
    assert.strictEqual(autostart.loginItemOptions({ execPath: E, portableFile: '', hidden: false }).portable, false);
    assert.strictEqual(autostart.loginItemOptions({ execPath: E, portableFile: undefined, hidden: true }).path, E);
    assert.strictEqual(autostart.loginItemOptions({ execPath: E, portableFile: 42, hidden: false }).portable, false);
    assert.strictEqual(autostart.loginItemOptions({ execPath: E, portableFile: null, hidden: false }).portable, false);
    assert.deepStrictEqual(autostart.loginItemOptions({ execPath: E, appPath: '', hidden: false }).args, []);
    assert.deepStrictEqual(autostart.loginItemOptions({ execPath: E, appPath: 'C:\\src', hidden: false }).args, ['C:\\src']);
    assert.deepStrictEqual(autostart.loginItemOptions({ execPath: E, hidden: 'yes' }).args, ['--hidden']); // truthy; строгость — на validateRequest
    const P = 'D:\\Игры\\GL portable.exe';
    assert.deepStrictEqual(autostart.loginItemOptions({ execPath: E, portableFile: P, hidden: false }), { path: P, args: [], portable: true });
    // чтение (hidden=false) и запись (hidden=true) отличаются только args
    assert.deepStrictEqual(autostart.loginItemOptions({ execPath: E, hidden: true }).args.slice(-1), ['--hidden']);
    assert.deepStrictEqual(autostart.combineState(true, true), { enabled: true, hidden: true });
    assert.deepStrictEqual(autostart.combineState(undefined, undefined), { enabled: false, hidden: false });
    assert.deepStrictEqual(autostart.combineState(1, 0), { enabled: true, hidden: false });
    assert.deepStrictEqual(autostart.validateRequest({ enabled: false, hidden: true }), { enabled: false, hidden: true });
    assert.deepStrictEqual(autostart.validateRequest({ enabled: true, hidden: true, evil: '--x' }), { enabled: true, hidden: true }); // лишние поля отбрасываются
    for (const bad of [0, 1, '', true, () => {}, { enabled: undefined, hidden: true }, { enabled: new Boolean(true), hidden: false }, { enabled: NaN, hidden: false }, { hidden: false }]) assert.throws(() => autostart.validateRequest(bad));
  });

  console.log(`\n${passed} passed`);
})();
