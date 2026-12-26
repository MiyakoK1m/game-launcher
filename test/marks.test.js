// Отметки «Избранное» и «Скрытые» (renderer/lib/marks.js): node test/marks.test.js
'use strict';
const assert = require('assert');
const M = require('../renderer/lib/marks.js');

let passed = 0; let failed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('✓', name); } catch (e) { failed++; console.error('✗', name, '\n ', e.message); }
};

const g = (platform, id, title) => ({ platform, id, title });
const hk = g('steam', '1', 'Hollow Knight');
const on = (marks, kind, game) => M.toggle(marks, kind, game).marks;

test('parse: мусор и неверные типы - пустые отметки без ошибки', () => {
  for (const raw of [null, undefined, '', 'не json', '5', 'null', '[]', '"x"', '{}', '{"v":2,"fav":{"steam:1":"A"}}', '{"v":1,"fav":[1],"hid":"x"}']) {
    assert.strictEqual(M.serialize(M.parse(raw)), '{"v":1,"fav":{},"hid":{}}', String(raw));
  }
});

test('parse: лишние поля и неверные записи отбрасываются', () => {
  const m = M.parse(JSON.stringify({
    v: 1, extra: 1,
    fav: { 'steam:1': 'A', 'steam:2': 5, 'steam:3': null, nocolon: 'x', ':1': 'x', 'steam:': 'x', 'pc:d1': 'P', [`steam:${'9'.repeat(400)}`]: 'long' },
    hid: { 'gog:1': 'B', 'pc:d1': 'P' },
  }));
  assert.deepStrictEqual(Object.keys(m.fav), ['steam:1', 'pc:d1']);
  assert.deepStrictEqual(Object.keys(m.hid), ['gog:1']); // «ПК» не скрывается
});

test('parse: не больше 5000 записей в каждом списке', () => {
  const big = {};
  for (let i = 0; i < M.LIMIT + 10; i++) big[`steam:${i}`] = `G${i}`;
  const m = M.parse(JSON.stringify({ v: 1, fav: big, hid: big }));
  assert.strictEqual(Object.keys(m.fav).length, 5000);
  assert.strictEqual(Object.keys(m.hid).length, 5000);
});

test('toggle: в полный список не добавляет, снимать можно', () => {
  const big = {};
  for (let i = 0; i < M.LIMIT; i++) big[`steam:${i}`] = `G${i}`;
  const m = M.parse(JSON.stringify({ v: 1, fav: big, hid: {} }));
  const r = M.toggle(m, 'fav', g('steam', 'new', 'New'));
  assert.deepStrictEqual([r.full, r.changed, r.on, r.marks === m], [true, false, false, true]);
  const off = M.toggle(m, 'fav', g('steam', '0', 'G0'));
  assert.deepStrictEqual([off.changed, off.on, Object.keys(off.marks.fav).length], [true, false, 4999]);
});

test('__proto__ не ломает списки', () => {
  const m = M.parse('{"v":1,"fav":{"__proto__":"x","__proto__:1":"__proto__","steam:constructor":"toString"},"hid":{}}');
  assert.strictEqual(Object.getPrototypeOf(m.fav), null);
  assert.strictEqual(({}).x, undefined);
  assert.strictEqual(M.has(m, 'fav', g('__proto__', '1', '__proto__')), true);
  assert.strictEqual(M.has(m, 'fav', g('steam', 'constructor', 'zzz')), true);
  assert.strictEqual(M.has(M.empty(), 'fav', g('constructor', 'x', 'y')), false);
  const t = on(M.empty(), 'fav', g('__proto__', 'x', 'constructor'));
  assert.strictEqual(M.has(M.parse(M.serialize(t)), 'fav', g('__proto__', 'x', 'constructor')), true);
});

test('toggle: возвращает новый объект, второй список не копируется', () => {
  const a = M.empty();
  const r = M.toggle(a, 'fav', hk);
  assert.deepStrictEqual([r.on, r.changed], [true, true]);
  assert.strictEqual(M.has(a, 'fav', hk), false);
  assert.strictEqual(M.has(r.marks, 'fav', hk), true);
  assert.strictEqual(r.marks.hid, a.hid);
  assert.strictEqual(M.has(on(r.marks, 'fav', hk), 'fav', hk), false);
});

