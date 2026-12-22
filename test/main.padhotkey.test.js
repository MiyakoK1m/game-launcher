'use strict';
// Удержание Start в настоящем main.js (ADR 0005 5.4, H5): подставные electron, user32 и XInput; время настоящее.
const assert = require('assert');
const fs = require('fs');
const { createHarness } = require('./helpers/main-harness');
const { createFakeXInput } = require('./helpers/fake-pad');

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('✓', name); } catch (e) { failed++; process.exitCode = 1; console.error('✗', name, '\n ', e); }
};
const START = 0x10;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HELD_MS = 2000; // заведомо дольше порога 1,5 с

const withH = async (opts, fn) => {
  const xinput = createFakeXInput();
  xinput.press(0, 0);
  const h = createHarness({ platform: 'win32', native: true, xinput, ...opts });
  // Порядок: что уже отправлено renderer в момент первой команды окна.
  const order = [];
  const real = h.win.setAlwaysOnTop;
  h.win.setAlwaysOnTop = (...a) => { order.push(h.sent.filter((s) => s.channel === 'pad-hotkey').length); return real(...a); };
  try { await h.ready(); await fn(h, xinput, order); } finally { h.beforeQuit(); await h.dispose(); }
};
const hold = async (x, ms = HELD_MS) => { x.press(0, 0); await sleep(250); x.press(0, START); await sleep(ms); };
const called = (h, name) => h.winCalls.filter((c) => c[0] === name).length;

(async () => {
  await test('Окно не в фокусе: pad-hotkey раньше команд окна, захват переднего плана, Big Picture - один раз', () => withH({}, async (h, x, order) => {
    h.winHandlers.focus(); h.winHandlers.blur();
    h.winCalls.length = 0; h.sent.length = 0; order.length = 0;
    await hold(x, 2600);
    assert.strictEqual(h.sent.filter((s) => s.channel === 'pad-hotkey').length, 1);
    assert.strictEqual(h.sent.find((s) => s.channel === 'pad-hotkey').payload, undefined, 'без данных');
    assert.strictEqual(h.channel('enter-big-picture').length, 1);
    assert.strictEqual(called(h, 'setForeground'), 1);
    assert.strictEqual(order[0], 1, 'pad-hotkey отправлен до первой команды окна');
    assert.ok(h.sent.findIndex((s) => s.channel === 'pad-hotkey') < h.sent.findIndex((s) => s.channel === 'enter-big-picture'));
  }));

  await test('Лаунчер в фокусе: ни сигнала, ни команд окна', () => withH({}, async (h, x) => {
    h.winHandlers.focus();
    h.winCalls.length = 0; h.sent.length = 0;
    await hold(x);
    assert.deepStrictEqual(h.winCalls, []);
    assert.deepStrictEqual(h.sent.filter((s) => s.channel !== 'genres-progress'), []);
  }));

  await test('AC-89: padHotkey:false - XInput не опрашивается', () => withH({ settings: { padHotkey: false } }, async (h, x) => {
    await hold(x, 300);
    assert.strictEqual(x.calls.length, 0);
  }));

  await test('Блокировка и сон останавливают опрос; resume на заблокированном экране не возобновляет; before-quit - стоп', () => withH({}, async (h, x) => {
    const polled = async () => { x.calls.length = 0; await sleep(350); return x.calls.length > 0; };
    assert.ok(await polled());
    h.powerHandlers['lock-screen'](); assert.ok(!(await polled()), 'lock');
    h.powerHandlers.suspend(); h.powerHandlers.resume(); assert.ok(!(await polled()), 'resume при блокировке');
    h.powerHandlers['unlock-screen'](); assert.ok(await polled(), 'unlock');
    h.powerHandlers.suspend(); assert.ok(!(await polled()), 'suspend');
    h.powerHandlers.resume(); assert.ok(await polled(), 'resume');
    h.beforeQuit(); assert.ok(!(await polled()), 'before-quit');
  }));

  await test('Впереди другое окно лаунчера (вход Epic) - удержание ничего не делает', () => {
    let focusedWindow = {};
    return withH({ focusedWindow: () => focusedWindow }, async (h, x) => {
      h.winHandlers.focus(); h.winHandlers.blur();
      h.winCalls.length = 0; h.sent.length = 0;
      await hold(x);
      assert.strictEqual(h.sent.filter((s) => s.channel === 'pad-hotkey').length, 0);
      assert.deepStrictEqual(h.winCalls, []);
      focusedWindow = null;
      await hold(x);
      assert.strictEqual(h.sent.filter((s) => s.channel === 'pad-hotkey').length, 1);
    });
  });

  await test('Открыт системный диалог выбора папки - удержание ничего не делает, после закрытия работает', () => {
    let close;
    return withH({ dialog: () => new Promise((r) => { close = r; }) }, async (h, x) => {
      h.winHandlers.focus();
      await h.invoke('set-fullscreen', false); // диалог выбора открывается только в обычном режиме
      const picking = h.invoke('add-pc-folder');
      await sleep(50);
      assert.ok(close, 'диалог открыт');
      h.winHandlers.blur();
      h.sent.length = 0;
      await hold(x);
      assert.strictEqual(h.sent.filter((s) => s.channel === 'pad-hotkey').length, 0);
      close({ canceled: true, filePaths: [] });
      await picking;
      await hold(x);
      assert.strictEqual(h.sent.filter((s) => s.channel === 'pad-hotkey').length, 1);
    });
  });

  await test('padHotkey переживает сохранение других настроек (AC-96); по умолчанию true', async () => {
    const saved = (h) => JSON.parse(fs.readFileSync(h.file('settings.json'), 'utf8')).padHotkey;
    await withH({ settings: { padHotkey: false } }, async (h) => {
      const r = await h.invoke('save-settings', { steamId: '1' });
      assert.strictEqual(r.padHotkey, false);
      assert.strictEqual(saved(h), false);
    });
    await withH({}, async (h) => {
      assert.strictEqual((await h.invoke('get-state')).settings.padHotkey, true);
      await h.invoke('save-settings', { steamId: '1' });
      assert.strictEqual(saved(h), true);
    });
  });

  await test('save-settings { padHotkey } останавливает и запускает опрос; не-boolean игнорируется', () => withH({}, async (h, x) => {
    const polled = async () => { x.calls.length = 0; await sleep(350); return x.calls.length > 0; };
    await h.invoke('save-settings', { padHotkey: false });
    assert.ok(!(await polled()));
    await h.invoke('save-settings', { padHotkey: 'yes' });
    assert.ok(!(await polled()));
    await h.invoke('save-settings', { padHotkey: true });
    assert.ok(await polled());
  }));

  await test('save-settings не с объектом - «Неверный запрос», настройки не тронуты', () => withH({ settings: { padHotkey: false } }, async (h) => {
    const before = fs.readFileSync(h.file('settings.json'), 'utf8');
    for (const bad of [undefined, null, 0, 1, '', 'x', true, [], [{ padHotkey: true }]]) {
      await assert.rejects(h.invoke('save-settings', bad), /Неверный запрос/, String(JSON.stringify(bad)));
    }
    assert.strictEqual(fs.readFileSync(h.file('settings.json'), 'utf8'), before);
  }));

  console.log(`\n${passed} passed, ${failed} failed (main.padhotkey.test.js)`);
})();
