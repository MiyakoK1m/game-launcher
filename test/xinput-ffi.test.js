'use strict';
// Настоящий src/win/xinput.js на настоящем koffi: подменён только koffi.load, поэтому DLL не нужна (как user32.test.js).
// Проверяются полные пути, запасная DLL, объявление функции и асинхронное чтение буфера.
const assert = require('assert');
const koffi = require('koffi');

const realLoad = koffi.load;
let broken = [];    // имена DLL, которые «не грузятся»
let loads = [];
let reply = null;   // (slot, buf) -> code | Error
let systemDir = 'C:\\Windows\\System32'; // что «отвечает» GetSystemDirectoryW
koffi.load = (file) => {
  if (file === 'kernel32.dll') {
    return { func: (convention, fn, ret, params) => {
      assert.strictEqual(fn, 'GetSystemDirectoryW');
      koffi.proto(convention, `Fake${fn}_${Math.random().toString(36).slice(2)}`, ret, params);
      return (buf, size) => { assert.strictEqual(buf.length, size * 2); buf.write(systemDir, 'utf16le'); return systemDir.length; };
    } };
  }
  loads.push(file);
  if (broken.some((n) => file.endsWith(n))) throw new Error('Failed to load shared library');
  return {
    func: (convention, fn, ret, params) => {
      koffi.proto(convention, `Fake${fn}${loads.length}_${Math.random().toString(36).slice(2)}`, ret, params); // неверное объявление бросит
      return { async: (slot, buf, cb) => setImmediate(() => { const r = reply(slot, buf); if (r instanceof Error) cb(r); else cb(null, r); }) };
    },
  };
};
const fresh = () => { delete require.cache[require.resolve('../src/win/xinput')]; loads = []; return require('../src/win/xinput'); };

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('✓', name); } catch (e) { failed++; process.exitCode = 1; console.error('✗', name, '\n ', e); }
};

(async () => {
  await test('xinput1_4 по полному пути из GetSystemDirectoryW; env SystemRoot не влияет', () => {
    const saved = process.env.SystemRoot;
    try {
      process.env.SystemRoot = 'D:\\evil';
      systemDir = 'E:\\Win\\System32';
      assert.strictEqual(fresh().dll, 'xinput1_4.dll');
      assert.deepStrictEqual(loads, ['E:\\Win\\System32\\xinput1_4.dll']);
    } finally { if (saved === undefined) delete process.env.SystemRoot; else process.env.SystemRoot = saved; }
  });
  await test('GetSystemDirectoryW вернул пустой или не абсолютный путь - исключение, XInput не грузится', () => {
    for (const v of ['', 'System32', '\\\\host\\share']) {
      systemDir = v;
      assert.throws(fresh, /GetSystemDirectoryW/, v);
      assert.deepStrictEqual(loads, [], v);
    }
    systemDir = 'C:\\Windows\\System32';
  });
  await test('Нет 1_4 - берём 9_1_0; нет обеих - исключение', () => {
    broken = ['xinput1_4.dll'];
    assert.strictEqual(fresh().dll, 'xinput9_1_0.dll');
    assert.deepStrictEqual(loads.map((f) => f.split('\\').pop()), ['xinput1_4.dll', 'xinput9_1_0.dll']);
    broken = ['xinput1_4.dll', 'xinput9_1_0.dll'];
    assert.throws(fresh, /shared library/);
    broken = [];
  });
  await test('getState: свой буфер 16 байт на вызов, код и кнопки; ошибка вызова - reject', async () => {
    const x = fresh();
    const bufs = [];
    reply = (slot, buf) => { bufs.push(buf); buf.writeUInt32LE(slot + 10, 0); buf.writeUInt16LE(0x0010, 4); return slot === 3 ? 1167 : 0; };
    const [a, b] = await Promise.all([x.getState(0), x.getState(3)]);
    assert.deepStrictEqual(a, { code: 0, packet: 10, buttons: 0x10 });
    assert.strictEqual(b.code, 1167);
    assert.ok(bufs.length === 2 && bufs[0] !== bufs[1] && bufs.every((q) => q.length === 16));
    reply = () => new Error('call');
    await assert.rejects(x.getState(0), /call/);
  });

  // На Windows (CI) - ещё и настоящая DLL: ловит ошибки объявления до проверки владельцем.
  koffi.load = realLoad;
  if (process.platform === 'win32') {
    await test('Windows: настоящая XInput загружается и отвечает на все четыре слота', async () => {
      const x = fresh();
      for (let slot = 0; slot < 4; slot++) assert.ok([0, 1167].includes((await x.getState(slot)).code));
    });
  }
  console.log(`\n${passed} passed, ${failed} failed (xinput-ffi.test.js)`);
})();
