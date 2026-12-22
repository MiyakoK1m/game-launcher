'use strict';
// QA H1-H5 (ADR 0005): краевые случаи поверх настоящих опроса, детектора, склейки, автомата и main.js.
const assert = require('assert');
const Module = require('module');
const { createPadHotkey } = require('../src/pad-hotkey');
const { createPadPoller } = require('../src/win/pad-poller');
const { createHoldDetector } = require('../src/win/hold-detector');
const { createPolicy } = require('../src/window-policy');
const { createClock, createFakeXInput } = require('./helpers/fake-pad');
const { createHarness } = require('./helpers/main-harness');

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('✓', name); } catch (e) { failed++; process.exitCode = 1; console.error('✗', name, '\n ', e); }
};
const START = 0x10, A = 0x1000, BACK = 0x20;

const setup = (over = {}) => {
  const clock = createClock();
  const native = createFakeXInput(clock);
  const state = { holds: 0, logs: [] };
  const hk = createPadHotkey({ platform: 'win32', loadNative: () => native, timers: clock, now: clock.now, onHold: () => { state.holds++; }, log: (c) => state.logs.push(c), ...over });
  return { clock, native, hk, state };
};
// Включённый сервис с отпущенными геймпадами в указанных слотах.
const armed = async (slots = [0]) => {
  const x = setup();
  for (const s of slots) x.native.press(s, 0);
  x.hk.setEnabled(true);
  await x.clock.advance(3500);
  return x;
};

