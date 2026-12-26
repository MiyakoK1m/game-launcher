'use strict';
// Место на дисках: чистый модуль src/storage.js (настоящая временная ФС, PowerShell подставной).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createStorage, parseDrives } = require('../src/storage');

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('✓', name); } catch (e) { failed++; process.exitCode = 1; console.error('✗', name, '\n ', e); }
};

const DRIVES = JSON.stringify([{ DeviceID: 'C:', VolumeName: 'Sys', Size: 1000, FreeSpace: 400 }, { DeviceID: 'D:', VolumeName: null, Size: 500, FreeSpace: 500 }]);
const game = (id, installPath, size = null) => ({ platform: 'steam', id, title: id, installed: true, installPath, size });
// Ждёт событие с законченным подсчётом.
function make(games, over = {}) {
  const events = [];
  let done;
  const finished = new Promise((r) => { done = r; });
  const storage = createStorage({
    fsApi: fs, runPowershell: async () => DRIVES, getGames: () => games, limits: { emitMs: 5 },
    onUpdate: (s) => { events.push(s); if (!s.scanning) done(s); }, ...over,
  });
  return { storage, events, finished };
}

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'gl-st-'));
const file = (p, n) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, Buffer.alloc(n)); };
file(path.join(base, 'a', 'x.bin'), 100);
file(path.join(base, 'a', 'sub', 'y.bin'), 50);
file(path.join(base, 'outside', 'big.bin'), 5000);
try { fs.symlinkSync(path.join(base, 'outside'), path.join(base, 'a', 'jump'), 'junction'); } catch { /* без прав на ссылки */ }

