'use strict';
// QA G5 (docs/qa/gamepad-at-login.md): настоящий main.js с поддельным user32 - отложенная проверка фокуса (M1),
// сценарии без синтетического нажатия (AC-13, AC-16), содержимое журнала старта (AC-77) и IPC log-startup.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { mock } = require('node:test');
const { createPolicy, GUARD_MS, FOCUS_CHECK_MS } = require('../src/window-policy');
const { createStartupLog, sanitizeRendererEvent, MAX_BYTES } = require('../src/startup-log');
const { createHarness } = require('./helpers/main-harness');

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('✓', name); } catch (e) { failed++; process.exitCode = 1; console.error('✗', name, '\n ', e); }
};

// opts.argv - добавка к process.argv; таймеры поддельные
const withMain = async ({ argv = ['--autostart'], ...opts }, fn) => {
  const saved = process.argv; process.argv = [...saved, ...argv];
  mock.timers.enable({ apis: ['setTimeout'] });
  let h;
  try {
    h = createHarness({ platform: 'win32', native: true, isFocused: () => false, ...opts });
    await h.ready();
    await fn(h);
  } finally { process.argv = saved; mock.timers.reset(); if (h) await h.dispose(); }
};
const names = (h) => h.winCalls.map((c) => c[0]);
const tops = (h) => h.winCalls.filter((c) => c[0] === 'setAlwaysOnTop').map((c) => c[1]);
const flashed = (h) => h.winCalls.some((c) => c[0] === 'flashFrame' && c[1] === true);
const journal = (h) => fs.readFileSync(h.file(path.join('logs', 'startup-focus.log')), 'utf8');

