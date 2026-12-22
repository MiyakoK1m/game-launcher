// Сервис «ПК»: очередь, правки, IPC (ADR 0004, задача A6) и проводка в настоящем main.js.
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createFakeFs } = require('./helpers/fake-fs');
const { createHarness } = require('./helpers/main-harness');
const { createPcService, AUTOSTART_SCAN_DELAY_MS } = require('../src/pc/service');
const store = require('../src/pc/store');
const actions = require('../src/actions');
const { writeFileAtomic } = require('../src/genres/cache');
const { normPath, gameId, manualId } = require('../src/scanners/folders');

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('✓', name); } catch (e) { failed++; process.exitCode = 1; console.error('✗', name, '\n ', e); }
};
const tmp = [];
const mkTmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'gl-pcs-')); tmp.push(d); return d; };
process.on('exit', () => { for (const d of tmp) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ } } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (cond, ms = 3000) => { const t = Date.now(); while (!cond()) { if (Date.now() - t > ms) throw new Error('не дождались'); await sleep(5); } };

const SYS = store.sysDirsFromEnv({ SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\Users\\u' }, { tmpdir: 'C:\\Temp' });
const DEFAULT_TREE = () => ({ 'D:\\Games': { Alpha: { 'alpha.exe': 5, 'other.exe': 9 }, Beta: { 'beta.exe': 1 } }, 'E:\\More': { Gamma: { 'g.exe': 1 } } });

function make(opts = {}) {
  const dir = opts.dir || mkTmp();
  const fsApi = opts.fsApi || createFakeFs(opts.tree || DEFAULT_TREE());
  const file = (n) => path.join(dir, n);
  if (opts.games) fs.writeFileSync(file('pc-games.json'), JSON.stringify(opts.games));
  const ev = { libs: [], folders: [], dialogs: [], icons: [], modal: 0 };
  const env = { platformLib: opts.platformLib === undefined ? { games: [], notes: [], scannedAt: 1 } : opts.platformLib, bigPicture: false, chosen: null };
  const svc = createPcService({
    fsApi, file, writeAtomic: writeFileAtomic, sysDirs: SYS,
    readJson: (n, def) => { try { return JSON.parse(fs.readFileSync(file(n), 'utf8')); } catch { return def; } },
    getPlatformLib: () => env.platformLib,
    dialog: { showOpenDialog: async (_w, o) => { ev.dialogs.push(o); return env.chosen ? { canceled: false, filePaths: [env.chosen] } : { canceled: true, filePaths: [] }; } },
    getWindow: () => null, beforeDialog: () => { ev.modal++; }, isBigPicture: () => env.bigPicture,
    onLibraryChanged: (l) => ev.libs.push(l), onFoldersChanged: (s) => ev.folders.push(s),
    onIcons: (l) => ev.icons.push(l), iconTimeoutMs: 30,
    getFileIcon: opts.getFileIcon || (async () => { throw new Error('нет значка'); }),
    autostart: opts.autostart, limits: opts.limits, now: opts.now,
  });
  svc.load();
  const ipc = new Map();
  svc.registerIpc((ch, fn) => ipc.set(ch, fn));
  const call = (ch, req) => Promise.resolve().then(() => ipc.get(ch)({}, req));
  const last = () => ev.libs[ev.libs.length - 1];
  const idle = () => until(() => ev.folders.length && !ev.folders[ev.folders.length - 1].scanning);
  return { svc, fsApi, env, ev, call, file, last, idle, dir };
}
const titles = (lib) => lib.games.map((g) => g.title);
const reads = (fsApi, dir) => fsApi.calls.filter(([op, p]) => op === 'readdir' && p.toLowerCase() === dir.toLowerCase()).length;
const saved = (h) => JSON.parse(fs.readFileSync(h.file('pc-games.json'), 'utf8'));
const addFolder = async (h, p) => { h.env.chosen = p; const r = await h.call('add-pc-folder'); if (r.ok) await h.idle(); return r; };

(async () => {
  await test('FS-1/FS-4: добавить папку - диалог только из main, путь из запроса игнорируется, поиск идёт в фоне', async () => {
    const h = make();
    h.env.chosen = 'D:\\Games';
    const r = await h.call('add-pc-folder', { path: 'C:\\evil' });
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(r.folders.folders.map((f) => [f.path, f.status]), [['D:\\Games', 'scanning']]);
    assert.deepStrictEqual(h.ev.dialogs[0].properties, ['openDirectory']);
    assert.strictEqual(h.ev.modal, 1);
    await h.idle();
    assert.deepStrictEqual(titles(h.last()), ['Alpha', 'Beta']);
    assert.deepStrictEqual(h.ev.folders.at(-1).folders, [{ path: 'D:\\Games', status: 'ok', found: 2 }]);
    assert.deepStrictEqual(saved(h).roots, ['D:\\Games']);
    assert.ok(JSON.parse(fs.readFileSync(h.file('pc-scan-cache.json'), 'utf8')).roots[normPath('D:\\Games')]);
  });

  await test('FS-5/FS-7: отмена, запрещённая папка, дубль, Big Picture', async () => {
    const h = make();
    assert.strictEqual((await h.call('add-pc-folder')).code, 'CANCELED');
    assert.strictEqual((await addFolder(h, 'C:\\Windows')).code, 'FORBIDDEN');
    assert.strictEqual((await addFolder(h, 'D:\\Games')).ok, true);
    assert.strictEqual((await addFolder(h, 'd:/games')).code, 'DUPLICATE');
    h.env.bigPicture = true;
    const n = h.ev.dialogs.length;
    assert.strictEqual((await h.call('add-pc-folder')).code, 'BIG_PICTURE');
    assert.strictEqual((await h.call('add-pc-exe')).code, 'BIG_PICTURE');
    assert.strictEqual(h.ev.dialogs.length, n, 'диалог поверх Big Picture не открывается');
  });

  await test('FS-2: удаление - только точная строка из списка; игры пропадают сразу, проход отменяется', async () => {
    const h = make({ games: { roots: ['D:\\Games', 'E:\\More'] } });
    h.fsApi.setHang('E:\\More');
    h.svc.compose(h.env.platformLib);
    h.svc.rescanAll();
    await until(() => h.ev.libs.length);
    assert.strictEqual((await h.call('remove-pc-folder', { path: 'd:\\games' })).code, 'INVALID');
    await assert.rejects(() => h.call('remove-pc-folder', { path: 5 }), /Некорректный/);
    await assert.rejects(() => h.call('remove-pc-folder'), /Некорректный/);
    let r = await h.call('remove-pc-folder', { path: 'D:\\Games' });
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(h.last().games, []);
    r = await h.call('remove-pc-folder', { path: 'E:\\More' });
    await h.idle();
    assert.deepStrictEqual(r.folders.folders, []);
    assert.deepStrictEqual(saved(h).roots, []);
    const ctx = h.svc.ctxForValidate();
    assert.deepStrictEqual([ctx.roots, ctx.manual], [[], []]);
  });

  await test('FS-44/FS-47/FS-49: сборка не ждёт папок; зависшая помечается «недоступна», остальные готовы; не больше 2 проходов', async () => {
    const h = make({ games: { roots: ['D:\\Games', 'E:\\More', 'F:\\Dead'] }, limits: { opTimeoutMs: 40, firstOpTimeoutMs: 40 } });
    h.fsApi.setHang('D:\\Games');
    const t0 = Date.now();
    h.svc.rescanAll();
    h.svc.compose(h.env.platformLib);
    assert.ok(Date.now() - t0 < 30, 'compose и rescanAll возвращаются сразу');
    await h.idle();
    const st = h.ev.folders.at(-1).folders.map((f) => [f.path, f.status, f.reason, f.found]);
    assert.deepStrictEqual(st, [['D:\\Games', 'unavailable', 'timeout', 0], ['E:\\More', 'ok', undefined, 1], ['F:\\Dead', 'unavailable', 'missing', 0]]);
    assert.deepStrictEqual(titles(h.last()), ['Gamma']);
    const probes = () => h.fsApi.calls.filter(([, p]) => p === 'D:\\Games').length;
    const before = probes();
    h.svc.rescanAll();
    await h.idle();
    assert.strictEqual(probes(), before, 'к диску с зависшим вызовом новых обращений нет');
  });

  await test('Повторный запрос во время прохода той же папки - один проход «после», не параллельный', async () => {
    const h = make({ games: { roots: ['D:\\Games'] }, autostart: true }); // значки (тоже обращения к ФС) - только через 60 с
    for (let i = 0; i < 3; i++) h.svc.rescanAll({ delayMs: 0 });
    await h.idle();
    assert.strictEqual(reads(h.fsApi, 'D:\\Games'), 2);
    assert.strictEqual(h.fsApi.maxInflight, 1);
  });

  await test('FS-45: при автозапуске первый проход не раньше 30 с после первого запроса; без папок таймеров нет', async () => {
    assert.strictEqual(AUTOSTART_SCAN_DELAY_MS, 30000);
    const waiting = make({ games: { roots: ['D:\\Games'] }, autostart: true });
    waiting.svc.rescanAll();
    await sleep(20);
    assert.strictEqual(waiting.fsApi.calls.length, 0, 'сразу не сканируем');
    waiting.svc.abortAll();
    let calls = 0;
    const h = make({ games: { roots: ['D:\\Games'] }, autostart: true, now: () => (calls++ ? 31000 - 20 : 1000) }); // до конца задержки 20 мс
    h.svc.rescanAll();
    assert.strictEqual(h.fsApi.calls.length, 0);
    await h.idle();
    assert.deepStrictEqual(titles(h.last()), ['Alpha', 'Beta']);
    const empty = make({ autostart: true });
    empty.svc.rescanAll();
    assert.deepStrictEqual([empty.ev.libs, empty.ev.folders], [[], []]);
  });

  await test('FS-18/19/24/27/28/29: кандидаты, выбор exe, переименование, скрытие и возврат; правки переживают перезапуск', async () => {
    const h = make();
    await addFolder(h, 'D:\\Games');
    const key = `pc:${gameId('D:\\Games', 'Alpha')}`;
    const list = await h.call('get-pc-candidates', { key });
    assert.deepStrictEqual(list.items.map((x) => [x.rel, x.current, x.auto]), [['alpha.exe', true, true], ['other.exe', false, false]]);
    assert.strictEqual((await h.call('set-pc-exe', { key, rel: '..\\x.exe' })).code, 'INVALID');
    assert.strictEqual((await h.call('set-pc-exe', { key, rel: 'other.exe' })).ok, true);
    assert.strictEqual(h.last().games[0].launch.path, 'D:\\Games\\Alpha\\other.exe');
    assert.deepStrictEqual(await h.call('rename-pc-game', { key, title: ' Моя ' }), { ok: true, title: 'Моя' });
    const again = make({ dir: h.dir });
    assert.deepStrictEqual(again.svc.compose(again.env.platformLib).games.map((g) => [g.title, g.launch.path]), [['Моя', 'D:\\Games\\Alpha\\other.exe'], ['Beta', 'D:\\Games\\Beta\\beta.exe']]);
    assert.deepStrictEqual(await h.call('rename-pc-game', { key, title: '' }), { ok: true, title: 'Alpha' });
    assert.strictEqual((await h.call('set-pc-exe', { key, rel: null })).ok, true);
    assert.strictEqual((await h.call('hide-pc-game', { key })).ok, true);
    assert.deepStrictEqual(titles(h.last()), ['Beta']);
    const id = key.slice(3);
    assert.deepStrictEqual(h.ev.folders.at(-1).hidden, [{ id, title: 'Alpha' }]);
    assert.strictEqual((await h.call('hide-pc-game', { key })).code, 'INVALID');
    h.svc.rescanAll();
    await h.idle();
    assert.deepStrictEqual(titles(h.last()), ['Beta'], 'после пересканирования не возвращается');
    assert.strictEqual((await h.call('unhide-pc-game', { id })).ok, true);
    assert.deepStrictEqual(titles(h.last()), ['Alpha', 'Beta']);
    assert.strictEqual((await h.call('unhide-pc-game', { id })).code, 'INVALID');
    for (const [ch, req] of [['set-pc-exe', { key: 'steam:1', rel: null }], ['rename-pc-game', { key, title: 5 }], ['get-pc-candidates', 'x'], ['unhide-pc-game', { id: '../x' }], ['hide-pc-game', {}]]) {
      await assert.rejects(() => h.call(ch, req), /Некорректный/, ch);
    }
  });

  await test('FS-50..54: ручная игра - сразу в библиотеке, дубль, не .exe, пропавший файл и диск, удаление', async () => {
    const tree = { 'C:\\': {}, 'F:\\': { Old: { Cool_Game: { bin: { 'x.exe': 3 }, 'x.lnk': 1 } } } };
    const h = make({ tree });
    const exe = 'F:\\Old\\Cool_Game\\bin\\x.exe';
    h.env.chosen = 'F:\\Old\\Cool_Game\\x.lnk';
    assert.strictEqual((await h.call('add-pc-exe')).code, 'NOT_EXE');
    h.env.chosen = 'F:\\Old\\none.exe';
    assert.strictEqual((await h.call('add-pc-exe')).code, 'NOT_EXE');
    h.env.chosen = exe;
    const r = await h.call('add-pc-exe');
    assert.deepStrictEqual(r, { ok: true, key: `pc:${manualId(exe)}` });
    assert.deepStrictEqual(h.ev.dialogs.at(-1).filters, [{ name: 'Программы', extensions: ['exe'] }]);
    assert.deepStrictEqual(titles(h.last()), ['Cool Game']);
    assert.strictEqual((await h.call('add-pc-exe')).code, 'DUPLICATE');
    assert.strictEqual((await h.call('set-pc-exe', { key: r.key, rel: null })).code, 'INVALID');
    assert.deepStrictEqual(await h.call('rename-pc-game', { key: r.key, title: 'Имя' }), { ok: true, title: 'Имя' });

    const statusAfterScan = async () => {
      h.svc.rescanAll();
      await sleep(30);
      return [(await h.call('get-pc-folders')).manual[0].status, titles(h.last())];
    };
    delete tree['F:\\'].Old.Cool_Game.bin['x.exe'];
    assert.deepStrictEqual(await statusAfterScan(), ['missing', []]);
    const drive = tree['F:\\'];
    delete tree['F:\\'];
    assert.deepStrictEqual(await statusAfterScan(), ['unavailable', []]);
    drive.Old.Cool_Game.bin['x.exe'] = 3;
    tree['F:\\'] = drive;
    assert.deepStrictEqual(await statusAfterScan(), ['ok', ['Имя']]);
    assert.strictEqual((await h.call('hide-pc-game', { key: r.key })).ok, true);
    assert.deepStrictEqual([h.last().games, saved(h).manual, saved(h).games], [[], [], {}]);
    assert.strictEqual(typeof drive.Old.Cool_Game.bin['x.exe'], 'number', 'файл не тронут');
  });

  await test('Файл pc-games.json нечитаем/повреждён: не затирается молча', async () => {
    const dir = mkTmp();
    fs.writeFileSync(path.join(dir, 'pc-games.json'), '{ обрыв');
    const h = make({ dir });
    assert.ok(fs.readdirSync(dir).some((n) => /^pc-games\.json\.bad-\d+$/.test(n)));
    assert.strictEqual((await addFolder(h, 'D:\\Games')).ok, true);
    const locked = mkTmp();
    fs.mkdirSync(path.join(locked, 'pc-games.json')); // чтение даёт EISDIR
    const l = make({ dir: locked });
    l.env.chosen = 'D:\\Games';
    await assert.rejects(() => l.call('add-pc-folder'), /Не удалось сохранить/);
    assert.deepStrictEqual(l.svc.roots(), []);
  });

  await test('FS-22: значки приходят событием после обхода, попадают в библиотеку и переживают перезапуск', async () => {
    const img = (s) => ({ isEmpty: () => false, toPNG: () => Buffer.from(s) });
    const h = make({ getFileIcon: async (p) => img(p), games: { roots: ['D:\\Games'] } });
    h.svc.rescanAll();
    await until(() => h.ev.icons.length);
    assert.deepStrictEqual(h.ev.icons[0].map((x) => x.key).sort(), ['Alpha', 'Beta'].map((n) => `pc:${gameId('D:\\Games', n)}`).sort());
    assert.ok(h.last().games.every((g) => g.icon.startsWith('data:image/png;base64,')), 'объекты библиотеки обновлены');
    const again = make({ dir: h.dir, getFileIcon: async () => { throw new Error('не должен вызываться'); } });
    assert.ok(again.svc.compose(again.env.platformLib).games.every((g) => g.icon));
  });

  // --- права на запуск ---
  // Настоящие файлы во временной папке; ссылка на каталог - junction (на Windows не требует прав администратора).
  const launchTree = () => {
    const base = fs.realpathSync(mkTmp());
    const put = (...p) => { const f = path.join(base, ...p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'MZ'); return f; };
    const link = (target, ...p) => {
      const l = path.join(base, ...p);
      fs.mkdirSync(path.dirname(l), { recursive: true });
      try { fs.symlinkSync(target, l, 'junction'); return l; } catch (e) { console.log(`  (пропущено: ссылка недоступна — ${e.code})`); return null; }
    };
    return { base, put, link };
  };
  const launch = (rec, ctx) => actions.validateAction(actions.pickAction([rec], { key: `pc:${rec.id}`, kind: 'launch' }), fs, { pc: ctx });
  const record = (exe, gameDir, root, manual = false) => ({
    platform: 'pc', id: 'd0000000000000001', installed: true, installPath: gameDir, launch: { type: 'exe', path: exe, cwd: path.dirname(exe) }, pc: { root, manual },
  });

  await test('Запуск: папка игры - ссылка наружу -> INVALID; выбранная папка-ссылка разрешена, запускается раскрытый путь', async () => {
    const t = launchTree();
    t.put('outside', 'game.exe');
    const root = path.join(t.base, 'Games');
    fs.mkdirSync(root);
    const gameDir = t.link(path.join(t.base, 'outside'), 'Games', 'A');
    if (!gameDir) return;
    assert.throws(() => launch(record(path.join(gameDir, 'game.exe'), gameDir, root), { roots: [root], manual: [] }), { code: 'INVALID' });
    const real = t.put('real', 'B', 'game.exe');
    const linked = t.link(path.join(t.base, 'real'), 'Linked');
    const viaLink = path.join(linked, 'B');
    assert.deepStrictEqual(launch(record(path.join(viaLink, 'game.exe'), viaLink, linked), { roots: [linked], manual: [] }), { type: 'exe', path: real, cwd: path.dirname(real) });
  });

  await test('Запуск ручной игры через ссылку: только если раскрытый путь проходит правила добавления', async () => {
    const t = launchTree();
    const real = t.put('real', 'game.exe');
    const linked = t.link(path.join(t.base, 'real'), 'Linked');
    if (!linked) return;
    const exe = path.join(linked, 'game.exe');
    const rec = record(exe, linked, null, true);
    const ctx = { roots: [], manual: [exe] };
    assert.throws(() => launch(rec, ctx), { code: 'INVALID' });
    assert.throws(() => launch(rec, { ...ctx, checkExe: () => false }), { code: 'INVALID' });
    const seen = [];
    assert.strictEqual(launch(rec, { ...ctx, checkExe: (p) => { seen.push(p); return true; } }).path, real);
    assert.deepStrictEqual(seen, [real]);
  });

  await test('Запуск: checkExe из сервиса отклоняет Windows и %TEMP%; зависший диск - без обращения к ФС', async () => {
    const h = make({ games: { roots: ['D:\\Games'] }, limits: { opTimeoutMs: 20, firstOpTimeoutMs: 20 } });
    const { checkExe } = h.svc.ctxForValidate();
    assert.deepStrictEqual(['C:\\Windows\\notepad.exe', 'C:\\Temp\\x.exe', 'D:\\Old\\game.exe'].map(checkExe), [false, false, true]);
    h.fsApi.setHang('D:\\Games');
    h.svc.rescanAll();
    await h.idle();
    assert.strictEqual(h.svc.ctxForValidate().isHung('D:\\Games\\A\\a.exe'), true);
    const t = launchTree();
    const exe = t.put('Games', 'A', 'a.exe');
    const root = path.join(t.base, 'Games');
    const never = () => assert.fail('обращение к зависшему диску');
    const action = actions.pickAction([record(exe, path.dirname(exe), root)], { key: 'pc:d0000000000000001', kind: 'launch' });
    assert.throws(() => actions.validateAction(action, { lstatSync: never, realpathSync: never }, { pc: { roots: [root], manual: [], isHung: () => true } }),
      (e) => e.code === 'NOT_FOUND' && /Диск недоступен/.test(e.message));
  });

  // --- настоящий main.js ---
  await test('main: раздутый кеш обхода не разбирается', async () => {
    const root = 'D:\\Games';
    const h = createHarness({
      platform: 'win32',
      userFiles: {
        'pc-games.json': { roots: [root] },
        'pc-scan-cache.json': { version: 1, pad: 'x'.repeat(16 * 1024 * 1024), roots: { [normPath(root)]: { status: 'ok', games: [{ rel: 'Alpha', cands: [{ rel: 'alpha.exe', size: 1, depth: 0 }] }] } } },
      },
    });
    try {
      await h.ready();
      const state = await h.invoke('get-state');
      assert.deepStrictEqual(((state.library && state.library.games) || []).filter((g) => g.platform === 'pc'), []);
    } finally { await h.dispose(); }
  });

  await test('main: игры «ПК» видны при старте из кеша (FS-44); после удаления папки run -> INVALID без spawn (FS-39)', async () => {
    const root = 'D:\\Games';
    const key = `pc:${gameId(root, 'Alpha')}`;
    const spawns = [];
    const h = createHarness({
      platform: 'win32', spawn: (...a) => { spawns.push(a); throw new Error('не должен вызываться'); },
      libraryCache: { games: [{ platform: 'steam', id: '1', title: 'S', installed: true }], notes: [], scannedAt: 1 },
      userFiles: {
        'pc-games.json': { roots: [root] },
        'pc-scan-cache.json': { version: 1, roots: { [normPath(root)]: { status: 'ok', games: [{ rel: 'Alpha', cands: [{ rel: 'alpha.exe', size: 1, depth: 0 }] }] } } },
      },
    });
    try {
      await h.ready();
      const state = await h.invoke('get-state');
      assert.deepStrictEqual(state.library.games.map((g) => `${g.platform}:${g.title}`), ['pc:Alpha', 'steam:S']);
      assert.strictEqual((await h.invoke('run', { key, kind: 'install' })).code, 'INVALID');
      assert.strictEqual((await h.invoke('run', { key, kind: 'launch' })).code, 'NOT_FOUND', 'файла нет на этой машине');
      assert.strictEqual((await h.invoke('remove-pc-folder', { path: root })).ok, true);
      assert.strictEqual((await h.invoke('run', { key, kind: 'launch' })).code, 'INVALID');
      assert.deepStrictEqual(spawns, []);
      assert.deepStrictEqual(h.channel('library-updated').at(-1).games.map((g) => g.platform), ['steam']);
      assert.ok(h.channel('pc-folders').length);
      await assert.rejects(() => h.invokeFrom('add-pc-folder', { sender: {} }), /отклонён/);
      const scanned = await h.invoke('scan');
      assert.deepStrictEqual(scanned.games, []);
    } finally { await h.dispose(); }
  });

  await test('main: в Big Picture диалог не открывается; в обычном режиме - открывается', async () => {
    const h = createHarness({ platform: 'win32' });
    try {
      await h.ready();
      await h.invoke('set-fullscreen', true);
      assert.strictEqual((await h.invoke('add-pc-folder')).code, 'BIG_PICTURE');
      await h.invoke('set-fullscreen', false);
      assert.strictEqual((await h.invoke('add-pc-exe')).code, 'CANCELED');
      assert.strictEqual(h.dialogCalls.length, 1);
    } finally { await h.dispose(); }
  });

  console.log(`\n${passed} passed, ${failed} failed (pc-service.test.js)`);
})();
