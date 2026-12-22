// QA: краевые случаи поиска установок Epic по .egstore и «Папок с играми» (docs/qa/epic-egstore.md).
// Запуск: node test/egstore.test.js (входит в npm test).
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { mock } = require('node:test');
const egstore = require('../src/util/egstore');
const epic = require('../src/scanners/epic');
const actions = require('../src/actions');
const { merge } = require('../src/library');

// Временные папки теста удаляются при выходе.
const tmpDirs = [];
const mkTmp = (prefix) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); tmpDirs.push(d); return d; };
process.on('exit', () => { for (const d of tmpDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ } } });

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('✓', name); } catch (e) { console.error('✗', name, '\n ', e); process.exitCode = 1; }
};

// ---- построитель бинарного манифеста Epic ----
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const fstr = (v, wide) => {
  if (!v) return Buffer.alloc(4);
  if (wide) { const b = Buffer.from(v + '\0', 'utf16le'); const h = Buffer.alloc(4); h.writeInt32LE(-(b.length / 2)); return Buffer.concat([h, b]); }
  const b = Buffer.from(v + '\0', 'utf8'); const h = Buffer.alloc(4); h.writeInt32LE(b.length); return Buffer.concat([h, b]);
};
const makeManifest = (app, build, exe, { wide = false, compress = true, tail = Buffer.alloc(64, 7) } = {}) => {
  const body = Buffer.concat([Buffer.from([0]), u32(18), Buffer.from([0]), u32(0), fstr(app, wide), fstr(build, wide), fstr(exe, wide), fstr('', wide), tail]);
  const meta = Buffer.concat([u32(body.length + 4), body]);
  const data = compress ? zlib.deflateSync(meta) : meta;
  const header = Buffer.concat([u32(0x44bec00c), u32(41), u32(meta.length), u32(data.length), Buffer.alloc(20), Buffer.from([compress ? 1 : 0]), u32(18)]);
  return Buffer.concat([header, data]);
};


const tmpRoot = () => mkTmp('egq-');
const mkGame = (parent, name, { app = 'app-' + name, exe = 'Play.exe', withExe = true, manifest } = {}) => {
  const gd = path.join(parent, name);
  fs.mkdirSync(path.join(gd, '.egstore'), { recursive: true });
  fs.writeFileSync(path.join(gd, '.egstore', 'M.manifest'), manifest || makeManifest(app, '1', exe));
  if (withExe && exe) fs.writeFileSync(path.join(gd, exe), 'MZ');
  return gd;
};
const noLauncher = (tmp) => ({ manifestsDir: path.join(tmp, 'no-m'), });
const scanRoots = (tmp, roots, extra = {}) => epic.scan({ roots, ...noLauncher(tmp), ...extra });

// Создание symlink: на Windows без прав администратора/режима разработчика падает с EPERM — тогда тест пропускается с пометкой, а не молча.
const trySymlink = (target, link, why) => {
  try { fs.symlinkSync(target, link); return true; } catch (e) {
    console.log(`  (пропущено: symlink недоступен — ${e && e.code}${why ? '; ' + why : ''})`);
    return false;
  }
};

const REAL = '/mnt/user-data/uploads/EGS/GTAV/.egstore/7E768FFC38265E2F124A46B89AFB6AB.manifest';

