'use strict';
// Разбор XINPUT_STATE без koffi (ADR 0005 5.1) и статические проверки xinput.js (раздел 8).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { decodeState, STATE_SIZE } = require('../src/win/xinput-decode');
const { createPadHotkey } = require('../src/pad-hotkey');

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('✓', name); } catch (e) { failed++; process.exitCode = 1; console.error('✗', name, '\n ', e); }
};
const hex = (s) => Buffer.from(s.replace(/ /g, ''), 'hex');

test('decodeState: эталонные буферы (Start, Start+A, номер пакета); оси не читаются', () => {
  assert.strictEqual(STATE_SIZE, 16);
  assert.deepStrictEqual(decodeState(hex('01000000 1000 ff ff 0080 ff7f 0080 ff7f')), { packet: 1, buttons: 0x0010 });
  assert.deepStrictEqual(decodeState(hex('2a000100 1010 00 00 0000 0000 0000 0000')), { packet: 0x1002a, buttons: 0x1010 });
  assert.deepStrictEqual(decodeState(hex('ffffffff 0000 00 00 0000 0000 0000 0000')), { packet: 0xffffffff, buttons: 0 });
});

test('Импорт склейки и разбора не загружает koffi и xinput.js; вне Windows - и при включении', () => {
  createPadHotkey({ platform: 'linux', onHold: () => {} }).setEnabled(true);
  assert.ok(!Object.keys(require.cache).some((k) => /koffi|win[\\/]xinput\.js$|win[\\/]user32/.test(k)), 'koffi загружен');
});

test('xinput.js: только XInputGetState; без вибрации, XInputEnable и хуков', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'win', 'xinput.js'), 'utf8');
  assert.deepStrictEqual([...src.matchAll(/lib\.func\('__stdcall', '(\w+)'/g)].map((m) => m[1]), ['XInputGetState']);
  assert.deepStrictEqual([...src.matchAll(/kernel32\.func\('__stdcall', '(\w+)'/g)].map((m) => m[1]), ['GetSystemDirectoryW']);
  assert.ok(!/SystemRoot\b.*process|process\.env/.test(src), 'путь не из окружения');
  assert.ok(!/XInputSetState|XInputEnable\(|SetWindowsHookEx|GetAsyncKeyState|user32/.test(src));
});

console.log(`\n${passed} passed, ${failed} failed (xinput.test.js)`);
