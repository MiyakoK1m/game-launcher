'use strict';
// Кнопки связи: чистый модуль src/messengers.js и IPC open-messenger в реальном main.js (подставной electron).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createHarness } = require('./helpers/main-harness');
const { APPS, findMessenger, isInstalled, openTargets } = require('../src/messengers');

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('✓', name); } catch (e) { failed++; process.exitCode = 1; console.error('✗', name, '\n ', e); }
};

const NO_HANDLER = () => '';
const withH = async (opts, fn) => {
  const h = createHarness({ platform: 'win32', ...opts });
  try { await h.ready(); await fn(h); } finally { await h.dispose(); }
};
const opened = (h) => h.shellCalls.filter((c) => c[0] === 'openExternal').map((c) => c[1]);
const topmost = (h) => h.winCalls.filter((c) => c[0] === 'setAlwaysOnTop').map((c) => c[1]);

(async () => {
  await test('модуль: три приложения с фиксированными адресами; чужие id не находятся', () => {
    assert.deepStrictEqual(Object.keys(APPS), ['discord', 'telegram', 'whatsapp']);
    assert.deepStrictEqual(Object.values(APPS).map((m) => m.appUrl), ['discord://-/channels/@me', 'tg://', 'whatsapp://']);
    assert.deepStrictEqual(Object.values(APPS).map((m) => m.webUrl), ['https://discord.com/app', 'https://web.telegram.org/', 'https://web.whatsapp.com/']);
    for (const id of ['steam', '__proto__', 'constructor', 'toString', '', 5, null, undefined, {}, ['discord']]) assert.strictEqual(findMessenger(id), null, String(id));
  });

  await test('модуль: установлено по обработчику протокола или по папке пакета Store', () => {
    const local = path.join('X', 'Local');
    const run = (id, handler, dirs = [], env = { LOCALAPPDATA: local }) => isInstalled(APPS[id], { protocolHandler: handler, existsSync: (p) => dirs.includes(p), env });
    assert.strictEqual(run('discord', () => 'Discord'), true);
    assert.strictEqual(run('discord', NO_HANDLER), false);
    for (const [id, pkg] of [['whatsapp', '5319275A.WhatsAppDesktop_cv1g1gvanyjgm'], ['telegram', 'TelegramMessengerLLP.TelegramDesktop_t4vj0pshhgkwm']]) {
      const dir = path.join(local, 'Packages', pkg);
      assert.strictEqual(run(id, NO_HANDLER), false, id);
      assert.strictEqual(run(id, NO_HANDLER, [dir]), true, id);
      assert.strictEqual(run(id, NO_HANDLER, [dir], {}), false, id);
    }
    assert.strictEqual(run('discord', () => { throw new Error('x'); }), true);
    assert.deepStrictEqual(openTargets(APPS.telegram, true).map((t) => t.target), ['app', 'web']);
    assert.deepStrictEqual(openTargets(APPS.telegram, false), [{ target: 'web', url: 'https://web.telegram.org/' }]);
  });

  await test('IPC: установленное приложение открывается по протоколу, браузер нет; окно отдаёт topmost', () => withH({}, async (h) => {
    h.winHandlers.focus(); h.winCalls.length = 0;
    assert.deepStrictEqual(await h.invoke('open-messenger', 'discord'), { ok: true, target: 'app' });
    assert.deepStrictEqual(opened(h), ['discord://-/channels/@me']);
    assert.deepStrictEqual(topmost(h), [false]);
  }));

  await test('IPC: не установлено - веб-версия', () => withH({ protocolHandler: NO_HANDLER }, async (h) => {
    assert.deepStrictEqual(await h.invoke('open-messenger', 'whatsapp'), { ok: true, target: 'web' });
    assert.deepStrictEqual(opened(h), ['https://web.whatsapp.com/']);
  }));

  await test('IPC: версия из Microsoft Store без обработчика - открывается приложение', async () => {
    const local = fs.mkdtempSync(path.join(os.tmpdir(), 'gl-msg-'));
    fs.mkdirSync(path.join(local, 'Packages', '5319275A.WhatsAppDesktop_cv1g1gvanyjgm'), { recursive: true });
    try {
      await withH({ protocolHandler: NO_HANDLER, localAppData: local }, async (h) => {
        assert.deepStrictEqual(await h.invoke('open-messenger', 'whatsapp'), { ok: true, target: 'app' });
        assert.deepStrictEqual(opened(h), ['whatsapp://']);
      });
    } finally { fs.rmSync(local, { recursive: true, force: true }); }
  });

  await test('IPC: ошибка протокола - веб-версия с пометкой appFailed', () => withH({ openExternal: async (u) => { if (u === 'tg://') throw new Error('x'); } }, async (h) => {
    assert.deepStrictEqual(await h.invoke('open-messenger', 'telegram'), { ok: true, target: 'web', appFailed: true });
    assert.deepStrictEqual(opened(h), ['tg://', 'https://web.telegram.org/']);
  }));

  await test('IPC: не открылось ничего - ok:false, topmost возвращён, повтор разрешён', () => withH({ openExternal: async () => { throw new Error('x'); } }, async (h) => {
    h.winHandlers.focus(); h.winCalls.length = 0;
    assert.deepStrictEqual(await h.invoke('open-messenger', 'discord'), { ok: false, message: 'Не удалось открыть Discord.' });
    assert.deepStrictEqual(topmost(h), [false, true]);
    assert.strictEqual((await h.invoke('open-messenger', 'discord')).ok, false);
    assert.strictEqual(opened(h).length, 4);
  }));

  await test('IPC: неизвестный id, __proto__, не строка - ничего не открывается и окно не трогаем', () => withH({}, async (h) => {
    h.winHandlers.focus(); h.winCalls.length = 0;
    for (const id of ['skype', '__proto__', 'constructor', 'https://example.com', 7, null, undefined, { id: 'discord' }, ['discord']]) {
      const r = await h.invoke('open-messenger', id);
      assert.strictEqual(r.ok, false, String(id)); assert.ok(r.message);
    }
    assert.deepStrictEqual(opened(h), []);
    assert.deepStrictEqual(h.winCalls, []);
  }));

  await test('IPC: двойной вызов открывает один раз; другое приложение и повтор позже - можно', () => withH({}, async (h) => {
    const [a, b] = await Promise.all([h.invoke('open-messenger', 'discord'), h.invoke('open-messenger', 'discord')]);
    assert.strictEqual([a, b].filter((x) => x.duplicate).length, 1);
    assert.strictEqual((await h.invoke('open-messenger', 'discord')).duplicate, true);
    assert.strictEqual(opened(h).length, 1);
    await h.invoke('open-messenger', 'telegram');
    const realNow = Date.now;
    Date.now = () => realNow() + 3000;
    try { assert.strictEqual((await h.invoke('open-messenger', 'discord')).target, 'app'); } finally { Date.now = realNow; }
    assert.strictEqual(opened(h).length, 3);
    assert.strictEqual((await h.invoke('open-messenger', 'discord')).target, 'app', 'часы перевели назад: кнопка не блокируется');
  }));

  await test('IPC: чужой отправитель отклоняется', () => withH({}, async (h) => {
    await assert.rejects(h.invokeFrom('open-messenger', { senderFrame: { url: 'https://example.com' } }, 'discord'), /отклонён/);
    assert.deepStrictEqual(opened(h), []);
  }));

  console.log(`\n${passed} passed, ${failed} failed (messengers.test.js)`);
})().catch((e) => { console.error(e); process.exit(1); });
