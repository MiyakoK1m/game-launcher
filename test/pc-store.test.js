// Хранилище игр «ПК» и правила папок (ADR 0004, задача A3).
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const store = require('../src/pc/store');
const { manualId } = require('../src/scanners/folders');

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('✓', name); } catch (e) { failed++; process.exitCode = 1; console.error('✗', name, '\n ', e); }
};

const ENV = {
  SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', ProgramData: 'C:\\ProgramData',
  USERPROFILE: 'C:\\Users\\oleg', APPDATA: 'C:\\Users\\oleg\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\oleg\\AppData\\Local',
};
const sys = (extra = {}) => store.sysDirsFromEnv(ENV, { tmpdir: 'C:\\Users\\oleg\\AppData\\Local\\Temp', self: ['F:\\apps\\launcher.exe'], ...extra });
const code = (p, state = store.emptyState(), s = sys()) => { const r = store.checkNewRoot(state, p, s); return r.ok ? 'ok' : r.code; };

test('FS-35/FS-5: таблица запрещённых папок', () => {
  for (const p of ['C:\\', 'D:\\', 'C:\\Windows', 'c:\\windows\\system32', 'C:\\Program Files', 'C:\\Program Files (x86)\\', 'C:\\ProgramData', 'C:\\Users', 'C:\\Users\\Oleg',
    'C:\\Users\\oleg\\AppData', 'C:\\Users\\oleg\\AppData\\Roaming', 'c:/users/oleg/appdata/local', 'C:\\Users\\oleg\\AppData\\Local\\Temp\\x']) {
    assert.strictEqual(code(p), 'FORBIDDEN', p);
  }
  for (const p of ['\\\\server\\games', '//server/games', '\\\\?\\C:\\Games']) assert.strictEqual(code(p), 'NETWORK', p);
  for (const p of ['D:\\Games', 'C:\\Program Files\\Some Game', 'C:\\Users\\oleg\\Desktop\\Games', 'Z:\\Games', 'C:\\Users\\oleg\\AppData\\Local\\Programs\\G']) {
    assert.strictEqual(code(p), 'ok', p);
  }
  for (const s of store.checkNewRoot(store.emptyState(), 'C:\\', sys()).message.split('\n')) assert.ok(s.length > 5);
  assert.strictEqual(code('relative'), 'FORBIDDEN');
});

test('FS-35: junction в Windows и путь на сетевую папку отклоняются через realpath', () => {
  assert.strictEqual(code('D:\\Link', undefined, sys({ realpath: () => 'C:\\Windows\\System32' })), 'FORBIDDEN');
  assert.strictEqual(code('D:\\Link', undefined, sys({ realpath: () => '\\\\?\\C:\\Windows' })), 'FORBIDDEN');
  assert.strictEqual(code('D:\\Link', undefined, sys({ realpath: () => '\\\\nas\\share' })), 'NETWORK');
  assert.strictEqual(code('D:\\Games', undefined, sys({ realpath: () => { throw new Error('x'); } })), 'ok');
});

test('FS-5: дубль по регистру и слешам, 21-я папка; вложенная разрешена', () => {
  let s = store.addRoot(store.emptyState(), 'D:\\Games');
  assert.strictEqual(code('d:/games/', s), 'DUPLICATE');
  assert.strictEqual(code('D:\\Games\\Racing', s), 'ok');
  for (let i = 1; i < 20; i++) s = store.addRoot(s, `D:\\G${i}`);
  assert.strictEqual(code('E:\\More', s), 'LIMIT');
  assert.strictEqual(store.removeRoot(s, 'D:\\Games').roots.length, 19);
});

test('FS-51/FS-52: проверка файла для ручного добавления', () => {
  const s = store.addManual(store.emptyState(), 'F:\\Old\\Game\\game.exe', 1);
  const c = (p, st = s) => { const r = store.checkNewExe(st, p, sys()); return r.ok ? 'ok' : r.code; };
  assert.strictEqual(c('F:\\Old\\Other\\other.exe'), 'ok');
  assert.strictEqual(c('f:/old/game/GAME.EXE'), 'DUPLICATE');
  for (const p of ['F:\\a.lnk', 'F:\\a.bat', 'F:\\a']) assert.strictEqual(c(p), 'NOT_EXE', p);
  for (const p of ['C:\\Windows\\notepad.exe', 'C:\\Users\\oleg\\AppData\\Local\\Temp\\x.exe', 'F:\\GameLauncher-Portable-0.1.0.exe', 'F:\\apps\\launcher.exe', '\\\\srv\\g\\a.exe']) {
    assert.strictEqual(c(p), 'FORBIDDEN', p);
  }
  let full = store.emptyState();
  for (let i = 0; i < 200; i++) full = store.addManual(full, `F:\\g\\${i}.exe`, 1);
  assert.strictEqual(c('F:\\g\\x.exe', full), 'LIMIT');
});

