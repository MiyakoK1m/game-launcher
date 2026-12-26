'use strict';
// Удаление игр: чистый модуль src/uninstall.js на подставной ФС и IPC в реальном main.js.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createHarness } = require('./helpers/main-harness');
const { planUninstall, createUninstaller, createPendingRefresh, parseCommand } = require('../src/uninstall');
const { createPolicy } = require('../src/window-policy');

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('✓', name); } catch (e) { failed++; process.exitCode = 1; console.error('✗', name, '\n ', e); }
};

// Подставная ФС с путями Windows: nodes - { путь: 'dir'|'file'|'link' }, real - { путь: куда ведёт }.
function fakeFs(nodes, real = {}) {
  const low = (o) => new Map(Object.entries(o).map(([k, v]) => [k.toLowerCase(), v]));
  const all = low(nodes), links = low(real);
  const missing = () => Object.assign(new Error('nope'), { code: 'ENOENT' });
  return {
    promises: {
      lstat: async (p) => {
        const t = all.get(p.toLowerCase());
        if (!t) throw missing();
        return { isDirectory: () => t === 'dir', isFile: () => t === 'file', isSymbolicLink: () => t === 'link' };
      },
      realpath: async (p) => { if (links.has(p.toLowerCase())) return links.get(p.toLowerCase()); if (!all.has(p.toLowerCase())) throw missing(); return p; },
    },
  };
}
const SYS = { windows: ['C:\\Windows'], general: ['C:\\Program Files', 'C:\\Users\\u', 'C:\\Users'], temp: ['C:\\Users\\u\\AppData\\Local\\Temp'], self: ['D:\\Apps\\GameLauncher-Portable.exe'] };
const pcGame = (dir, over = {}) => ({ platform: 'pc', id: 'd0000000000000001', title: 'P', installed: true, installPath: dir, pc: { manual: false, root: 'D:\\Lib' }, ...over });
const NODES = { 'D:\\Lib': 'dir', 'D:\\Lib\\Game': 'dir' };
const programs = (over = {}) => JSON.stringify({ ok: true, locations: [], commands: [], icons: [], ...over });
const noPrograms = async () => programs();
// Подтверждение как в окне: план, затем удаление с его token.
const confirmed = async (u, key) => u.uninstall({ key, token: (await u.getPlan({ key })).token });
const ctx = (over = {}) => ({ readEgstore: () => ({ appName: 'e' }), fsApi: fakeFs(NODES), runPowershell: noPrograms, games: [], pc: { roots: ['D:\\Lib'], manual: [] }, sysDirs: SYS, ownDirs: ['D:\\Apps\\data'], ...over });
const epicGame = (dir) => ({ platform: 'epic', id: 'e', title: 'E', installed: true, source: 'egstore', installPath: dir, launch: { type: 'exe', path: `${dir}\\e.exe` } });
const epicNodes = (dir) => ({ [dir]: 'dir', [`${dir}\\.egstore`]: 'dir', [`${dir}\\e.exe`]: 'file' });
const method = async (game, c) => (await planUninstall(game, c)).method;

// Всё, что нужно createUninstaller, с записью вызовов.
function make(games, over = {}) {
  const log = [];
  const u = createUninstaller({
    fsApi: fakeFs(NODES), runPowershell: noPrograms,
    shell: { openExternal: async (url) => log.push(['open', url]), trashItem: async (p) => log.push(['trash', p]) },
    getGames: () => games, getPcCtx: () => ({ roots: ['D:\\Lib'], manual: [] }), getExtraDirs: () => [], sysDirs: SYS, getOwnDirs: () => [],
    isRunning: () => false, beforeExternal: (m) => log.push(['before', m]), externalStarted: () => log.push(['started']),
    externalFailed: () => log.push(['failed']), onExternal: (k) => log.push(['pending', k]), onTrashed: () => log.push(['trashed']),
    ...over,
  });
  return { u, log };
}

