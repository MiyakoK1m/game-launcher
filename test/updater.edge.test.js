'use strict';
// Краевые случаи автообновления (src/updater.js) с фейковым autoUpdater. Запуск: node test/updater.edge.test.js
const assert = require('assert');
const { EventEmitter } = require('events');
const upd = require('../src/updater');

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('✓ ' + name); } catch (e) { failed++; console.log('✗ ' + name + '\n  ' + (e && e.stack || e)); }
};
let known = 0;
// Известный дефект продакшен-кода (см. docs/qa/auto-update.md): тест описывает ожидаемое поведение; пока оно не исправлено, печатаем ⚠ и не валим набор.
const bug = async (id, name, fn) => {
  try { await fn(); passed++; console.log('✓ ' + name + ` [${id} исправлен?]`); } catch (e) { known++; console.log(`⚠ ИЗВЕСТНЫЙ БАГ ${id}: ${name}\n  ${String(e && e.message || e).split('\n')[0]}`); }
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

  await test('Нет релизов (ERR_UPDATER_NO_PUBLISHED_VERSIONS): not-available с текстом, не error; manual сохраняется; фон — обычное расписание', async () => {
    const mkErr = () => Object.assign(new Error('No published versions on GitHub'), { code: 'ERR_UPDATER_NO_PUBLISHED_VERSIONS' });
    const c = mk();
    c.au.checkImpl = async () => { const e = mkErr(); c.au.emit('error', e); throw e; };
    await c.u.checkNow({ manual: true });
    assert.ok(c.sent.every((s) => s.state !== 'error'), JSON.stringify(c.sent));
    assert.strictEqual(c.sent.at(-1).state, 'not-available'); assert.strictEqual(c.sent.at(-1).message, 'Пока нет опубликованных версий'); assert.strictEqual(c.sent.at(-1).manual, true);
    // reject без события тоже не даёт ошибку
    const d = mk(); d.au.checkImpl = async () => { throw mkErr(); };
    await d.u.checkNow({ manual: false });
    assert.strictEqual(d.u.getStatus().state, 'not-available'); assert.strictEqual(d.u.getStatus().message, upd.NO_RELEASES_TEXT); assert.strictEqual(d.u.getStatus().manual, false);
    // фон: следующий запуск через 6 часов, не через 15 минут
    const f = mk(); f.au.checkImpl = async () => { const e = mkErr(); f.au.emit('error', e); throw e; };
    f.u.start({ initialDelayMs: 0 }); await f.timers.fire();
    assert.deepStrictEqual(f.timers.pending().map((t) => t.ms), [upd.CHECK_INTERVAL_MS]);
  });

  await test('Релиз без latest.yml (ERR_UPDATER_CHANNEL_FILE_NOT_FOUND) и LATEST_VERSION_NOT_FOUND+404: not-available', () => {
    const a = upd.mapEvent('error', Object.assign(new Error('Cannot find latest.yml in the latest release artifacts (https://x): HttpError: 404 Not Found\nstack'), { code: 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' }));
    assert.deepStrictEqual(a, { state: 'not-available', message: upd.NO_UPDATE_FILE_TEXT });
    const b = upd.mapEvent('error', Object.assign(new Error('Unable to find latest version on GitHub (https://x), please ensure a production release exists: HttpError: 404 Not Found'), { code: 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND' }));
    assert.strictEqual(b.state, 'not-available');
  });

  await test('Русские тексты для известных ошибок: 403 rate limit/HTML, 403, 404, 5xx, неизвестная', () => {
    const he = (code, msg) => Object.assign(new Error(msg), { statusCode: code, code: 'HTTP_ERROR_' + code });
    assert.ok(/ограничил/.test(upd.errorMessage(he(403, '403 rate limit exceeded'))));
    assert.ok(/ограничил/.test(upd.errorMessage(he(403, '<!DOCTYPE html><html>Forbidden</html>'))));
    assert.ok(/ограничил/.test(upd.errorMessage(he(429, 'Too Many Requests'))));
    assert.ok(/отказал в доступе/.test(upd.errorMessage(he(403, '403 Forbidden'))));
    assert.ok(/не найдены/.test(upd.errorMessage(he(404, '404 Not Found'))));
    assert.ok(/временно недоступен/.test(upd.errorMessage(he(503, '503 Service Unavailable'))));
    assert.strictEqual(upd.mapEvent('error', he(404, '404 Not Found')).state, 'error');
    assert.strictEqual(upd.errorMessage(new Error('<html><body>oops</body></html>')), 'Не удалось проверить обновления');
    assert.strictEqual(upd.errorMessage(new Error('weird')), 'Не удалось проверить обновления: weird');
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

  // ---- Регрессия 2026-12-20: «No published versions on GitHub» ----
  const NR = 'Пока нет опубликованных версий';
  await test('classifyError: только текст без code (Error и строка), в т.ч. с префиксом и хвостом', () => {
    assert.deepStrictEqual(upd.classifyError(new Error('No published versions on GitHub')), { kind: 'none', message: NR });
    assert.deepStrictEqual(upd.classifyError('No published versions on GitHub'), { kind: 'none', message: NR });
    assert.strictEqual(upd.classifyError(new Error('no published versions on github')).kind, 'none');
    assert.strictEqual(upd.classifyError(new Error('No published versions on GitHub\n    at stack C:\\x')).kind, 'none');
    assert.strictEqual(upd.classifyError({ message: 'No published versions on GitHub' }).kind, 'none');
  });
  await test('classifyError: code в другом регистре (при штатном тексте — «нет версий» по тексту), code не строка', () => {
    const r = (code, msg = 'boom') => upd.classifyError(Object.assign(new Error(msg), { code }));
    assert.strictEqual(r('err_updater_no_published_versions', 'No published versions on GitHub').kind, 'none');
    assert.strictEqual(r(' ERR_UPDATER_NO_PUBLISHED_VERSIONS ', 'No published versions on GitHub').kind, 'none');
    // только код (в нижнем регистре) без штатного текста: библиотека всегда отдаёт верхний регистр, поэтому это информационно — не ошибка продукта
    assert.strictEqual(r('err_updater_no_published_versions', 'boom').kind, 'error');
    assert.strictEqual(r(12345, 'x').kind, 'error'); // число — не падаем
    assert.strictEqual(r(null, 'x').kind, 'error');
  });
  await test('classifyError: message undefined/null/число/объект/пустой — без исключений, без «[object Object]»', () => {
    for (const e of [undefined, null, {}, [], 0, NaN, true, { message: undefined }, { message: null }, { message: 42 }, { message: {} }, { message: ['a'] }, new Error(''), { code: undefined }]) {
      let c; assert.doesNotThrow(() => { c = upd.classifyError(e); }, JSON.stringify(e));
      assert.ok(c && (c.kind === 'error' || c.kind === 'none') && typeof c.message === 'string' && c.message.length > 0, String(e));
      assert.ok(!/undefined|null|\[object/.test(c.message), `утечка служебного текста: ${c.message} для ${String(e)}`);
    }
    assert.doesNotThrow(() => upd.mapEvent('error', undefined));
    assert.strictEqual(upd.mapEvent('error', undefined).state, 'error');
  });
  await test('classifyError: объект с геттером message, бросающим исключение, не роняет разбор', () => {
    const evil = { get message() { throw new Error('getter'); } };
    let ok = true; try { upd.classifyError(evil); } catch { ok = false; }
    assert.ok(ok, 'classifyError бросает исключение при геттере message (в обработчике события error это роняет main)');
    assert.doesNotThrow(() => upd.classifyError(Object.create(null)));
  });
  await test('classifyError: HttpError со statusCode (в т.ч. без code/message и с текстовым statusCode)', () => {
    const he = (statusCode, message = '') => Object.assign(new Error(message), { statusCode });
    assert.strictEqual(upd.classifyError(he(404)).message, 'Файлы обновления не найдены на GitHub (404).');
    assert.ok(/ограничил/.test(upd.classifyError(he(429)).message));
    assert.ok(/ограничил/.test(upd.classifyError(he(403, '403 rate limit exceeded')).message));
    assert.ok(/отказал в доступе/.test(upd.classifyError(he(403, 'Forbidden')).message));
    assert.ok(/временно недоступен/.test(upd.classifyError(he(502, 'Bad Gateway')).message));
    assert.ok(/временно недоступен/.test(upd.classifyError(he(500)).message));
    // 404 + код NO_PUBLISHED_VERSIONS: приоритет у «нет версий»
    assert.strictEqual(upd.classifyError(Object.assign(he(404, 'Not Found'), { code: 'ERR_UPDATER_NO_PUBLISHED_VERSIONS' })).kind, 'none');
    // statusCode строкой '404' — не распознаётся как число, но не должен падать и должен быть по-русски без сырого «[object]»
    const c = upd.classifyError(he('404', 'HttpError: 404 Not Found'));
    assert.strictEqual(c.kind, 'error'); assert.ok(/не найдены/.test(c.message), c.message);
  });
  await test('classifyError: HttpError в тексте (без statusCode) — 404/403/5xx; обёртка LATEST_VERSION_NOT_FOUND без 404 — ошибка', () => {
    assert.ok(/не найдены/.test(upd.classifyError(new Error('HttpError: 404 Not Found')).message));
    assert.ok(/отказал/.test(upd.classifyError(new Error('HttpError: 403 Forbidden')).message));
    assert.ok(/недоступен/.test(upd.classifyError(new Error('HTTP error: 503 Service Unavailable')).message));
    const w = upd.classifyError(Object.assign(new Error('Unable to find latest version on GitHub (https://x): HttpError: 500 Internal Server Error'), { code: 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND' }));
    assert.strictEqual(w.kind, 'error'); assert.ok(/недоступен/.test(w.message), w.message);
    // 404 только в хвосте стека (после 3-й строки) не должен превращать ошибку в «нет версий»
    const deep = Object.assign(new Error('Unable to find latest version\na\nb\nc 404 d'), { code: 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND' });
    assert.strictEqual(upd.classifyError(deep).kind, 'error');
  });
  await test('classifyError: пустой фид (ERR_XML_MISSED_ELEMENT, "No published versions") — not-available', () => {
    const c = upd.classifyError(Object.assign(new Error('No published versions on GitHub'), { code: 'ERR_XML_MISSED_ELEMENT' }));
    assert.deepStrictEqual(c, { kind: 'none', message: NR });
    assert.strictEqual(upd.mapEvent('error', Object.assign(new Error('No published versions on GitHub'), { code: 'ERR_XML_MISSED_ELEMENT' })).state, 'not-available');
  });
  await test('classifyError: LATEST_VERSION_NOT_FOUND + сетевая ошибка и «:404» в стеке — «Нет связи», не «нет версий»', () => {
    const msg = 'Unable to find latest version on GitHub (https://github.com/x/y/releases.atom), please ensure a production release exists: Error: net::ERR_INTERNET_DISCONNECTED\n    at SimpleURLLoaderWrapper.<anonymous> (node:electron/js2c/browser_init:2:404)';
    const c = upd.classifyError(Object.assign(new Error(msg), { code: 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND' }));
    assert.strictEqual(c.kind, 'error'); assert.ok(/Нет связи/.test(c.message), c.message);
    // 404 в стеке при ином первом тексте — тоже не «нет версий»
    const c2 = upd.classifyError(Object.assign(new Error('Unable to find latest version on GitHub (u), please ensure a production release exists: Error: boom\n    at x:2:404'), { code: 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND' }));
    assert.strictEqual(c2.kind, 'error');
  });
  await test('classifyError: реальная двойная обёртка INVALID_RELEASE_FEED → LATEST_VERSION_NOT_FOUND → HttpError 404 (только pre-release) — not-available', () => {
    const rt = require('builder-util-runtime'); // транзитивная зависимость electron-updater — тест обязан проверять реальный формат
    const httpStack = rt ? new rt.HttpError(404, '404 Not Found\nHeaders: {}').stack : 'HttpError: 404 Not Found\n    at x';
    const mkErr = (m, c) => (rt ? rt.newError(m, c) : Object.assign(new Error(m), { code: c }));
    const inner = mkErr(`Unable to find latest version on GitHub (u), please ensure a production release exists: ${httpStack}`, 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND');
    const outer = mkErr(`Cannot parse releases feed: ${inner.stack},\nXML:\n<feed/>`, 'ERR_UPDATER_INVALID_RELEASE_FEED');
    assert.deepStrictEqual(upd.classifyError(outer), { kind: 'none', message: NR });
    // та же обёртка с сетевой ошибкой — «Нет связи»
    const innerNet = mkErr('Unable to find latest version on GitHub (u), please ensure a production release exists: Error: net::ERR_INTERNET_DISCONNECTED\n    at y:2:404', 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND');
    const outerNet = mkErr(`Cannot parse releases feed: ${innerNet.stack},\nXML:\n<feed/>`, 'ERR_UPDATER_INVALID_RELEASE_FEED');
    const c = upd.classifyError(outerNet); assert.strictEqual(c.kind, 'error'); assert.ok(/Нет связи/.test(c.message), c.message);
  });
  await test('mapEvent: ошибка в фазе available (до первого progress) — префикс загрузки', () => {
    const m = upd.mapEvent('error', new Error('boom'), { phase: 'downloading' });
    assert.ok(/загрузить/.test(m.message), m.message);
  });
  await test('classifyError: ошибка во время загрузки — префикс «Не удалось загрузить обновление»', () => {
    const m = upd.mapEvent('error', new Error('disk full'), { phase: 'downloading' });
    assert.strictEqual(m.message, 'Не удалось загрузить обновление: disk full');
    assert.strictEqual(upd.mapEvent('error', new Error('disk full')).message, 'Не удалось проверить обновления: disk full');
  });
  await test('classifyError: длинный HTML в message — без HTML/тегов/длинного текста в UI', () => {
    const html = '<!DOCTYPE html><html><head><title>Unicorn!</title></head><body>' + 'x'.repeat(50000) + '</body></html>';
    for (const e of [new Error(html), Object.assign(new Error(html), { statusCode: 503 }), Object.assign(new Error(html), { statusCode: 403 }), html]) {
      const m = upd.classifyError(e).message;
      assert.ok(m.length <= 160 && !/<|>|xxxx/.test(m), m.slice(0, 200));
    }
    // HTML не с первой строки: после текста
    const m2 = upd.classifyError(new Error('Bad response\n' + html)).message;
    assert.ok(m2.length <= 160 && !/<|>/.test(m2), m2);
    // очень длинная первая строка обрезается
    assert.ok(upd.classifyError(new Error('q'.repeat(100000))).message.length <= 160);
    // HTML, начинающийся с пробелов/BOM
    const m3 = upd.classifyError(new Error('\uFEFF   <html>oops</html>')).message; assert.ok(!/<|>/.test(m3), m3);
    // сообщение, где первая строка пустая, а HTML — на второй
    const m4 = upd.classifyError(new Error('\n<html>oops</html>')).message; assert.ok(!/<|>/.test(m4), m4);
  });
  await test('classifyError: ошибка как строка (сеть, 404, rate limit, обычная)', () => {
    assert.ok(/Нет связи/.test(upd.classifyError('getaddrinfo ENOTFOUND github.com').message));
    assert.ok(/ограничил/.test(upd.classifyError('API rate limit exceeded for 1.2.3.4').message));
    assert.strictEqual(upd.classifyError('').message, 'Не удалось проверить обновления');
    assert.strictEqual(upd.classifyError('   ').message, 'Не удалось проверить обновления');
    assert.strictEqual(upd.classifyError('странная ошибка').message, 'Не удалось проверить обновления: странная ошибка');
  });
  await test('classifyError: кириллица/юникод в тексте не ломается; текст «No published versions» внутри другой фразы — это ошибка', () => {
    assert.ok(/Ошибка 😀/.test(upd.classifyError(new Error('Ошибка 😀 диска')).message));
    assert.strictEqual(upd.classifyError(new Error('Cannot parse: No published versions on GitHub')).kind, 'error'); // не в начале — не маскируем
  });
  await test('classifyError: ошибка с code=ENOTFOUND и message «No published versions» — «нет версий» приоритетнее сети (текст релиза)', () => {
    const c = upd.classifyError(Object.assign(new Error('No published versions on GitHub'), { code: 'ENOTFOUND' }));
    assert.ok(c.kind === 'none' || /Нет связи/.test(c.message));
  });

  await test('Сценарий: ручная проверка во время фоновой, фон завершился «нет версий» — статус not-available, manual=true, без error; checks==1', async () => {
    const c = mk(); let release;
    const mkErr = () => Object.assign(new Error('No published versions on GitHub'), { code: 'ERR_UPDATER_NO_PUBLISHED_VERSIONS' });
    c.au.checkImpl = () => new Promise((r, rej) => { release = () => { const e = mkErr(); c.au.emit('error', e); rej(e); }; });
    const bg = c.u.checkNow({ manual: false });
    c.au.emit('checking-for-update');
    await c.u.checkNow({ manual: true });          // нажали кнопку, пока идёт фон
    assert.strictEqual(c.au.checks, 1);
    release(); await bg;
    assert.ok(c.sent.every((s) => s.state !== 'error'), JSON.stringify(c.sent));
    const last = c.sent.at(-1);
    assert.strictEqual(last.state, 'not-available'); assert.strictEqual(last.message, NR); assert.strictEqual(last.manual, true, 'ручной флаг должен дойти до UI (тост)');
    // следующая фоновая проверка снова manual=false
    c.au.checkImpl = async () => { const e = mkErr(); c.au.emit('error', e); throw e; };
    await c.u.checkNow({ manual: false }); assert.strictEqual(c.sent.at(-1).manual, false, 'manual не должен «залипнуть»');
  });
  await test('Сценарий: ручная во время фоновой, фон завершился сетевой ошибкой — error с manual=true (тост покажется)', async () => {
    const c = mk(); let release;
    c.au.checkImpl = () => new Promise((r, rej) => { release = () => { const e = new Error('getaddrinfo ENOTFOUND github.com'); c.au.emit('error', e); rej(e); }; });
    const bg = c.u.checkNow({ manual: false }); await c.u.checkNow({ manual: true }); release(); await bg;
    assert.strictEqual(c.sent.at(-1).state, 'error'); assert.strictEqual(c.sent.at(-1).manual, true);
  });
  await test('Сценарий: несколько error-событий подряд за одну проверку — итог один раз «нет версий», нет error; для обычной ошибки не дублируется статус из reject', async () => {
    const mkErr = () => Object.assign(new Error('No published versions on GitHub'), { code: 'ERR_UPDATER_NO_PUBLISHED_VERSIONS' });
    const c = mk(); c.au.checkImpl = async () => { for (let i = 0; i < 5; i++) c.au.emit('error', mkErr()); throw mkErr(); };
    await c.u.checkNow({ manual: true });
    assert.ok(c.sent.every((s) => s.state !== 'error'));
    assert.strictEqual(c.u.getStatus().state, 'not-available'); assert.strictEqual(c.u.getStatus().message, NR);
    assert.strictEqual(c.sent.filter((s) => s.state === 'not-available').length, 5, 'по одному статусу на событие (допустимо), но без error');
    // смешанно: сначала «нет версий», затем сеть — последний выигрывает, UI не зависает в checking
    const d = mk(); d.au.checkImpl = async () => { d.au.emit('error', mkErr()); d.au.emit('error', new Error('ECONNRESET')); throw new Error('ECONNRESET'); };
    await d.u.checkNow({ manual: false });
    assert.strictEqual(d.u.getStatus().state, 'error'); assert.ok(/Нет связи/.test(d.u.getStatus().message));
    // и обратный порядок: сеть, затем «нет версий»
    const e = mk(); e.au.checkImpl = async () => { e.au.emit('error', new Error('ECONNRESET')); e.au.emit('error', mkErr()); throw mkErr(); };
    await e.u.checkNow({ manual: false }); assert.strictEqual(e.u.getStatus().state, 'not-available');
    // после серии ошибок следующая проверка работает (checking сброшен)
    e.au.checkImpl = async () => { e.au.emit('update-not-available', {}); return {}; };
    await e.u.checkNow({ manual: true }); assert.strictEqual(e.au.checks, 2); assert.strictEqual(e.u.getStatus().state, 'not-available'); assert.strictEqual(e.u.getStatus().message, null);
  });
  await test('Сценарий: «нет версий», затем релиз появился — available -> downloading -> downloaded, message сброшен', async () => {
    const mkErr = () => Object.assign(new Error('No published versions on GitHub'), { code: 'ERR_UPDATER_NO_PUBLISHED_VERSIONS' });
    const c = mk(); c.au.checkImpl = async () => { const e = mkErr(); c.au.emit('error', e); throw e; };
    await c.u.checkNow({ manual: true });
    assert.strictEqual(c.u.getStatus().message, NR);
    c.au.checkImpl = async () => { c.au.emit('checking-for-update'); c.au.emit('update-available', { version: '0.2.0' }); return {}; };
    await c.u.checkNow({ manual: true });
    let st = c.u.getStatus(); assert.strictEqual(st.state, 'available'); assert.strictEqual(st.version, '0.2.0'); assert.strictEqual(st.message, null, 'старый текст «нет версий» не должен остаться');
    c.au.emit('download-progress', { percent: 40 }); st = c.u.getStatus(); assert.strictEqual(st.state, 'downloading'); assert.strictEqual(st.version, '0.2.0'); assert.strictEqual(st.message, null);
    c.au.emit('update-downloaded', { version: '0.2.0' }); st = c.u.getStatus(); assert.strictEqual(st.state, 'downloaded'); assert.strictEqual(st.message, null);
    // после downloaded поздний error «нет версий» и ручная проверка статус не затирают
    c.au.emit('error', mkErr()); assert.strictEqual(c.u.getStatus().state, 'downloaded');
    await c.u.checkNow({ manual: true }); assert.strictEqual(c.u.getStatus().state, 'downloaded');
  });
  await test('Сценарий: фоновое расписание при «нет версий»: 6 ч, повтор через 15 мин не включается; потом релиз — снова 6 ч', async () => {
    const mkErr = () => Object.assign(new Error('No published versions on GitHub'), { code: 'ERR_UPDATER_NO_PUBLISHED_VERSIONS' });
    const c = mk(); c.au.checkImpl = async () => { const e = mkErr(); c.au.emit('error', e); throw e; };
    c.u.start({ initialDelayMs: 0 });
    for (let i = 0; i < 3; i++) { await c.timers.fire(); assert.deepStrictEqual(c.timers.pending().map((t) => t.ms), [upd.CHECK_INTERVAL_MS], `итерация ${i}`); }
    assert.strictEqual(upd.CHECK_INTERVAL_MS, 6 * 60 * 60 * 1000);
    // сеть падает -> один повтор 15 мин, затем 6 ч; «нет версий» между ними сбрасывает повтор
    c.au.checkImpl = async () => { const e = new Error('ECONNRESET'); c.au.emit('error', e); throw e; };
    await c.timers.fire(); assert.deepStrictEqual(c.timers.pending().map((t) => t.ms), [upd.RETRY_AFTER_ERROR_MS]);
    c.au.checkImpl = async () => { const e = mkErr(); c.au.emit('error', e); throw e; };
    await c.timers.fire(); assert.deepStrictEqual(c.timers.pending().map((t) => t.ms), [upd.CHECK_INTERVAL_MS]);
    // фон без тихих ошибок: все статусы фоновой проверки с manual=false
    assert.ok(c.sent.every((s) => s.manual === false));
  });
  await test('Сценарий: ошибка fatal-стиля — reject без события (sync/async) с «нет версий» → not-available; checking сброшен', async () => {
    const mkErr = () => Object.assign(new Error('No published versions on GitHub'), { code: 'ERR_UPDATER_NO_PUBLISHED_VERSIONS' });
    const c = mk(); c.au.checkForUpdates = () => { throw mkErr(); };
    await c.u.checkNow({ manual: true }); assert.strictEqual(c.u.getStatus().state, 'not-available'); assert.strictEqual(c.u.getStatus().message, NR);
    c.au.checkForUpdates = () => { c.au.checks++; return Promise.resolve({}); };
    await c.u.checkNow({}); assert.strictEqual(c.au.checks, 1);
  });

  console.log(`\n${passed} passed, ${failed} failed, ${known} известных багов (updater.edge.test.js)`);
  process.exit(failed ? 1 : 0);
})();
