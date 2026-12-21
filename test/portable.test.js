'use strict';
// Portable-сервис (src/portable.js): снятие Zone.Identifier только со своего файла, уборка старых папок распаковки.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const portable = require('../src/portable');

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('✓', name); } catch (e) { failed++; process.exitCode = 1; console.error('✗', name, '\n ', e); }
};
const tmps = [];
const mkTmp = (p) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); tmps.push(d); return d; };

// Файловая система «Windows с потоками»: Zone.Identifier хранится в словаре.
const mkFs = (streams, errors = {}) => ({
  readFileSync: (p) => { if (errors.read) throw Object.assign(new Error('x'), { code: errors.read }); if (!(p in streams)) throw Object.assign(new Error('no'), { code: 'ENOENT' }); return streams[p]; },
  unlinkSync: (p) => { if (errors.unlink) throw Object.assign(new Error('x'), { code: errors.unlink }); if (!(p in streams)) throw Object.assign(new Error('no'), { code: 'ENOENT' }); delete streams[p]; },
});
const F = 'D:\\Games\\GameLauncher-Portable-0.2.0.exe';
const Z = F + ':Zone.Identifier';

(async () => {
  await test('Zone.Identifier: состояние — помечен (ZoneId=3), не помечен, не Windows/не portable', () => {
    const w = { platform: 'win32' };
    assert.deepStrictEqual(portable.getUnblockState(F, { ...w, fsApi: mkFs({ [Z]: '[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://x\r\n' }) }), { supported: true, marked: true, zoneId: 3 });
    assert.deepStrictEqual(portable.getUnblockState(F, { ...w, fsApi: mkFs({ [Z]: '[ZoneTransfer]\r\nZoneId=2' }) }).zoneId, 2);
    assert.deepStrictEqual(portable.getUnblockState(F, { ...w, fsApi: mkFs({ [Z]: 'мусор' }) }), { supported: true, marked: true, zoneId: null });
    assert.deepStrictEqual(portable.getUnblockState(F, { ...w, fsApi: mkFs({}) }), { supported: true, marked: false, zoneId: null });
    assert.deepStrictEqual(portable.getUnblockState(F, { ...w, fsApi: mkFs({}, { read: 'EACCES' }) }), { supported: true, marked: true, zoneId: null }, 'ошибка чтения, не ENOENT: считаем помеченным');
    assert.deepStrictEqual(portable.getUnblockState(F, { platform: 'linux', fsApi: mkFs({ [Z]: 'ZoneId=3' }) }), { supported: false, marked: false, zoneId: null });
    for (const bad of [null, undefined, '', 5]) assert.strictEqual(portable.getUnblockState(bad, w).supported, false);
  });

  await test('Zone.Identifier: снятие удаляет только поток своего файла; ошибки — понятным текстом; не-Windows — отказ', () => {
    const s = { [Z]: 'ZoneId=3', [F]: 'EXE', 'D:\\Other.exe:Zone.Identifier': 'ZoneId=3' };
    const w = { platform: 'win32', fsApi: mkFs(s) };
    assert.deepStrictEqual(portable.unblockSelf(F, w), { ok: true });
    assert.ok(!(Z in s)); assert.strictEqual(s[F], 'EXE', 'сам файл не тронут'); assert.ok('D:\\Other.exe:Zone.Identifier' in s, 'чужие файлы не тронуты');
    assert.deepStrictEqual(portable.unblockSelf(F, w), { ok: true }, 'повторно — пометки уже нет');
    for (const code of ['EACCES', 'EPERM']) assert.match(portable.unblockSelf(F, { platform: 'win32', fsApi: mkFs({ [Z]: 'x' }, { unlink: code }) }).message, /Нет доступа/);
    const other = portable.unblockSelf(F, { platform: 'win32', fsApi: mkFs({ [Z]: 'x' }, { unlink: 'EIO' }) });
    assert.strictEqual(other.ok, false); assert.match(other.message, /Разблокировать/);
    assert.strictEqual(portable.unblockSelf(F, { platform: 'linux', fsApi: mkFs({ [Z]: 'x' }) }).ok, false);
    assert.strictEqual(portable.unblockSelf(null, { platform: 'win32' }).ok, false);
  });

  await test('Zone.Identifier: main не принимает путь из renderer (IPC без аргументов)', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
    assert.ok(/handle\('unblock-self', \(\) => portableLib\.unblockSelf\(PORTABLE_FILE\)\)/.test(src));
    assert.ok(/handle\('get-unblock-state', \(\) => portableLib\.getUnblockState\(PORTABLE_FILE\)\)/.test(src));
  });

  // ---- уборка %TEMP% ----
  const K = (c) => c.repeat(27);
  const mkUnpack = (root, name, { ageMin = 60, files = true } = {}) => {
    const d = path.join(root, name);
    fs.mkdirSync(path.join(d, 'resources'), { recursive: true });
    if (files) { fs.writeFileSync(path.join(d, 'Game Launcher.exe'), 'x'); fs.writeFileSync(path.join(d, 'resources', 'app.asar'), 'x'); }
    const t = new Date(Date.now() - ageMin * 60000); fs.utimesSync(d, t, t);
    return d;
  };

  await test('Уборка: удаляется только подходящая старая папка; текущая, молодая, чужая и без состава не трогаются', async () => {
    const root = mkTmp('gl-clean-');
    const old = mkUnpack(root, K('a'));
    const cur = mkUnpack(root, K('b'));
    const young = mkUnpack(root, K('c'), { ageMin: 1 });
    const noFiles = mkUnpack(root, K('d'), { files: false });
    const wrongName = mkUnpack(root, 'My Documents');
    const short = mkUnpack(root, 'a'.repeat(26));
    const file = path.join(root, K('e')); fs.writeFileSync(file, 'x');
    const r = await portable.cleanOldUnpackDirs({ tmpDir: root, execPath: path.join(cur, 'Game Launcher.exe') });
    assert.deepStrictEqual(r.removed, [K('a')]);
    assert.ok(!fs.existsSync(old)); assert.ok(!fs.existsSync(old + '.gl-old'));
    for (const d of [cur, young, noFiles, wrongName, short, file]) assert.ok(fs.existsSync(d), d);
  });

  await test('Уборка: все операции идут через переданный fsApi; app.asar там файл (в Electron-fs он выглядел бы каталогом)', async () => {
    const root = mkTmp('gl-clean-');
    const dir = path.join(root, K('q'));
    const used = new Set();
    const mkStat = (isDir) => ({ isDirectory: () => isDir, isFile: () => !isDir, isSymbolicLink: () => false, mtimeMs: Date.now() - 3600000 });
    const files = new Set([path.join(dir, 'Game Launcher.exe'), path.join(dir, 'resources', 'app.asar')]);
    const state = { dirs: new Set([dir]), rm: [] };
    const statFn = (n) => (p) => { used.add(n); if (state.dirs.has(p)) return mkStat(true); if (files.has(p)) return mkStat(false); throw Object.assign(new Error('no'), { code: 'ENOENT' }); };
    const fsApi = {
      readdirSync: () => { used.add('readdir'); return [K('q')]; },
      lstatSync: statFn('lstat'), statSync: statFn('stat'),
      existsSync: () => { used.add('exists'); return false; },
      renameSync: (a, b) => { used.add('rename'); state.dirs.delete(a); state.dirs.add(b); files.clear(); },
      promises: { rm: async (p) => { used.add('rm'); state.rm.push(p); } },
    };
    const r = await portable.cleanOldUnpackDirs({ tmpDir: root, execPath: '/nowhere/GL.exe', fsApi });
    assert.deepStrictEqual(r.removed, [K('q')]);
    assert.deepStrictEqual(state.rm, [dir + '.gl-old']);
    for (const op of ['readdir', 'lstat', 'stat', 'exists', 'rename', 'rm']) assert.ok(used.has(op), 'не через fsApi: ' + op);
  });

  await test('Уборка: если app.asar в fsApi выглядит каталогом (fs Electron) - папка не трогается', async () => {
    const root = mkTmp('gl-clean-');
    const dir = path.join(root, K('w'));
    const asarAsDir = { statSync: (p) => ({ isFile: () => !/app\.asar$/.test(p) }) };
    assert.strictEqual(portable.looksLikeUnpackDir(dir, asarAsDir), false);
    assert.strictEqual(portable.looksLikeUnpackDir(dir, { statSync: () => ({ isFile: () => true }) }), true);
  });

  await test('Уборка: неудачное переименование (занято) — папку не удаляем', async () => {
    const root = mkTmp('gl-clean-');
    const busy = mkUnpack(root, K('x'));
    const real = fs.renameSync;
    const fsApi = { ...fs, promises: fs.promises, renameSync: () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); } };
    const r = await portable.cleanOldUnpackDirs({ tmpDir: root, execPath: '/nowhere/GL.exe', fsApi });
    assert.deepStrictEqual(r.removed, []);
    assert.ok(fs.existsSync(path.join(busy, 'Game Launcher.exe')));
    assert.strictEqual(fs.renameSync, real);
  });

  await test('Уборка: не больше 5 папок за запуск; остатки *.gl-old добираются', async () => {
    const root = mkTmp('gl-clean-');
    for (const c of 'abcdefg') mkUnpack(root, K(c));
    let r = await portable.cleanOldUnpackDirs({ tmpDir: root, execPath: '/nowhere/GL.exe' });
    assert.strictEqual(r.removed.length, 5);
    r = await portable.cleanOldUnpackDirs({ tmpDir: root, execPath: '/nowhere/GL.exe' });
    assert.strictEqual(r.removed.length, 2);
    // остаток от прошлого сбоя (удаление упало после переименования)
    const left = mkUnpack(root, K('z') + '.gl-old');
    const young = path.join(root, K('y') + '.gl-old'); fs.mkdirSync(young);
    r = await portable.cleanOldUnpackDirs({ tmpDir: root, execPath: '/nowhere/GL.exe' });
    assert.deepStrictEqual(r.removed, [K('z') + '.gl-old']);
    assert.ok(fs.existsSync(young));
  });

  await test('Уборка: текущая папка не удаляется, даже если execPath лежит глубже; плохие входы не бросают', async () => {
    const root = mkTmp('gl-clean-');
    const cur = mkUnpack(root, K('q'));
    const r = await portable.cleanOldUnpackDirs({ tmpDir: root, execPath: path.join(cur, 'sub', 'x.exe') });
    assert.deepStrictEqual(r.removed, []); assert.ok(fs.existsSync(cur));
    assert.deepStrictEqual((await portable.cleanOldUnpackDirs({})).removed, []);
    assert.deepStrictEqual((await portable.cleanOldUnpackDirs({ tmpDir: path.join(root, 'нет'), execPath: 'x' })).removed, []);
  });

  await test('Уборка: символическая ссылка и *.gl-old без состава не трогаются (L1)', async () => {
    const root = mkTmp('gl-clean-');
    const target = mkTmp('gl-target-'); fs.writeFileSync(path.join(target, 'keep.txt'), 'x');
    const t = new Date(Date.now() - 3600000); fs.utimesSync(target, t, t);
    const link = path.join(root, K('l'));
    let linked = true;
    try { fs.symlinkSync(target, link, 'junction'); } catch (e) { linked = false; console.log(`  (ссылка не создана: ${e && e.code}; проверяется только «чужая *.gl-old»)`); }
    const alien = path.join(root, K('m') + '.gl-old'); fs.mkdirSync(alien); fs.writeFileSync(path.join(alien, 'doc.txt'), 'x'); fs.utimesSync(alien, t, t);
    const r = await portable.cleanOldUnpackDirs({ tmpDir: root, execPath: '/nowhere/GL.exe' });
    assert.deepStrictEqual(r.removed, []);
    assert.ok(fs.existsSync(path.join(target, 'keep.txt')), 'цель ссылки цела');
    assert.ok(fs.existsSync(path.join(alien, 'doc.txt')), 'чужая *.gl-old цела');
    // ссылка с составом внутри цели (как у настоящей папки) всё равно пропускается
    const real = mkUnpack(mkTmp('gl-real-'), K('n'));
    const link2 = path.join(root, K('o')); try { fs.symlinkSync(real, link2, 'junction'); } catch (e) { console.log(`  (пропущено: ссылка недоступна — ${e && e.code})`); return; }
    const r2 = await portable.cleanOldUnpackDirs({ tmpDir: root, execPath: '/nowhere/GL.exe' });
    assert.deepStrictEqual(r2.removed, []); assert.ok(fs.existsSync(path.join(real, 'Game Launcher.exe')));
  });

  // Настоящий NTFS-поток Zone.Identifier (только Windows): остальные тесты используют словарь вместо файловой системы.
  await test('Zone.Identifier на реальной NTFS: чтение, снятие, повторное снятие; файл цел (только Windows)', () => {
    if (process.platform !== 'win32') { console.log('  (пропущено: не Windows)'); return; }
    const d = mkTmp('gl-ads-'); const f = path.join(d, 'GL-Portable.exe'); fs.writeFileSync(f, 'EXE');
    try { fs.writeFileSync(f + ':Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\n'); } catch (e) { console.log(`  (пропущено: файловая система без потоков — ${e && e.code})`); return; }
    assert.deepStrictEqual(portable.getUnblockState(f), { supported: true, marked: true, zoneId: 3 });
    assert.deepStrictEqual(portable.unblockSelf(f), { ok: true });
    assert.deepStrictEqual(portable.getUnblockState(f), { supported: true, marked: false, zoneId: null });
    assert.deepStrictEqual(portable.unblockSelf(f), { ok: true }, 'повторно: пометки уже нет');
    assert.strictEqual(fs.readFileSync(f, 'utf8'), 'EXE', 'сам файл не тронут');
    assert.deepStrictEqual(portable.getUnblockState(path.join(d, 'нет.exe')), { supported: true, marked: false, zoneId: null }, 'файла нет — не помечен');
  });

  for (const d of tmps) fs.rmSync(d, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed (portable.test.js)`);
})().catch((e) => { console.error(e); process.exit(1); });
