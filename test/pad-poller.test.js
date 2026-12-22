'use strict';
// Расписание опроса слотов (ADR 0005 5.2) на поддельных часах и native.
const assert = require('assert');
const { createPadPoller } = require('../src/win/pad-poller');
const { createClock, createFakeXInput } = require('./helpers/fake-pad');

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('✓', name); } catch (e) { failed++; process.exitCode = 1; console.error('✗', name, '\n ', e); }
};
const setup = (getState, over = {}) => {
  const clock = createClock();
  const native = createFakeXInput(clock);
  if (getState) native.getState = getState(native, native.getState.bind(native));
  const samples = [];
  const poller = createPadPoller({ native, setTimer: clock.setTimeout, clearTimer: clock.clearTimeout, now: clock.now, onSample: (slot, t, s) => samples.push({ slot, t, ...s }), ...over });
  return { clock, native, poller, samples };
};
const times = (calls, slot) => calls.filter((c) => c.slot === slot).map((c) => c.t);

(async () => {
  await test('Без геймпадов: не больше 2 вызовов в секунду, каждый пустой слот раз в 3 с', async () => {
    const x = setup();
    x.poller.start();
    await x.clock.advance(30000);
    for (let from = 0; from < 30000; from += 1000) assert.ok(x.native.calls.filter((c) => c.t >= from && c.t < from + 1000).length <= 2);
    for (let slot = 0; slot < 4; slot++) {
      const at = times(x.native.calls, slot);
      assert.ok(at.length >= 10 && at.length <= 11, `слот ${slot}: ${at.length}`);
      for (let i = 1; i < at.length; i++) assert.ok(Math.abs(at[i] - at[i - 1] - 3000) <= 100, `слот ${slot}: ${at[i] - at[i - 1]} мс`);
    }
  });

  await test('Без геймпадов главный поток просыпается не чаще ~2 раз в секунду (а не каждые 100 мс)', async () => {
    let ticks = 0;
    let y = null;
    y = setup(null, { setTimer: (fn, ms) => { ticks++; return y.clock.setTimeout(fn, ms); }, clearTimer: (t) => y.clock.clearTimeout(t) });
    y.poller.start();
    ticks = 0;
    await y.clock.advance(30000);
    assert.ok(y.native.calls.length >= 38, `проверки пустых слотов идут: ${y.native.calls.length}`);
    assert.ok(ticks <= 30 * 3, `пробуждений за 30 с: ${ticks}`);
  });

  await test('Подключённый слот опрашивается 10 раз в секунду; новый замечается за 3 с', async () => {
    const x = setup();
    x.poller.start();
    await x.clock.advance(1000);
    x.native.press(2, 0x10);
    const plugged = x.clock.now();
    await x.clock.advance(5000);
    const first = x.samples.find((s) => s.connected);
    assert.strictEqual(first.slot, 2); assert.strictEqual(first.buttons, 0x10);
    assert.ok(first.t - plugged <= 3000);
    x.native.calls.length = 0;
    await x.clock.advance(1000);
    assert.strictEqual(times(x.native.calls, 2).length, 10);
  });

  await test('Пакет не изменился - прежние кнопки; изменился - новые', async () => {
    const x = setup();
    x.native.pads[0] = { buttons: 0x10, packet: 5 };
    x.poller.start();
    await x.clock.advance(100);
    x.native.pads[0] = { buttons: 0x20, packet: 5 };
    await x.clock.advance(100);
    assert.strictEqual(x.samples.filter((s) => s.slot === 0).pop().buttons, 0x10);
    x.native.pads[0] = { buttons: 0x20, packet: 6 };
    await x.clock.advance(100);
    assert.strictEqual(x.samples.filter((s) => s.slot === 0).pop().buttons, 0x20);
  });

  await test('Подключён -> отключён -> подключён', async () => {
    const x = setup();
    x.native.press(0, 0);
    x.poller.start();
    await x.clock.advance(500);
    x.native.unplug(0);
    x.samples.length = 0;
    await x.clock.advance(300);
    assert.deepStrictEqual(x.samples.filter((s) => s.slot === 0).map((s) => [s.connected, s.buttons]), [[false, 0]]);
    x.native.press(0, 0x10);
    await x.clock.advance(3100);
    assert.strictEqual(x.samples.filter((s) => s.slot === 0).pop().connected, true);
  });

  // Вызовы по слоту hung не отвечают, пока тест сам не ответит.
  const hanging = (hung, pending) => (native, real) => (slot) => {
    if (slot !== hung.slot) return real(slot);
    native.calls.push({ slot, t: -1 });
    return new Promise((r) => pending.push(r));
  };

  await test('Зависший пустой слот: через 2 с проверка остальных продолжается, второго вызова на него нет, поздний ответ отброшен', async () => {
    const pending = [];
    const x = setup(hanging({ slot: 1 }, pending));
    x.native.press(0, 0);
    x.poller.start();
    await x.clock.advance(2000);
    assert.strictEqual(x.native.calls.filter((c) => c.slot > 1).length, 0, 'до таймаута - одна проверка за раз');
    x.native.press(3, 0x10); // геймпад подключили, пока слот 1 висит
    await x.clock.advance(18000);
    assert.strictEqual(times(x.native.calls, 1).length, 1);
    assert.ok(x.samples.some((s) => s.slot === 3 && s.connected), 'новый геймпад найден');
    assert.ok(times(x.native.calls, 2).length >= 5);
    assert.ok(times(x.native.calls, 0).length >= 190, 'подключённый слот опрашивался всё время');
    pending[0]({ code: 0, packet: 1, buttons: 0x10 });
    await x.clock.advance(0);
    assert.ok(!x.samples.some((s) => s.slot === 1 && s.connected), 'поздний ответ отброшен');
    await x.clock.advance(3000);
    assert.strictEqual(times(x.native.calls, 1).length, 2, 'после ответа слот снова проверяется');
  });

  await test('Зависший подключённый слот считается отключённым через 2 с; stop/start не плодит вызовов', async () => {
    const pending = [], hung = { slot: -1 };
    const x = setup(hanging(hung, pending));
    x.native.press(0, 0);
    x.poller.start();
    await x.clock.advance(500);
    hung.slot = 0;
    x.samples.length = 0;
    await x.clock.advance(2500);
    assert.deepStrictEqual(x.samples.filter((s) => s.slot === 0).map((s) => s.connected), [false]);
    x.poller.stop(); x.poller.start();
    await x.clock.advance(10000);
    assert.strictEqual(pending.length, 1);
    x.poller.stop();
  });

  await test('Ошибка вызова (reject и синхронный throw) - слот пустой', async () => {
    for (const bad of [() => Promise.reject(new Error('x')), () => { throw new Error('y'); }]) {
      const x = setup(() => bad);
      x.poller.start();
      await x.clock.advance(1000);
      assert.ok(x.samples.length > 0 && x.samples.every((s) => s.connected === false));
      x.poller.stop();
    }
  });

  await test('stop() отменяет таймер, поздний ответ не вызывает onSample; повторный start работает', async () => {
    let release = [];
    const x = setup(() => () => new Promise((r) => release.push(r)));
    x.poller.start();
    assert.strictEqual(x.poller.running, true);
    x.poller.stop();
    assert.strictEqual(x.poller.running, false);
    assert.strictEqual(x.clock.pending, 0);
    release.forEach((r) => r({ code: 0, packet: 1, buttons: 0x10 }));
    await x.clock.advance(1000);
    assert.deepStrictEqual(x.samples, []);
    release = [];
    x.poller.start();
    release.forEach((r) => r({ code: 0, packet: 1, buttons: 0 }));
    await x.clock.advance(0);
    assert.strictEqual(x.samples.length, 1);
  });

  // Вызовы отвечают, только пока slow() ложно; остальные копятся в pending.
  const stallable = () => {
    const st = { stalled: false, pending: [], inFlight: 0, max: 0 };
    st.wrap = (native, real) => (slot) => {
      st.max = Math.max(st.max, ++st.inFlight);
      if (!st.stalled) return real(slot).finally(() => { st.inFlight--; });
      native.calls.push({ slot, t: -1 });
      return new Promise((r) => st.pending.push((res) => { st.inFlight--; r(res); }));
    };
    return st;
  };
  const OK = { code: 0, packet: 1, buttons: 0x10 };

  await test('Четыре геймпада: в полёте не больше 2, каждый всё равно опрашивается 10 раз в секунду', async () => {
    const st = stallable();
    const x = setup(st.wrap);
    for (let slot = 0; slot < 4; slot++) x.native.press(slot, 0);
    x.poller.start();
    await x.clock.advance(10000);
    x.native.calls.length = 0;
    await x.clock.advance(1000);
    for (let slot = 0; slot < 4; slot++) assert.strictEqual(times(x.native.calls, slot).length, 10, `слот ${slot}`);
    assert.strictEqual(st.max, 2);
  });

  await test('Два висящих вызова: новых нет, подключённые забыты; после возврата опрос продолжается', async () => {
    const st = stallable();
    let fails = 0;
    const x = setup(st.wrap, { onFail: () => { fails++; } });
    for (let slot = 0; slot < 4; slot++) x.native.press(slot, 0x10);
    x.poller.start();
    await x.clock.advance(10000);
    st.stalled = true;
    x.samples.length = 0;
    await x.clock.advance(60000);
    assert.strictEqual(st.pending.length, 2);
    assert.strictEqual(x.samples.filter((s) => !s.connected).length, 4);
    assert.ok(x.samples.every((s) => !s.connected));
    x.poller.stop(); x.poller.start();
    await x.clock.advance(10000);
    assert.strictEqual(st.pending.length, 2, 'stop/start не добавляет вызовов');
    st.stalled = false;
    x.samples.length = 0;
    st.pending.forEach((r) => r(OK));
    await x.clock.advance(10000);
    assert.ok(x.samples.some((s) => s.connected));
    assert.strictEqual(fails, 0);
    assert.strictEqual(x.poller.running, true);
  });

  await test('3 таймаута подряд: опрос остановлен насовсем, onFail один раз', async () => {
    const st = stallable();
    let fails = 0;
    const x = setup(st.wrap, { onFail: () => { fails++; } });
    st.stalled = true;
    x.poller.start();
    await x.clock.advance(5000);
    assert.strictEqual(st.pending.length, 2);
    st.pending[0](OK); // поздний ответ счётчик не сбрасывает
    await x.clock.advance(5000);
    assert.strictEqual(fails, 1);
    assert.strictEqual(x.poller.running, false);
    assert.strictEqual(x.clock.pending, 0);
    const calls = x.native.calls.length;
    st.pending.forEach((r) => r(OK));
    x.poller.start(); x.poller.stop(); x.poller.start();
    await x.clock.advance(10000);
    assert.strictEqual(x.native.calls.length, calls);
    assert.strictEqual(x.poller.running, false);
    assert.strictEqual(fails, 1);
  });

  console.log(`\n${passed} passed, ${failed} failed (pad-poller.test.js)`);
})();