(async () => {
  // ---- Детектор и склейка ----
  await test('Дребезг Start (нажат/отпущен через выборку) не накапливается в удержание', () => {
    const d = createHoldDetector();
    d.sample(0, 0, { connected: true, buttons: 0 });
    for (let t = 100; t < 20000; t += 100) assert.strictEqual(d.sample(0, t, { connected: true, buttons: t % 200 ? START : 0 }), null);
  });
  await test('Однократный провал Start посреди удержания начинает отсчёт заново', async () => {
    const x = await armed();
    x.native.press(0, START); await x.clock.advance(1200);
    x.native.press(0, 0); await x.clock.advance(100);
    x.native.press(0, START); await x.clock.advance(1400);
    assert.strictEqual(x.state.holds, 0);
    await x.clock.advance(400);
    assert.strictEqual(x.state.holds, 1);
  });
  await test('Переподключение во время удержания: не срабатывает, пока Start не отпустят (AC-86)', async () => {
    const x = await armed();
    x.native.press(0, START); await x.clock.advance(1000);
    x.native.unplug(0); await x.clock.advance(500);
    x.native.press(0, START); await x.clock.advance(8000);
    assert.strictEqual(x.state.holds, 0);
    x.native.press(0, 0); await x.clock.advance(300);
    x.native.press(0, START); await x.clock.advance(1800);
    assert.strictEqual(x.state.holds, 1);
  });
  await test('Геймпад подключён с уже зажатым Start - не срабатывает (AC-86)', async () => {
    const x = setup();
    x.hk.setEnabled(true); await x.clock.advance(1000);
    x.native.press(3, START); await x.clock.advance(10000);
    assert.strictEqual(x.state.holds, 0);
  });
  await test('Два геймпада одновременно - одно срабатывание; кнопки второго не мешают первому (AC-87)', async () => {
    const x = await armed([0, 1]);
    x.native.press(0, START); x.native.press(1, START); await x.clock.advance(6000);
    assert.strictEqual(x.state.holds, 1);
    x.native.press(0, 0); x.native.press(1, A); await x.clock.advance(2500);
    x.native.press(0, START); await x.clock.advance(2000);
    assert.strictEqual(x.state.holds, 2);
  });
  await test('Start+A, A+Start, Back+Start по всей цепочке; отпускание только второй кнопки не взводит (AC-85)', async () => {
    for (const [first, combo] of [[START, START | A], [A, START | A], [BACK, START | BACK]]) {
      const x = await armed();
      x.native.press(0, first); await x.clock.advance(200);
      x.native.press(0, combo); await x.clock.advance(3000);
      x.native.press(0, START); await x.clock.advance(3000);
      assert.strictEqual(x.state.holds, 0, `${first}->${combo}`);
    }
  });

  await test('Замер главного потока: два коротких нажатия по краям паузы - не удержание', async () => {
    for (const gap of [400, 2000]) {
      const d = createHoldDetector();
      d.sample(0, 0, { connected: true, buttons: 0 });
      assert.strictEqual(d.sample(0, 100, { connected: true, buttons: START }), null);
      assert.strictEqual(d.sample(0, 100 + Math.max(gap, 1500), { connected: true, buttons: START }), null, `пауза ${gap}`);
    }
  });
  await test('После паузы отсчёт идёт заново; задержка до 3 интервалов удержание не рвёт', () => {
    let d = createHoldDetector();
    const at = (t, buttons = START) => d.sample(0, t, { connected: true, buttons });
    at(0, 0);
    for (let t = 100; t <= 1000; t += 100) assert.strictEqual(at(t), null);
    for (let t = 1400; t < 2900; t += 100) assert.strictEqual(at(t), null, `t=${t}`);
    assert.strictEqual(at(2900), 'hold');
    d = createHoldDetector(); // без cooldown от первого срабатывания
    at(0, 0);
    for (let t = 300; t < 1800; t += 300) assert.strictEqual(at(t), null);
    assert.strictEqual(at(1800), 'hold');
  });

  // ---- Опросчик ----
  const pollerSetup = (native, clock) => {
    const samples = [];
    const poller = createPadPoller({ native, setTimer: clock.setTimeout, clearTimer: clock.clearTimeout, now: clock.now, onSample: (slot, t, s) => samples.push({ slot, t, ...s }) });
    return { poller, samples };
  };
  await test('При подключённом геймпаде пустые слоты проверяются раз в 3 с', async () => {
    const clock = createClock();
    const native = createFakeXInput(clock);
    native.press(0, 0);
    const { poller } = pollerSetup(native, clock);
    poller.start(); await clock.advance(30000); poller.stop();
    for (const slot of [1, 2, 3]) {
      const n = native.calls.filter((c) => c.slot === slot).length;
      assert.ok(n >= 9 && n <= 11, `слот ${slot}: ${n}`);
    }
  });
  await test('Медленные ответы (500 мс) и stop/start: по слоту не больше одного вызова, старый ответ отброшен', async () => {
    const clock = createClock();
    let inFlight = 0, max = 0, n = 0;
    const native = { getState: (slot) => {
      if (slot !== 0) return Promise.resolve({ code: 1167 });
      max = Math.max(max, ++inFlight);
      const packet = ++n;
      return new Promise((resolve) => clock.setTimeout(() => { inFlight--; resolve({ code: 0, packet, buttons: packet }); }, 500));
    } };
    const { poller, samples } = pollerSetup(native, clock);
    poller.start(); await clock.advance(3000);
    poller.stop(); poller.start();
    const stale = n;
    samples.length = 0;
    await clock.advance(7000);
    assert.strictEqual(max, 1);
    const got = samples.filter((s) => s.slot === 0 && s.connected);
    assert.ok(got.length > 0 && got.every((s) => s.buttons > stale), 'ответ из прошлого запуска не доставлен');
    poller.stop();
  });

  // ---- Деградация: настоящий src/win/xinput.js без DLL и без koffi ----
  const withKoffi = async (koffiStub, code) => {
    const origLoad = Module._load;
    Module._load = function (request) { if (request === 'koffi') return koffiStub(); return origLoad.apply(this, arguments); };
    delete require.cache[require.resolve('../src/win/xinput')];
    try {
      const x = setup({ loadNative: undefined });
      x.hk.setEnabled(true); x.hk.pause(); x.hk.resume(); x.hk.setEnabled(false); x.hk.setEnabled(true);
      assert.strictEqual(x.hk.available, false);
      assert.deepStrictEqual(x.state.logs, [code]);
      assert.strictEqual(x.clock.pending, 0);
    } finally { Module._load = origLoad; }
  };
  await test('Нет обеих DLL - available false, один код в журнал, без исключений', () =>
    withKoffi(() => ({ load: () => { throw new Error('Failed to load shared library'); } }), 'other'));
  await test('Нет нативного модуля koffi - not_found', () =>
    withKoffi(() => { throw new Error('Cannot find the native Koffi module; did you bundle it correctly?'); }, 'not_found'));

  // ---- Автомат окна: M1 (topmost без фокуса не остаётся навсегда) ----
  await test('Случайные последовательности событий с padHotkey: topmost без фокуса всегда под таймером focus-check', () => {
    let seed = 12345;
    const rnd = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
    for (let run = 0; run < 3000; run++) {
      let t = 1000, topmost = false, focused = false;
      const timers = new Set(), trace = [];
      const p = createPolicy({ now: () => t, autostart: run % 2 === 0 });
      const step = (ev, data) => {
        trace.push(ev + (data ? JSON.stringify(data) : ''));
        for (const c of p.handle(ev, data)) {
          if (c.cmd === 'timer') timers.add(c.id);
          else if (c.cmd === 'cancelTimer') timers.delete(c.id);
          else if (c.cmd === 'topmost') topmost = c.value;
          else if (c.cmd === 'bringToFront') topmost = true;
        }
      };
      step('start');
      for (let i = 0; i < 30; i++) {
        t += rnd(4000);
        const k = rnd(12);
        if (k === 0) { if (!focused) { focused = true; step('focus'); } }
        else if (k === 1) { if (focused) { focused = false; step('blur'); } }
        else if (k === 2) { if (!focused) step('padHotkey'); } // main не зовёт padHotkey при фокусе
        else if (k === 3) { if (timers.size) { const id = [...timers][rnd(timers.size)]; timers.delete(id); step('timer', { id }); } }
        else if (k === 4) { focused = false; step('hidden'); }
        else if (k === 5) step('minimize');
        else if (k === 6) step('osMinimize');
        else if (k === 7) step('mode', { bigPicture: rnd(2) === 0 });
        else if (k === 8) step('externalAction', { kind: ['game', 'store', 'modal'][rnd(3)], key: 'steam:1' });
        else if (k === 9) { const ev = ['open', 'resume', 'displayChange'][rnd(3)]; step(ev); }
        else if (k === 10) step('secondInstance', { autostart: rnd(2) === 0 });
        else step('gameExit', { aliveMs: 60000 });
        assert.ok(!(topmost && !focused && !timers.has('focus-check')), trace.join(' > '));
      }
    }
  });

  await test('BUG-1: gameExit после «Свернуть лаунчер» и отказ в фокусе снимают topmost и мигают', () => {
    const p = createPolicy({});
    for (const [e, d] of [['start'], ['focus'], ['minimize'], ['blur']]) p.handle(e, d);
    assert.ok(p.handle('gameExit', { aliveMs: 60000 }).some((c) => c.cmd === 'bringToFront'));
    assert.deepStrictEqual(p.handle('timer', { id: 'focus-check' }), [{ cmd: 'topmost', value: false }, { cmd: 'flashFrame' }]);
  });

  // ---- main.js (время настоящее) ----
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const withMain = async (xinput, fn) => {
    const h = createHarness({ platform: 'win32', native: true, xinput });
    try { await h.ready(); await fn(h); } finally { h.beforeQuit(); await h.dispose(); }
  };
  const padSignals = (h) => h.sent.filter((s) => s.channel === 'pad-hotkey').length;
  await test('main: XInput недоступен - окно работает как раньше', () => withMain(null, async (h) => {
    h.winHandlers.focus(); h.winHandlers.blur();
    h.powerHandlers['lock-screen'](); h.powerHandlers['unlock-screen'](); h.powerHandlers.suspend(); h.powerHandlers.resume();
    assert.strictEqual(padSignals(h), 0);
  }));
  await test('main: обычный режим позади другого окна - удержание включает Big Picture (AC-94)', async () => {
    const x = createFakeXInput(); x.press(0, 0);
    await withMain(x, async (h) => {
      h.winHandlers.focus();
      await h.invoke('set-fullscreen', false);
      h.winHandlers.blur();
      h.sent.length = 0;
      await sleep(250); x.press(0, START); await sleep(2000);
      assert.strictEqual(padSignals(h), 1);
      assert.strictEqual(h.channel('enter-big-picture').length, 1);
    });
  });
  await test('main: Start зажат на экране блокировки и после разблокировки - не срабатывает (AC-91)', async () => {
    const x = createFakeXInput(); x.press(0, 0);
    await withMain(x, async (h) => {
      h.winHandlers.focus(); h.winHandlers.blur();
      h.sent.length = 0;
      await sleep(250);
      h.powerHandlers['lock-screen'](); x.press(0, START); await sleep(1700);
      h.powerHandlers['unlock-screen'](); await sleep(2000);
      assert.strictEqual(padSignals(h), 0);
    });
  });

  console.log(`\n${passed} passed, ${failed} failed (qa.padhotkey.test.js)`);
})();
