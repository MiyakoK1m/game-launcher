// Игры без лаунчера: правила имён, выбор exe и обход на поддельной ФС (ADR 0004, задачи A1-A2).
'use strict';
const assert = require('assert');
const { createFakeFs, LINK, reparse } = require('./helpers/fake-fs');
const f = require('../src/scanners/folders');
const { pickMainExe } = require('../src/pc/compose');

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('✓', name); } catch (e) { failed++; process.exitCode = 1; console.error('✗', name, '\n ', e); }
};

const ROOT = 'D:\\Games';
const scan = (content, opts = {}, root = ROOT) => {
  const fsApi = opts.fsApi || createFakeFs({ [root]: content }, opts);
  return f.scanRoot(root, { ...opts, fsApi }).then((r) => ({ ...r, fsApi }));
};
const rels = (r) => r.games.map((g) => g.rel);
const exes = (r, i = 0) => r.games[i].cands.map((c) => c.rel);

(async () => {
  await test('A1/FS-15: каждый шаблон «Никогда» из спеки 6.3', () => {
    const never = ['unins000.exe', 'uninstall.exe', 'Uninstaller.exe', 'setup.exe', 'setup_x64.exe', 'game_setup.exe', 'install.exe', 'installer.exe',
      'dxsetup.exe', 'dxwebsetup.exe', 'vcredist_x64.exe', 'vc_redist.x86.exe', 'dotnetfx35.exe', 'ndp48-web.exe', 'oalinst.exe', 'PhysX_9.exe',
      'UnityCrashHandler64.exe', 'CrashReportClient.exe', 'CrashSender1403.exe', 'crashpad_handler.exe', 'java.exe', 'javaw.exe', 'createdump.exe',
      'GameLauncher-Portable-0.2.0.exe', 'Game Launcher.exe', 'steam.exe', 'steamwebhelper.exe', 'steamerrorreporter64.exe', 'EpicGamesLauncher.exe',
      'EpicWebHelper.exe', 'GalaxyClient.exe', 'GalaxyClient Helper.exe', 'upc.exe', 'UbisoftConnect.exe', 'UplayWebCore.exe', 'EADesktop.exe',
      'EALauncher.exe', 'Origin.exe', 'Battle.net.exe', 'Battle.net Launcher.exe', 'Agent.exe', 'readme.txt', 'game.lnk', 'start.bat', 'run.cmd', 'x.msi', 'game.url'];
    for (const n of never) assert.strictEqual(f.classifyExe(n), 'never', n);
    for (const n of ['MyLauncher.exe', 'CrsHelper.exe', 'AutoUpdater.exe', 'Config.exe', 'GameSettings.exe', 'DedicatedServer.exe', 'LevelEditor.exe', 'Benchmark.exe']) {
      assert.strictEqual(f.classifyExe(n), 'helper', n);
    }
    for (const n of ['Hollow Knight.exe', 'witcher3.exe', 'start_protected_game.exe', 'Agent47.exe', 'Steamworld.exe']) assert.strictEqual(f.classifyExe(n), 'ok', n);
  });

  await test('A1: каждый каталог-исключение - exe «никогда», каталог не обходится', () => {
    for (const d of ['_CommonRedist', 'CommonRedist', 'Redist', 'Redistributables', 'DirectX', 'DotNet', 'Support', 'EasyAntiCheat', 'EasyAntiCheat_EOS', 'BattlEye', 'jre', 'jdk', 'runtime', '__Installer', 'Installers']) {
      assert.strictEqual(f.classifyExe('game.exe', ['bin', d.toUpperCase()]), 'never', d);
      assert.ok(f.isSkippedDirName(d), d);
    }
    for (const d of ['steamapps', '$RECYCLE.BIN', 'System Volume Information', '.git', 'node_modules', '__MACOSX']) assert.ok(f.isSkippedDirName(d), d);
    assert.ok(!f.isSkippedDirName('Binaries'));
  });

  await test('A1: normName и cleanTitle (FS-21)', () => {
    assert.strictEqual(f.normName('Game-Win64-Shipping'), 'game');
    assert.strictEqual(f.normName('Hollow_Knight x64'), 'hollowknight');
    assert.strictEqual(f.normName('x86'), 'x86'); // пустым имя не становится
    assert.strictEqual(f.cleanTitle('Hades_II [FitGirl] (2024)'), 'Hades II (2024)');
    assert.strictEqual(f.cleanTitle('[GOG]'), '[GOG]');
  });

  await test('A1: gameId/manualId - регистр, слеши, NFD/NFC; разные выбранные папки - разные id', () => {
    const id = f.gameId('D:\\Games', 'X');
    assert.match(id, /^d[0-9a-f]{16}$/);
    assert.strictEqual(f.gameId('d:/games/', 'x/'), id);
    assert.strictEqual(f.gameId('D:\\Игры', 'Й'), f.gameId('d:\\игры\\', 'Й'.normalize('NFD')));
    assert.notStrictEqual(f.gameId('E:\\Games', 'X'), id);
    assert.match(f.manualId('F:\\Old\\game.exe'), /^m[0-9a-f]{16}$/);
    assert.strictEqual(f.manualId('f:/old/GAME.EXE'), f.manualId('F:\\Old\\game.exe'));
    assert.strictEqual(f.normPath('C:\\'), 'c:\\');
  });

  const c = (rel, size, depth = rel.split('\\').length - 1, helper = false) => ({ rel, size, depth, helper });
  await test('A1/FS-17, 19, 20: pickMainExe - четыре правила спеки 6.4', () => {
    const unreal = [c('Game.exe', 1), c('Game\\Binaries\\Win64\\Game-Win64-Shipping.exe', 900)];
    assert.strictEqual(pickMainExe(unreal, 'Game').rel, 'Game.exe'); // 2: загрузчик в корне
    assert.strictEqual(pickMainExe(unreal, 'Game', 'game\\binaries\\win64\\game-win64-shipping.exe').rel, unreal[1].rel); // 1: выбор пользователя
    assert.strictEqual(pickMainExe(unreal, 'Game', 'gone.exe').rel, 'Game.exe'); // выбор пропал - автовыбор
    assert.strictEqual(pickMainExe([c('bin\\hollow.exe', 500), c('hollow x64.exe', 5), c('big.exe', 999)], 'Hollow').rel, 'hollow x64.exe');
    assert.strictEqual(pickMainExe([c('a.exe', 5), c('b.exe', 50), c('BigLauncher.exe', 500, 0, true)], 'Zzz').rel, 'b.exe'); // 3
    assert.strictEqual(pickMainExe([c('sub\\b.exe', 50), c('a.exe', 50)], 'Zzz').rel, 'a.exe'); // равные размеры - ближе к корню
    assert.strictEqual(pickMainExe([c('b.exe', 50), c('a.exe', 50)], 'Zzz').rel, 'a.exe'); // затем имя
    assert.strictEqual(pickMainExe([c('sub\\XServer.exe', 900, 1, true), c('Config.exe', 1, 0, true), c('Launcher.exe', 2, 0, true)], 'Zzz').rel, 'Launcher.exe'); // 4
    assert.strictEqual(pickMainExe([], 'Zzz'), null);
  });

  await test('FS-9: вся папка - одна игра (имя, _Data, Engine, UnityPlayer.dll)', async () => {
    for (const [name, content] of [
      ['имя', { 'games.exe': 10, data: { 'tool.exe': 1 } }],
      ['_Data', { 'abc.exe': 10, abc_Data: {}, Other: { 'o.exe': 1 } }],
      ['Engine', { 'abc.exe': 10, Engine: {}, Other: { 'o.exe': 1 } }],
      ['UnityPlayer.dll', { 'abc.exe': 10, 'UnityPlayer.dll': 5, Other: { 'o.exe': 1 } }],
    ]) {
      const r = await scan(content);
      assert.strictEqual(r.layout, 'single', name);
      assert.deepStrictEqual(rels(r), [''], name);
    }
  });

  await test('FS-10/12/14/16: подпапка = игра; exe в корне игнорируются; без кандидатов - не игра', async () => {
    const r = await scan({ 'loose.exe': 5, A: { 'a.exe': 1 }, B: { bin: { 'b.exe': 2 } }, Links: { 'x.lnk': 1, 'y.bat': 1, 'z.msi': 1, 'unins000.exe': 9 }, H: { 'Launcher.exe': 3 } });
    assert.strictEqual(r.layout, 'multi');
    assert.strictEqual(r.status, 'ok');
    assert.deepStrictEqual(rels(r), ['A', 'B', 'H']);
    assert.deepStrictEqual(r.games[1].cands, [{ rel: 'bin\\b.exe', size: 2, depth: 1, helper: false }]);
    assert.strictEqual(r.games[2].cands[0].helper, true);
  });

  await test('FS-11: подпапки без игр, а в корне есть exe - папка одна игра', async () => {
    const r = await scan({ 'loose.exe': 5, saves: { 'a.sav': 1 } });
    assert.strictEqual(r.layout, 'single');
    assert.deepStrictEqual(rels(r), ['']);
    assert.deepStrictEqual(exes(r), ['loose.exe']);
    assert.strictEqual((await scan({ d: {} })).layout, 'none');
  });

  await test('FS-13: вложенность 4 находится, 5 - нет', async () => {
    const deep = { G: { a: { b: { c: { d: { 'four.exe': 1, e: { 'five.exe': 1 } } } } } } };
    const r = await scan(deep);
    assert.deepStrictEqual(exes(r), ['a\\b\\c\\d\\four.exe']);
  });

  await test('FS-31/32/33: steamapps и skipDirs не обходятся; папка внутри steamapps - skipped', async () => {
    const r = await scan({ steamapps: { 'x.exe': 1 }, Racing: { 'r.exe': 1 }, Epic: { Fortnite: { 'f.exe': 1 } }, A: { 'a.exe': 1 } }, { skipDirs: ['d:/games/racing', 'D:\\Games\\Epic\\Fortnite'] });
    assert.deepStrictEqual(rels(r), ['A']);
    const s = await scan({ 'a.exe': 1 }, {}, 'D:\\SteamLibrary\\steamapps\\common');
    assert.deepStrictEqual([s.status, s.reason, s.games.length, s.fsApi.calls.length], ['skipped', 'steam-library', 0, 0]);
  });

  await test('FS-36: ссылки и junction не обходятся', async () => {
    const r = await scan({ Link: LINK, A: { 'a.exe': 1, sys: LINK, 'evil.exe': LINK } });
    assert.deepStrictEqual(rels(r), ['A']);
    assert.deepStrictEqual(exes(r), ['a.exe']);
    assert.ok(!r.fsApi.calls.some(([op, p]) => op === 'readdir' && /Link|sys|evil/.test(p)), 'внутрь ссылок не заходим');
  });

  await test('WOF и OneDrive: reparse point, которую lstat не считает ссылкой, - обычный файл или каталог', async () => {
    const r = await scan({ Packed: { 'packed.exe': reparse(7), 'data.pak': reparse(1) }, Cloud: reparse({ bin: reparse({ 'c.exe': reparse(3) }) }), Bad: { 'x.exe': LINK, j: LINK } });
    assert.deepStrictEqual(rels(r), ['Cloud', 'Packed']);
    assert.deepStrictEqual(exes(r, 0), ['bin\\c.exe']);
    assert.deepStrictEqual(r.games[1].cands.map((c) => [c.rel, c.size]), [['packed.exe', 7]]);
    assert.ok(!r.fsApi.calls.some(([, p]) => /data\.pak|\\j\\/.test(p)), 'файлы данных не проверяются, внутрь junction не заходим');
    assert.strictEqual(r.fsApi.maxInflight, 1);
    const unity = await scan({ 'Other.exe': reparse(1), 'UnityPlayer.dll': reparse(1), Sub: { 's.exe': 1 } });
    assert.strictEqual(unity.layout, 'single');
  });

  await test('.egstore: папка Epic не становится игрой «ПК», попадает в egstoreDirs', async () => {
    const r = await scan({ Fort: { '.egstore': {}, 'f.exe': 1 }, A: { 'a.exe': 1 } });
    assert.deepStrictEqual(rels(r), ['A']);
    assert.deepStrictEqual(r.egstoreDirs, ['D:\\Games\\Fort']);
    const own = await scan({ '.egstore': {}, 'games.exe': 1 });
    assert.deepStrictEqual([rels(own), own.egstoreDirs], [[], [ROOT]]);
  });

  await test('FS-38: лимиты игр, записей, кандидатов и времени', async () => {
    const many = {}; for (let i = 0; i < 6; i++) many[`g${i}`] = { 'a.exe': 1 };
    let r = await scan(many, { limits: { maxGamesPerRoot: 4 } });
    assert.deepStrictEqual([r.status, r.reason, r.games.length], ['partial', 'limit-games', 4]);
    r = await scan(many, { limits: { maxGamesPerRoot: 6 } });
    assert.strictEqual(r.status, 'ok');
    r = await scan({ A: { '1.exe': 1, '2.exe': 1, '3.exe': 1 }, B: { 'b.exe': 1 } }, { limits: { maxEntriesPerGame: 2 } });
    assert.deepStrictEqual([r.status, r.reason, exes(r).length, rels(r)], ['partial', 'limit-entries', 2, ['A', 'B']]);
    r = await scan({ A: { sub: { 'deep.exe': 1 }, '1.exe': 1, '2.exe': 1 } }, { limits: { maxCandidatesPerGame: 2 } });
    assert.deepStrictEqual(exes(r), ['1.exe', '2.exe']);
    let t = 0;
    r = await scan(many, { now: () => (t += 100), limits: { rootTimeMs: 900 } });
    assert.deepStrictEqual([r.status, r.reason], ['partial', 'limit-time']);
    assert.ok(r.games.length >= 1, 'найденное до лимита показано');
  });

  await test('FS-47: проба зависла -> unavailable/timeout; нет папки, нет доступа, файл вместо папки', async () => {
    const fsApi = createFakeFs({ [ROOT]: {} });
    fsApi.setHang(ROOT);
    const t0 = Date.now();
    let r = await scan({}, { fsApi, limits: { opTimeoutMs: 30, firstOpTimeoutMs: 30 } });
    assert.deepStrictEqual([r.status, r.reason], ['unavailable', 'timeout']);
    assert.ok(Date.now() - t0 < 1000);
    assert.strictEqual(fsApi.calls.length, 1, 'после таймаута пробы новых обращений нет');
    assert.deepStrictEqual([f.LIMITS.opTimeoutMs, f.LIMITS.firstOpTimeoutMs], [5000, 20000]);
    r = await f.scanRoot('E:\\None', { fsApi: createFakeFs({}) });
    assert.deepStrictEqual([r.status, r.reason], ['unavailable', 'missing']);
    const denied = createFakeFs({ [ROOT]: {} }); denied.setError(ROOT, 'EPERM');
    r = await scan({}, { fsApi: denied });
    assert.deepStrictEqual([r.status, r.reason], ['unavailable', 'denied']);
    r = await f.scanRoot(ROOT, { fsApi: createFakeFs({ [ROOT]: 5 }) });
    assert.deepStrictEqual([r.status, r.reason], ['unavailable', 'not-dir']);
  });

  await test('Таймаут посреди обхода -> partial/timeout; недоступная подпапка пропускается', async () => {
    const fsApi = createFakeFs({ [ROOT]: { A: { 'a.exe': 1 }, B: { 'b.exe': 1 }, C: { 'c.exe': 1 } } });
    fsApi.setHang(`${ROOT}\\B`);
    let r = await scan({}, { fsApi, limits: { opTimeoutMs: 30, firstOpTimeoutMs: 30 } });
    assert.deepStrictEqual([r.status, r.reason, rels(r)], ['partial', 'timeout', ['A']]);
    const d = createFakeFs({ [ROOT]: { A: { 'a.exe': 1 }, B: { 'b.exe': 1 } } }); d.setError(`${ROOT}\\A`, 'EACCES');
    r = await scan({}, { fsApi: d });
    assert.deepStrictEqual([r.status, rels(r)], ['ok', ['B']]);
  });

  await test('Отмена сигналом -> aborted, в том числе во время зависшей операции', async () => {
    const fsApi = createFakeFs({ [ROOT]: {} }); fsApi.setHang(ROOT);
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 10);
    assert.strictEqual((await scan({}, { fsApi, signal: ac.signal })).status, 'aborted');
    assert.strictEqual((await scan({ A: { 'a.exe': 1 } }, { signal: ac.signal })).status, 'aborted');
  });

  await test('FS-17: порядок readdir не влияет на результат; одна операция ФС в полёте', async () => {
    const content = { b: { 'z.exe': 1, 'a.exe': 1, sub: { 'c.exe': 3 } }, A: { 'A.exe': 1 } };
    const one = await scan(content);
    const two = await scan(content, { reverse: true });
    assert.deepStrictEqual(one.games, two.games);
    assert.strictEqual(one.fsApi.maxInflight, 1);
    assert.strictEqual(two.fsApi.maxInflight, 1);
  });

  await test('FS-46 (синтетика): 200 игр по 30 каталогов быстрее 2 с', async () => {
    const tree = {};
    for (let i = 0; i < 200; i++) {
      const g = { 'game.exe': 10 };
      for (let d = 0; d < 30; d++) g[`dir${d}`] = { 'data.bin': 1 };
      tree[`Game ${i}`] = g;
    }
    const t0 = Date.now();
    const r = await scan(tree);
    assert.strictEqual(r.games.length, 200);
    assert.ok(Date.now() - t0 < 2000, `${Date.now() - t0} мс`);
  });

  console.log(`\n${passed} passed, ${failed} failed (folders.test.js)`);
})();
