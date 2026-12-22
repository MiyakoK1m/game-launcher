'use strict';
// Единственное место с koffi (ADR 0003 5.1). Загружается лениво из foreground.js и только на win32.
// Три вызова user32: нажатие неназначенной клавиши, SetForegroundWindow, GetForegroundWindow. Хуков и чтения клавиатуры нет.
const koffi = require('koffi');

const VK_DUMMY = 0xE8;           // "Unassigned" в таблице Virtual-Key Codes: ни меню, ни подсказок клавиш (в отличие от Alt)
const INPUT_KEYBOARD = 1;
const KEYEVENTF_KEYUP = 0x0002;

const u = koffi.load('user32.dll');
const MOUSEINPUT = koffi.struct({ dx: 'int32', dy: 'int32', mouseData: 'uint32', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t' });
const KEYBDINPUT = koffi.struct({ wVk: 'uint16', wScan: 'uint16', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t' });
// MOUSEINPUT - самый большой член union: без него sizeof(INPUT) был бы не 40 (x64) и SendInput отверг бы вызов.
const INPUT = koffi.struct({ type: 'uint32', u: koffi.union({ mi: MOUSEINPUT, ki: KEYBDINPUT }) });

const SendInput = u.func('__stdcall', 'SendInput', 'uint32', ['uint32', koffi.pointer(INPUT), 'int']);
const SetForegroundWindow = u.func('__stdcall', 'SetForegroundWindow', 'int', ['intptr_t']);
const GetForegroundWindow = u.func('__stdcall', 'GetForegroundWindow', 'intptr_t', []);

const key = (dwFlags) => ({ type: INPUT_KEYBOARD, u: { ki: { wVk: VK_DUMMY, wScan: 0, dwFlags, time: 0, dwExtraInfo: 0 } } });

module.exports = {
  // Возвращает число принятых событий (2 - нажатие и отпускание).
  sendDummyKey: () => SendInput(2, [key(0), key(KEYEVENTF_KEYUP)], koffi.sizeof(INPUT)),
  setForeground: (hwnd) => SetForegroundWindow(hwnd) !== 0,
  getForeground: () => BigInt(GetForegroundWindow()),
};
