// Сборка игр «ПК»: дедуп, скрытие, выбор exe, ручные, кеш обхода (ADR 0004, задача A4).
'use strict';
const assert = require('assert');
const compose = require('../src/pc/compose');
const store = require('../src/pc/store');
const { normPath, gameId, manualId } = require('../src/scanners/folders');

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('✓', name); } catch (e) { failed++; process.exitCode = 1; console.error('✗', name, '\n ', e); }
};

const cand = (rel, size = 1, helper = false) => ({ rel, size, depth: rel.split('\\').length - 1, helper });
const game = (rel, ...cands) => ({ rel, cands: cands.length ? cands : [cand(`${rel || 'x'}.exe`)] });
const ROOT = 'D:\\Games';
const run = ({ roots = [ROOT], games = [game('A')], scans, edits = {}, manual = [], platform = [], manualStatus, status = 'ok', galaxyClient } = {}) => {
  let s = { ...store.emptyState(), roots, games: edits };
  for (const p of manual) s = store.addManual(s, p, 1);
  return compose.composePcGames({
    scans: scans || { [normPath(ROOT)]: { status, games } }, store: s, manualStatus,
    platformLib: { games: platform, galaxyClient },
  });
};
const titles = (list) => list.map((g) => g.title);

test('Запись игры по ADR 5.3: exe, рабочая папка, пустые жанры, без install/store/cover (FS-23..25, FS-40)', () => {
  const [g] = run({ games: [game('Hollow_Knight [v1]', cand('bin\\hk.exe', 5))] });
  assert.deepStrictEqual(g, {
    platform: 'pc', id: gameId(ROOT, 'Hollow_Knight [v1]'), title: 'Hollow Knight', titleAuto: 'Hollow Knight', installed: true, owned: true, size: null,
    installPath: 'D:\\Games\\Hollow_Knight [v1]', launch: { type: 'exe', path: 'D:\\Games\\Hollow_Knight [v1]\\bin\\hk.exe', cwd: 'D:\\Games\\Hollow_Knight [v1]\\bin' },
    pc: { root: ROOT, manual: false, cands: 1 }, genres: [], features: [],
  });
  assert.strictEqual(run({ games: [game('')] })[0].title, 'Games');
});

test('FS-30/32/34: дедуп с установленными играми платформ', () => {
  const games = [game('Same'), game('Inside'), game('Epic', cand('Fortnite\\f.exe')), game('Mixed', cand('Sub\\p.exe', 9), cand('own.exe', 1)), game('Owned')];
  const platform = [
    { platform: 'steam', installed: true, installPath: 'd:/games/same/' },
    { platform: 'steam', installed: true, installPath: 'D:\\Games' + '\\Inside' },
    { platform: 'epic', installed: true, installPath: 'D:\\Games\\Epic\\Fortnite' },
    { platform: 'gog', installed: true, installPath: 'D:\\Games\\Mixed\\Sub' },
    { platform: 'steam', installed: false, installPath: 'D:\\Games\\Owned' },
    { platform: 'ea', installed: true, installPath: 'D:\\' }, // диск целиком не считается папкой игры
  ];
  const out = run({ games, platform });
  assert.deepStrictEqual(titles(out), ['Mixed', 'Owned']);
  assert.strictEqual(out[0].launch.path, 'D:\\Games\\Mixed\\own.exe');
  assert.deepStrictEqual(titles(run({ games: [game('Galaxy')], galaxyClient: 'D:\\Games\\Galaxy\\GalaxyClient.exe' })), []);
});

test('FS-33: вложенные выбранные папки без дублей', () => {
  const inner = 'D:\\Games\\Racing';
  const out = run({
    roots: [ROOT, inner],
    scans: { [normPath(ROOT)]: { status: 'ok', games: [game('Racing'), game('B')] }, [normPath(inner)]: { status: 'ok', games: [game('NFS')] } },
  });
  assert.deepStrictEqual(titles(out).sort(), ['B', 'NFS']);
});

test('FS-19/20/29: переименование и выбор exe применяются; пропавший выбор игнорируется', () => {
  const id = gameId(ROOT, 'A');
  const games = [game('A', cand('A.exe', 1), cand('other.exe', 2))];
  let [g] = run({ games, edits: { [id]: { title: 'Моё', exe: 'other.exe' } } });
  assert.deepStrictEqual([g.title, g.titleAuto, g.launch.path, g.pc.cands], ['Моё', 'A', 'D:\\Games\\A\\other.exe', 2]);
  [g] = run({ games, edits: { [id]: { exe: 'gone.exe' } } });
  assert.strictEqual(g.launch.path, 'D:\\Games\\A\\A.exe');
  const list = compose.candidatesFor(id, { scans: { [normPath(ROOT)]: { status: 'ok', games } }, store: { ...store.emptyState(), roots: [ROOT], games: { [id]: { exe: 'other.exe' } } } });
  assert.deepStrictEqual(list, [{ rel: 'A.exe', size: 1, current: false, auto: true }, { rel: 'other.exe', size: 2, current: true, auto: false }]);
  assert.strictEqual(compose.candidatesFor('d0000000000000000', { scans: {}, store: store.emptyState() }), null);
});

