// Аудит 1.0.0: разрешения и фреймы окна Epic (M1), URL обложек (L1), формат Steam ID и ключа (L4), проверка тега в CI (L3).
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { createHarness, FILE_URL } = require('./helpers/main-harness');
const { safeCoverUrl, sanitizeCovers } = require('../src/covers');

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('✓', name); } catch (e) { failed++; process.exitCode = 1; console.error('✗', name, '\n ', e); }
};
const withH = async (opts, fn) => {
  const h = createHarness(opts);
  try { await h.ready(); await fn(h); } finally { await h.dispose(); }
};
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

const BAD = ['file://host/share/x.png', 'file:///C:/x.png', '//host/share/x.png', '\\\\host\\share\\x.png', 'http://example.com/a.jpg',
  'data:image/png;base64,AAAA', 'javascript:alert(1)', 'https:host/a.jpg', 'https://', 'https://e.com/' + 'a'.repeat(2048), 42, null, {}];

(async () => {
  await test('M1: обеим сессиям заданы обработчики, всё запрещено', () => withH({}, async (h) => {
    assert.deepStrictEqual([...h.sessions.keys()].sort(), ['', 'persist:epic']);
    for (const [name, s] of h.sessions) {
      for (const p of ['media', 'geolocation', 'notifications', 'openExternal', 'fullscreen', 'clipboard-read', 'hid']) {
        let answer;
        s.request({}, p, (v) => { answer = v; }, {});
        assert.strictEqual(answer, false, `${name}: ${p}`);
        assert.strictEqual(s.check({}, p, FILE_URL, {}), false, `${name}: ${p}`);
      }
      assert.strictEqual(s.device({ deviceType: 'hid' }), false, name);
    }
  }));

  await test('M1: фреймы окна Epic - только https и пустые/blob самой страницы', () => withH({}, async (h) => {
    const listen = (wc) => {
      const on = {};
      h.appHandlers['web-contents-created']({}, Object.assign(wc, { setWindowOpenHandler: () => {}, on: (ev, fn) => { on[ev] = fn; } }));
      return (url) => { let blocked = false; on['will-frame-navigate']({ url, isMainFrame: false, preventDefault: () => { blocked = true; } }); return blocked; };
    };
    // Окно Epic создаётся настоящим обработчиком epic-login: берём его webContents.
    const epicWc = h.win.webContents;
    const epicBlocked = listen(epicWc);
    Object.assign(h.win, { close: () => {}, loadURL: () => {} });
    Object.assign(epicWc, { getUserAgent: () => 'UA', setUserAgent: () => {} });
    h.invoke('epic-login').catch(() => {});
    await new Promise((r) => setImmediate(r));
    for (const url of ['https://hcaptcha.com/x', 'about:blank', 'about:srcdoc', 'blob:https://www.epicgames.com/1']) assert.strictEqual(epicBlocked(url), false, url);
    for (const url of ['file:///C:/Windows/x', 'ms-msdt:/id', 'search-ms:query=x', 'steam://run/1', 'http://example.com/', 'data:text/html,x', 'blob:file:///1']) assert.strictEqual(epicBlocked(url), true, url);
  }));

  await test('L1: safeCoverUrl пропускает только https до 2048 символов', () => {
    for (const v of BAD) assert.strictEqual(safeCoverUrl(v), null, String(v).slice(0, 60));
    assert.strictEqual(safeCoverUrl('https://images.gog.com/a_b.webp?namespace=x'), 'https://images.gog.com/a_b.webp?namespace=x');
    assert.strictEqual(safeCoverUrl('https://cdn.epicgames.com/a b".jpg'), 'https://cdn.epicgames.com/a%20b%22.jpg');
    assert.deepStrictEqual(sanitizeCovers([{ id: 1, cover: 'file://h/x', coverFallback: 'https://e.com/f.jpg' }, { id: 2 }]), [{ id: 1, coverFallback: 'https://e.com/f.jpg' }, { id: 2 }]);
  });

  const games = [
    { platform: 'steam', id: '10', title: 'Bad', installed: true, cover: 'file://host/share/x.png', coverFallback: '//host/x.png' },
    { platform: 'steam', id: '20', title: 'Good', installed: true, cover: 'https://e.com/c.jpg' },
  ];
  const checkLibrary = (lib) => {
    const by = Object.fromEntries(lib.games.map((g) => [g.id, g]));
    assert.ok(!('cover' in by['10']) && !('coverFallback' in by['10']), JSON.stringify(by['10']));
    assert.strictEqual(by['20'].cover, 'https://e.com/c.jpg');
  };
  await test('L1: после сканирования негодные обложки отброшены', () => withH({ steamGames: games }, async (h) => checkLibrary(await h.invoke('scan'))));
  await test('L1: обложки из library-cache.json тоже проверяются', () => withH({ libraryCache: { games, notes: [], scannedAt: 1 } }, async (h) => checkLibrary((await h.invoke('get-state')).library)));
  await test('L1: CSP img-src без file: и self', () => {
    assert.strictEqual(/img-src ([^;"]*)/.exec(read('renderer', 'index.html'))[1], 'https: data:');
  });

  await test('L4: save-settings принимает SteamID из 17 цифр, ключ из 32 hex или пустые значения', () => withH({}, async (h) => {
    const ok = await h.invoke('save-settings', { steamId: ' 76561198000000000 ', steamApiKey: ' 0123456789abcdef0123456789ABCDEF ' });
    assert.deepStrictEqual([ok.steamId, ok.steamApiKeySet], ['76561198000000000', true]);
    const saved = () => fs.readFileSync(h.file('settings.json'), 'utf8');
    const before = saved();
    for (const steamId of ['1', '7656119800000000', '765611980000000000', '7656119800000000a', '76561198000000000&x=1']) {
      await assert.rejects(h.invoke('save-settings', { steamId }), /SteamID: нужно ровно 17 цифр/, steamId);
    }
    for (const steamApiKey of ['abc', 'G'.repeat(32), 'A'.repeat(31), 'A'.repeat(33), 'A'.repeat(32) + '&x=1']) {
      await assert.rejects(h.invoke('save-settings', { steamApiKey }), /Steam API Key: нужно 32 символа/, steamApiKey);
    }
    assert.strictEqual(saved(), before, 'отклонённые значения настройки не меняют');
    const empty = await h.invoke('save-settings', { steamId: '', steamApiKey: '' });
    assert.deepStrictEqual([empty.steamId, empty.steamApiKeySet], ['', false]);
  }));

  const legacy = { steamId: '123', steamApiKey: { e: Buffer.from('ENC:old-key').toString('base64') } };
  await test('L4: старые неверные SteamID и ключ не мешают сохранить папки; изменить на неверное нельзя', () => withH({ settings: legacy }, async (h) => {
    const r = await h.invoke('save-settings', { steamId: '123', steamApiKey: 'old-key', extraGameDirs: ['C:\\Games'] });
    assert.deepStrictEqual([r.steamId, r.steamApiKeySet, r.extraGameDirs], ['123', true, ['C:\\Games']]);
    await assert.rejects(h.invoke('save-settings', { steamId: '456' }), /SteamID: нужно ровно 17 цифр/);
    await assert.rejects(h.invoke('save-settings', { steamApiKey: 'new-bad-key' }), /Steam API Key/);
    assert.strictEqual((await h.invoke('get-state')).settings.steamId, '123');
  }));

  await test('L3: тег проверяется перед публикацией черновика и после неё', () => {
    const step = read('.github', 'workflows', 'build.yml').split('name: Publish release (undraft)')[1];
    const [before, after] = step.split('gh release edit "$TAG"');
    assert.ok(before.includes('git/matching-refs/tags/$TAG') && before.includes('commits/$TAG'));
    assert.ok(after.includes('commits/$TAG'));
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
