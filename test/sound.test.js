'use strict';
// Чистые части звуков интерфейса (renderer/lib/sound.js): уровень, приоритет, разница снимков, описание и рендер.
const assert = require('assert');
const S = require('../renderer/lib/sound.js');

let n = 0;
const test = (name, fn) => { fn(); n++; console.log('ok', name); };

test('уровень: неизвестное значение = mid, переключение по кругу', () => {
  for (const l of S.LEVELS) assert.strictEqual(S.parseLevel(l), l);
  for (const bad of [null, undefined, '', 'MID', '1', {}]) assert.strictEqual(S.parseLevel(bad), 'mid');
  assert.deepStrictEqual(['off', 'low', 'mid', 'high'].map(S.nextLevel), ['low', 'mid', 'high', 'off']);
});

test('приоритет: из запросов одного действия берётся самый важный', () => {
  assert.strictEqual(S.pickSound([]), null);
  assert.strictEqual(S.pickSound(['move', 'open']), 'open');
  assert.strictEqual(S.pickSound(['select', 'back']), 'back');
  assert.strictEqual(S.pickSound(['back', 'open']), 'open');
  assert.strictEqual(S.pickSound(['launch', 'error', 'done']), 'error');
  assert.deepStrictEqual([...S.PRIORITY].sort(), Object.keys(S.SOUNDS).sort());
});

test('разница снимков Big Picture', () => {
  const a = { screen: 'library', depth: 0, section: 'all', q: '', filters: '{}', focus: 0 };
  const d = (patch) => S.soundForChange(a, { ...a, ...patch });
  assert.strictEqual(d({}), null);
  assert.strictEqual(d({ screen: 'detail', depth: 1, section: '', focus: 3 }), 'open');
  assert.strictEqual(S.soundForChange({ ...a, depth: 1, screen: 'detail' }, a), 'back');
  assert.strictEqual(d({ screen: 'menu' }), 'open');
  assert.strictEqual(d({ section: 'fav', q: 'x', focus: 1 }), 'key');
  assert.strictEqual(d({ section: 'fav', filters: 'x', focus: 1 }), 'select');
  assert.strictEqual(d({ section: 'fav', focus: 1 }), 'tab');
  assert.strictEqual(d({ q: 'a', filters: 'f', focus: 1 }), 'key');
  assert.strictEqual(d({ filters: 'f', focus: 1 }), 'select');
  assert.strictEqual(d({ focus: 1 }), 'move');
  assert.strictEqual(S.soundForChange(null, a), null);
  assert.strictEqual(S.soundForChange(a, null), null);
});

// Заглушка AudioContext: записывает расписание нот.
function fakeCtx() {
  const log = { osc: [], ramps: [] };
  const param = () => ({
    value: 0,
    setValueAtTime(v, t) { log.ramps.push([v, t]); },
    linearRampToValueAtTime(v, t) { log.ramps.push([v, t]); },
    exponentialRampToValueAtTime(v, t) { assert.ok(v > 0); log.ramps.push([v, t]); },
  });
  const node = (extra) => ({ connect() {}, ...extra });
  return {
    log, currentTime: 0, destination: {},
    createBiquadFilter: () => node({ frequency: param(), Q: param() }),
    createGain: () => node({ gain: param() }),
    createOscillator: () => { const o = node({ frequency: param(), start(t) { o.from = t; }, stop(t) { o.to = t; } }); log.osc.push(o); return o; },
  };
}

test('рендер: длительности по таблице, пик не выше -9 dBFS, уровни', () => {
  const want = { move: 45, key: 30, tab: 70, select: 80, on: 130, open: 130, back: 130, launch: 500, done: 350, error: 300 };
  for (const [name, ms] of Object.entries(want)) {
    const c = fakeCtx();
    assert.ok(Math.abs(S.render(c, name) * 1000 - ms) <= 5, name);
    assert.ok(c.log.osc.every((o) => o.to > o.from));
    const sum = S.SOUNDS[name].reduce((s, x) => s + x.a, 0);
    const worst = name === 'launch' ? Math.max(...S.SOUNDS[name].map((x) => x.a)) : sum / Math.min(2, S.SOUNDS[name].length);
    assert.ok(worst <= 0.355, name);
  }
  const top = (opts) => { const c = fakeCtx(); S.render(c, 'move', opts); return Math.max(...c.log.ramps.map((r) => r[0])); };
  assert.ok(top({ level: 'low' }) < top({ level: 'mid' }) && top({ level: 'mid' }) < top({ level: 'high' }));
  assert.strictEqual(top({ soft: true }), top({}) / 2);
  const c = fakeCtx();
  assert.strictEqual(S.render(c, 'open', { level: 'off' }), 0);
  assert.strictEqual(S.render(c, 'нет такого'), 0);
  assert.strictEqual(c.log.osc.length, 0);
});

test('движок без браузера молчит и не бросает', () => {
  assert.doesNotThrow(() => { S.play('open'); S.play('чужое'); S.setLevel('high'); });
});

console.log(`sound: ${n} тестов пройдено`);
