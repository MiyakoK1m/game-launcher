'use strict';
// Единственное место с koffi для XInput (ADR 0005 5.1). Загружается лениво из pad-hotkey.js и только на win32.
// Один вызов - XInputGetState (чтение). Вибрации, XInputEnable и хуков нет.
const path = require('path');
const koffi = require('koffi');
const { decodeState, STATE_SIZE } = require('./xinput-decode');

const DLLS = ['xinput1_4.dll', 'xinput9_1_0.dll'];
// Только полный путь в System32: DLL из папки распаковки или текущего каталога не подхватится (ADR 0005 раздел 8).
// Каталог спрашиваем у Windows, а не из env SystemRoot: окружение процесса можно подменить.
// koffi.load не принимает флаги LoadLibraryExW. kernel32 по имени безопасен: он из KnownDLLs и уже загружен.
function systemDirectory() {
  const kernel32 = koffi.load('kernel32.dll');
  const get = kernel32.func('__stdcall', 'GetSystemDirectoryW', 'uint32', ['void *', 'uint32']);
  const buf = Buffer.alloc(1024 * 2);
  const length = get(buf, 1024); // число символов без нуля; 0 - ошибка, >= размера - не поместилось
  const dir = length > 0 && length < 1024 ? buf.toString('utf16le', 0, length * 2) : '';
  if (!/^[a-z]:\\/i.test(dir)) throw new Error('GetSystemDirectoryW не вернул путь');
  return dir;
}

function load() {
  let error;
  const dir = systemDirectory();
  for (const dll of DLLS) {
    try {
      const lib = koffi.load(path.win32.join(dir, dll));
      return { dll, XInputGetState: lib.func('__stdcall', 'XInputGetState', 'uint32', ['uint32', 'void *']) };
    } catch (e) { error = e; }
  }
  throw error;
}

const { dll, XInputGetState } = load();

module.exports = {
  dll,
  // Асинхронно (рабочий поток koffi): вызов по пустому слоту может быть медленным. Буфер на каждый вызов свой.
  getState: (slot) => new Promise((resolve, reject) => {
    const buf = Buffer.alloc(STATE_SIZE);
    XInputGetState.async(slot, buf, (err, code) => (err ? reject(err) : resolve({ code, ...decodeState(buf) })));
  }),
};