test('sanitizeStore: плохие записи отбрасываются по одной', () => {
  const id = (n) => `d${String(n).padStart(16, '0')}`;
  const out = store.sanitizeStore({
    roots: ['D:\\Games', '\\\\srv\\x', 5, 'relative'],
    games: {
      [id(1)]: { exe: 'bin\\a.exe', title: 'Имя', hidden: true, hiddenTitle: 'Был', extra: 1 },
      [id(2)]: { exe: '..\\evil.exe' }, [id(3)]: { exe: 'C:\\evil.exe' }, [id(4)]: { exe: '\\evil.exe' },
      [id(5)]: { title: 'x'.repeat(261) }, [id(6)]: { title: 'a\u0001b' }, bad: { hidden: true }, [id(7)]: null, [id(8)]: { title: 'Ок', exe: 'a.bat' },
    },
    manual: [{ id: 'm0000000000000000', path: 'F:\\g\\a.exe', addedAt: 5 }, { path: 'F:\\g\\A.EXE' }, { path: 'rel.exe' }, { path: 'F:\\g\\..\\x.exe' }, { path: '\\\\s\\a.exe' }, null],
  });
  assert.deepStrictEqual(out.roots, ['D:\\Games']);
  assert.deepStrictEqual(out.games, { [id(1)]: { exe: 'bin\\a.exe', title: 'Имя', hidden: true, hiddenTitle: 'Был' }, [id(8)]: { title: 'Ок' } });
  assert.deepStrictEqual(out.manual, [{ id: manualId('F:\\g\\a.exe'), path: 'F:\\g\\a.exe', addedAt: 5 }]);
  assert.deepStrictEqual(store.sanitizeStore(null), store.emptyState());
});

test('Мутации: пустые поля удаляются, ручная игра убирается вместе с правками', () => {
  const id = 'd0000000000000001';
  let s = store.editGame(store.emptyState(), id, { title: 'A' });
  assert.deepStrictEqual(s.games[id], { title: 'A' });
  assert.strictEqual(store.editGame(s, id, { title: '' }).games[id], undefined);
  assert.deepStrictEqual(s.games[id], { title: 'A' }, 'прежнее состояние не меняется');
  s = store.addManual(s, 'F:\\a.exe', 1);
  const m = s.manual[0].id;
  s = store.removeManual(store.editGame(s, m, { title: 'B' }), m);
  assert.deepStrictEqual([s.manual, s.games[m]], [[], undefined]);
});

test('Чтение: нет файла - пусто; повреждённый переименован, не затёрт; нечитаемый блокирует запись', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gl-pc-'));
  const file = path.join(dir, 'pc-games.json');
  assert.deepStrictEqual(store.loadStore(file), { state: store.emptyState(), locked: false });
  for (const bad of ['{ обрыв', '[1]']) {
    fs.writeFileSync(file, bad);
    const r = store.loadStore(file, { now: () => 42 });
    assert.strictEqual(r.locked, false);
    assert.ok(!fs.existsSync(file));
    assert.strictEqual(fs.readFileSync(`${file}.bad-42`, 'utf8'), bad);
    fs.rmSync(`${file}.bad-42`);
  }
  const busy = { readFileSync: () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); } };
  assert.strictEqual(store.loadStore(file, { fsApi: busy }).locked, true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Валидаторы IPC: неверный формат - throw', () => {
  const key = 'pc:d0123456789abcdef';
  assert.strictEqual(store.reqKey({ key }), 'd0123456789abcdef');
  assert.strictEqual(store.reqRel({ rel: null }), null);
  assert.strictEqual(store.reqTitle({ title: '  A\u0007  ' }), 'A');
  assert.strictEqual(store.reqId({ id: 'm0123456789abcdef' }), 'm0123456789abcdef');
  for (const [fn, bad] of [[store.reqKey, { key: 'steam:1' }], [store.reqKey, null], [store.reqKey, { key: `${key}x` }], [store.reqRel, {}], [store.reqRel, { rel: 'x'.repeat(261) }],
    [store.reqTitle, { title: 'x'.repeat(261) }], [store.reqPath, { path: 5 }], [store.reqId, { id: key }], [store.reqId, 'x']]) {
    assert.throws(() => fn(bad), /Некорректный запрос/);
  }
});

test('Чтение: слишком большой pc-games.json не разбирается; копий .bad-* не больше 3', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gl-pc-'));
  const file = path.join(dir, 'pc-games.json');
  fs.writeFileSync(file, JSON.stringify({ roots: ['D:\\Games'], pad: 'x'.repeat(4 * 1024 * 1024) }));
  assert.deepStrictEqual(store.loadStore(file, { now: () => 5 }), { state: store.emptyState(), locked: false });
  assert.deepStrictEqual(fs.readdirSync(dir), ['pc-games.json.bad-5']);
  fs.writeFileSync(path.join(dir, 'other.json.bad-1'), 'x');
  for (const t of [9, 10, 100, 1000]) {
    fs.writeFileSync(file, '{');
    store.loadStore(file, { now: () => t });
  }
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['other.json.bad-1', 'pc-games.json.bad-10', 'pc-games.json.bad-100', 'pc-games.json.bad-1000']);
  fs.rmSync(dir, { recursive: true, force: true });
});

console.log(`\n${passed} passed, ${failed} failed (pc-store.test.js)`);
