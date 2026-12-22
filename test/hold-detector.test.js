'use strict';
// Детектор удержания Start (ADR 0005 5.3, AC-84..AC-87).
const assert = require('assert');
const { createHoldDetector, HOLD_MS, START, OTHER_MASK } = require('../src/win/hold-detector');

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('✓', name); } catch (e) { failed++; process.exitCode = 1; console.error('✗', name, '\n ', e); }
};
const pad = (buttons) => ({ connected: true, buttons });
// Кнопки buttons на слоте от from до to включительно шагом 100 мс; возвращает моменты срабатываний.
const feed = (d, buttons, from, to, slot = 0) => {
  const hits = [];
  for (let t = from; t <= to; t += 100) if (d.sample(slot, t, pad(buttons)) === 'hold') hits.push(t);
  return hits;
};
const armed = () => { const d = createHoldDetector(); d.sample(0, 0, pad(0)); return d; };

test('Ровно одно срабатывание при >= 1500 мс, сколько ни держать', () => {
  assert.strictEqual(HOLD_MS, 1500);
  assert.deepStrictEqual(feed(armed(), START, 100, 10000), [1600]);
});
test('1499 мс - нет, 1500 мс - да', () => {
  const d = armed();
  feed(d, START, 100, 1500);
  assert.strictEqual(d.sample(0, 1599, pad(START)), null);
  assert.strictEqual(d.sample(0, 1600, pad(START)), 'hold');
});
test('Повтор только после отпускания', () => {
  const d = armed();
  assert.strictEqual(feed(d, START, 100, 5000).length, 1);
  d.sample(0, 5100, pad(0));
  assert.deepStrictEqual(feed(d, START, 5200, 9000), [6700]);
});
test('Короткое нажатие не накапливается', () => {
  const d = armed();
  for (let t = 100; t < 6000; t += 200) { assert.strictEqual(d.sample(0, t, pad(START)), null); d.sample(0, t + 100, pad(0)); }
});
test('Start, увиденный впервые уже нажатым, не взводит до отпускания', () => {
  const d = createHoldDetector();
  assert.deepStrictEqual(feed(d, START, 0, 5000), []);
  d.sample(0, 5100, pad(0));
  assert.deepStrictEqual(feed(d, START, 5200, 7000), [6700]);
});
test('Другая цифровая кнопка во время удержания сбрасывает и требует отпускания', () => {
  assert.strictEqual(OTHER_MASK, 0xF3EF);
  for (const other of [0x0001, 0x0002, 0x0004, 0x0008, 0x0020, 0x0040, 0x0080, 0x0100, 0x0200, 0x1000, 0x2000, 0x4000, 0x8000]) {
    const d = armed();
    feed(d, START, 100, 1000);
    d.sample(0, 1100, pad(START | other));
    assert.deepStrictEqual(feed(d, START, 1200, 6000), [], 'кнопка ' + other.toString(16));
    d.sample(0, 6100, pad(0));
    assert.strictEqual(feed(d, START, 6200, 8000).length, 1);
  }
});
test('Другая кнопка нажата раньше Start (A, затем A+Start) - не срабатывает', () => {
  const d = armed();
  d.sample(0, 100, pad(0x1000));
  assert.deepStrictEqual(feed(d, 0x1000 | START, 200, 4000), []);
  assert.deepStrictEqual(feed(d, START, 4100, 8000), []);
});
test('Биты вне набора кнопок (Guide, зарезервированный) не мешают; триггеры и стики детектор не получает', () => {
  assert.strictEqual(feed(armed(), START | 0x0400 | 0x0800, 100, 3000).length, 1);
});
test('Отключение сбрасывает; после подключения с зажатым Start - только после отпускания', () => {
  const d = armed();
  feed(d, START, 100, 1400);
  d.sample(0, 1500, { connected: false, buttons: 0 });
  assert.deepStrictEqual(feed(d, START, 1600, 6000), []);
});
test('reset(slot) и reset() требуют отпускания заново', () => {
  for (const arg of [[0], []]) {
    const d = armed();
    feed(d, START, 100, 1000);
    d.reset(...arg);
    assert.deepStrictEqual(feed(d, START, 1100, 5000), []);
  }
});
test('Два слота одновременно - одно срабатывание, и второй не срабатывает после cooldown', () => {
  const d = createHoldDetector();
  d.sample(0, 0, pad(0)); d.sample(1, 0, pad(0));
  const hits = [];
  for (let t = 100; t <= 8000; t += 100) for (const slot of [0, 1]) if (d.sample(slot, t, pad(START))) hits.push([slot, t]);
  assert.deepStrictEqual(hits, [[0, 1600]]);
});
test('После cooldown другой слот снова срабатывает; внутри cooldown - нет', () => {
  const d = createHoldDetector({ holdMs: 500, cooldownMs: 2000 });
  d.sample(0, 0, pad(0)); d.sample(1, 0, pad(0));
  assert.deepStrictEqual(feed(d, START, 100, 700, 0), [600]);
  assert.deepStrictEqual(feed(d, START, 800, 1500, 1), []); // 1300 < 600 + 2000
  d.sample(1, 2500, pad(0));
  assert.deepStrictEqual(feed(d, START, 2600, 3200, 1), [3100]);
});

console.log(`\n${passed} passed, ${failed} failed (hold-detector.test.js)`);