(async () => {
  await test('диски: разбор ответа, один диск без массива, мусор отброшен', () => {
    assert.deepStrictEqual(parseDrives(DRIVES)[1], { id: 'D:', label: '', total: 500, free: 500 });
    assert.strictEqual(parseDrives('{"DeviceID":"c:","Size":1,"FreeSpace":0}')[0].id, 'C:');
    assert.deepStrictEqual(parseDrives('[{"DeviceID":"C:","Size":null}]'), []);
    assert.throws(() => parseDrives(''));
  });

  await test('занято играми и остальным; одна папка и вложенная считаются один раз', async () => {
    const games = [game('1', 'C:\\G\\A', 300), game('2', 'c:\\g\\a', 300), game('3', 'C:\\G\\A\\dlc', 100), game('4', null, 50), { ...game('5', 'C:\\x', 9), installed: false }];
    const s = await make(games).storage.get();
    assert.deepStrictEqual(s.drives[0], { id: 'C:', label: 'Sys', total: 1000, free: 400, games: 300, other: 300 });
    assert.strictEqual(s.total, 350);
    assert.deepStrictEqual(s.games.map((g) => [g.size, g.state, g.drive]), [[300, 'known', 'C:'], [300, 'known', 'C:'], [100, 'known', 'C:'], [50, 'known', null]]);
    assert.strictEqual(s.scanning, false);
    assert.deepStrictEqual(Object.keys(s), ['drives', 'drivesError', 'games', 'total', 'scanning']);
  });

  await test('обход в фоне: ответ сразу, ссылки не обходятся, нет папки - «неизвестно»', async () => {
    const t = make([game('a', path.join(base, 'a')), game('gone', path.join(base, 'gone'))]);
    const first = await t.storage.get();
    assert.strictEqual(first.scanning, true);
    assert.deepStrictEqual(first.games.map((g) => [g.size, g.state]), [[null, 'counting'], [null, 'counting']]);
    const last = await t.finished;
    assert.deepStrictEqual(last.games.map((g) => [g.key, g.size, g.state]), [['steam:a', 150, 'known'], ['steam:gone', null, 'unknown']]);
    assert.strictEqual(last.total, 150);
  });

  await test('лимит записей помечает размер как неполный', async () => {
    const t = make([game('a', path.join(base, 'a'))], { limits: { emitMs: 5, maxEntries: 1 } });
    await t.storage.get();
    const s = await t.finished;
    assert.notStrictEqual(s.games[0].state, 'known');
  });

  await test('события не чаще 2 раз в секунду, последнее не теряется', async () => {
    const times = [];
    let done;
    const end = new Promise((r) => { done = r; });
    const games = ['a', 'outside', 'a/sub'].map((d) => game(d, path.join(base, ...d.split('/'))));
    const storage = createStorage({ fsApi: fs, runPowershell: async () => DRIVES, getGames: () => games, onUpdate: (s) => { times.push(Date.now()); if (!s.scanning) done(); } });
    await storage.get();
    await end;
    for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] >= 450, String(times[i] - times[i - 1]));
  });

  await test('stop останавливает подсчёт и события', async () => {
    let release;
    const slow = { promises: { ...fs.promises, lstat: () => new Promise((r) => { release = () => r({ isSymbolicLink: () => false, isDirectory: () => false }); }) } };
    const t = make([game('a', path.join(base, 'a'))], { fsApi: slow });
    await t.storage.get();
    assert.strictEqual(t.storage.stop(), true);
    release();
    await new Promise((r) => setTimeout(r, 30));
    assert.deepStrictEqual(t.events, []);
    let answer;
    const u = make([game('a', path.join(base, 'a'))], { runPowershell: () => new Promise((r) => { answer = r; }) });
    const pending = u.storage.get();
    u.storage.stop();
    answer(DRIVES);
    assert.strictEqual((await pending).scanning, false, 'закрыли экран, пока читались диски');
  });

  await test('ошибка чтения дисков: текст без подробностей, игры остаются', async () => {
    const s = await make([game('1', 'C:\\A', 10)], { runPowershell: async () => { throw new Error('secret'); } }).storage.get();
    assert.strictEqual(s.drivesError, 'Не удалось получить список дисков.');
    assert.deepStrictEqual(s.drives, []);
    assert.strictEqual(s.games.length, 1);
  });

  await test('реальная ФС: две записи на одну папку и вложенная - обход один раз, сумма без повторов', async () => {
    const dirs = [];
    const spy = { promises: { ...fs.promises, readdir: (p, o) => { dirs.push(p); return fs.promises.readdir(p, o); } } };
    const a = path.join(base, 'a');
    const t = make([game('a', a), game('same', a + path.sep), game('sub', path.join(a, 'sub'))], { fsApi: spy });
    await t.storage.get();
    const s = await t.finished;
    assert.deepStrictEqual(s.games.map((g) => g.size), [150, 150, 50]);
    assert.strictEqual(s.total, 150);
    assert.strictEqual(dirs.filter((d) => d === a).length, 1, 'общая папка прочитана один раз');
  });

  await test('реальная ФС: папка игры - ссылка: «неизвестно», цель не читается; кириллица и пустая папка', async () => {
    const dir = path.join(base, 'Игры ü', 'Ведьмак');
    file(path.join(dir, 'файл.bin'), 7);
    fs.mkdirSync(path.join(base, 'empty'));
    fs.symlinkSync(path.join(base, 'outside'), path.join(base, 'linked'), 'junction');
    const t = make([game('l', path.join(base, 'linked')), game('u', dir), game('e', path.join(base, 'empty'))]);
    await t.storage.get();
    const s = await t.finished;
    const by = Object.fromEntries(s.games.map((g) => [g.key, [g.size, g.state]]));
    assert.deepStrictEqual(by, { 'steam:l': [null, 'unknown'], 'steam:u': [7, 'known'], 'steam:e': [0, 'known'] });
    assert.strictEqual(s.total, 7);
  });

  await test('stop посреди обхода: событий нет; повторное открытие досчитывает; папка исчезла во время подсчёта', async () => {
    let block = true, release;
    const gate = { promises: { ...fs.promises, readdir: async (p, o) => {
      if (block) await new Promise((r) => { release = r; });
      return fs.promises.readdir(p, o);
    } } };
    const events = [];
    const games = [game('a', path.join(base, 'a'))];
    const storage = createStorage({ fsApi: gate, runPowershell: async () => DRIVES, getGames: () => games, limits: { emitMs: 5 }, onUpdate: (s) => events.push(s) });
    const until = async (c) => { for (let i = 0; !c(); i++) { assert.ok(i < 200, 'не дождались'); await new Promise((r) => setTimeout(r, 10)); } };
    await storage.get();
    await until(() => release);
    storage.stop();
    const old = release;
    block = false;
    await storage.get();
    old(); // прежний проход просыпается уже после нового
    await until(() => events.some((e) => !e.scanning));
    assert.strictEqual(events.at(-1).games[0].size, 150);
    const tmp = path.join(base, 'vanish');
    file(path.join(tmp, 'f'), 3);
    const vanish = { promises: { ...fs.promises, readdir: async (p, o) => { fs.rmSync(tmp, { recursive: true, force: true }); return fs.promises.readdir(p, o); } } };
    const t = make([game('v', tmp)], { fsApi: vanish });
    await t.storage.get();
    assert.deepStrictEqual((await t.finished).games.map((g) => [g.size, g.state]), [[null, 'unknown']]);
  });

  await test('AC-12: папка на зависшем диске не мешает посчитать остальные', async () => {
    const hang = { promises: { ...fs.promises, lstat: (p) => (p.startsWith('Q:') ? new Promise(() => {}) : fs.promises.lstat(p)) } };
    const t = make([game('q', 'Q:\\G\\One'), game('q2', 'Q:\\G\\Two'), game('a', path.join(base, 'a'))], { fsApi: hang, limits: { emitMs: 5, firstOpTimeoutMs: 50, opTimeoutMs: 50 } });
    await t.storage.get();
    const s = await t.finished;
    assert.deepStrictEqual(s.games.map((g) => [g.key, g.state]), [['steam:a', 'known'], ['steam:q', 'unknown'], ['steam:q2', 'unknown']]);
  });

  await test('неполный размер считается заново после stop(); размер удалённой игры забывается', async () => {
    const limits = { emitMs: 5, maxEntries: 3 };
    const games = [game('a', path.join(base, 'a'))];
    let reads = 0;
    const spy = { promises: { ...fs.promises, readdir: (p, o) => { reads++; return fs.promises.readdir(p, o); } } };
    const storage = createStorage({ fsApi: spy, runPowershell: async () => DRIVES, getGames: () => games, limits });
    const settle = async () => { let s = await storage.get(); for (let i = 0; s.scanning && i < 200; i++) { await new Promise((r) => setTimeout(r, 10)); s = await storage.get(); } return s; };
    assert.strictEqual((await settle()).games[0].state, 'partial');
    const before = reads;
    await settle();
    assert.strictEqual(reads, before, 'пока экран открыт, не пересчитываем');
    storage.stop();
    await settle();
    assert.ok(reads > before, 'после stop() неполный размер посчитан заново');
    // посчитано полностью -> игру удалили -> вернулась в ту же папку с другим содержимым
    const dir = path.join(base, 'again');
    file(path.join(dir, 'f'), 3);
    const lib = [game('z', dir)];
    const st = createStorage({ fsApi: fs, runPowershell: async () => DRIVES, getGames: () => lib, limits: { emitMs: 5 } });
    const run = async () => { let s = await st.get(); for (let i = 0; s.scanning && i < 200; i++) { await new Promise((r) => setTimeout(r, 10)); s = await st.get(); } return s; };
    assert.strictEqual((await run()).games[0].size, 3);
    lib[0].installed = false;
    st.prune();
    lib[0].installed = true;
    file(path.join(dir, 'f'), 9);
    assert.strictEqual((await run()).games[0].size, 9);
  });

  await test('частые get() - один общий запрос дисков', async () => {
    let calls = 0, answer;
    const t = make([], { runPowershell: () => { calls++; return new Promise((r) => { answer = r; }); } });
    const all = Promise.all([t.storage.get(), t.storage.get(), t.storage.get()]);
    answer(DRIVES);
    assert.deepStrictEqual((await all).map((s) => s.drives.length), [2, 2, 2]);
    assert.strictEqual(calls, 1);
    const next = t.storage.get();
    answer(DRIVES);
    await next;
    assert.strictEqual(calls, 2);
  });

  fs.rmSync(base, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed`);
})();