test('смена id: совпадают платформа и нормализованное название (D5)', () => {
  const m = on(M.empty(), 'fav', g('steam', 'galaxy-1', 'The Witcher III: Wild Hunt™'));
  const installed = g('steam', '292030', 'the witcher 3 wild hunt');
  assert.strictEqual(M.has(m, 'fav', installed), true);
  assert.strictEqual(M.has(m, 'fav', g('gog', '292030', 'The Witcher III: Wild Hunt')), false);
  assert.strictEqual(M.has(m, 'fav', g('steam', '2', 'The Witcher 2')), false);
});

test('снятие у игры с новым id снимает отметку полностью (AC-4)', () => {
  const old = g('gog', 'galaxy-gog_5', 'Control');
  const now = g('gog', '5', 'Control');
  let m = on(on(M.empty(), 'fav', old), 'fav', g('gog', '6', 'Other'));
  m = on(m, 'fav', now);
  assert.deepStrictEqual(Object.keys(m.fav), ['gog:6']);
  assert.strictEqual(M.has(m, 'fav', old), false);
});

test('«ПК»: только ключ, скрытия нет', () => {
  const a = g('pc', 'd1', 'Game');
  const b = g('pc', 'd2', 'Game');
  const m = on(M.empty(), 'fav', a);
  assert.strictEqual(M.has(m, 'fav', a), true);
  assert.strictEqual(M.has(m, 'fav', b), false);
  const r = M.toggle(m, 'hid', a);
  assert.deepStrictEqual([r.changed, r.on, r.marks === m], [false, false, true]);
});

test('пустое после нормализации название не объединяет разные игры', () => {
  const m = on(M.empty(), 'hid', g('steam', '1', '!!!'));
  assert.strictEqual(M.has(m, 'hid', g('steam', '1', '!!!')), true);
  assert.strictEqual(M.has(m, 'hid', g('steam', '2', '???')), false);
});

test('split: видимые и скрытые; без скрытых - тот же массив', () => {
  const games = [hk, g('epic', '2', 'B'), g('pc', 'd', 'Hollow Knight')];
  const none = M.split(games, on(M.empty(), 'fav', hk));
  assert.strictEqual(none.visible, games);
  assert.deepStrictEqual(none.hidden, []);
  const m = on(on(M.empty(), 'fav', hk), 'hid', hk);
  const s = M.split(games, m);
  assert.deepStrictEqual(s.visible, [games[1], games[2]]);
  assert.deepStrictEqual(s.hidden, [hk]);
  assert.strictEqual(M.has(m, 'fav', hk), true); // скрытие не снимает избранное (AC-2)
});

test('переименование объекта игры не берётся из старого кеша названия', () => {
  const x = g('steam', '9', 'Alpha');
  const m = on(M.empty(), 'fav', g('steam', '1', 'Beta'));
  assert.strictEqual(M.has(m, 'fav', x), false);
  x.title = 'Beta';
  assert.strictEqual(M.has(m, 'fav', x), true);
});

test('одно название: скрытие действует на обе игры платформы, возврат снимает обе записи (D5)', () => {
  const a = g('steam', '1', 'Prey'); const b = g('steam', '2', 'PREY™');
  const m = M.parse(JSON.stringify({ v: 1, fav: {}, hid: { 'steam:1': 'Prey', 'steam:2': 'PREY™', 'epic:3': 'Prey' } }));
  assert.deepStrictEqual(M.split([a, b], m).hidden, [a, b]);
  const r = M.toggle(m, 'hid', b);
  assert.deepStrictEqual(Object.keys(r.marks.hid), ['epic:3']);
  assert.deepStrictEqual(M.split([a, b], r.marks).hidden, []);
});

console.log(`\n${passed} passed, ${failed} failed (marks.test.js)`);
process.exit(failed ? 1 : 0);
