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
    assert.deepStrictEqual(autostart.parseArgv(['a.exe', '--autostart']), { autostart: true });
    assert.deepStrictEqual(autostart.parseArgv(['a.exe', '--AutoStart', '--bigpicture']), { autostart: true });
    assert.deepStrictEqual(autostart.parseArgv(undefined), { autostart: false });
    assert.strictEqual(autostart.parseArgv(['--hidden']).autostart, false, '--hidden игнорируется');
    const base = { execPath: 'C:\\App\\GL.exe' };
    assert.deepStrictEqual(autostart.loginItemOptions(base), { path: 'C:\\App\\GL.exe', args: ['--autostart'], portable: false });
    // portable: путь к самому .exe, а не к временной распаковке
    const p = autostart.loginItemOptions({ execPath: 'C:\\Temp\\x\\GL.exe', portableFile: 'D:\\Games\\GL-Portable.exe', appPath: 'ignored' });
    assert.deepStrictEqual(p, { path: 'D:\\Games\\GL-Portable.exe', args: ['--autostart'], portable: true });
    assert.strictEqual(autostart.loginItemOptions({ ...base, portableFile: '  ' }).portable, false);
    assert.deepStrictEqual(autostart.loginItemOptions({ execPath: 'electron.exe', appPath: 'C:\\src' }).args, ['C:\\src', '--autostart']);
  });

  await test('Автозапуск: валидация запроса (только boolean enabled, hidden игнорируется)', () => {
    assert.deepStrictEqual(autostart.validateRequest({ enabled: true }), { enabled: true });
    assert.deepStrictEqual(autostart.validateRequest({ enabled: false, hidden: true }), { enabled: false });
    for (const bad of [null, undefined, 'x', [], {}, { enabled: 1 }, { enabled: 'true' }, { hidden: true }]) assert.throws(() => autostart.validateRequest(bad), JSON.stringify(bad));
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
    assert.deepStrictEqual(autostart.loginItemOptions({ execPath: EXE }).args, ['--autostart']);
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

  await test('автозапуск: computeAutostartState', () => {
    const C = autostart.computeAutostartState;
    const on = { registered: true, blocked: false }, off = { registered: false, blocked: false }, blk = { registered: true, blocked: true };
    const S = { supported: true, portable: false, enabled: false, blockedBySystem: false, retargeted: false };
    assert.deepStrictEqual(C({ loginSettings: on, supported: true }), { ...S, enabled: true });
    assert.deepStrictEqual(C({ loginSettings: off, supported: true }), S);
    assert.deepStrictEqual(C({ loginSettings: blk, supported: true }), { ...S, blockedBySystem: true });
    assert.deepStrictEqual(C({ loginSettings: on, supported: false }), { ...S, supported: false });
    assert.strictEqual(C({ loginSettings: on, supported: true, portable: true }).portable, true);
    assert.strictEqual(C({ loginSettings: on, supported: true, retargeted: true }).retargeted, true);
    assert.strictEqual(C({ loginSettings: on, supported: true, retargeted: 'yes' }).retargeted, false);
    assert.strictEqual(C({ loginSettings: on, supported: false, retargeted: true }).retargeted, false);
    assert.deepStrictEqual(C(), { ...S, supported: false });
  });

  await test('SemVer: compareSemver / sanitizeSaved', () => {
    const c = autostart.compareSemver;
    assert.strictEqual(c('0.2.0', '0.1.9'), 1); assert.strictEqual(c('0.1.9', '0.2.0'), -1); assert.strictEqual(c('1.0.0', '1.0.0'), 0);
    assert.strictEqual(c('0.10.0', '0.9.0'), 1, 'числа, а не строки');
    assert.strictEqual(c('1.0.0-rc.1', '1.0.0'), -1); assert.strictEqual(c('1.0.0-rc.2', '1.0.0-rc.10'), -1); assert.strictEqual(c('1.0.0-alpha', '1.0.0-1'), 1);
    assert.strictEqual(c('1.0.0+b1', '1.0.0'), 0);
    assert.strictEqual(c('x', '1.0.0'), null); assert.strictEqual(c(undefined, '1.0.0'), null);
    const ok = { enabled: true, path: 'D:\\GL.exe', version: '0.2.0' };
    assert.deepStrictEqual(autostart.sanitizeSaved(ok), ok);
    for (const bad of [null, [], 'x', { ...ok, enabled: 'true' }, { ...ok, path: '' }, { ...ok, path: 5 }, { ...ok, version: 'abc' }, { ...ok, path: 'a'.repeat(2000) }]) assert.strictEqual(autostart.sanitizeSaved(bad), null, JSON.stringify(bad).slice(0, 40));
  });

  await test('Автозапуск: planAutostart (миграция, перенацеливание, версии, Диспетчер задач)', () => {
    const NEW = 'D:\\Games\\GameLauncher-Portable-0.2.0.exe', OLD = 'D:\\Games\\GameLauncher-Portable-0.1.0.exe';
    const INST = 'C:\\Users\\Me\\AppData\\Local\\Programs\\Game Launcher\\Game Launcher.exe';
    const it = (p, o = {}) => ({ name: 'GameLauncher', path: p, args: [], scope: 'user', enabled: true, ...o });
    const mk = (map) => (p) => map[p] || [];
    const run = (o) => autostart.planAutostart({ portableFile: NEW, installedFile: INST, version: '0.2.0', pathExists: () => true, itemsAt: mk({}), ...o });
    const writes = (r) => r.ops.filter((x) => x.type === 'write');
    // миграция: нет записей — выключено, ничего не пишем
    let r = run({ saved: null });
    assert.deepStrictEqual(r, { next: { enabled: false, path: NEW, version: '0.2.0' }, ops: [], retargeted: false });
    // миграция: запись установленной версии -> перенацелить на portable, AUMID-записи удалить
    r = run({ saved: null, itemsAt: mk({ [INST]: [it(INST), it(INST, { name: 'com.miyakok1m.gamelauncher' })] }) });
    assert.deepStrictEqual(r.ops, [{ type: 'remove', name: 'com.miyakok1m.gamelauncher' }, { type: 'write', path: NEW, enabled: true }]);
    assert.deepStrictEqual(r.next, { enabled: true, path: NEW, version: '0.2.0' }); assert.strictEqual(r.retargeted, true);
    // миграция: запись уже на текущий файл — без перенацеливания и тоста
    r = run({ saved: null, itemsAt: mk({ [NEW]: [it(NEW)] }) });
    assert.deepStrictEqual(r.next, { enabled: true, path: NEW, version: '0.2.0' }); assert.strictEqual(r.retargeted, false);
    // миграция: отключено в Диспетчере задач остаётся отключённым
    r = run({ saved: null, itemsAt: mk({ [INST]: [it(INST, { enabled: false })] }) });
    assert.deepStrictEqual(writes(r), [{ type: 'write', path: NEW, enabled: false }]);
    // L2: запись чужого scope (machine) под старым именем не удаляется; scope user / без scope - удаляется
    r = run({ saved: null, itemsAt: mk({ [INST]: [it(INST), it(INST, { name: 'com.a', scope: 'machine' }), it(INST, { name: 'com.b', scope: undefined }), it(INST, { name: 'com.c' })] }) });
    assert.deepStrictEqual(r.ops.filter((x) => x.type === 'remove'), [{ type: 'remove', name: 'com.b' }, { type: 'remove', name: 'com.c' }]);
    // enabled:false — ничего не делаем
    r = run({ saved: { enabled: false, path: OLD, version: '0.1.0' }, itemsAt: mk({ [OLD]: [it(OLD)] }) });
    assert.deepStrictEqual(r, { next: { enabled: false, path: OLD, version: '0.1.0' }, ops: [], retargeted: false });
    // запись на текущий файл есть и версия та же — no-op
    const same = { enabled: true, path: NEW, version: '0.2.0' };
    r = run({ saved: same, itemsAt: mk({ [NEW]: [it(NEW)] }) });
    assert.deepStrictEqual(r, { next: same, ops: [], retargeted: false });
    // новая версия, прежний файл существует -> перенацеливание (тихо, с тостом)
    const old = { enabled: true, path: OLD, version: '0.1.0' };
    r = run({ saved: old, itemsAt: mk({ [OLD]: [it(OLD)] }) });
    assert.deepStrictEqual(writes(r), [{ type: 'write', path: NEW, enabled: true }]); assert.strictEqual(r.retargeted, true);
    assert.deepStrictEqual(r.next, { enabled: true, path: NEW, version: '0.2.0' });
    // старая версия не перехватывает автозапуск
    r = run({ saved: { enabled: true, path: NEW, version: '0.2.0' }, portableFile: OLD, version: '0.1.0', itemsAt: mk({ [NEW]: [it(NEW)] }) });
    assert.deepStrictEqual(r.ops, []); assert.strictEqual(r.retargeted, false); assert.strictEqual(r.next.path, NEW);
    // старая версия, но записанный файл удалён -> перенацеливание
    r = run({ saved: { enabled: true, path: NEW, version: '0.2.0' }, portableFile: OLD, version: '0.1.0', pathExists: (p) => p !== NEW });
    assert.deepStrictEqual(writes(r), [{ type: 'write', path: OLD, enabled: true }]); assert.strictEqual(r.retargeted, true);
    // отключено в Диспетчере задач у прежней записи -> остаётся отключённым
    r = run({ saved: old, itemsAt: mk({ [OLD]: [it(OLD, { enabled: false })] }) });
    assert.deepStrictEqual(writes(r), [{ type: 'write', path: NEW, enabled: false }]);
    // запись на текущий файл пропала, версия та же -> это выключение пользователем: не восстанавливаем, фиксируем enabled:false
    r = run({ saved: same });
    assert.deepStrictEqual(r, { next: { enabled: false, path: NEW, version: '0.2.0' }, ops: [], retargeted: false });
    // регистр/слэши в пути не создают дубля и тоста
    r = run({ saved: { enabled: true, path: NEW.toUpperCase().replace(/\\/g, '/'), version: '0.2.0' }, itemsAt: mk({ [NEW]: [it(NEW)] }) });
    assert.deepStrictEqual(r.ops, []);
    // неразборчивая версия файла не перехватывает, пока прежний файл на месте
    r = run({ saved: old, version: 'dev', itemsAt: mk({ [OLD]: [it(OLD)] }) });
    assert.deepStrictEqual(writes(r), []);
    // itemsAt бросает (разовая ошибка чтения) — ничего не меняем и не записываем enabled:false
    const boom = () => { throw new Error('x'); };
    r = run({ saved: null, itemsAt: boom });
    assert.deepStrictEqual(r, { next: null, ops: [], retargeted: false });
    r = run({ saved: same, itemsAt: boom });
    assert.deepStrictEqual(r, { next: same, ops: [], retargeted: false });
    r = run({ saved: old, itemsAt: boom });
    assert.deepStrictEqual(r, { next: old, ops: [], retargeted: false });
    r = run({ saved: old, itemsAt: (p) => { if (p === OLD) throw new Error('x'); return []; } }); // сбой на чтении прежней записи
    assert.deepStrictEqual(r, { next: old, ops: [], retargeted: false });
  });

  await test('Portable: detectPortable и takePortableEnv', () => {
    const portable = require('../src/portable');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gl-pt-'));
    const exe = path.join(tmp, 'GL.exe'); fs.writeFileSync(exe, 'x');
    const unp = path.join(os.tmpdir(), 'abc', 'Game Launcher.exe');
    const base = { portableFile: exe, isPackaged: true, execPath: unp, tmpDir: os.tmpdir() };
    assert.strictEqual(portable.detectPortable(base), exe);
    assert.strictEqual(portable.detectPortable({ ...base, isPackaged: false }), null, 'dev');
    assert.strictEqual(portable.detectPortable({ ...base, execPath: path.join(tmp, '..', '..', 'opt', 'x.exe') }), null, 'win-unpacked');
    assert.strictEqual(portable.detectPortable({ ...base, portableFile: path.join(tmp, 'none.exe') }), null);
    assert.strictEqual(portable.detectPortable({ ...base, portableFile: 'rel.exe' }), null);
    assert.strictEqual(portable.detectPortable({ ...base, portableFile: tmp }), null);
    assert.strictEqual(portable.detectPortable({ ...base, portableFile: undefined }), null);
    const env = { PORTABLE_EXECUTABLE_FILE: 'F', PORTABLE_EXECUTABLE_DIR: 'D', PORTABLE_EXECUTABLE_APP_FILENAME: 'A', KEEP: '1' };
    assert.strictEqual(portable.takePortableEnv(env), 'F');
    assert.deepStrictEqual(env, { KEEP: '1' });
    assert.strictEqual(portable.takePortableEnv({}), '');
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  await test('Сборка: только portable, без установщика и автообновления; оба уровня прав asInvoker/user', () => {
    const pkg = require('../package.json');
    const json = JSON.stringify(pkg);
    assert.strictEqual(pkg.build.nsis, undefined);
    assert.strictEqual(pkg.build.publish, undefined);
    assert.strictEqual(pkg.overrides, undefined);
    assert.ok(!/electron-updater|js-yaml/.test(json), 'электронных апдейтеров и js-yaml в зависимостях нет');
    assert.deepStrictEqual(pkg.build.win.target, [{ target: 'portable', arch: ['x64'] }]);
    assert.strictEqual(pkg.build.win.requestedExecutionLevel, 'asInvoker');
    assert.strictEqual(pkg.build.portable.requestExecutionLevel, 'user');
    assert.strictEqual(pkg.build.portable.artifactName, 'GameLauncher-Portable-${version}.${ext}');
    assert.ok(!/setup|install|update|patch/i.test(pkg.build.portable.artifactName), 'имя файла без setup/install/update/patch');
    assert.deepStrictEqual(pkg.build.electronLanguages, ['ru', 'en-US']);
    assert.ok(/^\d+\.\d+\.\d+$/.test(pkg.devDependencies['electron-builder']), 'electron-builder закреплён точной версией');
    assert.ok(!fs.existsSync(path.join(__dirname, '..', 'build', 'installer.nsh')));
    for (const f of ['main.js', 'preload.js']) assert.ok(!/updater|latest\.yml|installer\.nsh/i.test(fs.readFileSync(path.join(__dirname, '..', f), 'utf8')), f);
  });

  // --- GOG через Galaxy (ADR 8, AC-68) ---
  const gogDir = mkTmp('gogc-');
  const GAME_DIR = path.join(gogDir, 'Games', 'The Witcher 3'); fs.mkdirSync(GAME_DIR, { recursive: true });
  const GAME_EXE = path.join(GAME_DIR, 'witcher3.exe'); fs.writeFileSync(GAME_EXE, 'x');
  const CLIENT_DIR = path.join(gogDir, 'GOG Galaxy'); fs.mkdirSync(CLIENT_DIR, { recursive: true });
  const CLIENT_EXE = path.join(CLIENT_DIR, 'GalaxyClient.exe'); fs.writeFileSync(CLIENT_EXE, 'x');
  const REG_GAME = { _key: '1207658924', gameID: '1207658924', gameName: 'The Witcher 3', path: GAME_DIR, exe: GAME_EXE };
  const NO_DB = path.join(gogDir, 'none.db');

  await test('GOG: Galaxy есть — launch=client с аргументами, прямой exe — запасной (launchExeFallback)', async () => {
    const gog = require('../src/scanners/gog');
    const r = await gog.scan({ regGames: [REG_GAME], galaxyDb: NO_DB, galaxyClient: CLIENT_DIR });
    assert.strictEqual(r.galaxyClient, CLIENT_EXE);
    const g = r.games[0];
    assert.deepStrictEqual(g.launch, { type: 'client', exe: CLIENT_EXE, args: ['/command=runGame', '/gameId=1207658924', `/path=${GAME_DIR}`], cwd: CLIENT_DIR });
    assert.deepStrictEqual(g.launchExeFallback, { type: 'exe', path: GAME_EXE, cwd: GAME_DIR });
    assert.strictEqual(g.install.url, 'goggalaxy://openGameView/gog_1207658924');
    // значение реестра может быть и самим exe; кавычки отбрасываются
    assert.strictEqual(gog.resolveGalaxyClient(`"${CLIENT_EXE}"`), CLIENT_EXE);
  });

  await test('GOG: Galaxy не найден (нет значения, нет файла, мусор) — запуск напрямую exe, как раньше', async () => {
    const gog = require('../src/scanners/gog');
    for (const bad of [null, undefined, '', 5, 'relative\\GOG', path.join(gogDir, 'нет такой папки'), CLIENT_DIR + '\0x']) {
      const r = await gog.scan({ regGames: [REG_GAME], galaxyDb: NO_DB, galaxyClient: bad });
      assert.strictEqual(r.galaxyClient, null, String(bad));
      assert.deepStrictEqual(r.games[0].launch, { type: 'exe', path: GAME_EXE, cwd: GAME_DIR });
      assert.strictEqual(r.games[0].launchExeFallback, undefined);
    }
    // без папки игры через клиент не запускаем (нечего передать в /path)
    const r = await gog.scan({ regGames: [{ ...REG_GAME, path: undefined }], galaxyDb: NO_DB, galaxyClient: CLIENT_DIR });
    assert.strictEqual(r.games[0].launch.type, 'exe');
    // нецифровой id - не через клиент
    const r2 = await gog.scan({ regGames: [{ ...REG_GAME, gameID: '12;calc', _key: 'k' }], galaxyDb: NO_DB, galaxyClient: CLIENT_DIR });
    assert.strictEqual(r2.games[0].launch.type, 'exe');
  });

  await test('GOG: pickAction/validateAction — client принимается только строго по правилам', async () => {
    const gog = require('../src/scanners/gog');
    const r = await gog.scan({ regGames: [REG_GAME], galaxyDb: NO_DB, galaxyClient: CLIENT_DIR });
    const games = merge([r], r.extra);
    const ctx = { galaxyClient: r.galaxyClient };
    const picked = actions.pickAction(games, { key: 'gog:1207658924', kind: 'launch' });
    const v = actions.validateAction(picked, undefined, ctx);
    assert.deepStrictEqual(v, { type: 'client', exe: CLIENT_EXE, args: ['/command=runGame', '/gameId=1207658924', `/path=${GAME_DIR}`], cwd: CLIENT_DIR });
    // «Запустить напрямую (exe)» разрешён для GOG
    assert.strictEqual(actions.validateAction(actions.pickAction(games, { key: 'gog:1207658924', kind: 'launchExe' })).path, GAME_EXE);
    // нет контекста клиента / другой клиент
    assert.throws(() => actions.validateAction(picked), /Galaxy/);
    assert.throws(() => actions.validateAction(picked, undefined, { galaxyClient: path.join(gogDir, 'Other', 'GalaxyClient.exe') }), /Galaxy/);
    const mut = (o) => ({ ...picked, ...o });
    const evil = path.join(gogDir, 'evil.exe'); fs.writeFileSync(evil, 'x');
    const BAD = [
      mut({ exe: evil }),                                                           // чужой exe
      mut({ exe: path.join(gogDir, 'Games', 'GalaxyClient.exe') }),                 // то же имя, но не клиент из скана
      mut({ args: ['/command=runGame', '/gameId=12;calc', `/path=${GAME_DIR}`] }),  // не цифровой id
      mut({ args: ['/command=runGame', '/gameId=1', `/path=${GAME_DIR}`] }),        // чужой id
      mut({ args: ['/command=runGame', '/gameId=1207658924', `/path=${path.join(gogDir, 'нет')}`], root: path.join(gogDir, 'нет') }), // папки нет
      mut({ args: ['/command=runGame', '/gameId=1207658924', `/path=${gogDir}`] }), // не папка этой игры
      mut({ args: ['/command=runGame', '/gameId=1207658924', `/path=${GAME_DIR}" /x "`] }), // кавычка
      mut({ args: ['/command=runGame', '/gameId=1207658924', `/path=${GAME_DIR}`, '/extra'] }),
      mut({ args: ['/command=exec', '/gameId=1207658924', `/path=${GAME_DIR}`] }),
      mut({ args: 'x' }), mut({ args: undefined }), mut({ root: undefined }), mut({ exe: 5 }),
    ];
    for (const b of BAD) assert.throws(() => actions.validateAction(b, undefined, ctx), (e) => e instanceof Error, JSON.stringify(b.args));
    // путь папки из скана, но папки уже нет -> NOT_FOUND
    const gone = path.join(gogDir, 'gone'); fs.mkdirSync(gone);
    const g2 = actions.pickAction([{ platform: 'gog', id: '5', installed: true, installPath: gone, launch: { type: 'client', exe: CLIENT_EXE, args: ['/command=runGame', '/gameId=5', `/path=${gone}`] } }], { key: 'gog:5', kind: 'launch' });
    fs.rmdirSync(gone);
    assert.throws(() => actions.validateAction(g2, undefined, ctx), (e) => e.code === 'NOT_FOUND');
    // client у игры другой платформы или без installPath - отклоняется сразу
    assert.throws(() => actions.pickAction([{ platform: 'steam', id: '1', installed: true, installPath: GAME_DIR, launch: picked }], { key: 'steam:1', kind: 'launch' }));
    assert.throws(() => actions.pickAction([{ platform: 'gog', id: '1', installed: true, launch: picked }], { key: 'gog:1', kind: 'launch' }));
  });

  await test('GOG: скан проходит, если sql-wasm.wasm удалён после старта (читается один раз в память)', async () => {
    const gog = require('../src/scanners/gog');
    const initSqlJs = require('sql.js');
    const SQL = await initSqlJs();
    const db = new SQL.Database();
    db.run(`CREATE TABLE LibraryReleases (releaseKey TEXT, userId INT); CREATE TABLE GamePieceTypes (id INT, type TEXT); CREATE TABLE GamePieces (releaseKey TEXT, gamePieceTypeId INT, userId INT, value TEXT);
            INSERT INTO GamePieceTypes VALUES (1,'title'); INSERT INTO LibraryReleases VALUES ('gog_77',1); INSERT INTO GamePieces VALUES ('gog_77',1,1,'{"title":"From DB"}');`);
    const dbp = path.join(gogDir, 'galaxy.db'); fs.writeFileSync(dbp, Buffer.from(db.export()));
    const wasm = path.join(gogDir, 'sql-wasm.wasm');
    fs.copyFileSync(path.join(path.dirname(require.resolve('sql.js')), 'sql-wasm.wasm'), wasm);
    gog.resetSqlForTests();
    assert.ok(gog.preloadWasm(wasm) > 1000);
    fs.unlinkSync(wasm);                        // файл исчез (повторная распаковка portable)
    const r = await gog.scan({ regGames: [], galaxyDb: dbp });
    assert.deepStrictEqual(r.notes, []);
    assert.deepStrictEqual(r.games.map((g) => g.title), ['From DB']);
    gog.resetSqlForTests();                     // дальше тесты читают настоящий файл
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
      if (process.platform === 'win32') console.log('  (ветка с symlink пропущена на Windows: нужны права на создание ссылок; проверяется ручным чек-листом)');
      else {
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

  await test('Actions «ПК»: pickAction - только запуск и папка; validatePcExe (FS-39, FS-40, FS-56)', () => {
    const base = fs.realpathSync(mkTmp('gl-pc-run-'));
    const root = path.join(base, 'Games'); const dir = path.join(root, 'A'); const sub = path.join(dir, 'bin');
    fs.mkdirSync(sub, { recursive: true });
    const exe = path.join(sub, 'a.exe'); fs.writeFileSync(exe, 'x');
    const outside = path.join(root, 'out.exe'); fs.writeFileSync(outside, 'x');
    const rec = { platform: 'pc', id: 'd0000000000000001', installed: true, installPath: dir, launch: { type: 'exe', path: exe, cwd: sub }, pc: { root, manual: false } };
    const key = 'pc:d0000000000000001';
    const picked = actions.pickAction([rec], { key, kind: 'launch' });
    assert.deepStrictEqual(picked, { type: 'exe', path: exe, cwd: sub, pc: { id: rec.id, root, gameDir: dir, manual: false } });
    assert.deepStrictEqual(actions.pickAction([rec], { key, kind: 'folder' }), { type: 'folder', path: dir });
    for (const kind of ['launchExe', 'install', 'store']) assert.throws(() => actions.pickAction([rec], { key, kind }), /недоступно/, kind);
    assert.throws(() => actions.pickAction([{ ...rec, launch: { type: 'url', url: 'steam://rungameid/1' } }], { key, kind: 'launch' }), /недоступно/);
    const ctx = { pc: { roots: [root], manual: [] } };
    assert.deepStrictEqual(actions.validateAction({ ...picked, cwd: base }, fs, ctx), { type: 'exe', path: exe, cwd: sub }, 'рабочая папка - папка exe');
    const code = (patch, info, c = ctx) => {
      try { actions.validateAction({ ...picked, ...patch, pc: { ...picked.pc, ...info } }, fs, c); return 'ok'; } catch (e) { return e.code; }
    };
    assert.strictEqual(code({}, {}, {}), 'INVALID', 'нет ctx.pc');
    assert.strictEqual(code({}, {}, { pc: { roots: [], manual: [] } }), 'INVALID', 'папку удалили из списка');
    assert.strictEqual(code({ path: outside }, {}), 'INVALID', 'exe вне папки игры');
    assert.strictEqual(code({}, { gameDir: base }), 'INVALID', 'папка игры вне выбранной');
    assert.strictEqual(code({ path: path.join(sub, '..', '..', 'out.exe') }, {}), 'INVALID', '«..»');
    const txt = path.join(sub, 'a.txt'); fs.writeFileSync(txt, 'x');
    assert.strictEqual(code({ path: txt }, {}), 'INVALID');
    assert.strictEqual(code({ path: path.join(sub, 'none.exe') }, {}), 'NOT_FOUND');
    assert.strictEqual(code({ path: '\\\\srv\\a.exe' }, {}), 'INVALID');
    const link = path.join(sub, 'link.exe');
    let linked = true;
    try { fs.symlinkSync(outside, link); } catch { linked = false; } // в Windows без прав ссылку не создать
    if (linked) assert.strictEqual(code({ path: link }, {}), 'INVALID', 'ссылка вместо файла');
    let dirLinked = true;
    try { fs.symlinkSync(base, path.join(dir, 'jump'), 'junction'); } catch { dirLinked = false; }
    if (dirLinked) assert.strictEqual(code({ path: path.join(dir, 'jump', 'Games', 'out.exe') }, {}), 'INVALID', 'junction наружу');
    // Ручная игра
    assert.strictEqual(code({ path: outside }, { manual: true, root: null, gameDir: root }), 'INVALID', 'не в списке ручных');
    assert.strictEqual(code({ path: outside }, { manual: true, root: null, gameDir: root }, { pc: { roots: [], manual: [outside] } }), 'ok');
  });

  console.log(`\n${passed} passed`);
})();
