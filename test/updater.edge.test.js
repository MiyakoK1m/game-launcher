'use strict';
// Краевые случаи автообновления (src/updater.js) с фейковым autoUpdater. Запуск: node test/updater.edge.test.js
const assert = require('assert');
const { EventEmitter } = require('events');
const upd = require('../src/updater');

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('✓ ' + name); } catch (e) { failed++; console.log('✗ ' + name + '\n  ' + (e && e.stack || e)); }
};
const mk = (over = {}) => {
  const au = new EventEmitter(); au.checks = 0; au.installs = [];
  au.checkImpl = async () => ({}); au.checkForUpdates = () => { au.checks++; return au.checkImpl(); };
  au.quitAndInstall = (...a) => au.installs.push(a);
  const list = [];
  const timers = { setTimeout: (fn, ms) => { const t = { fn, ms, cleared: false }; list.push(t); return t; }, clearTimeout: (t) => { if (t) t.cleared = true; }, pending: () => list.filter((t) => !t.cleared && !t.fired), fire: async () => { const t = timers.pending()[0]; t.fired = true; await t.fn(); } };
  const ctx = { au, timers, sent: [], auto: true, before: 0 };
  ctx.u = upd.createUpdater({ isPackaged: true, platform: 'win32', currentVersion: '0.1.0', getAutoUpdater: () => au, getAutoUpdate: () => ctx.auto, onStatus: (s) => ctx.sent.push(s), onBeforeInstall: () => { ctx.before++; }, timers, ...over });
  return ctx;
};