(async () => {
  await test('магазины: ссылки только из числового id', async () => {
    const g = (platform, id, extra) => ({ platform, id, title: 't', installed: true, ...extra });
    assert.strictEqual((await planUninstall(g('steam', '570'), ctx())).url, 'steam://uninstall/570');
    assert.strictEqual((await planUninstall(g('ubisoft', '635'), ctx())).url, 'uplay://uninstall/635');
    assert.strictEqual(await method(g('steam', '1/../x'), ctx()), 'unavailable');
    const epic = await planUninstall(g('epic', 'x', { launch: { type: 'url', url: 'com.epicgames.launcher://apps/x' } }), ctx());
    assert.strictEqual(epic.url, 'com.epicgames.launcher://store/library');
    for (const extra of [{}, { launch: { type: 'exe', path: 'D:\\x\\a.exe' } }, { source: 'egstore' }]) {
      const p = await planUninstall(g('epic', 'x', extra), ctx());
      assert.strictEqual(p.method, 'unavailable');
      assert.strictEqual(p.confirm, null);
    }
  });

  await test('ПК: обычная папка - Корзина', async () => {
    const p = await planUninstall(pcGame('D:\\Lib\\Game'), ctx());
    assert.strictEqual(p.method, 'trash');
    assert.strictEqual(p.dir, 'D:\\Lib\\Game');
  });

  await test('папки-ссылки, загрузки и реестр: в Корзину уходит только своя папка', async () => {
    const g = pcGame('D:\\Lib\\Game');
    const reg = (over) => ({ runPowershell: async () => programs(over) });
    const link = { 'D:\\Lib': 'E:\\Real', 'D:\\Lib\\Game': 'E:\\Real\\Game' };
    assert.strictEqual(await method(g, ctx({ fsApi: fakeFs(NODES, link) })), 'trash');
    assert.strictEqual(await method(g, ctx({ fsApi: fakeFs(NODES, link), ...reg({ locations: ['E:\\Real\\Game'] }) })), 'settings');
    assert.strictEqual(await method(g, ctx({ fsApi: fakeFs(NODES, { 'F:\\J\\Game': 'D:\\Lib\\Game' }), ...reg({ locations: ['F:\\J\\Game'] }) })), 'settings');
    assert.strictEqual(await method(g, ctx(reg({ commands: ['rundll32.exe "D:\\Lib\\Game\\un.dll",Run'] }))), 'settings');
    assert.strictEqual(await method(g, ctx(reg({ locations: ['D:\\'] }))), 'trash');
    const deep = pcGame('D:\\Lib\\Game\\bin');
    const deepFs = fakeFs({ ...NODES, 'D:\\Lib\\Game\\bin': 'dir' });
    assert.strictEqual(await method(deep, ctx({ fsApi: deepFs, ...reg({ locations: ['D:\\Lib\\Game'] }) })), 'settings');
    assert.strictEqual(await method(deep, ctx({ fsApi: deepFs, games: [{ platform: 'steam', id: '1', installed: true, installPath: 'D:\\Lib\\Game' }] })), 'unavailable');
    assert.strictEqual(await method(g, ctx({ games: [{ platform: 'steam', id: '1', installed: false, downloading: true, downloadPath: 'D:\\Lib\\Game\\s\\X' }] })), 'unavailable');
    for (const bad of ['D:\\Lib\\Game.', 'D:\\Lib\\Game ']) assert.strictEqual(await method(pcGame(bad), ctx({ fsApi: fakeFs({ ...NODES, [bad]: 'dir' }) })), 'unavailable');
    // Program Files перенесена ссылкой в выбранную папку
    const pf = pcGame('D:\\Lib\\Program Files');
    assert.strictEqual(await method(pf, ctx({ fsApi: fakeFs({ ...NODES, 'D:\\Lib\\Program Files': 'dir' }, { 'C:\\Program Files': 'D:\\Lib\\Program Files' }) })), 'unavailable');
    // личную папку не удалось проверить
    const f = fakeFs(NODES); const orig = f.promises.realpath;
    f.promises.realpath = async (p) => { if (p === 'C:\\Docs') throw Object.assign(new Error('x'), { code: 'EACCES' }); return orig(p); };
    assert.strictEqual(await method(g, ctx({ fsApi: f, personalDirs: ['C:\\Docs'] })), 'unavailable');
  });

  await test('AC-4: запрещённые папки', async () => {
    for (const [name, dir, roots] of [
      ['корень диска', 'D:\\', ['D:\\']], ['выбранная папка', 'D:\\Lib', ['D:\\Lib']], ['содержит выбранную', 'D:\\Lib\\Game', ['D:\\Lib', 'D:\\Lib\\Game\\sub']],
      ['Windows', 'C:\\Windows\\Game', ['C:\\Windows']], ['Program Files', 'C:\\Program Files', ['C:\\']], ['профиль', 'C:\\Users\\u', ['C:\\']],
      ['temp', 'C:\\Users\\u\\AppData\\Local\\Temp\\g', ['C:\\Users\\u']], ['лаунчер', 'D:\\Apps', ['D:\\']], ['данные лаунчера', 'D:\\Apps\\data', ['D:\\Apps']],
      ['вне выбранных', 'E:\\Other\\Game', ['D:\\Lib']], ['«..»', 'D:\\Lib\\Game\\..\\x', ['D:\\Lib']], ['сеть', '\\\\srv\\share\\g', ['D:\\Lib']],
    ]) {
      const c = ctx({ fsApi: fakeFs({ [dir]: 'dir', ...Object.fromEntries(roots.map((r) => [r, 'dir'])) }), pc: { roots, manual: [] } });
      assert.strictEqual(await method(pcGame(dir), c), 'unavailable', name);
    }
  });

  await test('AC-4: ссылка, файл, нет папки, junction наружу и на системную папку', async () => {
    for (const fsApi of [
      fakeFs({ 'D:\\Lib': 'dir', 'D:\\Lib\\Game': 'link' }), fakeFs({ 'D:\\Lib': 'dir', 'D:\\Lib\\Game': 'file' }), fakeFs({ 'D:\\Lib': 'dir' }),
      fakeFs(NODES, { 'D:\\Lib\\Game': 'E:\\Else' }), fakeFs(NODES, { 'D:\\Lib\\Game': 'C:\\Windows\\x' }),
    ]) assert.strictEqual(await method(pcGame('D:\\Lib\\Game'), ctx({ fsApi })), 'unavailable');
    const hung = ctx({ pc: { roots: ['D:\\Lib'], manual: [], isHung: () => true } });
    assert.strictEqual(await method(pcGame('D:\\Lib\\Game'), hung), 'unavailable');
    const linkedRoot = fakeFs(NODES, { 'D:\\Lib': 'E:\\Real', 'D:\\Lib\\Game': 'E:\\Real\\Game' });
    assert.strictEqual(await method(pcGame('D:\\Lib\\Game'), ctx({ fsApi: linkedRoot })), 'trash', 'выбранная папка может быть ссылкой');
  });

  await test('AC-4: внутри другая игра (без учёта регистра и через junction)', async () => {
    const other = (p) => ({ platform: 'steam', id: '1', title: 'o', installed: true, installPath: p });
    for (const p of ['d:\\LIB\\game', 'D:\\Lib\\Game\\dlc']) assert.strictEqual(await method(pcGame('D:\\Lib\\Game'), ctx({ games: [other(p)] })), 'unavailable', p);
    const fsApi = fakeFs({ ...NODES, 'E:\\J': 'dir' }, { 'E:\\J': 'D:\\Lib\\Game\\in' });
    assert.strictEqual(await method(pcGame('D:\\Lib\\Game'), ctx({ fsApi, games: [other('E:\\J')] })), 'unavailable');
    assert.strictEqual(await method(pcGame('D:\\Lib\\Game'), ctx({ games: [other('D:\\Lib\\Game2')] })), 'trash');
    assert.strictEqual(await method(pcGame('D:\\Lib\\Game'), ctx({ pc: { roots: ['D:\\Lib'], manual: ['D:\\Lib\\Game\\m.exe'] } })), 'unavailable');
  });

  await test('ПК: ручная игра недоступна; запись в программах Windows - параметры; ошибка чтения - отказ', async () => {
    assert.strictEqual(await method(pcGame('D:\\Lib\\Game', { id: 'm0000000000000001', pc: { manual: true } }), ctx()), 'unavailable');
    for (const loc of ['D:\\Lib\\Game\\', '"d:\\lib\\game\\bin"']) {
      assert.strictEqual(await method(pcGame('D:\\Lib\\Game'), ctx({ runPowershell: async () => programs({ locations: [loc] }) })), 'settings', loc);
    }
    assert.strictEqual(await method(pcGame('D:\\Lib\\Game'), ctx({ runPowershell: async () => programs({ locations: ['D:\\Lib'] }) })), 'trash');
    assert.strictEqual(await method(pcGame('D:\\Lib\\Game'), ctx({ runPowershell: async () => { throw new Error('x'); } })), 'unavailable');
  });

  await test('Epic без лаунчера: только с .egstore, не общая папка и без чужих игр', async () => {
    const run = (dir, nodes = epicNodes(dir), extra = {}) => method(epicGame(dir), ctx({ fsApi: fakeFs(nodes), ...extra }));
    assert.strictEqual(await run('D:\\Stuff\\Game'), 'trash');
    assert.strictEqual(await run('D:\\Stuff\\Game', { 'D:\\Stuff\\Game': 'dir' }), 'unavailable');
    for (const dir of ['D:\\', 'D:\\Games', 'E:\\Epic Games', 'C:\\Program Files\\Epic Games']) assert.strictEqual(await run(dir), 'unavailable', dir);
    assert.strictEqual(await run('D:\\Lib'), 'unavailable', 'выбранная папка');
    assert.strictEqual(await run('D:\\Stuff\\G', undefined, { extraDirs: ['d:\\stuff\\g'] }), 'unavailable');
    assert.strictEqual(await run('D:\\Stuff\\G', undefined, { games: [pcGame('D:\\Stuff\\G\\x')] }), 'unavailable');
  });

  await test('команда деинсталлятора разбирается на exe и аргументы', () => {
    assert.deepStrictEqual(parseCommand('"C:\\A B\\u.exe" --x="y z"'), { exe: 'C:\\A B\\u.exe', args: '--x="y z"' });
    assert.deepStrictEqual(parseCommand('C:\\A B\\u.exe /s'), { exe: 'C:\\A B\\u.exe', args: '/s' });
    assert.deepStrictEqual(parseCommand('C:\\u.exe'), { exe: 'C:\\u.exe', args: '' });
    for (const bad of [null, '', 'MsiExec /X{1}', '"C:\\u.bat"', 'C:\\u.exe\n x']) assert.strictEqual(parseCommand(bad), null, String(bad));
  });

  const reg = (value, over = {}) => async () => JSON.stringify({ value, name: 'EA', publisher: 'Electronic Arts', location: '', drives: ['C:', 'D:'], ...over });
  const EA = { platform: 'ea', id: "K'; calc", title: 'EA', installed: true };

  await test('EA/Battle.net: годный деинсталлятор, иначе параметры', async () => {
    const files = Object.fromEntries(['C:\\EA\\un.exe', 'C:\\Windows\\System32\\x.exe', 'C:\\t\\cmd.exe', 'C:\\t\\MsiExec.exe', 'Z:\\u.exe'].map((f) => [f, 'file']));
    const c = (value) => ctx({ fsApi: fakeFs({ ...files, 'C:\\EA\\link.exe': 'link' }), runPowershell: reg(value) });
    const p = await planUninstall(EA, c('"C:\\EA\\un.exe" -a'));
    assert.deepStrictEqual([p.method, p.file, p.args], ['installer', 'C:\\EA\\un.exe', '-a']);
    for (const v of [null, 'C:\\EA\\none.exe', 'C:\\EA\\link.exe', 'C:\\t\\cmd.exe /c del', 'C:\\t\\MsiExec.exe /x', 'C:\\Windows\\System32\\x.exe', 'un.exe', '\\\\srv\\u.exe', 'Z:\\u.exe']) {
      assert.strictEqual(await method(EA, c(v)), 'settings', String(v));
    }
  });

  await test('GOG: unins000.exe из папки по HKLM', async () => {
    const g = { platform: 'gog', id: '12', title: 'G', installed: true, installPath: 'D:\\GOG\\G' };
    const fsApi = fakeFs({ 'D:\\GOG\\G': 'dir', 'D:\\GOG\\G\\unins000.exe': 'file' });
    const p = await planUninstall(g, ctx({ fsApi, runPowershell: reg('D:\\GOG\\G') }));
    assert.deepStrictEqual([p.method, p.file], ['installer', 'D:\\GOG\\G\\unins000.exe']);
    assert.strictEqual(await method(g, ctx({ fsApi, runPowershell: reg('D:\\GOG\\Other') })), 'settings');
    assert.strictEqual(await method({ ...g, id: 'x' }, ctx({ fsApi, runPowershell: reg('D:\\GOG\\G') })), 'settings');
  });

  await test('запуск деинсталлятора: строки только base64; отмена UAC', async () => {
    const scripts = [];
    let answer = 'CANCELLED\r\n';
    const ps = async (s) => { scripts.push(s); return s.includes('Start-Process') ? answer : reg('"C:\\EA\\un.exe" -secret')(); };
    const { u, log } = make([EA], { fsApi: fakeFs({ 'C:\\EA\\un.exe': 'file' }), runPowershell: ps });
    assert.deepStrictEqual(await confirmed(u, "ea:K'; calc"), { ok: false, code: 'CANCELLED', message: 'Удаление отменено' });
    assert.deepStrictEqual(log, [['before', 'installer'], ['failed']]);
    for (const s of scripts) for (const raw of ["K'; calc", 'un.exe', '-secret']) assert.ok(!s.includes(raw), raw);
    answer = 'STARTED';
    assert.strictEqual((await confirmed(u, "ea:K'; calc")).ok, true);
    assert.deepStrictEqual(log.slice(-2), [['started'], ['pending', "ea:K'; calc"]]);
    answer = 'FAILED';
    assert.strictEqual((await confirmed(u, "ea:K'; calc")).code, 'FAILED');
  });

  await test('uninstall: не найдена, не установлена, запущена, повторный вызов, отказ Корзины', async () => {
    const games = [pcGame('D:\\Lib\\Game'), { platform: 'steam', id: '2', title: 'n', installed: false }];
    const key = 'pc:d0000000000000001';
    const { u, log } = make(games);
    assert.strictEqual((await u.uninstall({ key: 'pc:none' })).code, 'NOT_FOUND');
    assert.strictEqual((await u.uninstall(null)).code, 'NOT_FOUND');
    assert.strictEqual((await u.uninstall({ key: 'steam:2' })).code, 'NOT_INSTALLED');
    assert.strictEqual((await make(games, { isRunning: () => true }).u.getPlan({ key })).message, 'Сначала закройте игру.');
    assert.deepStrictEqual(log, []);
    const { token } = await u.getPlan({ key });
    const [a, b] = await Promise.all([u.uninstall({ key, token }), u.uninstall({ key, token })]);
    assert.deepStrictEqual([a.ok, b.code], [true, 'BUSY']);
    assert.deepStrictEqual(log, [['trash', 'D:\\Lib\\Game'], ['trashed']]);
    const bad = make(games, { shell: { trashItem: async () => { throw new Error('x'); } } });
    assert.strictEqual((await confirmed(bad.u, key)).code, 'TRASH_FAILED');
    assert.deepStrictEqual(bad.log, []);
  });

  await test('папку подменили после плана: перед Корзиной проверяется заново', async () => {
    let fsApi = fakeFs(NODES);
    const proxy = { promises: { lstat: (p) => fsApi.promises.lstat(p), realpath: (p) => fsApi.promises.realpath(p) } };
    let calls = 0;
    // 1-й вызов - план, 2-й - повторный план в uninstall: подмена случается уже после сверки отпечатка
    const swap = async () => { if (++calls === 2) fsApi = fakeFs({ ...NODES, 'D:\\Lib\\Game': 'link' }); return noPrograms(); };
    const { u, log } = make([pcGame('D:\\Lib\\Game')], { fsApi: proxy, runPowershell: swap });
    assert.strictEqual((await confirmed(u, 'pc:d0000000000000001')).code, 'UNAVAILABLE');
    calls = 0; fsApi = fakeFs(NODES);
    const other = fakeFs({ ...NODES, 'E:\\X': 'dir' }, { 'D:\\Lib\\Game': 'D:\\Lib\\Other' });
    const moved = make([pcGame('D:\\Lib\\Game')], { fsApi: proxy, runPowershell: async () => { if (++calls === 2) fsApi = other; return noPrograms(); } });
    assert.strictEqual((await confirmed(moved.u, 'pc:d0000000000000001')).code, 'PLAN_CHANGED', 'путь ведёт уже в другую папку');
    assert.deepStrictEqual([log, moved.log], [[], []]);
  });

  await test('token: без него, чужой, повторный и при другом плане - PLAN_CHANGED, ничего не делается', async () => {
    const games = [pcGame('D:\\Lib\\Game'), { platform: 'steam', id: '1', title: 's', installed: true }];
    let listed = [];
    const { u, log } = make(games, { runPowershell: async () => programs({ locations: listed }) });
    const key = 'pc:d0000000000000001';
    for (const token of [undefined, 'x', (await u.getPlan({ key: 'steam:1' })).token]) {
      const r = await u.uninstall({ key, token });
      assert.deepStrictEqual([r.ok, r.code, !!r.message], [false, 'PLAN_CHANGED', true]);
    }
    const { token } = await u.getPlan({ key });
    listed = ['D:\\Lib\\Game']; // было «Корзина», стало «Параметры Windows»
    assert.strictEqual((await u.uninstall({ key, token })).code, 'PLAN_CHANGED');
    listed = [];
    assert.strictEqual((await u.uninstall({ key, token })).code, 'PLAN_CHANGED', 'token одноразовый');
    assert.deepStrictEqual(log, []);
    // хранилище ограничено: самый старый token вытесняется
    const first = (await u.getPlan({ key })).token;
    let last;
    for (let i = 0; i < 25; i++) last = (await u.getPlan({ key })).token;
    assert.strictEqual((await u.uninstall({ key, token: first })).code, 'PLAN_CHANGED');
    assert.strictEqual((await u.uninstall({ key, token: last })).ok, true);
  });

  await test('отказ UAC: политика окна возвращает topmost', () => {
    const policy = createPolicy();
    policy.handle('mode', { bigPicture: true }); policy.handle('focus');
    assert.deepStrictEqual(policy.handle('externalAction', { kind: 'uninstall' }), [{ cmd: 'topmost', value: false }]);
    assert.deepStrictEqual(policy.handle('externalCancel'), [{ cmd: 'topmost', value: true }]);
  });

  await test('ожидание после магазина: не чаще раза в 15 с, не дольше 30 минут', () => {
    let t = 1000, installed = true, scans = 0;
    const p = createPendingRefresh({ isInstalled: () => installed, rescan: () => scans++, now: () => t });
    p.onFocus();
    p.add('steam:1');
    p.onFocus(); p.onFocus();
    assert.strictEqual(scans, 1);
    t += 16000; p.onFocus();
    assert.strictEqual(scans, 2);
    t += 16000; installed = false; p.onFocus();
    installed = true; t += 16000; p.onFocus();
    assert.strictEqual(scans, 2, 'удалённая игра из ожидания убрана');
    p.add('steam:1'); t += 31 * 60 * 1000; p.onFocus();
    assert.strictEqual(scans, 2);
    p.stop();
  });

  // ---- настоящая временная ФС: что на самом деле попадает в trashItem ----
  const real = fs.mkdtempSync(path.join(os.tmpdir(), 'gl-unfs-'));
  const root = path.join(real, 'Игры без лаунчера');
  const mk = (...p) => { const d = path.join(real, ...p); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'save.dat'), 'x'); return d; };
  const junction = (to, at) => fs.symlinkSync(to, at, 'junction');
  const rg = (dir, id = 'd1', over = {}) => ({ platform: 'pc', id, title: id, installed: true, installPath: dir, pc: { manual: false }, ...over });
  // trashItem здесь настоящее перемещение в папку-«корзину».
  const realMake = (games, over = {}) => {
    const moved = [], done = [];
    const u = createUninstaller({
      fsApi: fs, runPowershell: noPrograms, getGames: () => games, getPcCtx: () => ({ roots: [root], manual: [] }), getExtraDirs: () => [],
      sysDirs: {}, getOwnDirs: () => [], isRunning: () => false, beforeExternal: () => {}, externalStarted: () => {}, externalFailed: () => {}, onExternal: () => {},
      onTrashed: (g) => done.push(g.id),
      shell: { openExternal: async () => {}, trashItem: async (p) => { moved.push(p); fs.renameSync(p, path.join(real, `bin-${moved.length}-${path.basename(p)}`)); } },
      ...over,
    });
    return { u, moved, done };
  };
  const refused = async (games, key, over) => {
    const { u, moved } = realMake(games, over);
    assert.strictEqual((await u.getPlan({ key })).method, 'unavailable');
    assert.strictEqual((await confirmed(u, key)).code, 'PLAN_CHANGED'); // token для «нельзя» не выдаётся
    assert.deepStrictEqual(moved, []);
  };

  await test('реальная ФС: кириллица и пробелы, переносится ровно папка игры', async () => {
    const dir = mk('Игры без лаунчера', 'Ведьмак 3 ü');
    const sib = mk('Игры без лаунчера', 'Ведьмак 3 ü DLC');
    const { u, moved, done } = realMake([rg(dir), rg(sib, 'd2')]);
    assert.strictEqual((await confirmed(u, 'pc:d1')).ok, true);
    assert.deepStrictEqual([moved, done, fs.existsSync(dir), fs.existsSync(sib)], [[dir], ['d1'], false, true]);
  });

  await test('реальная ФС: вместо папки игры ссылка (наружу и внутри выбранной)', async () => {
    const outside = mk('outside', 'docs');
    const inner = mk('Игры без лаунчера', 'Target');
    junction(outside, path.join(root, 'LinkOut'));
    junction(inner, path.join(root, 'LinkIn'));
    for (const name of ['LinkOut', 'LinkIn']) await refused([rg(path.join(root, name))], 'pc:d1');
    assert.ok(fs.existsSync(path.join(outside, 'save.dat')) && fs.existsSync(path.join(inner, 'save.dat')));
  });

  await test('реальная ФС: ссылка в середине пути ведёт за выбранную папку', async () => {
    mk('elsewhere', 'Game');
    junction(path.join(real, 'elsewhere'), path.join(root, 'sub'));
    await refused([rg(path.join(root, 'sub', 'Game'))], 'pc:d1');
  });

  await test('реальная ФС: внутри чужая игра (папка, только exe, ссылка на неё); вложенную удалить можно', async () => {
    const outer = mk('Игры без лаунчера', 'Outer');
    const inner = mk('Игры без лаунчера', 'Outer', 'mods', 'Inner');
    const other = { platform: 'steam', id: '7', title: 'o', installed: true };
    junction(inner, path.join(real, 'alias'));
    for (const o of [{ installPath: inner }, { launch: { type: 'exe', path: path.join(inner, 'save.dat') } }, { installPath: path.join(real, 'alias') }]) {
      await refused([rg(outer), { ...other, ...o }], 'pc:d1');
    }
    const { u, moved } = realMake([rg(outer), rg(inner, 'd2')]);
    assert.strictEqual((await confirmed(u, 'pc:d2')).ok, true);
    assert.deepStrictEqual(moved, [inner]);
    assert.ok(fs.existsSync(path.join(outer, 'save.dat')));
  });

  await test('реальная ФС: два ключа с одной папкой - удалить нельзя ни по одному', async () => {
    const dir = mk('Игры без лаунчера', 'Twice');
    const games = [rg(dir), { platform: 'steam', id: '8', title: 's', installed: true, installPath: `${dir}${path.sep}` }];
    await refused(games, 'pc:d1');
    assert.ok(fs.existsSync(dir));
  });

  await test('реальная ФС: папка исчезла между планом и удалением, и во время проверки', async () => {
    const dir = mk('Игры без лаунчера', 'Gone');
    const a = realMake([rg(dir)]);
    const plan = await a.u.getPlan({ key: 'pc:d1' });
    assert.strictEqual(plan.method, 'trash');
    fs.rmSync(dir, { recursive: true });
    assert.strictEqual((await a.u.uninstall({ key: 'pc:d1', token: plan.token })).code, 'PLAN_CHANGED');
    fs.mkdirSync(dir);
    // исчезает после сверки плана внутри самого uninstall (пока читается реестр)
    let calls = 0;
    const b = realMake([rg(dir)], { runPowershell: async () => { if (++calls === 2) fs.rmSync(dir, { recursive: true }); return noPrograms(); } });
    assert.strictEqual((await confirmed(b.u, 'pc:d1')).code, 'UNAVAILABLE');
    assert.deepStrictEqual([a.moved, b.moved, b.done], [[], [], []]);
  });

  await test('реальная ФС: Корзина отказала - файлы на месте, повтор возможен', async () => {
    const dir = mk('Игры без лаунчера', 'Locked');
    let fail = true;
    const { u, done } = realMake([rg(dir)], { shell: { trashItem: async () => { if (fail) throw new Error('занято'); } } });
    assert.strictEqual((await confirmed(u, 'pc:d1')).code, 'TRASH_FAILED');
    assert.ok(fs.existsSync(path.join(dir, 'save.dat')));
    assert.deepStrictEqual(done, []);
    fail = false;
    assert.strictEqual((await confirmed(u, 'pc:d1')).ok, true, 'ключ не остался «занят»');
  });

  fs.rmSync(real, { recursive: true, force: true });

  await test('реестр не ответил или вернул мусор: ПК не удаляется, GOG/EA/Battle.net ведут в параметры', async () => {
    const answers = [async () => { throw Object.assign(new Error('timeout'), { killed: true }); }, async () => '', async () => 'WARNING: x'];
    for (const runPowershell of answers) {
      for (const platform of ['gog', 'ea', 'battlenet']) {
        assert.strictEqual(await method({ platform, id: '12', title: 'x', installed: true }, ctx({ runPowershell })), 'settings', platform);
      }
      const { u, log } = make([pcGame('D:\\Lib\\Game')], { runPowershell });
      assert.strictEqual((await u.getPlan({ key: 'pc:d0000000000000001' })).method, 'unavailable');
      assert.deepStrictEqual(log, []);
    }
  });

  await test('нет клиента магазина: ничего не открывается и окно не трогается; openExternal не нужен для настроек Windows', async () => {
    const { u, log } = make([{ platform: 'steam', id: '1', title: 's', installed: true }, { platform: 'battlenet', id: 'b', title: 'b', installed: true }],
      { hasProtocol: () => false, runPowershell: async () => '' });
    assert.strictEqual((await confirmed(u, 'steam:1')).code, 'NO_CLIENT');
    assert.deepStrictEqual(log, []);
    assert.strictEqual((await confirmed(u, 'battlenet:b')).method, 'settings');
    assert.deepStrictEqual(log.filter((x) => x[0] === 'open'), [['open', 'ms-settings:appsfeatures']]);
  });

  await test('Epic .egstore после слияния с библиотекой аккаунта (любой порядок) остаётся удаляемым', async () => {
    const { merge } = require('../src/library');
    const local = { ...epicGame('D:\\Stuff\\Game'), owned: true };
    const account = { platform: 'epic', id: 'e', title: 'E', installed: false, owned: true, launch: { type: 'url', url: 'com.epicgames.launcher://apps/e' } };
    for (const list of [[local, account], [account, local]]) {
      const [g] = merge([{ games: list.map((x) => ({ ...x })) }]);
      assert.strictEqual(await method(g, ctx({ fsApi: fakeFs(epicNodes('D:\\Stuff\\Game')) })), 'trash');
    }
  });

  // ---- находки ревью ----
  await test('склеенная запись: номер Steam/Ubisoft берётся из ссылки запуска установленной копии', async () => {
    const { merge } = require('../src/library');
    for (const [platform, run, del] of [['steam', (n) => `steam://rungameid/${n}`, 'steam://uninstall/222'], ['ubisoft', (n) => `uplay://launch/${n}/0`, 'uplay://uninstall/222']]) {
      const owned = { platform, id: '111', title: 'Same', installed: false, owned: true };
      const local = { platform, id: '222', title: 'Same', installed: true, launch: { type: 'url', url: run(222) } };
      const [g] = merge([{ games: [owned, local] }]);
      assert.strictEqual(g.id, '111');
      assert.strictEqual((await planUninstall(g, ctx())).url, del);
      assert.strictEqual(await method({ ...g, launch: { type: 'url', url: 'goggalaxy://openGameView/gog_1' } }, ctx()), 'unavailable');
    }
  });

  await test('GOG: папка из реестра должна совпасть, диск локальный, запускается раскрытый путь', async () => {
    const g = { platform: 'gog', id: '12', title: 'G', installed: true, installPath: 'D:\\GOG\\G' };
    const nodes = { 'D:\\GOG\\G': 'dir', 'D:\\GOG\\G\\unins000.exe': 'file', 'D:\\GOG\\Other': 'dir', 'D:\\GOG\\Other\\unins000.exe': 'file' };
    assert.strictEqual(await method(g, ctx({ fsApi: fakeFs(nodes), runPowershell: reg('D:\\GOG\\Other') })), 'settings', 'чужая папка');
    assert.strictEqual(await method({ ...g, installPath: null }, ctx({ fsApi: fakeFs(nodes), runPowershell: reg('D:\\GOG\\G') })), 'settings');
    assert.strictEqual(await method(g, ctx({ fsApi: fakeFs(nodes), runPowershell: reg('D:\\GOG\\G', { drives: ['C:'] }) })), 'settings', 'не локальный диск');
    const real = { 'D:\\GOG\\G': 'E:\\Real', 'D:\\GOG\\G\\unins000.exe': 'E:\\Real\\unins000.exe' };
    assert.strictEqual(await method(g, ctx({ fsApi: fakeFs(nodes, real), runPowershell: reg('D:\\GOG\\G') })), 'settings', 'раскрывается не на локальный диск');
    const p = await planUninstall(g, ctx({ fsApi: fakeFs(nodes, real), runPowershell: reg('D:\\GOG\\G', { drives: ['D:', 'E:'] }) }));
    assert.deepStrictEqual([p.method, p.file, p.dir], ['installer', 'E:\\Real\\unins000.exe', 'E:\\Real']);
  });

  await test('EA/Battle.net: запись реестра про другую игру или платформу - параметры; id «/», «.», «..»', async () => {
    const fsApi = fakeFs({ 'C:\\EA\\un.exe': 'file' });
    const run = (over, game = EA) => method(game, ctx({ fsApi, runPowershell: reg('"C:\\EA\\un.exe"', over) }));
    assert.strictEqual(await run({}), 'installer');
    assert.strictEqual(await run({ name: 'Другая игра' }), 'settings');
    assert.strictEqual(await run({ publisher: 'Igor Pavlov' }), 'settings');
    assert.strictEqual(await run({ publisher: 'Blizzard Entertainment' }), 'settings', 'чужая платформа');
    assert.strictEqual(await run({ publisher: '', location: 'C:\\EA Games\\x' }), 'installer', 'правило сканера');
    assert.strictEqual(await run({ publisher: 'Blizzard Entertainment' }, { ...EA, platform: 'battlenet' }), 'installer');
    for (const id of ['a/b', 'a\\b', '.', '..']) assert.strictEqual(await run({}, { ...EA, id }), 'settings', id);
  });

  await test('ПК: UninstallString или DisplayIcon внутри папки - параметры; HKLM не прочитан - отказ', async () => {
    const run = (over) => method(pcGame('D:\\Lib\\Game'), ctx({ runPowershell: async () => programs(over) }));
    assert.strictEqual(await run({ commands: ['"D:\\Lib\\Game\\unins000.exe" /S'] }), 'settings');
    assert.strictEqual(await run({ icons: ['"D:\\Lib\\Game\\bin\\g.exe",0'] }), 'settings');
    assert.strictEqual(await run({ icons: ['D:\\Lib\\Game\\g.ico'] }), 'settings');
    assert.strictEqual(await run({ commands: ['MsiExec.exe /X{1}'], icons: ['D:\\Lib\\Other\\g.exe'] }), 'trash');
    assert.strictEqual(await run({ ok: false }), 'unavailable');
    assert.strictEqual(await method(pcGame('D:\\Lib\\Game'), ctx({ runPowershell: async () => '{"locations":[]}' })), 'unavailable');
  });

  await test('Epic egstore: манифест с тем же appName и exe - обычный файл', async () => {
    const dir = 'D:\\Stuff\\Game';
    const run = (readEgstore, nodes = epicNodes(dir)) => method(epicGame(dir), ctx({ fsApi: fakeFs(nodes), readEgstore }));
    assert.strictEqual(await run(() => ({ appName: 'e' })), 'trash');
    assert.strictEqual(await run(() => ({ appName: 'other' })), 'unavailable');
    assert.strictEqual(await run(() => null), 'unavailable');
    for (const exe of ['link', 'dir', undefined]) assert.strictEqual(await run(() => ({ appName: 'e' }), { ...epicNodes(dir), [`${dir}\\e.exe`]: exe }), 'unavailable', String(exe));
  });

  await test('другие игры не проверяются (нет доступа, зависший диск) - отказ; ENOENT и ENOTDIR не мешают', async () => {
    const other = { platform: 'steam', id: '1', title: 'o', installed: true, installPath: 'E:\\O' };
    const failing = (code) => {
      const base = fakeFs(NODES);
      return { promises: { lstat: base.promises.lstat, realpath: async (p) => { if (p === 'E:\\O') throw Object.assign(new Error(code), { code }); return base.promises.realpath(p); } } };
    };
    for (const code of ['EACCES', 'EPERM', 'ETIMEDOUT', 'EIO']) {
      const p = await planUninstall(pcGame('D:\\Lib\\Game'), ctx({ fsApi: failing(code), games: [other] }));
      assert.strictEqual(p.method, 'unavailable', code);
      assert.ok(p.text.startsWith('Не удалось проверить другие игры'), p.text);
    }
    for (const code of ['ENOENT', 'ENOTDIR']) assert.strictEqual(await method(pcGame('D:\\Lib\\Game'), ctx({ fsApi: failing(code), games: [other] })), 'trash', code);
    const hung = ctx({ games: [other], pc: { roots: ['D:\\Lib'], manual: [], isHung: (p) => p.startsWith('E:') } });
    assert.strictEqual(await method(pcGame('D:\\Lib\\Game'), hung), 'unavailable');
  });

  await test('личные папки и раскрытые корни, extraDirs, ownDirs', async () => {
    const game = pcGame('D:\\Lib\\Game');
    for (const personalDirs of [['D:\\Lib\\Game'], ['d:\\lib\\game\\Documents']]) assert.strictEqual(await method(game, ctx({ personalDirs })), 'unavailable', personalDirs[0]);
    assert.strictEqual(await method(game, ctx({ personalDirs: ['D:\\Lib\\Other'] })), 'trash');
    const fsApi = fakeFs({ ...NODES, 'E:\\J': 'dir' }, { 'E:\\J': 'D:\\Lib\\Game' });
    for (const over of [{ personalDirs: ['E:\\J'] }, { extraDirs: ['E:\\J'] }, { ownDirs: ['E:\\J'] }, { pc: { roots: ['D:\\Lib', 'E:\\J'], manual: [] } }]) {
      assert.strictEqual(await method(game, ctx({ fsApi, ...over })), 'unavailable', Object.keys(over)[0]);
    }
  });

  // ---- main.js: временные папки; TEMP уводим в сторону, чтобы игры не оказались «во временной папке» (CI на Windows) ----
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'gl-un-'));
  const envKeys = ['TEMP', 'TMP', 'TMPDIR', 'LOCALAPPDATA'];
  const saved = envKeys.map((k) => process.env[k]);
  for (const k of envKeys) process.env[k] = path.join(base, 'tmp');
  fs.mkdirSync(path.join(base, 'tmp'));
  const lib = path.join(base, 'Lib');
  const egs = path.join(base, 'epic', 'Game');
  fs.mkdirSync(path.join(egs, '.egstore'), { recursive: true });
  fs.mkdirSync(lib);
  fs.writeFileSync(path.join(egs, '.egstore', 'X.manifest'), '{"AppNameString":"e","LaunchExeString":"e.exe"}');
  fs.writeFileSync(path.join(egs, 'e.exe'), 'MZ');
  const GAMES = [
    { platform: 'steam', id: '1', title: 'S', installed: true, installPath: lib },
    { platform: 'epic', id: 'e', title: 'E', installed: true, source: 'egstore', installPath: egs, launch: { type: 'exe', path: path.join(egs, 'e.exe'), cwd: egs } },
  ];
  const withH = async (opts, fn) => {
    const h = createHarness({ libraryCache: { games: GAMES }, steamGames: [], platform: process.platform, ...opts });
    try { await h.ready(); await fn(h); } finally { await h.dispose(); }
  };

  const ipcUninstall = async (h, key, extra) => h.invoke('uninstall-game', { key, token: (await h.invoke('get-uninstall-plan', { key })).token, ...extra });
  try {
    await test('IPC: план и удаление через Steam, топмост снят; чужой отправитель отклоняется', () => withH({}, async (h) => {
      const plan = await h.invoke('get-uninstall-plan', { key: 'steam:1' });
      assert.deepStrictEqual(Object.keys(plan), ['ok', 'method', 'title', 'text', 'confirm', 'token']);
      assert.deepStrictEqual(h.shellCalls, []);
      h.winHandlers.focus(); h.winCalls.length = 0;
      const r = await h.invoke('uninstall-game', { key: 'steam:1', token: plan.token });
      assert.deepStrictEqual([r.ok, r.method], [true, 'steam']);
      assert.deepStrictEqual(h.shellCalls, [['openExternal', 'steam://uninstall/1']]);
      assert.deepStrictEqual(h.winCalls.filter((c) => c[0] === 'setAlwaysOnTop').map((c) => c[1]), [false]);
      await assert.rejects(h.invokeFrom('uninstall-game', { senderFrame: { url: 'https://example.com' } }, { key: 'steam:1' }), /отклон/);
    }));

    await test('IPC: ошибка открытия магазина - topmost возвращён', () => withH({ openExternal: async () => { throw new Error('x'); } }, async (h) => {
      h.winHandlers.focus(); h.winCalls.length = 0;
      assert.strictEqual((await ipcUninstall(h, 'steam:1')).code, 'FAILED');
      assert.deepStrictEqual(h.winCalls.filter((c) => c[0] === 'setAlwaysOnTop').map((c) => c[1]), [false, true]);
    }));

    await test('IPC: Epic без лаунчера уходит в Корзину', () => withH({}, async (h) => {
      const r = await ipcUninstall(h, 'epic:e');
      assert.strictEqual(r.ok, true, r.message);
      assert.strictEqual(h.shellCalls.filter((c) => c[0] === 'trashItem').length, 1);
    }));

    await test('IPC: get-storage без PowerShell отдаёт ошибку дисков и список игр', () => withH({ execFile: (f, a, o, cb) => cb(new Error('нет')) }, async (h) => {
      const s = await h.invoke('get-storage');
      assert.ok(s.drivesError);
      assert.deepStrictEqual(s.games.map((g) => g.key).sort(), ['epic:e', 'steam:1']);
      assert.strictEqual(await h.invoke('stop-storage'), true);
    }));

    await test('IPC (AC-3): путь, ссылка и метод из renderer игнорируются', () => withH({}, async (h) => {
      const evil = { key: 'steam:1', path: 'C:\\Windows', url: 'https://evil.example', method: 'trash', dir: base };
      assert.strictEqual((await ipcUninstall(h, 'steam:1', evil)).method, 'steam');
      assert.deepStrictEqual(h.shellCalls, [['openExternal', 'steam://uninstall/1']]);
      for (const bad of [undefined, 'steam:1', { key: ['steam:1'] }]) assert.strictEqual((await h.invoke('uninstall-game', bad)).ok, false);
      assert.strictEqual(h.shellCalls.length, 1);
    }));

    await test('IPC (AC-5): запущенную лаунчером игру удалить нельзя, после выхода можно', async () => {
      fs.writeFileSync(path.join(egs, 'e.exe'), 'MZ');
      let child;
      const spawn = () => { child = new (require('events'))(); child.unref = () => {}; process.nextTick(() => child.emit('spawn')); return child; };
      await withH({ spawn }, async (h) => {
        const started = await h.invoke('run', { key: 'epic:e', kind: 'launch' });
        assert.strictEqual(started.ok, true, started.message);
        for (const ch of ['get-uninstall-plan', 'uninstall-game']) assert.strictEqual((await h.invoke(ch, { key: 'epic:e' })).code, 'RUNNING', ch);
        assert.deepStrictEqual(h.shellCalls, []);
        child.emit('exit', 0, null);
        assert.strictEqual((await h.invoke('get-uninstall-plan', { key: 'epic:e' })).method, 'trash');
      });
    });

    await test('IPC: stderr PowerShell идёт в журнал, а не пользователю; личные папки берутся из app.getPath', async () => {
      const logged = [];
      const error = console.error;
      const execFile = (f, a, o, cb) => cb(null, '[{"DeviceID":"C:","Size":10,"FreeSpace":5}]', 'скрытое предупреждение');
      await withH({ execFile }, async (h) => {
        console.error = (...x) => logged.push(x.join(' '));
        try {
          const s = await h.invoke('get-storage');
          assert.strictEqual(s.drivesError, null);
          assert.ok(!JSON.stringify(s).includes('скрытое'));
        } finally { console.error = error; }
      });
      assert.ok(logged.some((l) => l.includes('скрытое предупреждение')), logged.join());
      const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
      assert.ok(/'documents', 'downloads', 'desktop', 'pictures', 'music', 'videos'/.test(main) && main.includes('process.env.OneDrive') && main.includes('getPersonalDirs: personalDirs'));
    });

    await test('IPC (AC-6): игра «ПК» после Корзины сама уходит из библиотеки', async () => {
      const { createWorld } = require('./helpers/pc-world');
      const tree = { 'D:\\': { Games: { A: { 'a.exe': 5 }, B: { 'b.exe': 1 } } } };
      const trashed = [];
      const w = createWorld({ tree, roots: ['D:\\Games'], execFile: (f, a, o, cb) => cb(null, programs()),
        trashItem: async (p) => { trashed.push(p); delete tree['D:\\'].Games.A; } });
      const realpath = fs.promises.realpath;
      fs.promises.realpath = async (p, o) => { if (!/^D:\\/.test(p)) return realpath(p, o); await fs.promises.lstat(p); return p; };
      const until = async (cond) => { const t = Date.now(); while (!(await cond())) { if (Date.now() - t > 4000) throw new Error('не дождались'); await new Promise((r) => setTimeout(r, 10)); } };
      const titles = async () => ((await w.h.invoke('get-state')).library || { games: [] }).games.filter((g) => g.platform === 'pc').map((g) => g.title).sort();
      try {
        await w.h.ready(); await w.h.invoke('scan');
        await until(async () => (await titles()).length === 2);
        const a = (await w.h.invoke('get-state')).library.games.find((g) => g.title === 'A');
        const r = await ipcUninstall(w.h, `pc:${a.id}`);
        assert.strictEqual(r.ok, true, r.message);
        assert.deepStrictEqual(trashed, ['D:\\Games\\A']);
        await until(async () => (await titles()).join() === 'B');
        assert.ok(!w.h.channel('library-updated').at(-1).games.some((g) => g.title === 'A'));
      } finally { fs.promises.realpath = realpath; await w.dispose(); }
    });
  } finally {
    envKeys.forEach((k, i) => { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i]; });
    fs.rmSync(base, { recursive: true, force: true });
  }

  console.log(`\n${passed} passed, ${failed} failed`);
})();
