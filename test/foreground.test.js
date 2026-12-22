'use strict';
// src/win/foreground.js с поддельным native (ADR 0003 5.1, AC-76). koffi здесь не загружается.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { createForeground, MIN_INTERVAL_MS } = require('../src/win/foreground');

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('✓', name); } catch (e) { failed++; process.exitCode = 1; console.error('✗', name, '\n ', e); }
};
const fake = (over = {}) => {
  const calls = [];
  const native = {
    sendDummyKey: () => { calls.push('key'); return 2; },
    setForeground: (h) => { calls.push('set:' + h); return true; },
    getForeground: () => 7n,
    ...over,
  };
  let t = 0, loads = 0;
  const f = createForeground({ platform: 'win32', loadNative: () => { loads++; return native; }, now: () => t });
  return { f, calls, tick: (ms) => { t += ms; }, loads: () => loads };
};

test('Порядок: сначала клавиша, затем SetForegroundWindow', () => {
  const x = fake();
  assert.deepStrictEqual(x.f.force(7n), { ok: true, step: 'done' });
  assert.deepStrictEqual(x.calls, ['key', 'set:7']);
});

test('Загрузка ленивая и одна', () => {
  const x = fake();
  assert.strictEqual(x.loads(), 0);
  x.f.force(1n); x.tick(1000); x.f.force(1n); assert.strictEqual(x.f.available, true);
  assert.strictEqual(x.loads(), 1);
});

test('Не Windows: available=false, библиотека не запрашивается', () => {
  let loads = 0;
  for (const platform of ['linux', 'darwin']) {
    const f = createForeground({ platform, loadNative: () => { loads++; } });
    assert.strictEqual(f.available, false);
    assert.deepStrictEqual(f.force(7n), { ok: false, step: 'unavailable', error: undefined });
    assert.strictEqual(f.isForeground(7n), null);
  }
  assert.strictEqual(loads, 0);
});

test('Исключение при загрузке (нет koffi.node, заблокирован): тихо unavailable, повторной загрузки нет', () => {
  let loads = 0;
  const f = createForeground({ platform: 'win32', loadNative: () => { loads++; throw Object.assign(new Error('x'), { code: 'ERR_DLOPEN_FAILED' }); } });
  assert.strictEqual(f.available, false);
  assert.deepStrictEqual(f.force(7n), { ok: false, step: 'unavailable', error: 'ERR_DLOPEN_FAILED', reason: 'dlopen' });
  assert.strictEqual(loads, 1);
});

test('Причина отказа загрузки - только not_found / dlopen / other', () => {
  const cases = [
    [Object.assign(new Error("Cannot find module './win32_x64/koffi.node'"), { code: 'MODULE_NOT_FOUND' }), 'not_found'],
    [new Error('Cannot find the native Koffi module; did you bundle it correctly?'), 'not_found'],
    [new Error('Mismatched native Koffi modules C:\\Users\\ivan'), 'other'],
  ];
  for (const [error, reason] of cases) {
    const f = createForeground({ platform: 'win32', loadNative: () => { throw error; } });
    assert.strictEqual(f.force(7n).reason, reason, error.message);
  }
});

test('Исключение native -> ok:false без throw', () => {
  const a = fake({ sendDummyKey: () => { throw new Error('boom'); } });
  assert.deepStrictEqual(a.f.force(7n), { ok: false, step: 'input', error: 'boom' });
  assert.deepStrictEqual(a.calls, []);
  const b = fake({ setForeground: () => { throw new Error('bang'); } });
  assert.deepStrictEqual(b.f.force(7n), { ok: false, step: 'set', error: 'bang' });
  const c = fake({ getForeground: () => { throw new Error('g'); } });
  assert.strictEqual(c.f.isForeground(7n), null);
});

test('Windows отказал: step set; нажатие не прошло (SendInput < 2): step input', () => {
  assert.deepStrictEqual(fake({ setForeground: () => false }).f.force(7n), { ok: false, step: 'set' });
  assert.deepStrictEqual(fake({ sendDummyKey: () => 0, setForeground: () => false }).f.force(7n), { ok: false, step: 'input' });
});

test('Не чаще 1 раза в 500 мс', () => {
  const x = fake();
  x.f.force(7n);
  x.tick(MIN_INTERVAL_MS - 1);
  assert.deepStrictEqual(x.f.force(7n), { ok: false, step: 'throttled' });
  assert.strictEqual(x.calls.length, 2);
  x.tick(1);
  assert.strictEqual(x.f.force(7n).ok, true);
});

test('Без HWND клавиша не нажимается', () => {
  for (const h of [0n, undefined, 7]) {
    const x = fake();
    assert.strictEqual(x.f.force(h).ok, false);
    assert.deepStrictEqual(x.calls, []);
  }
});

test('isForeground сравнивает с GetForegroundWindow', () => {
  const x = fake();
  assert.strictEqual(x.f.isForeground(7n), true);
  assert.strictEqual(x.f.isForeground(8n), false);
});

test('Настоящая загрузка вне Windows не трогает koffi', () => {
  const f = createForeground({ platform: 'linux' });
  f.force(1n);
  assert.strictEqual(f.available, false);
  assert.ok(!Object.keys(require.cache).some((k) => /koffi|win[\\/]user32/.test(k)), 'koffi загружен');
});

test('user32.js: только неназначенный VK 0xE8 (не Alt) и три функции user32; koffi только в user32.js и xinput.js', () => {
  const src = path.join(__dirname, '..', 'src');
  const user32 = fs.readFileSync(path.join(src, 'win', 'user32.js'), 'utf8');
  assert.match(user32, /VK_DUMMY = 0xE8;/);
  assert.match(user32, /wVk: VK_DUMMY/);
  assert.deepStrictEqual([...user32.matchAll(/u\.func\('__stdcall', '(\w+)'/g)].map((m) => m[1]), ['SendInput', 'SetForegroundWindow', 'GetForegroundWindow']);
  const users = [path.join(__dirname, '..', 'main.js'), ...fs.readdirSync(src, { recursive: true }).map((p) => path.join(src, p))]
    .filter((p) => p.endsWith('.js') && /require\(['"]koffi['"]\)/.test(fs.readFileSync(p, 'utf8')));
  assert.deepStrictEqual(users.sort(), [path.join(src, 'win', 'user32.js'), path.join(src, 'win', 'xinput.js')]);
});

console.log(`\n${passed} passed, ${failed} failed (foreground.test.js)`);
