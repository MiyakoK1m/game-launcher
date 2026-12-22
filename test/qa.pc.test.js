// QA игр «ПК» (docs/qa/folder-scan.md): краевые случаи поверх тестов разработчика.
// XFAIL - известный дефект: не роняет прогон, но неожиданно прошедший тест - падение (снять пометку).
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createFakeFs } = require('./helpers/fake-fs');
const { createWorld } = require('./helpers/pc-world');
const { make } = require('./fixtures/make-pc-folders');
const { scanRoot, normPath, gameId } = require('../src/scanners/folders');
const { composePcGames } = require('../src/pc/compose');
const { scanEgstore } = require('../src/scanners/epic');

let passed = 0, failed = 0, xfail = 0;
async function test(name, fn, bug) {
  try {
    await fn();
    if (bug) { failed++; process.exitCode = 1; console.error('✗ XPASS', name, `- снимите пометку ${bug}`); } else { passed++; console.log('✓', name); }
  } catch (e) {
    if (bug) { xfail++; console.log('~ XFAIL', `[${bug}]`, name, '-', String(e.message).split('\n')[0]); } else { failed++; process.exitCode = 1; console.error('✗', name, '\n ', e); }
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (cond, ms = 4000) => { const t = Date.now(); while (!(await cond())) { if (Date.now() - t > ms) throw new Error('не дождались'); await sleep(10); } };
const pcTitles = async (w) => ((await w.h.invoke('get-state')).library || { games: [] }).games.filter((g) => g.platform === 'pc').map((g) => g.title).sort();
const idle = (w) => until(async () => { await sleep(10); return !(await w.h.invoke('get-pc-folders')).scanning; });
const boot = async (w) => { await w.h.ready(); await w.h.invoke('scan'); await idle(w); };
const composeRoot = async (tree, root, platformGames = []) => {
  const scan = await scanRoot(root, { fsApi: createFakeFs(tree) });
  return composePcGames({ scans: { [normPath(root)]: scan }, store: { roots: [root], games: {}, manual: [] }, platformLib: { games: platformGames } });
};

(async () => {
  await test('FS-32: портативный клиент Steam в выбранной папке не становится игрой', async () => {
    const games = await composeRoot({ 'D:\\Games': { Steam: { 'steam.exe': 9, 'GameOverlayUI.exe': 8, 'uninstall.exe': 1, bin: { 'steamservice.exe': 7 } } } }, 'D:\\Games');
    assert.deepStrictEqual(games.map((g) => `${g.title}: ${g.launch.path}`), []);
  });
  await test('FS-32: папка Epic Games с клиентом и установленной игрой не даёт записи', async () => {
    const tree = { 'D:\\Games': { 'Epic Games': {
      Fortnite: { 'FortniteLauncher.exe': 5 },
      Launcher: { Portal: { Binaries: { Win64: { 'EpicGamesLauncher.exe': 9, 'UnrealCEFSubProcess.exe': 4 } } } },
    } } };
    const games = await composeRoot(tree, 'D:\\Games', [{ platform: 'epic', id: 'f', title: 'Fortnite', installed: true, installPath: 'D:\\Games\\Epic Games\\Fortnite' }]);
    assert.deepStrictEqual(games.map((g) => `${g.title}: ${g.launch.path}`), []);
  });

  await test('FS-45/FS-48: удалённая и новая игра; диск пропал и вернулся - имя, exe и скрытие на месте', async () => {
    const tree = { 'D:\\': { Games: { A: { 'a.exe': 5, 'other.exe': 9 }, B: { 'b.exe': 1 } } } };
    const w = createWorld({ tree, roots: ['D:\\Games'] });
    try {
      await boot(w);
      assert.deepStrictEqual(await pcTitles(w), ['A', 'B']);
      const key = `pc:${gameId('D:\\Games', 'A')}`;
      await w.h.invoke('set-pc-exe', { key, rel: 'other.exe' });
      await w.h.invoke('rename-pc-game', { key, title: 'Моя' });
      await w.h.invoke('hide-pc-game', { key: `pc:${gameId('D:\\Games', 'B')}` });
      tree['D:\\'].Games.C = { 'c.exe': 1 };
      await w.h.invoke('scan'); await idle(w);
      assert.deepStrictEqual(await pcTitles(w), ['C', 'Моя']);
      delete tree['D:\\'].Games.C;
      const drive = tree['D:\\'];
      delete tree['D:\\'];
      await w.h.invoke('scan'); await idle(w);
      const state = await w.h.invoke('get-pc-folders');
      assert.deepStrictEqual([state.folders[0].status, await pcTitles(w)], ['unavailable', []]);
      assert.strictEqual((await w.h.invoke('run', { key, kind: 'launch' })).ok, false);
      tree['D:\\'] = drive;
      await w.h.invoke('scan'); await idle(w);
      const lib = (await w.h.invoke('get-state')).library;
      assert.deepStrictEqual(lib.games.filter((g) => g.platform === 'pc').map((g) => [g.id, g.title, g.launch.path]), [[key.slice(3), 'Моя', 'D:\\Games\\A\\other.exe']]);
    } finally { await w.dispose(); }
  });

  await test('FS-26/FS-37: обход ничего не запускает и не открывает; по сети не уходят имена и пути', async () => {
    const w = createWorld({ tree: { 'D:\\': { Games: { 'Секретная игра': { 'secret.exe': 1 } } } }, roots: ['D:\\Games'] });
    try {
      await boot(w);
      await sleep(100);
      assert.deepStrictEqual(w.spawns, []);
      assert.deepStrictEqual(w.h.shellCalls, []);
      assert.ok(w.fake.calls.every(([op]) => op === 'lstat' || op === 'readdir'));
      assert.deepStrictEqual(w.h.fetches.filter((f) => /secret|Секрет|Games/i.test(decodeURIComponent(f.url) + String(f.init && f.init.body))), []);
    } finally { await w.dispose(); }
  });

  await test('Кириллица, ё в NFD, пробелы и скобки: находится, запускается ровно этот файл', async () => {
    const dir = 'Ёжик (2 часть) [rip]'.normalize('NFD');
    const exe = 'ёжик.exe'.normalize('NFD');
    const w = createWorld({ tree: { 'D:\\': { 'Мои игры': { [dir]: { [exe]: 4 } } } }, roots: ['D:\\Мои игры'] });
    try {
      await boot(w);
      const g = (await w.h.invoke('get-state')).library.games.find((x) => x.platform === 'pc');
      assert.strictEqual(g.title.normalize('NFC'), 'Ёжик (2 часть)');
      assert.strictEqual((await w.h.invoke('run', { key: `pc:${g.id}`, kind: 'launch' })).ok, true);
      assert.strictEqual(w.spawns[0].file, `D:\\Мои игры\\${dir}\\${exe}`);
      assert.deepStrictEqual(w.spawns[0].args, []);
      assert.ok(!Object.keys(w.spawns[0].opts.env).some((k) => /^PORTABLE_EXECUTABLE/.test(k)));
      assert.ok(!w.spawns[0].opts.shell);
    } finally { await w.dispose(); }
  });

  await test('Пустые данные: пустая папка - «ok», 0 игр, игр «ПК» нет', async () => {
    const w = createWorld({ tree: { 'D:\\': { Games: {} } }, roots: ['D:\\Games'] });
    try {
      await boot(w);
      assert.deepStrictEqual((await w.h.invoke('get-pc-folders')).folders, [{ path: 'D:\\Games', status: 'ok', found: 0 }]);
      assert.deepStrictEqual(await pcTitles(w), []);
    } finally { await w.dispose(); }
  });

  await test('Переименование игры с названием длиннее 100 символов: убрать один символ и сохранить', async () => {
    const name = 'Очень длинное название '.repeat(6).trim(); // 137 символов - имя папки Windows это допускает
    const w = createWorld({ tree: { 'D:\\': { Games: { [name]: { 'g.exe': 1 } } } }, roots: ['D:\\Games'] });
    try {
      await boot(w);
      const r = await w.h.invoke('rename-pc-game', { key: `pc:${gameId('D:\\Games', name)}`, title: name.slice(0, -1) });
      assert.strictEqual(r.ok, true);
    } finally { await w.dispose(); }
  });

  await test('FS-47/ADR 2.4: поиск Epic не ждёт зависшие папки игр «ПК» друг за другом', async () => {
    const real = fs.promises.stat;
    fs.promises.stat = (p, o) => (/^Z[0-9]:/.test(p) ? new Promise(() => {}) : real(p, o));
    const hold = setInterval(() => {}, 100);
    try {
      const t = Date.now();
      await scanEgstore(['Z1:\\a', 'Z2:\\b', 'Z3:\\c'], { timeoutMs: 1500 });
      assert.ok(Date.now() - t < 2500, `платформенный скан ждал ${Date.now() - t} мс`);
    } finally { fs.promises.stat = real; clearInterval(hold); }
  });

  await test('FS-38/FS-46: 200 игр на настоящей ФС - по записи на игру, не дольше 10 с', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'gl-fs46-'));
    try {
      make(path.join(base, 'Games'), 200);
      const t = Date.now();
      const r = await scanRoot(path.join(base, 'Games'), { fsApi: fs });
      const ms = Date.now() - t;
      console.log(`  200 игр: ${ms} мс, записей ${r.stats.entries}, каталогов ${r.stats.dirs}`);
      assert.deepStrictEqual([r.status, r.layout, r.games.length], ['ok', 'multi', 201]);
      assert.ok(r.games.every((g) => g.cands.every((c) => !/unins|vcredist|crash|EasyAntiCheat/i.test(c.rel))));
      assert.ok(ms < 10000);
    } finally { fs.rmSync(base, { recursive: true, force: true }); }
  });

  console.log(`\n${passed} passed, ${failed} failed, ${xfail} xfail (qa.pc.test.js)`);
})();