test('FS-27/FS-48: скрытые и игры недоступной папки не показываются, правки не трогаются', () => {
  const edits = { [gameId(ROOT, 'A')]: { hidden: true } };
  assert.deepStrictEqual(run({ edits }), []);
  assert.deepStrictEqual(run({ status: 'unavailable', edits }), []);
  assert.deepStrictEqual(run({ status: 'skipped' }), []);
  assert.strictEqual(run({ status: 'partial' }).length, 1);
  assert.deepStrictEqual(edits[gameId(ROOT, 'A')], { hidden: true });
  assert.deepStrictEqual(run({ roots: [] }), [], 'папку убрали из списка - игр нет');
});

test('FS-54/FS-57: ручные игры; ручной exe внутри папки игры вытесняет найденную', () => {
  const exe = 'D:\\Games\\A\\tool\\real.exe';
  let out = run({ manual: [exe] });
  assert.deepStrictEqual(out.map((g) => [g.id, g.title, g.pc.manual, g.pc.root, g.installPath]), [[manualId(exe), 'tool', true, null, 'D:\\Games\\A\\tool']]);
  out = run({ manual: [exe], manualStatus: { [manualId(exe)]: 'missing' } });
  assert.deepStrictEqual(out.map((g) => g.pc.manual), [false]);
  assert.strictEqual(compose.manualTitle('F:\\Cool_Game\\Binaries\\Win64\\x.exe'), 'Cool Game');
  assert.strictEqual(compose.manualTitle('F:\\x.exe'), 'x');
  // Ручные с платформенными не дедуплицируются
  assert.strictEqual(run({ games: [], manual: [exe], platform: [{ platform: 'steam', installed: true, installPath: 'D:\\Games\\A' }] }).length, 1);
});

const id = (n) => `d${String(n).padStart(16, '0')}`;
test('Кеш обхода: чужое и небезопасное отбрасывается', () => {
  const out = compose.sanitizeScanCache({
    version: 1,
    manual: { [id(1)]: 'missing', [id(2)]: 'bogus', a: 'ok' },
    roots: {
      r: { status: 'ok', scannedAt: 5, games: [game('A'), game('..'), game('x\\y'), { rel: 'B', cands: [cand('..\\e.exe'), cand('C:\\e.exe'), { rel: 'n.exe' }] }] },
      s: { status: 'weird', games: [] },
    },
  });
  assert.deepStrictEqual(Object.keys(out.roots), ['r']);
  assert.deepStrictEqual(out.roots.r.games.map((g) => g.rel), ['A']);
  assert.deepStrictEqual({ ...out.manual }, { [id(1)]: 'missing' });
  for (const bad of [null, 'x', { version: 2 }]) {
    const empty = compose.sanitizeScanCache(bad);
    assert.deepStrictEqual([Object.keys(empty.roots), Object.keys(empty.manual)], [[], []]);
  }
});

test('Кеш обхода: __proto__, установщики среди кандидатов, лимиты', () => {
  const manual = Object.fromEntries(Array.from({ length: 250 }, (_, i) => [id(i), 'ok']));
  const raw = JSON.parse(`{"version":1,"roots":{"__proto__":{"status":"ok","games":[]},"r":{"status":"ok","games":[]}},"manual":{"__proto__":"ok"}}`);
  const out = compose.sanitizeScanCache(raw);
  assert.strictEqual(Object.getPrototypeOf(out.roots), null);
  assert.strictEqual(Object.getPrototypeOf(out.manual), null);
  assert.deepStrictEqual([Object.keys(out.roots), Object.keys(out.manual), ({}).status], [['r'], [], undefined]);
  const bad = compose.sanitizeScanCache({
    version: 1, manual,
    roots: {
      r: { status: 'ok', games: [game('A', cand('setup.exe'), cand('unins000.exe'), cand('_CommonRedist\\x.exe'), cand('MyLauncher.exe'), cand('a.exe')), game('x'.repeat(261)), game('B\u0001')] },
      ['k'.repeat(261)]: { status: 'ok', games: [] },
    },
  });
  assert.strictEqual(Object.keys(bad.manual).length, 200);
  assert.deepStrictEqual(Object.keys(bad.roots), ['r']);
  assert.deepStrictEqual(bad.roots.r.games.map((g) => g.cands.map((c) => [c.rel, c.helper])), [[['MyLauncher.exe', true], ['a.exe', false]]]);
});

console.log(`\n${passed} passed, ${failed} failed (pc-compose.test.js)`);