(async () => {
  await test('Кр.1: platform darwin/linux — unsupported, autoUpdater не загружается, текст пояснения', () => {
    for (const platform of ['linux', 'darwin']) {
      let loaded = 0; const c = mk({ platform, getAutoUpdater: () => { loaded++; return new EventEmitter(); } });
      assert.strictEqual(loaded, 0); assert.strictEqual(c.u.getInfo().reason, 'platform');
      assert.strictEqual(c.u.getInfo().message, upd.UNSUPPORTED_TEXT.platform); assert.strictEqual(c.u.getInfo().supported, false);
    }
  });

  await test('Кр.1: setAutoUpdate(true) в unsupported не создаёт таймер', () => {
    const c = mk({ isPackaged: false }); c.u.setAutoUpdate(true); assert.strictEqual(c.timers.pending().length, 0);
  });

  await test('Кр.1: не упакован + portable-переменная — unsupported', () => {
    assert.strictEqual(upd.decideSupport({ isPackaged: false, portableFile: 'x', platform: 'win32' }).supported, false);
  });

  await test('Кр.2: коды сетевых ошибок (ENOTFOUND, ETIMEDOUT, ECONNRESET, EAI_AGAIN, code без message)', () => {
    for (const m of ['getaddrinfo ENOTFOUND github.com', 'connect ETIMEDOUT 1.2.3.4:443', 'read ECONNRESET', 'EAI_AGAIN', 'socket hang up', 'net::ERR_CONNECTION_REFUSED']) {
      assert.ok(/Нет связи с GitHub/.test(upd.errorMessage(new Error(m))), m);
    }
    const e = new Error(''); e.code = 'ENOTFOUND'; assert.ok(/Нет связи/.test(upd.errorMessage(e)));
    assert.ok(/Нет связи/.test(upd.errorMessage('net::ERR_FAILED')));
    assert.ok(!/Нет связи/.test(upd.errorMessage(new Error('HttpError: 404 Not Found'))));
    assert.strictEqual(upd.errorMessage(undefined), 'Не удалось проверить обновления');
  });

  await test('Кр.2: многострочная ошибка с путями Windows не протекает в UI (только первая строка)', () => {
    const m = upd.errorMessage(new Error('Cannot find latest.yml\nC:\\Users\\Иван\\AppData\\secret'));
    assert.ok(!/Иван|secret/.test(m), m);
  });

  await test('Кр.2: error после available -> следующая проверка возможна и проходит', async () => {
    const c = mk(); c.au.emit('update-available', { version: '0.2.0' }); c.au.emit('error', new Error('net::ERR_X'));
    assert.strictEqual(c.u.getStatus().state, 'error');
    c.au.checkImpl = async () => { c.au.emit('update-not-available', {}); return {}; };
    await c.u.checkNow({ manual: true }); assert.strictEqual(c.au.checks, 1); assert.strictEqual(c.u.getStatus().state, 'not-available');
  });

  await test('Кр.2: percent вне диапазона/NaN/отрицательный/Infinity/строка-число', () => {
    assert.strictEqual(upd.mapEvent('download-progress', { percent: -5 }).percent, 0);
    assert.strictEqual(upd.mapEvent('download-progress', { percent: Infinity }).percent, 0);
    assert.strictEqual(upd.mapEvent('download-progress', { percent: '55.5' }).percent, 56);
    assert.strictEqual(upd.mapEvent('download-progress', null).percent, 0);
    assert.strictEqual(upd.mapEvent('download-progress', undefined).percent, 0);
  });

  await test('Кр.2: исключение в onStatus не ломает updater', async () => {
    const c = mk({ onStatus: () => { throw new Error('renderer gone'); }, log: () => {} });
    c.au.emit('checking-for-update'); await c.u.checkNow({ manual: true }); assert.ok(c.au.checks === 1);
  });

  await test('Кр.2: checkForUpdates бросает синхронно — статус error, без падения', async () => {
    const c = mk(); c.au.checkForUpdates = () => { throw new Error('sync boom'); };
    await c.u.checkNow({ manual: true }); assert.strictEqual(c.u.getStatus().state, 'error');
    c.au.checkForUpdates = () => { c.au.checks++; return Promise.resolve({}); };
    await c.u.checkNow({}); assert.strictEqual(c.au.checks, 1, 'флаг checking сброшен после ошибки');
  });

  await test('Кр.2: ручная проверка: после ошибки сети manual=true; фоновая — manual=false', async () => {
    const c = mk(); c.au.checkImpl = async () => { const e = new Error('ENOTFOUND'); c.au.emit('error', e); throw e; };
    await c.u.checkNow({ manual: true }); assert.strictEqual(c.sent.at(-1).manual, true);
    await c.u.checkNow({ manual: false }); assert.strictEqual(c.sent.at(-1).manual, false);
  });

  await test('Кр.3: выключение во время ожидания таймера — таймер снят, повторное включение не плодит таймеры', () => {
    const c = mk(); c.u.start(); assert.strictEqual(c.timers.pending().length, 1);
    c.auto = false; c.u.setAutoUpdate(false); assert.strictEqual(c.timers.pending().length, 0);
    c.auto = true; c.u.setAutoUpdate(true); c.u.setAutoUpdate(true); c.u.setAutoUpdate(true);
    assert.deepStrictEqual(c.timers.pending().map((t) => t.ms), [2000]);
  });

  await test('Кр.3: setAutoUpdate(true), но getAutoUpdate ещё false (настройка не сохранена) — таймера нет', () => {
    const c = mk(); c.auto = false; c.u.setAutoUpdate(true); assert.strictEqual(c.timers.pending().length, 0);
  });

  await test('Кр.3: выключение во время проверки: идущая проверка завершается, следующая не планируется', async () => {
    const c = mk(); c.u.start({ initialDelayMs: 0 });
    let release; c.au.checkImpl = () => new Promise((r) => { release = r; });
    const t = c.timers.pending()[0]; t.fired = true; const p = t.fn();
    c.auto = false; c.u.setAutoUpdate(false); release({}); await p;
    assert.strictEqual(c.timers.pending().length, 0, 'после отключения во время проверки таймер не должен быть перепланирован');
  });

  await test('Кр.3: включение при уже скачанном обновлении — проверка по таймеру не стартует новую загрузку', async () => {
    const c = mk(); c.au.emit('update-downloaded', { version: '0.2.0' }); c.u.setAutoUpdate(true); await c.timers.fire();
    assert.strictEqual(c.au.checks, 0); assert.strictEqual(c.u.getStatus().state, 'downloaded');
  });

  await test('Кр.3: dispose гасит таймер', () => { const c = mk(); c.u.start(); c.u.dispose(); assert.strictEqual(c.timers.pending().length, 0); });

  await test('Кр.4: install в состояниях checking/downloading/error/not-available/idle — отказ, quitAndInstall не вызван', async () => {
    const c = mk();
    for (const ev of [[], ['checking-for-update'], ['update-available', { version: '1' }], ['download-progress', { percent: 50 }], ['update-not-available', {}], ['error', new Error('x')]]) {
      if (ev.length) c.au.emit(...ev); await assert.rejects(() => c.u.install(), /не загружено/);
    }
    assert.strictEqual(c.au.installs.length, 0); assert.strictEqual(c.before, 0);
  });

  await test('Кр.4: повторный install во время установки не вызывает quitAndInstall второй раз', async () => {
    const buf = Buffer.from('x'); const h = require('crypto').createHash('sha512').update(buf).digest('base64');
    const c = mk({ hashFile: async () => h }); c.au.emit('update-downloaded', { version: '0.2.0', downloadedFile: 'C:\\c\\S.exe', files: [{ url: 'S.exe', sha512: h }] });
    await c.u.install(); await c.u.install(); assert.strictEqual(c.au.installs.length, 1);
  });

  await test('Кр.4: параллельные ручная и фоновая проверки — вторая игнорируется (checks == 1)', async () => {
    const c = mk(); let release; c.au.checkImpl = () => new Promise((r) => { release = r; });
    const p = c.u.checkNow({ manual: false }); await c.u.checkNow({ manual: true }); assert.strictEqual(c.au.checks, 1); release({}); await p;
  });

  await test('Кр.4: quitAndInstall бросает — onInstallFailed откатывает флаг, ошибка пробрасывается, статус downloaded', async () => {
    const buf = Buffer.from('x'); const h = require('crypto').createHash('sha512').update(buf).digest('base64');
    let failed = 0; const c = mk({ hashFile: async () => h, onInstallFailed: () => { failed++; } });
    c.au.emit('update-downloaded', { version: '0.2.0', downloadedFile: 'C:\\c\\S.exe', files: [{ url: 'S.exe', sha512: h }] });
    c.au.quitAndInstall = () => { throw new Error('install failed'); };
    await assert.rejects(() => c.u.install(), /Не удалось запустить установку: install failed/);
    assert.strictEqual(c.before, 1); assert.strictEqual(failed, 1); assert.strictEqual(c.u.getStatus().state, 'downloaded');
  });

  await test('Кр.4: getInfo не содержит ссылок на внутренние объекты (копия)', () => {
    const c = mk(); const a = c.u.getInfo(); a.state = 'hacked'; assert.notStrictEqual(c.u.getInfo().state, 'hacked');
    const s = c.u.getStatus(); s.state = 'hacked'; assert.notStrictEqual(c.u.getStatus().state, 'hacked');
  });

  await test('Кр.1: поздние события unsupported-модуля не приходят (au == null)', () => {
    const c = mk({ isPackaged: false }); assert.strictEqual(c.au.listenerCount('error'), 0);
  });

  console.log(`\n${passed} passed, ${failed} failed (updater.edge.test.js)`);
  process.exit(failed ? 1 : 0);
})();
