// Значки игр «ПК» (ADR 0004, задача A7).
'use strict';
const assert = require('assert');
const { createIcons } = require('../src/pc/icons');
const { createDiskGuard } = require('../src/pc/disk');
const { createFakeFs, reparse } = require('./helpers/fake-fs');

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('✓', name); } catch (e) { failed++; process.exitCode = 1; console.error('✗', name, '\n ', e); }
};

const id = (n) => `d${String(n).padStart(16, '0')}`;
const img = (s, empty = false) => ({ isEmpty: () => empty, toPNG: () => Buffer.from(s) });
const item = (n) => ({ id: id(n), exe: `D:\\G\\${n}.exe` });
function make({ getFileIcon, files = {}, stats = {}, cloud = new Set(), timeoutMs } = {}) {
  const calls = [];
  const icons = createIcons({
    file: (n) => n, readJson: (n, def) => (files[n] ? JSON.parse(files[n]) : def), writeAtomic: (f, d) => { files[f] = d; },
    stat: async (p) => { if (stats[p] === null) throw new Error('ENOENT'); return { size: 1, mtimeMs: 2, isFile: () => true, isSymbolicLink: () => false, ...stats[p] }; },
    plain: async (p) => !cloud.has(p),
    getFileIcon: (p, o) => { calls.push([p, o]); return (getFileIcon || (async () => img(p)))(p); },
    timeoutMs,
  });
  icons.load();
  return { icons, calls, files, stats };
}

(async () => {
  await test('PNG в data:, повторного запроса при неизменном sig нет; изменился размер или mtime - запрос', async () => {
    const h = make();
    assert.deepStrictEqual(await h.icons.update([item(1)]), [{ id: id(1), icon: `data:image/png;base64,${Buffer.from('D:\\G\\1.exe').toString('base64')}` }]);
    assert.deepStrictEqual(h.calls[0][1], { size: 'normal' });
    assert.deepStrictEqual(await h.icons.update([item(1)]), []);
    assert.strictEqual(h.calls.length, 1);
    const again = make({ files: h.files });
    assert.ok(again.icons.get(id(1)));
    await again.icons.update([item(1)]);
    assert.strictEqual(again.calls.length, 0, 'кеш на диске');
    for (const st of [{ size: 9 }, { mtimeMs: 9 }]) { h.stats[item(1).exe] = st; await h.icons.update([item(1)]); }
    assert.strictEqual(h.calls.length, 3);
  });

  await test('Зависший вызов -> null по таймауту, очередь идёт дальше, не больше 2 одновременно', async () => {
    let active = 0, max = 0;
    const h = make({
      timeoutMs: 20,
      getFileIcon: (p) => {
        if (/[12]\.exe$/.test(p)) return new Promise(() => {});
        active++; max = Math.max(max, active);
        return new Promise((r) => setTimeout(() => { active--; r(img(p)); }, 2));
      },
    });
    const changes = await h.icons.update([1, 2, 3, 4, 5, 6].map(item));
    assert.deepStrictEqual(changes.map((c) => c.id).sort(), [3, 4, 5, 6].map(id));
    assert.strictEqual(h.icons.get(id(1)), null);
    assert.ok(max <= 2, String(max));
    await h.icons.update([item(1)]);
    assert.strictEqual(h.calls.length, 7, 'после таймаута пробуем снова');
  });

  await test('Пустой или слишком большой значок -> null и запоминается; нет файла - без запроса', async () => {
    const h = make({ getFileIcon: async (p) => (p.endsWith('1.exe') ? img('x', true) : img('y'.repeat(8 * 1024 + 1))), stats: { 'D:\\G\\3.exe': null } });
    assert.deepStrictEqual(await h.icons.update([1, 2, 3].map(item)), []);
    assert.deepStrictEqual([1, 2, 3].map((n) => h.icons.get(id(n))), [null, null, null]);
    await h.icons.update([1, 2, 3].map(item));
    assert.strictEqual(h.calls.length, 2);
  });

  await test('Одинаковый PNG у 3+ разных exe - стандартный значок: все null, и четвёртый тоже', async () => {
    const h = make({ getFileIcon: async () => img('default') });
    assert.strictEqual((await h.icons.update([1, 2].map(item))).length, 2);
    assert.ok(h.icons.get(id(1)), 'два одинаковых - ещё показываем');
    assert.deepStrictEqual(await h.icons.update([1, 2, 3].map(item)), [{ id: id(1), icon: null }, { id: id(2), icon: null }]);
    await h.icons.update([1, 2, 3, 4].map(item));
    assert.deepStrictEqual([1, 2, 3, 4].map((n) => h.icons.get(id(n))), [null, null, null, null]);
  });

  await test('Повреждённый кеш: чужие записи отбрасываются; не больше 1000', async () => {
    const h = make({ files: { 'pc-icons.json': JSON.stringify({ [id(1)]: { sig: 's', png: 'data:text/html,x' }, bad: { sig: 's', png: null }, [id(2)]: null }) } });
    assert.strictEqual(h.icons.get(id(1)), null);
    const big = make();
    await big.icons.update(Array.from({ length: 1005 }, (_, i) => item(i)));
    assert.strictEqual(Object.keys(JSON.parse(big.files['pc-icons.json'])).length, 1000);
  });

  await test('Ссылка, не файл и облачная заглушка - getFileIcon не вызывается; после скачивания значок появляется', async () => {
    const exe = item(3).exe;
    const cloud = new Set([exe]);
    const h = make({ cloud, stats: { [item(1).exe]: { isSymbolicLink: () => true }, [item(2).exe]: { isFile: () => false } } });
    assert.deepStrictEqual(await h.icons.update([1, 2, 3].map(item)), []);
    assert.strictEqual(h.calls.length, 0);
    cloud.clear();
    assert.deepStrictEqual((await h.icons.update([item(3)])).map((c) => c.id), [id(3)]);
  });

  await test('isPlainFile: запись каталога, помеченная ссылкой (как OneDrive на Windows), не обычный файл', async () => {
    const disk = createDiskGuard(createFakeFs({ 'D:\\G': { 'a.exe': 1, 'cloud.exe': reparse(1), 'dir.exe': {} } }), { timeoutMs: 100 });
    assert.strictEqual(await disk.isPlainFile('D:\\G\\A.EXE'), true);
    for (const n of ['cloud.exe', 'dir.exe', 'none.exe']) assert.strictEqual(await disk.isPlainFile(`D:\\G\\${n}`), false, n);
  });

  await test('Кеш значков: не base64 и слишком длинная строка отбрасываются', async () => {
    const e = (png) => ({ sig: 's:1:x', png });
    const P = 'data:image/png;base64,';
    const h = make({ files: { 'pc-icons.json': JSON.stringify({ [id(1)]: e(`${P}AA"><x`), [id(2)]: e(P + 'A'.repeat(20000)), [id(3)]: e(`${P}QUJD`), [id(4)]: e(P) }) } });
    assert.deepStrictEqual([1, 2, 3, 4].map((n) => !!h.icons.get(id(n))), [false, false, true, false]);
  });

  console.log(`\n${passed} passed, ${failed} failed (pc-icons.test.js)`);
})();