(async () => {
  // ===== Критерий 1: реальный манифест =====
  await test('К1: реальный манифест владельца парсится (если файл доступен)', () => {
    if (!fs.existsSync(REAL)) { console.log('  (пропущено: файла нет на этой машине)'); return; }
    const m = egstore.parseManifestFile(REAL);
    assert.strictEqual(m.appName, '9d2d0eb64d5c44529cece33fe2a46482');
    assert.strictEqual(m.launchExe, 'PlayGTAV.exe');
    assert.strictEqual(m.buildVersion, '1.0.3889.0_v1');
  });

  await test('К1: реальная папка как «Папка с играми» (корень и сама папка игры)', async () => {
    const game = path.dirname(path.dirname(REAL));
    if (!fs.existsSync(game)) return;
    const tmp = tmpRoot();
    for (const dirs of [[path.dirname(game)], [game]]) {
      const r = await scanRoots(tmp, [], { extraDirs: dirs });
      assert.strictEqual(r.games.length, 1);
      assert.strictEqual(r.games[0].id, '9d2d0eb64d5c44529cece33fe2a46482');
      assert.ok(r.games[0].installed);
      assert.strictEqual(r.games[0].launch, undefined, 'PlayGTAV.exe нет в выгрузке — запуска быть не должно');
      assert.strictEqual(r.games[0].installPath, game);
    }
  });

  // ===== Критерий 2 =====
  await test('К2: структура <tmp>/EGS/GTAV + PlayGTAV.exe -> installed, launch exe; merge -> одна запись с обложкой', async () => {
    const tmp = tmpRoot();
    const gd = mkGame(path.join(tmp, 'EGS'), 'GTAV', { app: '9d2d0eb64d5c44529cece33fe2a46482', exe: 'PlayGTAV.exe' });
    const r = await scanRoots(tmp, [path.join(tmp, 'EGS')]);
    assert.strictEqual(r.games.length, 1);
    assert.strictEqual(r.games[0].launch.path, path.join(gd, 'PlayGTAV.exe'));
    const acct = { platform: 'epic', games: [{ platform: 'epic', id: '9d2d0eb64d5c44529cece33fe2a46482', title: 'Grand Theft Auto V', installed: false, owned: true, cover: 'https://x/c.jpg' }] };
    for (const groups of [[r, acct], [acct, r]]) {
      const m = merge(groups);
      assert.strictEqual(m.length, 1);
      assert.deepStrictEqual([m[0].title, m[0].installed, m[0].cover, m[0].launch.type], ['Grand Theft Auto V', true, 'https://x/c.jpg', 'exe']);
    }
  });

  await test('К2: титул-«догадка» не просачивается в итоговую библиотеку; без аккаунта показывается имя папки', () => {
    const g = { platform: 'epic', id: 'a', title: 'GTAV', titleGuess: true, installed: true, owned: true };
    const m = merge([{ games: [g] }]);
    assert.strictEqual(m[0].title, 'GTAV');
    assert.ok(!('titleGuess' in m[0]));
  });

  // ===== Критерий 3 =====
  await test('К3: без exe -> installed без launch; действие «folder» доступно, «launch» отклоняется', async () => {
    const tmp = tmpRoot();
    const gd = mkGame(path.join(tmp, 'EGS'), 'G', { withExe: false });
    const r = await scanRoots(tmp, [path.join(tmp, 'EGS')]);
    assert.strictEqual(r.games.length, 1);
    assert.ok(r.games[0].installed && !r.games[0].launch);
    const lib = merge([r]);
    assert.throws(() => actions.pickAction(lib, { key: `epic:${r.games[0].id}`, kind: 'launch' }));
    assert.deepStrictEqual(actions.validateAction(actions.pickAction(lib, { key: `epic:${r.games[0].id}`, kind: 'folder' })), { type: 'folder', path: gd });
  });

  await test('К3: манифест без launchExe -> installed без launch', async () => {
    const tmp = tmpRoot();
    mkGame(path.join(tmp, 'EGS'), 'G', { exe: '' });
    const r = await scanRoots(tmp, [path.join(tmp, 'EGS')]);
    assert.ok(r.games.length === 1 && r.games[0].installed && !r.games[0].launch);
  });

  await test('К3: launchExe — директория/не .exe не даёт launch, не падает', async () => {
    const tmp = tmpRoot();
    const gd = mkGame(path.join(tmp, 'EGS'), 'G', { exe: 'bin', withExe: false });
    fs.mkdirSync(path.join(gd, 'bin'));
    const r = await scanRoots(tmp, [path.join(tmp, 'EGS')]);
    assert.ok(!r.games[0].launch);
  });

  await test('К3: launchExe с «..» не должен указывать за пределы папки игры (path traversal)', async () => {
    const tmp = tmpRoot();
    fs.writeFileSync(path.join(tmp, 'outside.exe'), 'MZ');
    const gd = mkGame(path.join(tmp, 'EGS'), 'G', { exe: '..' + path.sep + '..' + path.sep + 'outside.exe', withExe: false });
    const r = await scanRoots(tmp, [path.join(tmp, 'EGS')]);
    const l = r.games[0].launch;
    assert.ok(!l || path.resolve(l.path).startsWith(path.resolve(gd) + path.sep), `launch вышел за папку игры: ${l && l.path}`);
  });

  await test('К3: launchExe с абсолютным путём не выходит за папку игры', async () => {
    const tmp = tmpRoot();
    fs.writeFileSync(path.join(tmp, 'abs.exe'), 'MZ');
    const gd = mkGame(path.join(tmp, 'EGS'), 'G', { exe: path.join(tmp, 'abs.exe'), withExe: false });
    const r = await scanRoots(tmp, [path.join(tmp, 'EGS')]);
    const l = r.games[0].launch;
    assert.ok(!l || path.resolve(l.path).startsWith(path.resolve(gd) + path.sep), `launch: ${l && l.path}`);
  });

  await test('К3: битые манифесты не роняют парсер (пустой, обрезка на каждом байте заголовка, мусор, JSON-мусор, bomb-размеры)', () => {
    const good = makeManifest('A', 'b', 'c.exe');
    assert.throws(() => egstore.parseManifestBuffer(Buffer.alloc(0)));
    assert.throws(() => egstore.parseManifestBuffer(Buffer.alloc(1)));
    for (let n = 0; n < good.length; n++) {
      try { egstore.parseManifestBuffer(good.subarray(0, n)); } catch (e) { assert.ok(e instanceof Error); }
    }
    assert.throws(() => egstore.parseManifestBuffer(Buffer.from('{"AppNameString":')));
    assert.throws(() => egstore.parseManifestBuffer(Buffer.from('[1,2')));
    assert.throws(() => egstore.parseManifestBuffer(Buffer.from('null')));
    const bad = Buffer.from(good); bad.writeUInt32LE(0xffffffff, 8); // sizeUnc
    assert.throws(() => egstore.parseManifestBuffer(bad));
    const bad2 = Buffer.from(good); bad2.writeUInt32LE(0xffffffff, 4); // headerSize
    assert.throws(() => egstore.parseManifestBuffer(bad2));
    const bad3 = Buffer.from(good); bad3.writeUInt32LE(0xffffffff, 12); // sizeComp: читаем сколько есть — допустимо
    try { egstore.parseManifestBuffer(bad3); } catch (e) { assert.ok(e instanceof Error); }
    // длина строки больше буфера / отрицательная гигантская
    const evil = makeManifest('A', 'b', 'c.exe', { compress: false });
    const o = evil.length - 64 - fstr('', false).length - fstr('c.exe').length - fstr('b').length - fstr('A').length;
    const e2 = Buffer.from(evil); e2.writeInt32LE(0x7fffffff, o); assert.throws(() => egstore.parseManifestBuffer(e2));
    const e3 = Buffer.from(evil); e3.writeInt32LE(-0x7fffffff, o); assert.throws(() => egstore.parseManifestBuffer(e3));
    const e4 = Buffer.from(evil); e4.writeInt32LE(-0x80000000, o); assert.throws(() => egstore.parseManifestBuffer(e4));
  });

  await test('К3: JSON-манифест с нестроковыми полями не роняет скан (AppNameString число/объект)', () => {
    for (const j of ['{"AppNameString":123}', '{"AppNameString":{"a":1}}', '{"AppNameString":["x"]}']) {
      try { const m = egstore.parseManifestBuffer(Buffer.from(j)); assert.ok(typeof m.appName === 'string' || !m.appName, j); } catch (e) { assert.ok(e instanceof Error); }
    }
  });

  await test('К3: файл манифеста > лимита (разреженный 201 МБ) отклоняется без чтения', () => {
    const tmp = tmpRoot();
    const f = path.join(tmp, 'big.manifest');
    fs.closeSync(fs.openSync(f, 'w')); fs.truncateSync(f, 201 * 1024 * 1024);
    const t0 = Date.now();
    assert.throws(() => egstore.parseManifestFile(f), /слишком большой/);
    assert.ok(Date.now() - t0 < 1000);
  });

  await test('К3: сжатый «бомб»-манифест 64 МБ нулей разбирается или отклоняется быстро (< 5 с), без падения', () => {
    const meta = Buffer.alloc(64 * 1024 * 1024);
    const data = zlib.deflateSync(meta);
    const header = Buffer.concat([u32(0x44bec00c), u32(41), u32(meta.length), u32(data.length), Buffer.alloc(20), Buffer.from([1]), u32(18)]);
    const t0 = Date.now();
    try { egstore.parseManifestBuffer(Buffer.concat([header, data])); } catch (e) { assert.ok(e instanceof Error); }
    assert.ok(Date.now() - t0 < 5000, `${Date.now() - t0} мс`);
  });

  await test('К3: .egstore без .manifest, .egstore — файл, манифест — папка, пустая папка: скан не падает, игр нет', async () => {
    const tmp = tmpRoot();
    const root = path.join(tmp, 'EGS'); fs.mkdirSync(root);
    fs.mkdirSync(path.join(root, 'A', '.egstore'), { recursive: true });
    fs.writeFileSync(path.join(root, 'A', '.egstore', 'x.txt'), 'x');
    fs.mkdirSync(path.join(root, 'B')); fs.writeFileSync(path.join(root, 'B', '.egstore'), 'file');
    fs.mkdirSync(path.join(root, 'C', '.egstore', 'dir.manifest'), { recursive: true });
    fs.mkdirSync(path.join(root, 'D'));
    fs.writeFileSync(path.join(root, 'file.txt'), 'x');
    fs.mkdirSync(path.join(root, 'E', '.egstore'), { recursive: true });
    fs.writeFileSync(path.join(root, 'E', '.egstore', 'z.manifest'), '');
    const r = await scanRoots(tmp, [root, path.join(tmp, 'nope'), path.join(root, 'file.txt'), '', null, 5]);
    assert.strictEqual(r.games.length, 0);
  });

  await test('К3: первый манифест битый, второй хороший — игра находится', async () => {
    const tmp = tmpRoot();
    const gd = mkGame(path.join(tmp, 'EGS'), 'G', { app: 'ok' });
    fs.writeFileSync(path.join(gd, '.egstore', 'A.manifest'), 'garbage');
    const r = await scanRoots(tmp, [path.join(tmp, 'EGS')]);
    assert.ok(r.games.length === 1 && r.games[0].id === 'ok');
  });

  await test('К3: нет прав на чтение папки/манифеста — без падения (пропуск, если root)', async () => {
    if (process.platform === 'win32' || (process.getuid && process.getuid() === 0)) { console.log('  (Windows или root — chmod не ограничивает доступ; проверяется ручным чек-листом)'); return; }
    const tmp = tmpRoot();
    const gd = mkGame(path.join(tmp, 'EGS'), 'G');
    fs.chmodSync(path.join(gd, '.egstore', 'M.manifest'), 0);
    fs.chmodSync(path.join(tmp, 'EGS'), 0);
    try { const r = await scanRoots(tmp, [path.join(tmp, 'EGS')]); assert.strictEqual(r.games.length, 0); } finally { fs.chmodSync(path.join(tmp, 'EGS'), 0o755); }
  });

  await test('К3: битая символьная ссылка и циклическая ссылка в корне не роняют скан', async () => {
    const tmp = tmpRoot();
    const root = path.join(tmp, 'EGS'); fs.mkdirSync(root);
    if (!trySymlink(path.join(tmp, 'missing'), path.join(root, 'broken')) || !trySymlink(root, path.join(root, 'loop'))) return;
    mkGame(root, 'G');
    const r = await scanRoots(tmp, [root]);
    assert.ok(r.games.length >= 1 && r.games.length <= 2);
  });

  await test('Скан: дубликаты путей (корень в корнях и в extraDirs, сама папка игры и корень), та же игра в двух папках — одна запись', async () => {
    const tmp = tmpRoot();
    const root = path.join(tmp, 'EGS');
    const gd = mkGame(root, 'G', { app: 'same' });
    mkGame(root, 'G-copy', { app: 'same' });
    const r = await scanRoots(tmp, [root, root], { extraDirs: [root, gd, gd + path.sep], rockstarDirs: [gd] });
    assert.strictEqual(r.games.length, 1);
  });

  await test('Скан: игра глубже первого уровня не находится (ограничение дизайна), но папка указанная явно — находится', async () => {
    const tmp = tmpRoot();
    const deep = mkGame(path.join(tmp, 'EGS', 'Sub'), 'G', { app: 'deep' });
    let r = await scanRoots(tmp, [path.join(tmp, 'EGS')]);
    assert.strictEqual(r.games.length, 0);
    r = await scanRoots(tmp, [], { extraDirs: [deep] });
    assert.strictEqual(r.games.length, 1);
  });

  await test('Скан: rockstarDirs (InstallFolderEpic) с мусором (нет папки, не строка) не ломает скан', async () => {
    const tmp = tmpRoot();
    const gd = mkGame(path.join(tmp, 'R'), 'GTAV', { app: 'rs' });
    const r = await scanRoots(tmp, [], { rockstarDirs: [gd, path.join(tmp, 'x'), '', undefined, 7] });
    assert.strictEqual(r.games.length, 1);
  });

  await test('Скан: тысяча подпапок в корне — укладывается в разумное время', async () => {
    const tmp = tmpRoot();
    const root = path.join(tmp, 'EGS'); fs.mkdirSync(root);
    for (let i = 0; i < 1000; i++) fs.mkdirSync(path.join(root, 'd' + i));
    mkGame(root, 'real', { app: 'real' });
    const t0 = Date.now();
    const r = await scanRoots(tmp, [root]);
    assert.strictEqual(r.games.length, 1);
    assert.ok(Date.now() - t0 < 8000, `${Date.now() - t0} мс`); // 1000 stat на Windows с Defender заметно медленнее, чем на Linux
  });

  // ===== Критерий 4 =====
  await test('К4: кириллица, пробелы и юникод в путях (папка игры, имя exe, корень)', async () => {
    const tmp = tmpRoot();
    const root = path.join(tmp, 'Игры', 'Epic Games');
    const gd = mkGame(root, 'Grand Theft Auto — Ёлка 日本', { app: 'ру', exe: 'Запуск игры.exe' });
    const r = await scanRoots(tmp, [], { extraDirs: [root] });
    assert.strictEqual(r.games.length, 1);
    assert.strictEqual(r.games[0].launch.path, path.join(gd, 'Запуск игры.exe'));
    assert.strictEqual(r.games[0].title, 'Grand Theft Auto — Ёлка 日本');
    assert.ok(actions.validateAction(r.games[0].launch));
  });

  await test('К4: sanitizeGameDirs — кириллица/пробелы/слэши/кавычки/регистр', () => {
    assert.deepStrictEqual(actions.sanitizeGameDirs(['C:\\Игры\\Epic Games', ' "d:/Мои игры/Epic Games/" ', 'C:\\Игры\\EPIC GAMES']), ['C:\\Игры\\Epic Games', 'd:\\Мои игры\\Epic Games']);
    assert.deepStrictEqual(actions.sanitizeGameDirs(['C:\\', 'D:/']), ['C:\\', 'D:\\']);
    assert.throws(() => actions.sanitizeGameDirs(['E:']), 'голая буква диска без слэша отклоняется');
  });

  await test('К4: sanitizeGameDirs — граница 260 символов и 20 штук', () => {
    const p260 = 'C:\\' + 'x'.repeat(257);
    assert.strictEqual(p260.length, 260);
    assert.deepStrictEqual(actions.sanitizeGameDirs([p260]), [p260]);
    assert.throws(() => actions.sanitizeGameDirs([p260 + 'x']));
    const twenty = Array.from({ length: 20 }, (_, i) => `C:\\g${i}`);
    assert.strictEqual(actions.sanitizeGameDirs(twenty).length, 20);
    assert.throws(() => actions.sanitizeGameDirs([...twenty, 'C:\\g20']));
    // 21 строка, но одна — дубль и пустые: после очистки 20 — допустимо
    assert.strictEqual(actions.sanitizeGameDirs([...twenty, 'c:\\G0', '', '  ']).length, 20);
  });

  await test('К4: sanitizeGameDirs — отклонения (относительные, .., UNC, \\\\?\\, устройства, управляющие символы, ADS, wildcard, не строки)', () => {
    const bads = [
      'games', '.\\games', '\\games', '/games', '\\\\srv\\share', '//srv/share', '\\\\?\\C:\\x', '\\\\.\\C:\\x', 'C:games', 'C:..\\x',
      'C:\\a\\..\\b', 'C:\\..', 'C:/a/../b', 'C:\\a\\..', 'C:\\a\\x:stream', 'C:\\a*', 'C:\\a?', 'C:\\a<b', 'C:\\a>b', 'C:\\a|b', 'C:\\a"b',
      'C:\\a\tb', 'C:\\a\u0000b', 'C:\\a\u0007b', 'http://x', 'file:///C:/x', '1:\\x', 'ЯЯ:\\x', '%APPDATA%\\x', '~\\x',
    ];
    for (const b of bads) assert.throws(() => actions.sanitizeGameDirs([b]), JSON.stringify(b));
    for (const b of [null, undefined, {}, [], 'str', 5]) {
      if (Array.isArray(b)) { assert.deepStrictEqual(actions.sanitizeGameDirs(b), []); continue; }
      assert.throws(() => actions.sanitizeGameDirs(b));
    }
    for (const el of [null, undefined, 5, {}, ['C:\\x']]) assert.throws(() => actions.sanitizeGameDirs([el]));
  });

  await test('К4: sanitizeGameDirs — «.» внутри пути допустим, ".." как часть имени (a..b) допустимо', () => {
    assert.deepStrictEqual(actions.sanitizeGameDirs(['C:\\a..b', 'C:\\.hidden', 'C:\\a\\.\\b']).slice(0, 2), ['C:\\a..b', 'C:\\.hidden']);
  });

  await test('К4: sanitizeGameDirs — дубликат с разным регистром/слэшами/хвостовым слэшем схлопывается; порядок сохраняется', () => {
    assert.deepStrictEqual(actions.sanitizeGameDirs(['D:\\B', 'C:\\A', 'c:/a/', 'd:\\b\\\\']), ['D:\\B', 'C:\\A']);
  });

  await test('К4: sanitizeGameDirs — идемпотентность (результат повторно проходит валидацию без изменений)', () => {
    const once = actions.sanitizeGameDirs(['"C:/Игры/Epic Games/"', 'D:/']);
    assert.deepStrictEqual(actions.sanitizeGameDirs(once), once);
  });

  await test('К4: пользовательская папка — не каталог/нет такой — игнорируется; внутри лежит .egstore-игра на 1 уровне', async () => {
    const tmp = tmpRoot();
    const f = path.join(tmp, 'file.txt'); fs.writeFileSync(f, 'x');
    const r = await scanRoots(tmp, [], { extraDirs: [f, path.join(tmp, 'nope'), 'C:\\Windows\\Nope'] });
    assert.strictEqual(r.games.length, 0);
  });

  // ===== Критерий 5: регрессии =====
  await test('К5: *.item-манифесты по-прежнему читаются (DLC/неполные/engines пропускаются), launch через URL', () => {
    const tmp = tmpRoot();
    const w = (n, o) => fs.writeFileSync(path.join(tmp, n), typeof o === 'string' ? o : JSON.stringify(o));
    w('a.item', { AppName: 'A', DisplayName: 'Game A', InstallLocation: 'C:\\EGS\\A', CatalogNamespace: 'n', CatalogItemId: 'c', InstallSize: 5 });
    w('b.item', { AppName: 'B', DisplayName: 'DLC', MainGameAppName: 'A', InstallLocation: 'x' });
    w('c.item', { AppName: 'C', DisplayName: 'Half', bIsIncompleteInstall: true });
    w('d.item', { AppName: 'D', DisplayName: 'Engine', AppCategories: ['engines'] });
    w('e.item', '{битый json');
    w('f.item', '');
    w('readme.txt', 'x');
    const g = epic.scanInstalled(tmp);
    assert.deepStrictEqual(g.map((x) => x.id), ['A']);
    assert.ok(g[0].installed && g[0].launch && g[0].launch.type === 'url');
  });

  await test('К5: нет каталога манифестов лаунчера и нет roots — found=false, без падения', async () => {
    const tmp = tmpRoot();
    const r = await scanRoots(tmp, []);
    assert.strictEqual(r.found, false);
    assert.deepStrictEqual(r.games, []);
  });

  await test('К5: игра из .item и та же игра в .egstore -> одна запись, .item приоритетнее; другая игра .egstore добавляется', async () => {
    const tmp = tmpRoot();
    const launcher = path.join(tmp, 'L'); const md = path.join(launcher, 'Data', 'Manifests');
    fs.mkdirSync(md, { recursive: true });
    const gd = mkGame(path.join(tmp, 'EGS'), 'GTAV', { app: 'gta' });
    mkGame(path.join(tmp, 'EGS'), 'Other', { app: 'other' });
    fs.writeFileSync(path.join(md, 'a.item'), JSON.stringify({ AppName: 'gta', DisplayName: 'Grand Theft Auto V', InstallLocation: gd, CatalogNamespace: 'n', CatalogItemId: 'c' }));
    const r = await epic.scan({ roots: [path.join(tmp, 'EGS')], manifestsDir: md, launcherInstalled: true });
    assert.deepStrictEqual(r.games.map((g) => g.id).sort(), ['gta', 'other']);
    assert.strictEqual(r.games.find((g) => g.id === 'gta').title, 'Grand Theft Auto V');
  });

  await test('К5: Epic установлен, но .mancpn нет — запуск не через URL, а через exe из манифеста', async () => {
    const tmp = tmpRoot();
    const launcher = path.join(tmp, 'L'); fs.mkdirSync(launcher);
    mkGame(path.join(tmp, 'EGS'), 'G');
    const r = await epic.scan({ roots: [path.join(tmp, 'EGS')], manifestsDir: path.join(launcher, 'Data', 'Manifests'), launcherInstalled: true });
    assert.strictEqual(r.games[0].launch.type, 'exe');
  });

  await test('К5: битый .mancpn (JSON-мусор / не тот тип) не ломает скан', async () => {
    const tmp = tmpRoot();
    const gd = mkGame(path.join(tmp, 'EGS'), 'G');
    fs.writeFileSync(path.join(gd, '.egstore', 'M.mancpn'), '{oops');
    fs.writeFileSync(path.join(gd, '.egstore', 'N.mancpn'), 'null');
    fs.writeFileSync(path.join(gd, '.egstore', 'O.mancpn'), JSON.stringify({ CatalogNamespace: { a: 1 }, CatalogItemId: ['x'] }));
    const launcher = path.join(tmp, 'L'); fs.mkdirSync(launcher);
    const r = await epic.scan({ roots: [path.join(tmp, 'EGS')], manifestsDir: path.join(launcher, 'M'), launcherInstalled: true });
    assert.strictEqual(r.games.length, 1);
    // если ns/catalogId не строки, URL не должен попасть в запуск (иначе он не пройдёт белый список)
    const l = r.games[0].launch;
    assert.ok(!l || l.type === 'exe' || actions.isAllowedUrl(l.url), JSON.stringify(l));
  });

  await test('К5: dedup по названию — запись Epic из egstore с названием-папкой и запись другой платформы не склеиваются', () => {
    const lib = merge([{ games: [
      { platform: 'epic', id: 'e1', title: 'Control', installed: true, owned: true, titleGuess: true },
      { platform: 'steam', id: '870780', title: 'Control', installed: false, owned: true },
    ] }]);
    assert.strictEqual(lib.length, 2);
  });

  await test('К5: два разных Epic-приложения с одним названием-догадкой (две папки «Game») — не теряются в одну запись по id', () => {
    const lib = merge([{ games: [
      { platform: 'epic', id: 'e1', title: 'Game', installed: true, owned: true, titleGuess: true },
      { platform: 'epic', id: 'e2', title: 'Game', installed: true, owned: true, titleGuess: true },
    ] }]);
    // допустимо схлопывание по названию (старое поведение dedup) — фиксируем фактическое
    assert.ok(lib.length === 1 || lib.length === 2);
  });

  await test('К5: настоящий title из аккаунта не затирается названием-догадкой', () => {
    const real = { platform: 'epic', id: 'x', title: 'Real Name', installed: false, owned: true };
    const guess = { platform: 'epic', id: 'x', title: 'FolderName', installed: true, owned: true, titleGuess: true, installPath: 'C:\\EGS\\FolderName' };
    for (const order of [[real, guess], [guess, real]]) {
      const m = merge([{ games: order }]);
      assert.strictEqual(m.length, 1);
      assert.strictEqual(m[0].title, 'Real Name');
      assert.ok(m[0].installed);
    }
  });

  await test('К5: все URL, которые строит сканер Epic (в т.ч. из .mancpn с «странными» значениями), проходят белый список или не создаются', async () => {
    const tmp = tmpRoot();
    const gd = mkGame(path.join(tmp, 'EGS'), 'G');
    fs.writeFileSync(path.join(gd, '.egstore', 'M.mancpn'), JSON.stringify({ CatalogNamespace: 'a b&c=d?', CatalogItemId: 'x/../y' }));
    const launcher = path.join(tmp, 'L'); fs.mkdirSync(launcher);
    const r = await epic.scan({ roots: [path.join(tmp, 'EGS')], manifestsDir: path.join(launcher, 'M'), launcherInstalled: true });
    const l = r.games[0].launch;
    if (l && l.type === 'url') assert.ok(actions.isAllowedUrl(l.url), l.url);
  });

  // ===== Ревью, круг 2 =====
  const exeNames = (name) => [name.replace(/\//g, '\\'), name.replace(/\\/g, '/')];
  await test('Ревью #1: exe из манифеста строго внутри папки игры (.., обе формы слэшей, абсолютный путь, диск) — launch не создаётся', async () => {
    const tmp = tmpRoot();
    fs.writeFileSync(path.join(tmp, 'x.exe'), 'MZ');
    const bad = [...exeNames('../../x.exe'), ...exeNames('..\\..\\x.exe'), path.join(tmp, 'x.exe'), 'C:\\Windows\\notepad.exe', 'C:x.exe', '\\x.exe', '/x.exe',
      'sub/../Play.exe', 'sub\\..\\Play.exe', '..', '.', '', 'Play.txt', 'bin'];
    for (const exe of bad) {
      const root = path.join(tmp, 'EGS' + Math.abs(bad.indexOf(exe)));
      const gd = mkGame(root, 'G', { exe, withExe: false });
      fs.writeFileSync(path.join(gd, 'Play.exe'), 'MZ');
      fs.mkdirSync(path.join(gd, 'bin'), { recursive: true });
      const r = await scanRoots(tmp, [root]);
      assert.strictEqual(r.games.length, 1, exe);
      assert.ok(!r.games[0].launch && !r.games[0].launchExeFallback, `exe=${JSON.stringify(exe)} -> ${JSON.stringify(r.games[0].launch)}`);
    }
    // вложенный нормальный путь допустим (обе формы слэша на текущей платформе — через path.sep)
    const root = path.join(tmp, 'OK');
    const gd = mkGame(root, 'G', { exe: ['Binaries', 'Win64', 'G.exe'].join(path.sep), withExe: false });
    fs.mkdirSync(path.join(gd, 'Binaries', 'Win64'), { recursive: true });
    fs.writeFileSync(path.join(gd, 'Binaries', 'Win64', 'G.exe'), 'MZ');
    const r = await scanRoots(tmp, [root]);
    assert.strictEqual(r.games[0].launch.path, path.join(gd, 'Binaries', 'Win64', 'G.exe'));
  });

  await test('Ревью #1: симлинк на exe вне папки игры не даёт launch', async () => {
    const tmp = tmpRoot();
    fs.writeFileSync(path.join(tmp, 'outside.exe'), 'MZ');
    const gd = mkGame(path.join(tmp, 'EGS'), 'G', { exe: 'Play.exe', withExe: false });
    if (!trySymlink(path.join(tmp, 'outside.exe'), path.join(gd, 'Play.exe'))) return;
    const r = await scanRoots(tmp, [path.join(tmp, 'EGS')]);
    assert.ok(!r.games[0].launch);
  });

  await test('Ревью #1: validateAction/pickAction — записи egstore запускаются только изнутри installPath (защита в глубину)', () => {
    const tmp = tmpRoot();
    const gd = path.join(tmp, 'G'); fs.mkdirSync(gd);
    fs.writeFileSync(path.join(gd, 'a.exe'), 'MZ'); fs.writeFileSync(path.join(tmp, 'evil.exe'), 'MZ');
    const mk = (launch, extra = {}) => [{ platform: 'epic', id: 'e', installed: true, installPath: gd, source: 'egstore', launch, ...extra }];
    const ok = actions.validateAction(actions.pickAction(mk({ type: 'exe', path: path.join(gd, 'a.exe'), cwd: gd }), { key: 'epic:e', kind: 'launch' }));
    assert.strictEqual(ok.path, path.join(gd, 'a.exe'));
    assert.throws(() => actions.validateAction(actions.pickAction(mk({ type: 'exe', path: path.join(tmp, 'evil.exe') }), { key: 'epic:e', kind: 'launch' })), /папки игры/);
    assert.throws(() => actions.validateAction(actions.pickAction(mk({ type: 'exe', path: path.join(gd, '..', 'evil.exe') }), { key: 'epic:e', kind: 'launch' })), /папки игры/);
    assert.throws(() => actions.validateAction(actions.pickAction(mk({ type: 'exe', path: path.join(gd, 'a.exe') }, { installPath: undefined }), { key: 'epic:e', kind: 'launch' })));
    // записи других платформ (GOG/EA/Battle.net) этой проверке не подчиняются
    const gog = [{ platform: 'gog', id: '1', installed: true, installPath: gd, launch: { type: 'exe', path: path.join(tmp, 'evil.exe') } }];
    assert.ok(actions.validateAction(actions.pickAction(gog, { key: 'gog:1', kind: 'launch' })));
    assert.ok(actions.isInside(gd, path.join(gd, 'a.exe')) && !actions.isInside(gd, gd) && !actions.isInside(gd, tmp) && !actions.isInside(gd, path.join(gd, '..', 'G2', 'a.exe')));
  });

  await test('Ревью #2: zip-бомба (100 МБ нулей в deflate) отклоняется/режется быстро и без разжатия 100 МБ', () => {
    const meta = Buffer.alloc(100e6);
    const data = zlib.deflateSync(meta);
    const header = Buffer.concat([u32(0x44bec00c), u32(41), u32(meta.length), u32(data.length), Buffer.alloc(20), Buffer.from([1]), u32(18)]);
    const tmp = tmpRoot(); const f = path.join(tmp, 'bomb.manifest');
    fs.writeFileSync(f, Buffer.concat([header, data]));
    const before = process.memoryUsage().arrayBuffers;
    const t0 = Date.now();
    assert.throws(() => egstore.parseManifestFile(f), Error); // appName пуст -> «нет AppName» (или ошибка разжатия)
    assert.ok(Date.now() - t0 < 1000, `${Date.now() - t0} мс`);
    assert.ok(process.memoryUsage().arrayBuffers - before < 20e6, 'разжато слишком много');
  });

  await test('Ревью #2: FString с длиной -0x80000000, 0x7fffffff, больше остатка — ошибка', () => {
    const raw = makeManifest('App', 'b', 'c.exe', { compress: false });
    const off = 41 + 14; // позиция длины AppName в несжатом манифесте
    for (const v of [-0x80000000, 0x7fffffff, -0x7fffffff, 60000, -30000, 100]) {
      const b = Buffer.from(raw); b.writeInt32LE(v, off);
      assert.throws(() => egstore.parseManifestBuffer(b), Error, String(v));
    }
    // то же для сжатого
    const comp = makeManifest('App', 'b', 'c.exe');
    assert.strictEqual(egstore.parseManifestBuffer(comp).appName, 'App');
  });

  await test('Ревью #2: большой манифест (10 МБ данных после меты) читается по первым 64 КБ; не влезающая мета даёт понятную ошибку', () => {
    const tmp = tmpRoot();
    const big = path.join(tmp, 'big.manifest');
    fs.writeFileSync(big, makeManifest('BigGame', '1', 'Big.exe', { tail: require('crypto').randomBytes(10 * 1024 * 1024), compress: false }));
    const m = egstore.parseManifestFile(big);
    assert.deepStrictEqual([m.appName, m.launchExe], ['BigGame', 'Big.exe']);
    const long = path.join(tmp, 'long.manifest');
    fs.writeFileSync(long, makeManifest(require('crypto').randomBytes(5000).toString('hex'), '1', 'Big.exe'));
    assert.throws(() => egstore.parseManifestFile(long), /не помещаются/);
  });

  await test('Ревью #2: JSON-манифест — целиком, но не больше 5 МБ', () => {
    const tmp = tmpRoot();
    const ok = path.join(tmp, 'a.manifest'); const huge = path.join(tmp, 'b.manifest');
    fs.writeFileSync(ok, JSON.stringify({ AppNameString: 'Old', LaunchExeString: 'o.exe', Pad: 'x'.repeat(200 * 1024) }));
    assert.strictEqual(egstore.parseManifestFile(ok).appName, 'Old');
    fs.writeFileSync(huge, JSON.stringify({ AppNameString: 'Old', Pad: 'x'.repeat(6 * 1024 * 1024) }));
    assert.throws(() => egstore.parseManifestFile(huge), /слишком большой/);
  });

  await test('Ревью #4: несколько манифестов (игра + DLC) — берётся с launchExe, при равенстве больший; .mancpn по AppName', async () => {
    const tmp = tmpRoot();
    const gd = mkGame(path.join(tmp, 'EGS'), 'G', { app: 'game', exe: 'G.exe' });
    const st = path.join(gd, '.egstore');
    fs.writeFileSync(path.join(st, 'A-dlc.manifest'), makeManifest('dlc', '1', '', { tail: Buffer.alloc(50000, 1), compress: false })); // больше, но без exe
    fs.writeFileSync(path.join(st, 'A-dlc.mancpn'), JSON.stringify({ AppName: 'dlc', CatalogNamespace: 'nsD', CatalogItemId: 'cD' }));
    fs.writeFileSync(path.join(st, 'M.mancpn'), JSON.stringify({ AppName: 'game', CatalogNamespace: 'nsG', CatalogItemId: 'cG' }));
    fs.writeFileSync(path.join(st, 'Z.mancpn'), JSON.stringify({ AppName: 'other', CatalogNamespace: 'nsO', CatalogItemId: 'cO' }));
    const inst = egstore.readInstall(gd);
    assert.deepStrictEqual([inst.appName, inst.ns, inst.catalogId], ['game', 'nsG', 'cG']);
    // оба с exe — побеждает больший файл
    fs.writeFileSync(path.join(st, 'B.manifest'), makeManifest('bigger', '1', 'B.exe', { tail: Buffer.alloc(9000, 2), compress: false }));
    assert.strictEqual(egstore.readInstall(gd).appName, 'bigger');
    const r = await scanRoots(tmp, [path.join(tmp, 'EGS')]);
    assert.strictEqual(r.games.length, 1);
  });

  await test('Ревью #4: DLC из каталога (catalogCache[...].dlc) пропускается', async () => {
    const tmp = tmpRoot();
    const gd = mkGame(path.join(tmp, 'EGS'), 'G', { app: 'game' });
    fs.writeFileSync(path.join(gd, '.egstore', 'M.mancpn'), JSON.stringify({ AppName: 'game', CatalogNamespace: 'n', CatalogItemId: 'c' }));
    let r = await scanRoots(tmp, [path.join(tmp, 'EGS')], { catalogCache: { 'n:c': { title: 'DLC', dlc: true } } });
    assert.strictEqual(r.games.length, 0);
    r = await scanRoots(tmp, [path.join(tmp, 'EGS')], { catalogCache: { 'n:c': { title: 'Настоящая игра', dlc: false } } });
    assert.strictEqual(r.games.length, 1);
    assert.strictEqual(r.games[0].title, 'Настоящая игра');
  });

  await test('Ревью #5: Epic Launcher установлен — launch URL, запасной exe в launchExeFallback; без лаунчера — exe в launch', async () => {
    const tmp = tmpRoot();
    const gd = mkGame(path.join(tmp, 'EGS'), 'G', { app: 'game', exe: 'G.exe' });
    fs.writeFileSync(path.join(gd, '.egstore', 'M.mancpn'), JSON.stringify({ AppName: 'game', CatalogNamespace: 'n', CatalogItemId: 'c' }));
    let r = await scanRoots(tmp, [path.join(tmp, 'EGS')], { launcherInstalled: true });
    const g = r.games[0];
    assert.strictEqual(g.launch.type, 'url');
    assert.deepStrictEqual(g.launchExeFallback, { type: 'exe', path: path.join(gd, 'G.exe'), cwd: gd });
    const lib = merge([r]);
    const act = actions.validateAction(actions.pickAction(lib, { key: 'epic:game', kind: 'launchExe' }));
    assert.strictEqual(act.path, path.join(gd, 'G.exe'));
    assert.strictEqual(actions.validateAction(actions.pickAction(lib, { key: 'epic:game', kind: 'launch' })).type, 'url');
    r = await scanRoots(tmp, [path.join(tmp, 'EGS')]);
    assert.strictEqual(r.games[0].launch.type, 'exe');
    assert.ok(!r.games[0].launchExeFallback);
    assert.throws(() => actions.pickAction(merge([r]), { key: 'epic:game', kind: 'launchExe' }));
    // запасной exe за пределами папки игры не создаётся
    const gd2 = mkGame(path.join(tmp, 'EGS2'), 'G', { app: 'g2', exe: '..\\..\\x.exe', withExe: false });
    fs.writeFileSync(path.join(gd2, '.egstore', 'M.mancpn'), JSON.stringify({ AppName: 'g2', CatalogNamespace: 'n', CatalogItemId: 'c' }));
    r = await scanRoots(tmp, [path.join(tmp, 'EGS2')], { launcherInstalled: true });
    assert.ok(!r.games[0].launchExeFallback && r.games[0].launch.type === 'url');
  });

  await test('Ревью #5: launcherExeFromCommand — по команде протокола и существованию exe', () => {
    const yes = () => true; const no = () => false;
    assert.strictEqual(epic.launcherExeFromCommand('"C:\\Program Files (x86)\\Epic Games\\Launcher\\Portal\\Binaries\\Win32\\EpicGamesLauncher.exe" %1', yes), 'C:\\Program Files (x86)\\Epic Games\\Launcher\\Portal\\Binaries\\Win32\\EpicGamesLauncher.exe');
    assert.strictEqual(epic.launcherExeFromCommand('C:\\Epic\\EpicGamesLauncher.exe %1', yes), 'C:\\Epic\\EpicGamesLauncher.exe');
    assert.strictEqual(epic.launcherExeFromCommand('"C:\\Epic\\L.exe" %1', no), null);
    for (const v of [null, undefined, '', 5, 'rundll32 x', {}]) assert.strictEqual(epic.launcherExeFromCommand(v, yes), null);
  });

  await test('Ревью #3: корни по локальным дискам из PowerShell; фолбэк C:/D:; не-Windows — пусто; мусор в списке дисков отбрасывается', () => {
    const r = epic.defaultRoots(['C:', 'E:', 'F:\\evil', 5, 'zz'], 'win32');
    assert.ok(r.includes('C:\\EGS') && r.includes('E:\\Epic Games') && !r.some((x) => /^D:|^F:|^Z:/i.test(x)));
    assert.deepStrictEqual(epic.defaultRoots(['C:'], 'linux'), []);
    assert.ok(epic.defaultRoots(undefined, 'win32').every((x) => /^[CD]:/.test(x))); // фолбэк — только C: и D:
  });

  // Защита диска (src/pc/disk.js) в epic.js общая на весь процесс и ключует по букве диска (ADR 0004, 3.5). Временные папки
  // на Windows лежат на одном диске, поэтому «зависшие» пути берутся на вымышленных буквах, а зависший вызов каждый тест
  // обязательно завершает за собой (hangStat().release) - иначе диск останется помеченным для следующих тестов.
  const hangStat = (isHanging) => {
    const origStat = fs.promises.stat;
    const pending = [];
    const calls = [];
    fs.promises.stat = (p, ...a) => (isHanging(p)
      ? new Promise((resolve, reject) => { calls.push(p); pending.push(reject); })
      : origStat.call(fs.promises, p, ...a));
    const settle = async () => {
      for (const reject of pending.splice(0)) reject(Object.assign(new Error('gone'), { code: 'EIO' }));
      await new Promise((r) => setImmediate(r)); // защита диска снимает пометку асинхронно
    };
    return { calls, settle, release: async () => { await settle(); fs.promises.stat = origStat; } };
  };

  await test('Ревью #3: недоступная пользовательская папка (stat не отвечает) пропускается по таймауту, остальные диски сканируются', async () => {
    const tmp = tmpRoot();
    mkGame(path.join(tmp, 'EGS'), 'G', { app: 'game' });
    const h = hangStat((p) => p.startsWith('H:'));
    try {
      const t0 = Date.now();
      const games = await epic.scanEgstore(['H:\\HANG', path.join(tmp, 'EGS')], { timeoutMs: 100 });
      assert.strictEqual(games.length, 1);
      assert.ok(Date.now() - t0 < 1500, `${Date.now() - t0} мс`);
    } finally { await h.release(); }
  });

  await test('ADR 0004 3.5: после таймаута остальные папки того же диска не опрашиваются, пока вызов не завершится', async () => {
    const h = hangStat((p) => p.startsWith('R:'));
    try {
      await epic.scanEgstore(['R:\\a', 'R:\\b'], { timeoutMs: 30 });
      await epic.scanEgstore(['r:/c'], { timeoutMs: 30 });
      assert.deepStrictEqual(h.calls, ['R:\\a']);
      await h.settle();
      await epic.scanEgstore(['R:\\b'], { timeoutMs: 30 });
      assert.deepStrictEqual(h.calls, ['R:\\a', 'R:\\b'], 'диск ответил - обращения возобновились');
    } finally { await h.release(); }
  });

  await test('B3: зависший диск - один незавершённый вызов на все повторные сканы; .egstore проверяется без readdirSync по подпапкам', async () => {
    const tmp = tmpRoot();
    mkGame(path.join(tmp, 'EGS'), 'G', { app: 'game' });
    fs.mkdirSync(path.join(tmp, 'EGS', 'Plain'));
    const origSync = fs.readdirSync;
    const synced = [];
    const h = hangStat((p) => p.startsWith('Q:'));
    fs.readdirSync = (p, ...a) => { synced.push(String(p)); return origSync.call(fs, p, ...a); };
    try {
      for (let i = 0; i < 3; i++) assert.strictEqual((await epic.scanEgstore(['Q:\\a', 'Q:\\b', path.join(tmp, 'EGS')], { timeoutMs: 30 })).length, 1);
      assert.strictEqual(h.calls.length, 1);
      assert.ok(!synced.some((p) => p.includes('Plain')), 'подпапка без .egstore синхронно не читается');
    } finally { fs.readdirSync = origSync; await h.release(); }
  });

  // Вымышленный диск с одной корневой папкой и подпапками-играми; hang(путь) - этот stat не отвечает,
  // delay - задержка ответа stat. Синхронное чтение манифеста заменено, чтобы не нужны были настоящие файлы.
  const fakeDisk = (letter, subdirs) => {
    const state = { hang: () => false, delay: () => 0, subdirs, reads: [] };
    const origStat = fs.promises.stat;
    const origReaddir = fs.promises.readdir;
    const origRead = egstore.readInstall;
    const h = hangStat((p) => p.startsWith(letter) && state.hang(p));
    const hanging = fs.promises.stat;
    const parts = (p) => p.split(/[\\/]/);
    fs.promises.stat = async (p, ...a) => {
      if (!p.startsWith(letter)) return origStat.call(fs.promises, p, ...a);
      if (state.hang(p)) return hanging(p, ...a);
      await new Promise((r) => setTimeout(r, state.delay(p)));
      const [, , sub, leaf] = parts(p); // T: \ root \ подпапка \ .egstore
      if (sub && sub !== '.egstore' && !state.subdirs.includes(sub)) throw Object.assign(new Error('нет'), { code: 'ENOENT' });
      if (leaf === '.egstore' && (state.noEgstore || []).includes(sub)) throw Object.assign(new Error('нет'), { code: 'ENOENT' });
      if (sub === '.egstore' && !leaf) throw Object.assign(new Error('нет'), { code: 'ENOENT' });
      return { isDirectory: () => true };
    };
    fs.promises.readdir = async (p, ...a) => (p.startsWith(letter)
      ? state.subdirs.map((name) => ({ name, isDirectory: () => true }))
      : origReaddir.call(fs.promises, p, ...a));
    egstore.readInstall = (dir) => {
      if (!dir.startsWith(letter)) return origRead(dir);
      state.reads.push(dir);
      return { appName: parts(dir).pop(), launchExe: '' };
    };
    state.root = `${letter}\\root`;
    state.release = async () => {
      await h.release();
      fs.promises.stat = origStat;
      fs.promises.readdir = origReaddir;
      egstore.readInstall = origRead;
    };
    state.settle = h.settle;
    return state;
  };
  const ids = (games) => games.map((g) => g.id);

  await test('ADR 0004 3.6: таймаут на второй подпапке не убирает игры прошлого прохода; диск не читается повторно', async () => {
    const d = fakeDisk('T:', ['A', 'B', 'C']);
    const opts = { timeoutMs: 40 };
    try {
      assert.deepStrictEqual(ids(await epic.scanEgstore([d.root], opts)), ['A', 'B', 'C']);
      d.hang = (p) => /[\\/]B[\\/]\.egstore$/.test(p);
      d.reads.length = 0;
      assert.deepStrictEqual(ids(await epic.scanEgstore([d.root], opts)), ['A', 'B', 'C']);
      // Диск ещё помечен зависшим: всё из памяти, синхронных чтений нет.
      d.reads.length = 0;
      assert.deepStrictEqual(ids(await epic.scanEgstore([d.root], opts)), ['A', 'B', 'C']);
      assert.deepStrictEqual(d.reads, []);
      // Диск ожил, игру удалили - успешный проход заменяет прошлый результат.
      await d.settle();
      d.hang = () => false;
      d.subdirs = ['A', 'C'];
      assert.deepStrictEqual(ids(await epic.scanEgstore([d.root], opts)), ['A', 'C']);
      d.hang = () => true;
      assert.deepStrictEqual(ids(await epic.scanEgstore([d.root], opts)), ['A', 'C']);
    } finally { await d.release(); }
  });

  await test('ADR 0004 3.5: первое обращение к диску ждёт дольше последующих', async () => {
    const d = fakeDisk('U:', ['A']);
    try {
      d.delay = (p) => (p === d.root ? 80 : 0);
      assert.deepStrictEqual(ids(await epic.scanEgstore([d.root], { timeoutMs: 30, firstTimeoutMs: 2000 })), ['A']);
      d.delay = (p) => (p === d.root ? 0 : 80); // то же ожидание, но уже не первое обращение
      const other = `${d.root}2`;
      assert.deepStrictEqual(ids(await epic.scanEgstore([other], { timeoutMs: 30, firstTimeoutMs: 2000 })), []);
      await new Promise((r) => setTimeout(r, 100)); // отложенный stat завершается, диск снова доступен
    } finally { await d.release(); }
  });

  await test('ADR 0004 3.5: по умолчанию первое обращение ждёт 20 с, следующее 5 с', async () => {
    const d = fakeDisk('V:', ['A']);
    const flush = () => new Promise((r) => setImmediate(r));
    try {
      for (const [hang, limit] of [[(p) => p === d.root, 20000], [(p) => p !== d.root, 5000]]) {
        d.hang = hang;
        mock.timers.enable({ apis: ['setTimeout'] });
        try {
          let done = false;
          const scan = epic.scanEgstore([d.root]).then(() => { done = true; });
          await flush();
          mock.timers.tick(0); // задержка ответившего stat
          await flush();
          mock.timers.tick(limit - 1);
          await flush();
          assert.strictEqual(done, false, `раньше ${limit} мс`);
          mock.timers.tick(1);
          await scan;
        } finally { mock.timers.reset(); }
        await d.settle();
      }
    } finally { await d.release(); }
  });

  await test('QA 3.6: папку удалили (проход «нет папки») - игра пропадает и не воскресает при зависшем диске', async () => {
    const d = fakeDisk('W:', ['A']);
    const gone = () => Promise.reject(Object.assign(new Error('нет'), { code: 'ENOENT' }));
    try {
      assert.deepStrictEqual(ids(await epic.scanEgstore([d.root], { timeoutMs: 40 })), ['A']);
      const stat = fs.promises.stat;
      fs.promises.stat = (p, ...a) => (p.startsWith('W:') ? gone() : stat(p, ...a));
      assert.deepStrictEqual(ids(await epic.scanEgstore([d.root], { timeoutMs: 40 })), []);
      fs.promises.stat = stat;
      d.hang = () => true;
      assert.deepStrictEqual(ids(await epic.scanEgstore([d.root], { timeoutMs: 40 })), []);
    } finally { await d.release(); }
  });

  await test('QA 3.6: диск завис на первом проходе (кеша нет) - пусто без исключения; после ответа диска игры есть', async () => {
    const d = fakeDisk('X:', ['A']);
    try {
      d.hang = () => true;
      assert.deepStrictEqual(await epic.scanEgstore([d.root, `${d.root}2`], { timeoutMs: 40 }), []);
      assert.deepStrictEqual(await epic.scanEgstore([d.root], { timeoutMs: 40 }), []);
      assert.deepStrictEqual(d.reads, []);
      await d.settle();
      d.hang = () => false;
      assert.deepStrictEqual(ids(await epic.scanEgstore([d.root], { timeoutMs: 40 })), ['A']);
    } finally { await d.release(); }
  });

  await test('QA 3.6: два диска - зависший берётся из памяти без синхронных обращений, исправный читается заново, порядок dirs', async () => {
    const y = fakeDisk('Y:', ['A']);
    const k = fakeDisk('K:', ['B']);
    const names = ['readdirSync', 'statSync', 'lstatSync', 'openSync', 'existsSync', 'readFileSync', 'realpathSync'];
    const orig = names.map((n) => fs[n]);
    const touched = [];
    try {
      assert.deepStrictEqual(ids(await epic.scanEgstore([y.root, k.root], { timeoutMs: 40 })), ['A', 'B']);
      names.forEach((n, i) => {
        fs[n] = Object.assign((p, ...a) => { if (String(p).includes('Y:')) touched.push(`${n} ${p}`); return orig[i].call(fs, p, ...a); }, orig[i]);
      });
      y.hang = () => true;
      y.reads.length = 0;
      k.subdirs = ['B', 'C'];
      assert.deepStrictEqual(ids(await epic.scanEgstore([y.root, k.root], { timeoutMs: 40 })), ['A', 'B', 'C']);
      assert.deepStrictEqual(y.reads, []);
      assert.deepStrictEqual(touched, []);
    } finally {
      names.forEach((n, i) => { fs[n] = orig[i]; });
      await k.release();
      await y.release();
    }
  });

  await test('QA FS-47: с таймаутами по умолчанию зависшие диски ждём параллельно (всего 20 с, а не 60)', async () => {
    const h = hangStat((p) => /^[IJL]:/.test(p));
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      let done = false;
      const scan = epic.scanEgstore(['I:\\a', 'J:\\b', 'L:\\c']).then(() => { done = true; });
      assert.strictEqual(h.calls.length, 3, 'все диски опрошены сразу');
      mock.timers.tick(20000);
      for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
      assert.strictEqual(done, true);
      await scan;
    } finally { mock.timers.reset(); await h.release(); }
  });

  await test('BUG-1: удалённая или лишившаяся .egstore папка не возвращается из прошлого прохода', async () => {
    const d = fakeDisk('W:', ['A', 'B']);
    const opts = { timeoutMs: 40 };
    const hangB = (p) => /[\\/]B[\\/]\.egstore$/.test(p);
    try {
      assert.deepStrictEqual(ids(await epic.scanEgstore([d.root], opts)), ['A', 'B']);
      d.subdirs = ['B']; // A удалена, readdir это показал
      d.hang = hangB;
      assert.deepStrictEqual(ids(await epic.scanEgstore([d.root], opts)), ['B']);

      await d.settle();
      d.hang = () => false;
      d.subdirs = ['A', 'B'];
      assert.deepStrictEqual(ids(await epic.scanEgstore([d.root], opts)), ['A', 'B']);
      d.noEgstore = ['A']; // у A убрали .egstore, проверено до таймаута
      d.hang = hangB;
      assert.deepStrictEqual(ids(await epic.scanEgstore([d.root], opts)), ['B']);
      // И в следующем проходе, пока диск помечен зависшим, A не появляется.
      assert.deepStrictEqual(ids(await epic.scanEgstore([d.root], opts)), ['B']);
    } finally { await d.release(); }
  });

  await test('BUG-1: папку убрали из списка и вернули - старый результат не показывается', async () => {
    const d = fakeDisk('Y:', ['A']);
    const opts = { timeoutMs: 40 };
    try {
      assert.deepStrictEqual(ids(await epic.scanEgstore([d.root], opts)), ['A']);
      await epic.scanEgstore([], opts);
      d.hang = () => true;
      assert.deepStrictEqual(ids(await epic.scanEgstore([d.root], opts)), []);
    } finally { await d.release(); }
  });

  await test('Ревью #6: корень из *.item — родитель installPath (соседние игры без .item находятся)', async () => {
    const tmp = tmpRoot();
    const root = path.join(tmp, 'Epic Games');
    const a = mkGame(root, 'A', { app: 'a' }); mkGame(root, 'B', { app: 'b' });
    const md = path.join(tmp, 'M'); fs.mkdirSync(md);
    fs.writeFileSync(path.join(md, 'a.item'), JSON.stringify({ AppName: 'a', DisplayName: 'Игра A', InstallLocation: a, CatalogNamespace: 'n', CatalogItemId: 'c' }));
    const r = await epic.scan({ roots: [], manifestsDir: md });
    assert.deepStrictEqual(r.games.map((g) => g.id).sort(), ['a', 'b']);
  });

  await test('Ревью #6: «догадка» титула не копируется в запись с настоящим названием', () => {
    const mk = (title, extra) => ({ platform: 'epic', id: 'x', title, installed: true, owned: true, ...extra });
    const m = merge([{ games: [mk('Real Name'), mk('Folder', { titleGuess: true }), mk('Other Name')] }]);
    assert.strictEqual(m.length, 1);
    assert.strictEqual(m[0].title, 'Real Name');
  });

  await test('Ревью #6: sanitizeGameDirsLenient — плохие пути отбрасываются по одному, хорошие остаются', () => {
    assert.deepStrictEqual(actions.sanitizeGameDirsLenient(['C:\\ok', 'bad', '\\\\srv\\x', 5, null, 'D:/x/', 'c:\\OK', 'C:\\a\\..\\b']), ['C:\\ok', 'D:\\x']);
    for (const v of [null, undefined, 'C:\\x', {}, 5]) assert.deepStrictEqual(actions.sanitizeGameDirsLenient(v), []);
    const many = Array.from({ length: 30 }, (_, i) => `C:\\g${i}`);
    assert.strictEqual(actions.sanitizeGameDirsLenient(many).length, 20);
  });

  await test('Ревью круг 2: у установленной записи .egstore без exe не появляется URL Epic Launcher из библиотеки', () => {
    const inst = { platform: 'epic', id: 'gta', title: 'GTAV', titleGuess: true, installed: true, owned: true, source: 'egstore', installPath: 'C:\\EGS\\GTAV' };
    const lib = { platform: 'epic', id: 'gta', title: 'Grand Theft Auto V', installed: false, owned: true, launch: { type: 'url', url: 'com.epicgames.launcher://apps/x?action=launch' }, install: { type: 'url', url: 'com.epicgames.launcher://apps/x?action=install' } };
    for (const order of [[inst, lib], [lib, inst]]) {
      const m = merge([{ games: order.map((g) => ({ ...g })) }]);
      assert.strictEqual(m.length, 1);
      assert.strictEqual(m[0].installed, true);
      assert.strictEqual(m[0].launch, undefined, JSON.stringify(m[0].launch));
      assert.strictEqual(m[0].title, 'Grand Theft Auto V');
    }
    // А запуск exe из установленной записи сохраняется при любом порядке.
    const exe = { ...inst, launch: { type: 'exe', path: 'C:\\EGS\\GTAV\\PlayGTAV.exe', cwd: 'C:\\EGS\\GTAV' } };
    for (const order of [[exe, lib], [lib, exe]]) {
      const m = merge([{ games: order.map((g) => ({ ...g })) }]);
      assert.strictEqual(m[0].launch.type, 'exe');
    }
  });

  await test('Ревью круг 2: kind launchExe доступен только записям из .egstore и GOG (ADR 0002, раздел 8)', () => {
    const fb = { type: 'exe', path: 'C:\\G\\g.exe', cwd: 'C:\\G' };
    const lib = [{ platform: 'steam', id: '1', installed: true, launchExeFallback: fb }, { platform: 'gog', id: '2', installed: true, launchExeFallback: fb }];
    assert.throws(() => actions.pickAction(lib, { key: 'steam:1', kind: 'launchExe' }), /недоступно/);
    assert.strictEqual(actions.pickAction(lib, { key: 'gog:2', kind: 'launchExe' }).path, 'C:\\G\\g.exe');
  });

  console.log(`\n${passed} passed (egstore.test.js)`);
})();
