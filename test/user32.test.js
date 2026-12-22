'use strict';
// Настоящий src/win/user32.js на настоящем koffi (ADR 0003 5.1, AC-79, AC-80): подменён только koffi.load,
// поэтому user32.dll не нужна. Проверяется то, что поддельный native в foreground.test.js не видит:
// объявления принимаются установленной версией koffi, INPUT = 40 байт (x64), нажимается только VK 0xE8 (down + up).
const assert = require('assert');
const koffi = require('koffi');

const protos = {};
const calls = [];
let foreground = 0x10042;
koffi.load = (name) => {
  assert.strictEqual(name, 'user32.dll');
  return {
    func: (convention, fn, ret, params) => {
      // koffi.proto разбирает те же типы, что и настоящий func: неверное объявление бросит исключение
      protos[fn] = koffi.proto(convention, `Fake${fn}`, ret, params);
      return (...args) => {
        calls.push([fn, ...args]);
        return fn === 'SendInput' ? args[0] : fn === 'SetForegroundWindow' ? 1 : foreground;
      };
    },
  };
};

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('✓', name); } catch (e) { failed++; process.exitCode = 1; console.error('✗', name, '\n ', e); }
};

const user32 = require('../src/win/user32');

test('Объявлены ровно три функции user32', () => {
  assert.deepStrictEqual(Object.keys(protos), ['SendInput', 'SetForegroundWindow', 'GetForegroundWindow']);
});

test('SendInput: 2 события, cbSize = 40, только VK 0xE8, down затем up, без scan-кода', () => {
  calls.length = 0;
  assert.strictEqual(user32.sendDummyKey(), 2);
  const [[, count, inputs, size]] = calls;
  assert.strictEqual(count, 2);
  assert.strictEqual(inputs.length, 2);
  if (process.arch === 'x64' || process.arch === 'arm64') assert.strictEqual(size, 40);
  assert.deepStrictEqual(inputs.map((i) => [i.type, i.u.ki.wVk, i.u.ki.wScan, i.u.ki.dwFlags]), [[1, 0xE8, 0, 0], [1, 0xE8, 0, 2]]);
});

test('setForeground: BOOL -> boolean, HWND передаётся BigInt без изменений; getForeground -> BigInt', () => {
  calls.length = 0;
  assert.strictEqual(user32.setForeground(0x10042n), true);
  assert.deepStrictEqual(calls, [['SetForegroundWindow', 0x10042n]]);
  assert.strictEqual(user32.getForeground(), 0x10042n);
  foreground = 0;
  assert.strictEqual(user32.getForeground(), 0n);
});

console.log(`\n${passed} passed, ${failed} failed (user32.test.js)`);
