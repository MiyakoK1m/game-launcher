'use strict';
// Автозапуск в реальном main.js (подставной electron): миграция, перенацеливание, один раз отдаваемый retargeted, dev без записи.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createHarness } = require('./helpers/main-harness');

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('✓', name); } catch (e) { failed++; process.exitCode = 1; console.error('✗', name, '\n ', e); }
};
const mkTmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const readSettings = (h) => JSON.parse(fs.readFileSync(h.file('settings.json'), 'utf8'));

(async () => {
  const dir = mkTmp('gl-as-');
  const NEW = path.join(dir, 'GameLauncher-Portable-0.0.0-test.exe');
  const OLD = path.join(dir, 'GameLauncher-Portable-0.0.0-old.exe');
  fs.writeFileSync(NEW, 'x'); fs.writeFileSync(OLD, 'x');
  const base = { platform: 'win32', portableFile: NEW };
  const entry = (p, o = {}) => ({ name: 'GameLauncher', path: p, ...o });

  await test('A2: первый запуск без записей — автозапуск выключен, в Run ничего не пишем', async () => {
    const h = createHarness({ ...base });
    try {
      await h.ready();
      assert.deepStrictEqual(h.loginCalls, []);
      assert.deepStrictEqual(readSettings(h).autostart, { enabled: false, path: NEW, version: '0.0.0-test' });
      assert.deepStrictEqual(await h.invoke('get-autostart'), { supported: true, portable: true, enabled: false, blockedBySystem: false, retargeted: false });
      assert.deepStrictEqual(await h.invoke('get-app-info'), { version: '0.0.0-test', portable: true });
    } finally { await h.dispose(); }
  });

  await test('A2: запись установленной версии перенацеливается на portable, retargeted отдаётся один раз', async () => {
    const lad = mkTmp('gl-lad-');
    const inst = path.join(lad, 'Programs', 'Game Launcher', 'Game Launcher.exe');
    const h = createHarness({ ...base, localAppData: lad, loginItems: [entry(inst), { name: 'com.miyakok1m.gamelauncher', path: inst }] });
    try {
      await h.ready();
      assert.deepStrictEqual(h.loginItems.map((i) => [i.name, i.path, i.enabled]), [['GameLauncher', NEW, true]]);
      const w = h.loginCalls.find((c) => c.openAtLogin && c.name === 'GameLauncher');
      assert.deepStrictEqual(w.args, ['--autostart']);
      const a = await h.invoke('get-autostart');
      assert.strictEqual(a.retargeted, true); assert.strictEqual(a.enabled, true);
      assert.strictEqual((await h.invoke('get-autostart')).retargeted, false, 'второй раз — нет');
      assert.strictEqual(readSettings(h).autostart.path, NEW);
    } finally { await h.dispose(); }
  });

  await test('A2: новая версия перенацеливает с прежнего файла, отключение в Диспетчере задач сохраняется', async () => {
    const h = createHarness({ ...base, settings: { autostart: { enabled: true, path: OLD, version: '0.0.0-old' } }, loginItems: [entry(OLD, { enabled: false })] });
    try {
      await h.ready();
      assert.deepStrictEqual(h.loginItems.map((i) => [i.path, i.enabled]), [[NEW, false]]);
      const a = await h.invoke('get-autostart');
      assert.strictEqual(a.blockedBySystem, true); assert.strictEqual(a.retargeted, true);
    } finally { await h.dispose(); }
  });

  await test('A2: старая версия не перехватывает автозапуск, пока записанный файл на месте', async () => {
    const h = createHarness({ ...base, settings: { autostart: { enabled: true, path: OLD, version: '9.0.0' } }, loginItems: [entry(OLD)] });
    try {
      await h.ready();
      assert.deepStrictEqual(h.loginItems.map((i) => i.path), [OLD]);
      assert.strictEqual((await h.invoke('get-autostart')).retargeted, false);
    } finally { await h.dispose(); }
  });

  await test('A2: set-autostart пишет Run и settings.autostart; hidden игнорируется; плохой запрос отклонён', async () => {
    const h = createHarness({ ...base });
    try {
      await h.ready();
      const a = await h.invoke('set-autostart', { enabled: true, hidden: true });
      assert.strictEqual(a.enabled, true);
      assert.deepStrictEqual(h.loginItems.map((i) => [i.name, i.path]), [['GameLauncher', NEW]]);
      assert.deepStrictEqual(readSettings(h).autostart, { enabled: true, path: NEW, version: '0.0.0-test' });
      assert.strictEqual((await h.invoke('set-autostart', { enabled: false })).enabled, false);
      assert.deepStrictEqual(h.loginItems, []);
      assert.strictEqual(readSettings(h).autostart.enabled, false);
      await assert.rejects(() => h.invoke('set-autostart', { enabled: 'yes' }));
      await assert.rejects(() => h.invoke('set-autostart', null));
    } finally { await h.dispose(); }
  });

  await test('A2: save-settings не теряет settings.autostart; устаревшие ключи не пишутся', async () => {
    const h = createHarness({ ...base, settings: { autoUpdate: false, autostartHidden: true } });
    try {
      await h.ready();
      await h.invoke('set-autostart', { enabled: true });
      await h.invoke('save-settings', { steamId: '76561198000000001' });
      const s = readSettings(h);
      assert.strictEqual(s.autostart.enabled, true);
      assert.ok(!('autoUpdate' in s) && !('autostartHidden' in s));
    } finally { await h.dispose(); }
  });

  await test('A2: dev (не упаковано) — перенацеливания нет, PORTABLE_EXECUTABLE_* убраны из env', async () => {
    process.env.PORTABLE_EXECUTABLE_FILE = NEW; process.env.PORTABLE_EXECUTABLE_DIR = dir;
    const h = createHarness({ platform: 'win32', loginItems: [entry(OLD)] });
    try {
      await h.ready();
      assert.deepStrictEqual(h.loginCalls, []);
      assert.strictEqual(process.env.PORTABLE_EXECUTABLE_FILE, undefined);
      assert.strictEqual(process.env.PORTABLE_EXECUTABLE_DIR, undefined);
      assert.strictEqual((await h.invoke('get-autostart')).portable, false);
    } finally { await h.dispose(); delete process.env.PORTABLE_EXECUTABLE_FILE; }
  });

  await test('A2: не Windows — supported:false, ничего не пишем', async () => {
    const h = createHarness({ portableFile: NEW, platform: 'linux' });
    try {
      await h.ready();
      assert.deepStrictEqual(h.loginCalls, []);
      assert.strictEqual((await h.invoke('get-autostart')).supported, false);
      await assert.rejects(() => h.invoke('set-autostart', { enabled: true }));
    } finally { await h.dispose(); }
  });

  const names = (h) => h.winCalls.map((c) => c.join(':'));

  await test('A3: старт — bounds основного монитора, fullscreen, показ, фокус; topmost по focus/blur', async () => {
    const h = createHarness({ ...base });
    try {
      await h.ready();
      assert.deepStrictEqual(h.winCalls.slice(0, 4).map((c) => c[0]), ['setBounds', 'setFullScreen', 'show', 'focus']);
      assert.deepStrictEqual(h.winCalls[0][1], { x: 0, y: 0, width: 1920, height: 1080 });
      h.winCalls.length = 0;
      h.winHandlers.focus();
      assert.deepStrictEqual(h.winCalls, [['flashFrame', false], ['setAlwaysOnTop', true, 'screen-saver']]);
      h.winCalls.length = 0;
      h.winHandlers.blur();
      assert.deepStrictEqual(h.winCalls, [['setAlwaysOnTop', false]]);
    } finally { await h.dispose(); }
  });

  await test('A3: second-instance с --autostart не отбирает фокус, без него возвращает окно в Big Picture', async () => {
    const h = createHarness({ ...base });
    try {
      await h.ready();
      h.winHandlers.focus(); h.winHandlers.blur();
      h.winCalls.length = 0; h.sent.length = 0;
      h.appHandlers['second-instance']({}, ['x.exe', '--autostart']);
      assert.deepStrictEqual(h.winCalls, []);
      h.appHandlers['second-instance']({}, ['x.exe']);
      assert.ok(names(h).includes('show') && names(h).includes('focus'));
      assert.strictEqual(h.channel('enter-big-picture').length, 1);
    } finally { await h.dispose(); }
  });

  await test('A3: minimize-window снимает topmost и сворачивает; set-fullscreen(false) переводит в обычный режим', async () => {
    const h = createHarness({ ...base });
    try {
      await h.ready();
      h.winHandlers.focus(); h.winCalls.length = 0;
      assert.strictEqual(await h.invoke('minimize-window'), true);
      assert.deepStrictEqual(h.winCalls, [['setAlwaysOnTop', false], ['minimize']]);
      h.winCalls.length = 0;
      await h.invoke('set-fullscreen', false);
      assert.deepStrictEqual(h.winCalls, [['setAlwaysOnTop', false], ['setFullScreen', false]]);
      h.winCalls.length = 0; h.winHandlers.focus();
      assert.ok(!names(h).some((n) => n.startsWith('setAlwaysOnTop')), 'в обычном режиме topmost не включается');
    } finally { await h.dispose(); }
  });

  await test('H2: focus при неактивном webContents -> webContents.focus(); при активном - нет', async () => {
    const h = createHarness({ ...base, wcFocused: false });
    try {
      await h.ready();
      h.winHandlers.focus();
      assert.deepStrictEqual(h.wcCalls, ['focus']);
      h.winHandlers.focus();
      assert.deepStrictEqual(h.wcCalls, ['focus'], 'повторно не нужно');
    } finally { await h.dispose(); }
  });

  // M1: если Windows не отдал фокус, окно не остаётся topmost (иначе висит поверх чужого окна без фокуса)
  const lastTop = (h) => { const t = h.winCalls.filter((c) => c[0] === 'setAlwaysOnTop'); return t.length ? t[t.length - 1][1] : undefined; };
  const noFocus = { ...base, isFocused: () => false };

  await test('M1: resume и unlock-screen без фокуса — topmost снят, кнопка мигает; focus возвращает topmost', async () => {
    const { mock } = require('node:test');
    mock.timers.enable({ apis: ['setTimeout'] });
    let h;
    try {
      h = createHarness(noFocus);
      await h.ready();
      for (const ev of ['resume', 'unlock-screen']) {
        h.winHandlers.focus(); h.winHandlers.blur(); h.winCalls.length = 0; // были впереди, блокировка забрала фокус
        h.powerHandlers[ev]();
        mock.timers.tick(700);
        assert.ok(names(h).includes('focus'), ev + ': фокус запрошен');
        assert.notStrictEqual(lastTop(h), true, ev + ': topmost не остался');
        assert.ok(h.winCalls.some((c) => c[0] === 'flashFrame' && c[1] === true), ev + ': мигание');
      }
      h.winCalls.length = 0; h.winHandlers.focus();
      assert.strictEqual(lastTop(h), true);
    } finally { mock.timers.reset(); if (h) await h.dispose(); }
  });

  await test('M1: --autostart, refocus-таймеры без фокуса — topmost не остаётся ни после одной попытки', async () => {
    const { mock } = require('node:test');
    const argv = process.argv; process.argv = [...argv, '--autostart'];
    mock.timers.enable({ apis: ['setTimeout'] });
    let h;
    try {
      h = createHarness(noFocus);
      await h.ready();
      h.winCalls.length = 0;
      for (const ms of [1000, 3000, 6000, 6000, 6000, 6000]) { // 6 попыток
        mock.timers.tick(ms); mock.timers.tick(700);
        assert.notStrictEqual(lastTop(h), true, 'после тика ' + ms);
      }
      assert.ok(h.winCalls.filter((c) => c[0] === 'flashFrame' && c[1] === true).length >= 1, 'мигание');
      assert.ok(h.winCalls.some((c) => c[0] === 'focus'), 'попытки были');
    } finally { process.argv = argv; mock.timers.reset(); if (h) await h.dispose(); }
  });

  // ADR 0003: порядок вызовов в настоящем main.js с поддельным user32
  const withArgv = async (extra, opts, fn) => {
    const argv = process.argv; process.argv = [...argv, ...extra];
    let h;
    try { h = createHarness({ ...base, ...opts }); await h.ready(); await fn(h); } finally { process.argv = argv; if (h) await h.dispose(); }
  };
  const forceNames = (h) => h.winCalls.map((c) => c[0]).filter((n) => ['setAlwaysOnTop', 'show', 'sendDummyKey', 'setForeground', 'focus'].includes(n));

  await test('G4: --autostart - нажатие и SetForegroundWindow с HWND окна до win.focus()', () => withArgv(['--autostart'], { native: true }, async (h) => {
    assert.deepStrictEqual(forceNames(h), ['show', 'sendDummyKey', 'setForeground', 'focus']);
    assert.strictEqual(h.winCalls.find((c) => c[0] === 'setForeground')[1], 0x10042n);
    assert.match(fs.readFileSync(h.file(path.join('logs', 'startup-focus.log')), 'utf8'), / force ok=true step=done\n/);
  }));

  await test('G4: ручной запуск - без синтетического нажатия; повторный запуск файла - с ним', () => withArgv([], { native: true }, async (h) => {
    assert.deepStrictEqual(forceNames(h), ['show', 'focus']);
    h.winHandlers.focus(); h.winHandlers.blur(); h.winCalls.length = 0;
    h.powerHandlers.resume(); h.winHandlers.focus(); h.winHandlers.blur();
    assert.ok(!forceNames(h).includes('sendDummyKey'), 'resume без force');
    h.winCalls.length = 0;
    h.appHandlers['second-instance']({}, ['x.exe']);
    assert.deepStrictEqual(forceNames(h), ['show', 'sendDummyKey', 'setForeground', 'focus']);
  }));

  await test('BUG-GP2: загрузка бросила исключение - в журнале reason, без текста ошибки и путей', async () => {
    const { createForeground } = require('../src/win/foreground');
    const { createStartupLog } = require('../src/startup-log');
    const logFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gl-reason-')), 'a.log');
    const r = createForeground({ platform: 'win32', loadNative: () => { throw new Error('Cannot find the native Koffi module at C:\\x'); } }).force(1n);
    createStartupLog({ enabled: true, file: logFile, now: () => 0 }).log('force', { ok: r.ok, step: r.step, error: r.error, reason: r.reason });
    assert.strictEqual(fs.readFileSync(logFile, 'utf8'), '+0 force ok=false step=unavailable reason=not_found\n');
    assert.match(fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8'), /reason: r\.reason/);
  });

  await test('AC-76: библиотека не загрузилась - окно показано и сфокусировано как раньше, в журнале force unavailable', () => withArgv(['--autostart'], {}, async (h) => {
    assert.deepStrictEqual(forceNames(h), ['show', 'focus']);
    assert.match(fs.readFileSync(h.file(path.join('logs', 'startup-focus.log')), 'utf8'), / force ok=false step=unavailable\n/);
  }));

  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed (main.autostart.test.js)`);
})().catch((e) => { console.error(e); process.exit(1); });
