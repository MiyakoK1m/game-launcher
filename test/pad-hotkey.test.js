'use strict';
// Склейка опроса и детектора (ADR 0005 5.1-5.3, AC-86, AC-89) с поддельным XInput.
const assert = require('assert');
const { createPadHotkey } = require('../src/pad-hotkey');
const { createClock, createFakeXInput } = require('./helpers/fake-pad');

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('✓', name); } catch (e) { failed++; process.exitCode = 1; console.error('✗', name, '\n ', e); }
};
const START = 0x10;
const setup = (over = {}) => {
  const clock = createClock();
  const native = createFakeXInput(clock);
  const state = { holds: 0, loads: 0, logs: [] };
  const hk = createPadHotkey({
    platform: 'win32', loadNative: () => { state.loads++; return native; }, timers: clock, now: clock.now,
    onHold: () => { state.holds++; }, log: (c) => state.logs.push(c), ...over,
  });
  // Включить и дождаться отпущенного Start - детектор взведён.
  const arm = async () => { native.press(0, 0); hk.setEnabled(true); await clock.advance(500); };
  return { clock, native, hk, state, arm };
};

(async () => {
  await test('Не win32: available false, XInput не загружается, таймеров нет', async () => {
    for (const platform of ['linux', 'darwin']) {
      const x = setup({ platform });
      x.hk.setEnabled(true);
      assert.strictEqual(x.hk.available, false);
      assert.strictEqual(x.state.loads, 0); assert.strictEqual(x.clock.pending, 0);
    }
  });
  await test('Ленивая загрузка: до setEnabled(true) и при выключенной настройке не грузится', async () => {
    const x = setup();
    x.hk.setEnabled(false); x.hk.pause(); x.hk.resume();
    assert.strictEqual(x.hk.available, null);
    assert.strictEqual(x.state.loads, 0); assert.strictEqual(x.clock.pending, 0);
    x.hk.setEnabled(true); x.hk.setEnabled(true);
    assert.strictEqual(x.hk.available, true); assert.strictEqual(x.state.loads, 1);
  });
  await test('Ошибка загрузки: available false, один код в журнал, без исключений и повторов', async () => {
    for (const [error, code] of [
      [Object.assign(new Error('x C:\\Users\\ivan'), { code: 'ERR_DLOPEN_FAILED' }), 'dlopen'],
      [Object.assign(new Error('y'), { code: 'MODULE_NOT_FOUND' }), 'not_found'],
      [new Error('Failed to load shared library C:\\Windows'), 'other'],
    ]) {
      const x = setup({ loadNative: () => { throw error; } });
      x.hk.setEnabled(true); x.hk.setEnabled(false); x.hk.setEnabled(true); x.hk.resume();
      assert.strictEqual(x.hk.available, false);
      assert.deepStrictEqual(x.state.logs, [code]);
      assert.strictEqual(x.clock.pending, 0);
    }
  });
  await test('Удержание вызывает onHold один раз; короткое нажатие - нет', async () => {
    const x = setup();
    await x.arm();
    x.native.press(0, START); await x.clock.advance(1000); x.native.press(0, 0); await x.clock.advance(3000);
    assert.strictEqual(x.state.holds, 0);
    x.native.press(0, START); await x.clock.advance(1400);
    assert.strictEqual(x.state.holds, 0);
    await x.clock.advance(5000);
    assert.strictEqual(x.state.holds, 1);
  });
  await test('pause и выключение останавливают опрос; после resume и включения зажатый Start не срабатывает', async () => {
    for (const [off, on] of [[(h) => h.pause(), (h) => h.resume()], [(h) => h.setEnabled(false), (h) => h.setEnabled(true)]]) {
      const x = setup();
      await x.arm();
      x.native.press(0, START); await x.clock.advance(800);
      off(x.hk);
      assert.strictEqual(x.clock.pending, 0);
      x.native.calls.length = 0;
      await x.clock.advance(5000);
      assert.strictEqual(x.native.calls.length, 0);
      on(x.hk); await x.clock.advance(5000);
      assert.strictEqual(x.state.holds, 0);
      x.native.press(0, 0); await x.clock.advance(300); x.native.press(0, START); await x.clock.advance(1700);
      assert.strictEqual(x.state.holds, 1);
    }
  });
  await test('resume при выключенной настройке опрос не запускает; включение во время паузы ждёт resume', async () => {
    const x = setup();
    x.hk.pause(); x.hk.setEnabled(true);
    assert.strictEqual(x.clock.pending, 0);
    x.hk.resume();
    assert.strictEqual(x.clock.pending, 1);
    x.hk.pause(); x.hk.setEnabled(false); x.hk.resume();
    assert.strictEqual(x.clock.pending, 0);
  });
  await test('Исключение в onHold не останавливает опрос', async () => {
    const errors = console.error;
    console.error = () => {};
    try {
      let n = 0;
      const x = setup({ onHold: () => { n++; throw new Error('boom'); } });
      await x.arm();
      for (let i = 0; i < 2; i++) { x.native.press(0, START); await x.clock.advance(2500); x.native.press(0, 0); await x.clock.advance(500); }
      assert.strictEqual(n, 2);
    } finally { console.error = errors; }
  });

  await test('XInput перестал отвечать: available false, один код timeout, опрос не возобновляется', async () => {
    let calls = 0;
    const pending = [];
    const x = setup({ loadNative: () => ({ getState: () => { calls++; return new Promise((r) => pending.push(r)); } }) });
    x.hk.setEnabled(true);
    await x.clock.advance(5000);
    pending[0]({ code: 1167 });
    await x.clock.advance(5000);
    assert.strictEqual(x.hk.available, false);
    assert.deepStrictEqual(x.state.logs, ['timeout']);
    assert.strictEqual(x.clock.pending, 0);
    const before = calls;
    x.hk.setEnabled(false); x.hk.setEnabled(true); x.hk.pause(); x.hk.resume();
    await x.clock.advance(5000);
    assert.strictEqual(calls, before);
    assert.deepStrictEqual(x.state.logs, ['timeout']);
  });

  console.log(`\n${passed} passed, ${failed} failed (pad-hotkey.test.js)`);
})();
