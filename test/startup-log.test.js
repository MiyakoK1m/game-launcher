'use strict';
// Журнал старта (ADR 0003 5.4, AC-77, AC-78): модуль и связка с настоящим main.js.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createStartupLog, sanitizeRendererEvent, MAX_BYTES, WINDOW_MS } = require('../src/startup-log');
const { createHarness } = require('./helpers/main-harness');

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('✓', name); } catch (e) { failed++; process.exitCode = 1; console.error('✗', name, '\n ', e); }
};
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gl-slog-'));
const mk = (enabled = true) => {
  const dir = tmp();
  const file = path.join(dir, 'logs', 'startup-focus.log');
  let t = 0;
  return { dir, file, log: createStartupLog({ enabled, file, now: () => t }), at: (ms) => { t = ms; }, read: () => fs.readFileSync(file, 'utf8') };
};

(async () => {
  await test('Строки: +мс, код, только разрешённые ключи и значения', () => {
    const x = mk();
    x.at(15);
    assert.strictEqual(x.log.log('force', { ok: false, step: 'set', ms: 3, path: 1, error: 'C:\\Users\\ivan', winFocused: NaN }), true);
    assert.strictEqual(x.read(), '+15 force ok=false step=set ms=3\n');
  });

  await test('Неизвестный код отклоняется, файл не создаётся', () => {
    const x = mk();
    assert.strictEqual(x.log.log('game: Witcher', {}), false);
    assert.strictEqual(x.log.log('cmd:nope'), false);
    assert.ok(!fs.existsSync(x.file));
  });

  await test('Без --autostart файл не пишется и прежний не трогается', () => {
    const x = mk(false);
    assert.strictEqual(x.log.log('start'), false);
    assert.ok(!fs.existsSync(x.file));
    fs.mkdirSync(path.dirname(x.file)); fs.writeFileSync(x.file, 'старый');
    x.log.log('focus');
    assert.strictEqual(x.read(), 'старый');
  });

  await test('Отсечка 120 с', () => {
    const x = mk();
    x.at(WINDOW_MS); assert.strictEqual(x.log.log('focus'), true);
    x.at(WINDOW_MS + 1); assert.strictEqual(x.log.log('blur'), false);
    assert.ok(!x.read().includes('blur'));
  });

  await test('Не больше 16 КБ', () => {
    const x = mk();
    for (let i = 0; i < 5000; i++) x.log.log('blur', { winFocused: false, wcFocused: false });
    const size = fs.statSync(x.file).size;
    assert.ok(size <= MAX_BYTES && size > MAX_BYTES - 200, String(size));
    assert.strictEqual(x.log.log('focus'), false);
  });

  await test('Новый старт перезаписывает файл', () => {
    const x = mk();
    fs.mkdirSync(path.dirname(x.file)); fs.writeFileSync(x.file, 'прошлый запуск\n');
    x.log.log('start');
    assert.strictEqual(x.read(), '+0 start\n');
  });

  await test('Ошибка записи не бросает', () => {
    const x = mk();
    fs.writeFileSync(path.join(x.dir, 'logs'), 'не папка');
    assert.strictEqual(x.log.log('start'), false);
  });

  await test('reason: только слова из белого списка', () => {
    const x = mk();
    x.log.log('force', { reason: 'not_found' });
    x.log.log('force', { reason: 'Cannot find C:\\Users\\ivan' });
    assert.strictEqual(x.read(), '+0 force reason=not_found\n+0 force\n');
  });

  await test('L4: код renderer принимается один раз, поток повторов не вытесняет события main', () => {
    const x = mk();
    assert.strictEqual(x.log.log('first-poll', { hasFocus: true }), true);
    for (let i = 0; i < 5000; i++) assert.strictEqual(x.log.log('first-poll', { hasFocus: true }), false);
    assert.strictEqual(x.log.log('gamepad-connected', {}), true);
    assert.strictEqual(x.log.log('gamepad-connected', {}), false);
    assert.strictEqual(x.log.log('force', { ok: true }), true);
    assert.strictEqual(x.log.log('force', { ok: true }), true, 'коды main повторяются');
    assert.strictEqual(x.read().split('\n').filter((l) => l.includes('first-poll')).length, 1);
  });

  await test('IPC-валидатор: белый список кодов, строки только standard', () => {
    assert.deepStrictEqual(sanitizeRendererEvent('gamepad-connected', { mapping: 'standard' }), { code: 'gamepad-connected', data: { mapping: 'standard' } });
    assert.deepStrictEqual(sanitizeRendererEvent('first-poll', { hasFocus: false, visible: true }).data, { hasFocus: false, visible: true });
    for (const [c, d] of [['force', {}], ['x', {}], [1, {}], ['first-poll', 'строка'], ['first-poll', []], ['first-poll', null],
      ['gamepad-connected', { mapping: 'Xbox Controller (045e)' }], ['gamepad-connected', { mapping: 'done' }], ['gamepad-connected', { id: 1 }], ['first-poll', { hasFocus: {} }]]) {
      assert.strictEqual(sanitizeRendererEvent(c, d), null, JSON.stringify([c, d]));
    }
  });

  const withMain = async (argvExtra, fn) => {
    const argv = process.argv; process.argv = [...argv, ...argvExtra];
    let h;
    try { h = createHarness({ platform: 'win32' }); await h.ready(); await fn(h, () => fs.readFileSync(h.file(path.join('logs', 'startup-focus.log')), 'utf8')); }
    finally { process.argv = argv; if (h) await h.dispose(); }
  };

  await test('main: при --autostart пишутся события окна и renderer; путей в файле нет', () => withMain(['--autostart'], async (h, read) => {
    h.winHandlers.show(); h.winHandlers.focus(); h.winHandlers.blur();
    assert.strictEqual(await h.invoke('log-startup', 'first-poll', { hasFocus: true, visible: true }), true);
    assert.strictEqual(await h.invoke('log-startup', 'gamepad-connected', { mapping: 'C:\\x' }), false);
    const s = read();
    for (const re of [/ ready-to-show\n/, / cmd:fullscreen\n/, / cmd:focus/, / show\n/, / focus winFocused=true wcFocused=true\n/, / blur /, / first-poll hasFocus=true visible=true\n/]) assert.match(s, re);
    assert.ok(!s.includes(h.userData) && !s.includes('\\') && !s.includes('/'), s);
  }));

  await test('main: без --autostart ничего не пишется', () => withMain([], async (h) => {
    h.winHandlers.focus();
    assert.strictEqual(await h.invoke('log-startup', 'first-poll', {}), false);
    assert.ok(!fs.existsSync(h.file('logs')));
  }));

  await test('IPC log-startup отклоняет чужого отправителя', () => withMain(['--autostart'], async (h) => {
    await assert.rejects(() => h.invokeFrom('log-startup', { sender: {} }, 'first-poll', {}));
  }));

  console.log(`\n${passed} passed, ${failed} failed (startup-log.test.js)`);
})().catch((e) => { console.error(e); process.exit(1); });