(async () => {
  await test('M1: refocus без фокуса - topmost снимается ровно через 700 мс, не раньше', () => withMain({}, async (h) => {
    h.winCalls.length = 0;
    mock.timers.tick(1000); // первая попытка
    assert.deepStrictEqual(tops(h), [true]);
    mock.timers.tick(FOCUS_CHECK_MS - 1);
    assert.deepStrictEqual(tops(h), [true]);
    assert.ok(!flashed(h));
    mock.timers.tick(1);
    assert.deepStrictEqual(tops(h), [true, false]);
    assert.ok(flashed(h));
  }));

  await test('M1: focus пришёл до проверки - topmost остаётся, мигания нет', () => withMain({}, async (h) => {
    h.winCalls.length = 0;
    mock.timers.tick(1000);
    h.winHandlers.focus();
    mock.timers.tick(5000);
    assert.strictEqual(tops(h).pop(), true);
    assert.ok(!flashed(h));
  }));

  await test('M1: blur после focus внутри 700 мс - topmost снят, позднего мигания нет', () => withMain({ argv: [] }, async (h) => {
    h.winHandlers.focus(); h.winHandlers.blur(); h.winCalls.length = 0;
    h.powerHandlers.resume(); h.winHandlers.focus(); h.winHandlers.blur();
    mock.timers.tick(FOCUS_CHECK_MS * 2);
    assert.strictEqual(tops(h).pop(), false);
    assert.ok(!flashed(h));
  }));

  await test('AC-13: после запуска игры refocus не выполняется и клавиша не нажимается', () => withMain({}, async (h) => {
    h.winHandlers.focus(); h.winHandlers.blur();
    await h.invoke('open-releases'); // внешнее действие из лаунчера снимает удержание
    h.winCalls.length = 0;
    mock.timers.tick(60000);
    assert.ok(!names(h).includes('sendDummyKey') && !names(h).includes('setForeground'), names(h).join());
  }));

  await test('Свернули средствами Windows - удержание кончено: ни нажатия, ни разворачивания', () => withMain({}, async (h) => {
    h.winHandlers.focus(); h.winHandlers.blur(); h.winHandlers.minimize(); h.winCalls.length = 0;
    mock.timers.tick(60000);
    assert.ok(!['sendDummyKey', 'setForeground', 'restore', 'show', 'focus'].some((n) => names(h).includes(n)), names(h).join());
  }));

  await test('AC-13: по истечении 60 с удержания blur не вызывает ни нажатия, ни topmost(true)', () => {
    let t = 0;
    const p = createPolicy({ autostart: true, now: () => t });
    p.handle('start'); p.handle('focus');
    t = GUARD_MS;
    const cmds = p.handle('blur');
    assert.ok(!cmds.some((c) => c.id === 'refocus'), JSON.stringify(cmds));
    assert.deepStrictEqual(p.handle('timer', { id: 'refocus' }), []);
  });

  await test('AC-29: второй запуск с --autostart, пока мы не в фокусе, - без нажатия; обычный - с нажатием', () => withMain({}, async (h) => {
    h.winHandlers.focus(); h.winHandlers.blur(); h.winCalls.length = 0;
    h.appHandlers['second-instance']({}, ['x.exe', '--autostart']);
    assert.deepStrictEqual(names(h).filter((n) => ['sendDummyKey', 'setForeground', 'focus'].includes(n)), []);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600); // антицикл force считает по performance.now, не по таймерам
    h.winCalls.length = 0;
    h.appHandlers['second-instance']({}, ['x.exe']);
    assert.ok(names(h).includes('sendDummyKey'));
  }));

  await test('Защита от циклов: три повторных запуска подряд - одно нажатие', () => withMain({ argv: [] }, async (h) => {
    h.winCalls.length = 0;
    for (let i = 0; i < 3; i++) h.appHandlers['second-instance']({}, ['x.exe']);
    assert.strictEqual(names(h).filter((n) => n === 'sendDummyKey').length, 1);
  }));

  await test('AC-77: все строки журнала из кодов, чисел и фиксированных слов; нет путей, имён и id', () => withMain({
    userData: fs.mkdtempSync(path.join(os.tmpdir(), 'gl-Иван Петров-')),
    steamGames: [{ platform: 'steam', id: '570', title: 'Ведьмак Secret', installed: true, launch: { type: 'url', url: 'steam://rungameid/570' } }],
  }, async (h) => {
    await h.invoke('scan');
    mock.timers.tick(10000);
    h.winHandlers.show(); h.winHandlers.focus();
    await h.invoke('run', { key: 'steam:570', kind: 'launch' });
    h.winHandlers.blur(); h.powerHandlers.resume(); h.winHandlers.focus();
    await h.invoke('log-startup', 'gamepad-connected', { mapping: 'standard' });
    const lines = journal(h).trimEnd().split('\n');
    const word = '(true|false|-?\\d+(\\.\\d+)?|standard|unavailable|input|set|done|throttled|not_found|dlopen|other)';
    const re = new RegExp(`^\\+\\d+ (cmd:)?[A-Za-z-]+( [A-Za-z]+=${word})*$`);
    for (const l of lines) assert.match(l, re);
    assert.ok(!/570|Ведьмак|Secret|Иван|steam|epic|gl-/i.test(lines.join('\n')), lines.join('\n'));
    assert.ok(lines.some((l) => / check foreground=true /.test(l)), 'нет строки check');
    assert.ok(Buffer.byteLength(journal(h)) <= MAX_BYTES);
  }));

  await test('AC-77: поток log-startup от renderer не выводит файл за 16 КБ', () => withMain({}, async (h) => {
    for (let i = 0; i < 2000; i++) await h.invoke('log-startup', 'first-poll', { hasFocus: true, visible: true });
    assert.ok(fs.statSync(h.file(path.join('logs', 'startup-focus.log'))).size <= MAX_BYTES);
  }));

  await test('IPC log-startup: ключи прототипа, объекты, не конечные числа и чужие коды отклоняются', () => {
    for (const d of [JSON.parse('{"__proto__":"x"}'), JSON.parse('{"constructor":"x"}'), { mapping: ['standard'] }, { mapping: NaN }, { visible: Infinity }, { winFocused: true }, { error: 'MODULE_NOT_FOUND' }]) {
      assert.strictEqual(sanitizeRendererEvent('first-poll', d), null, JSON.stringify(d));
    }
    for (const c of [['first-poll'], 'first-poll\n+0 force', 'cmd:focus', '__proto__', undefined]) assert.strictEqual(sanitizeRendererEvent(c, {}), null, String(c));
  });

  await test('Все команды автомата входят в белый список журнала', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'window-policy.js'), 'utf8');
    const cmds = [...new Set([...src.matchAll(/cmd: '(\w+)'/g)].map((m) => m[1]))];
    assert.ok(cmds.length >= 10);
    const log = createStartupLog({ enabled: true, file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gl-cmd-')), 'a.log') });
    for (const c of cmds) assert.strictEqual(log.log('cmd:' + c), true, c);
  });

  console.log(`\n${passed} passed, ${failed} failed (qa.gamepad.test.js)`);
})().catch((e) => { console.error(e); process.exit(1); });
