'use strict';
// IPC run в реальном main.js (подставные electron и child_process): ошибки запуска, повтор, env ребёнка, возврат из игры.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { createHarness } = require('./helpers/main-harness');

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('✓', name); } catch (e) { failed++; process.exitCode = 1; console.error('✗', name, '\n ', e); }
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gl-run-'));
const EXE = path.join(dir, 'game.exe'); fs.writeFileSync(EXE, 'x');
const GAMES = [
  { platform: 'steam', id: '1', title: 'S', installed: true, launch: { type: 'url', url: 'steam://rungameid/1' }, store: 'https://store.steampowered.com/app/1', installPath: dir },
  { platform: 'epic', id: 'e1', title: 'E', installed: true, launch: { type: 'exe', path: EXE, cwd: dir }, installPath: dir },
  { platform: 'epic', id: 'gone', title: 'G', installed: true, launch: { type: 'exe', path: path.join(dir, 'none.exe'), cwd: dir } },
  { platform: 'steam', id: '5', title: 'N', installed: false, install: { type: 'url', url: 'steam://install/5' } },
  { platform: 'gog', id: '9', title: 'X', installed: true, launch: { type: 'url', url: 'goggalaxy://openGameView/gog_9' } },
];

// Подставной spawn: после вызова сам эмитит 'spawn' или 'error' (как Node).
const mkSpawn = (behave) => {
  const calls = [];
  const fn = (file, args, opts) => {
    const child = new EventEmitter(); child.unref = () => {}; child.pid = 1;
    calls.push({ file, args, opts, child });
    setImmediate(() => behave(child));
    return child;
  };
  fn.calls = calls;
  return fn;
};
const okSpawn = () => mkSpawn((c) => c.emit('spawn'));
const errSpawn = (props) => mkSpawn((c) => c.emit('error', Object.assign(new Error('spawn fail'), props)));

const withH = async (opts, fn) => {
  const h = createHarness({ libraryCache: { games: GAMES }, platform: 'win32', ...opts });
  try { await h.ready(); await fn(h); } finally { await h.dispose(); }
};

(async () => {
  for (const [name, props, code] of [
    ['EACCES', { code: 'EACCES', errno: -4092 }, 'ELEVATION'],
    ['UNKNOWN + errno 740', { code: 'UNKNOWN', errno: 740 }, 'ELEVATION'],
    ['EPERM', { code: 'EPERM' }, 'BLOCKED'],
    ['EBUSY', { code: 'EBUSY' }, 'BLOCKED'],
    ['ENOENT', { code: 'ENOENT' }, 'NOT_FOUND'],
    ['прочее', { code: 'EMFILE' }, 'FAILED'],
    ['без кода', {}, 'FAILED'],
  ]) {
    await test(`A4: spawn error ${name} -> ${code}; main жив, диалога нет`, () => withH({ spawn: errSpawn(props) }, async (h) => {
      const r = await h.invoke('run', { key: 'epic:e1', kind: 'launch' });
      assert.strictEqual(r.ok, false); assert.strictEqual(r.code, code);
      assert.ok(typeof r.message === 'string' && r.message.length > 5 && r.message.length < 200);
      assert.ok(!/EACCES|errno|UNKNOWN/.test(r.message), 'код ошибки не показываем в UI');
      // состояние окна вернулось (topmost снова включён), повтор после ошибки не считается дублем
      const r2 = await h.invoke('run', { key: 'epic:e1', kind: 'launch' });
      assert.strictEqual(r2.ok, false); assert.ok(!r2.duplicate);
    }));
  }

  await test('A4: успех — { ok:true }, env без PORTABLE_EXECUTABLE_*, detached, stdio ignore, windowsHide:false; game-state started', () => {
    process.env.PORTABLE_EXECUTABLE_FILE = 'X'; process.env.PORTABLE_EXECUTABLE_DIR = 'Y';
    const sp = okSpawn();
    return withH({ spawn: sp }, async (h) => {
      const r = await h.invoke('run', { key: 'epic:e1', kind: 'launch' });
      assert.deepStrictEqual(r, { ok: true });
      assert.strictEqual(sp.calls.length, 1);
      const { file, opts } = sp.calls[0];
      assert.strictEqual(file, EXE);
      assert.strictEqual(opts.detached, true); assert.strictEqual(opts.stdio, 'ignore'); assert.strictEqual(opts.windowsHide, false); assert.strictEqual(opts.cwd, dir);
      assert.ok(!Object.keys(opts.env).some((k) => k.startsWith('PORTABLE_EXECUTABLE_')));
      assert.ok(opts.env.PATH || opts.env.Path, 'остальное окружение сохранено');
      assert.deepStrictEqual(h.channel('game-state').map((s) => s.state), ['launching', 'started']);
    }).finally(() => { delete process.env.PORTABLE_EXECUTABLE_FILE; delete process.env.PORTABLE_EXECUTABLE_DIR; });
  });

  await test('A4: повтор той же игры < 60 с и во время ожидания — duplicate, второго spawn нет', () => {
    const sp = okSpawn();
    return withH({ spawn: sp }, async (h) => {
      const [a, b] = await Promise.all([h.invoke('run', { key: 'epic:e1', kind: 'launch' }), h.invoke('run', { key: 'epic:e1', kind: 'launch' })]);
      assert.deepStrictEqual([a, b].filter((x) => x.duplicate).length, 1);
      assert.deepStrictEqual(await h.invoke('run', { key: 'epic:e1', kind: 'launch' }), { ok: true, duplicate: true });
      assert.strictEqual(sp.calls.length, 1);
    });
  });

  await test('A4: возврат — игра жила >= 30 с: окно возвращается на передний план; < 30 с — ничего', () => {
    const sp = okSpawn();
    const realNow = Date.now;
    return withH({ spawn: sp }, async (h) => {
      h.winHandlers.focus();
      await h.invoke('run', { key: 'epic:e1', kind: 'launch' });
      h.winHandlers.blur(); h.winCalls.length = 0;
      sp.calls[0].child.emit('exit', 0);                      // сразу — загрузчик
      assert.deepStrictEqual(h.winCalls, []);
      assert.deepStrictEqual(h.channel('game-state').map((s) => s.state), ['launching', 'started', 'away', 'exited']);
      Date.now = () => realNow() + 31000;
      try { sp.calls[0].child.emit('exit', 0); } finally { Date.now = realNow; }
      assert.ok(h.winCalls.some((c) => c[0] === 'setAlwaysOnTop' && c[1] === true), 'topmost');
      assert.ok(h.winCalls.some((c) => c[0] === 'focus'));
    });
  });

  await test('BUG-1: exe вышел через 2 с с кодом 0 (загрузчик) - повтор < 60 с это duplicate; код 1 (крах) или жил 31 с - повтор разрешён', async () => {
    const realNow = Date.now;
    for (const [name, aliveMs, code, sig, dup] of [['загрузчик, код 0', 2000, 0, null, true], ['крах, код 1', 2000, 1, null, false], ['сигнал', 2000, null, 'SIGKILL', false], ['жил 31 с, код 0', 31000, 0, null, false]]) {
      const sp = okSpawn();
      await withH({ spawn: sp }, async (h) => {
        await h.invoke('run', { key: 'epic:e1', kind: 'launch' });
        Date.now = () => realNow() + aliveMs;
        try { sp.calls[0].child.emit('exit', code, sig); } finally { Date.now = realNow; }
        const r = await h.invoke('run', { key: 'epic:e1', kind: 'launch' });
        assert.strictEqual(!!r.duplicate, dup, name);
        assert.strictEqual(sp.calls.length, dup ? 1 : 2, name);
      });
    }
  });

  await test('BUG-1: после быстрого выхода загрузчика (код 0) returned освобождает ключ', () => {
    const sp = okSpawn();
    return withH({ spawn: sp }, async (h) => {
      h.winHandlers.focus();
      await h.invoke('run', { key: 'epic:e1', kind: 'launch' });
      sp.calls[0].child.emit('exit', 0, null);
      assert.strictEqual((await h.invoke('run', { key: 'epic:e1', kind: 'launch' })).duplicate, true);
      h.winHandlers.blur(); h.winHandlers.focus();
      assert.deepStrictEqual(await h.invoke('run', { key: 'epic:e1', kind: 'launch' }), { ok: true });
    });
  });

  await test('BUG-1: URL-запуск - после returned (окно снова в фокусе) повтор разрешён; до этого duplicate', () => withH({}, async (h) => {
    h.winHandlers.focus();
    assert.deepStrictEqual(await h.invoke('run', { key: 'steam:1', kind: 'launch' }), { ok: true });
    assert.strictEqual((await h.invoke('run', { key: 'steam:1', kind: 'launch' })).duplicate, true);
    h.winHandlers.blur(); h.winHandlers.focus(); // игра показалась и закрылась
    assert.deepStrictEqual(h.channel('game-state').map((s) => s.state).slice(-2), ['away', 'returned']);
    assert.deepStrictEqual(await h.invoke('run', { key: 'steam:1', kind: 'launch' }), { ok: true });
  }));

  await test('BUG-1: живой прямой exe не освобождается по returned (Alt+Tab назад не даёт второй экземпляр), освобождается по exit', () => {
    const sp = okSpawn();
    const realNow = Date.now;
    return withH({ spawn: sp }, async (h) => {
      h.winHandlers.focus();
      await h.invoke('run', { key: 'epic:e1', kind: 'launch' });
      h.winHandlers.blur(); h.winHandlers.focus();
      assert.strictEqual((await h.invoke('run', { key: 'epic:e1', kind: 'launch' })).duplicate, true);
      assert.strictEqual(sp.calls.length, 1);
      Date.now = () => realNow() + 31000;
      try { sp.calls[0].child.emit('exit', 0); } finally { Date.now = realNow; }
      assert.deepStrictEqual(await h.invoke('run', { key: 'epic:e1', kind: 'launch' }), { ok: true });
    });
  });

  await test('BUG-4: install - не игра: нет launching/started/returned, повтор не блокируется на 60 с', () => withH({}, async (h) => {
    h.winHandlers.focus();
    assert.deepStrictEqual(await h.invoke('run', { key: 'steam:5', kind: 'install' }), { ok: true });
    h.winHandlers.blur(); h.winHandlers.focus();
    assert.deepStrictEqual(h.channel('game-state'), []);
    assert.deepStrictEqual(await h.invoke('run', { key: 'steam:5', kind: 'install' }), { ok: true });
    assert.strictEqual(h.shellCalls.filter((c) => c[0] === 'openExternal').length, 2);
  }));

  await test('Риск Windows: система сняла fullscreen (ТВ, смена дисплея) - окно возвращается в fullscreen, renderer из Big Picture не выходит', () => withH({}, async (h) => {
    h.winHandlers.focus(); h.winCalls.length = 0; h.sent.length = 0;
    h.winHandlers['leave-full-screen']();
    assert.ok(h.winCalls.some((c) => c[0] === 'setFullScreen' && c[1] === true), 'fullscreen возвращён');
    assert.ok(!h.sent.some((m) => m.channel === 'leave-full-screen'), 'renderer не уведомлён');
    // осознанный выход: renderer просит set-fullscreen(false) - Big Picture закрывается как раньше
    await h.invoke('set-fullscreen', false);
    h.winCalls.length = 0;
    h.winHandlers['leave-full-screen']();
    assert.ok(!h.winCalls.some((c) => c[0] === 'setFullScreen' && c[1] === true), 'в обычном режиме fullscreen не возвращаем');
    // и обратно: Big Picture включён снова - снова защищаем
    await h.invoke('set-fullscreen', true);
    h.winCalls.length = 0;
    h.winHandlers['leave-full-screen']();
    assert.ok(h.winCalls.some((c) => c[0] === 'setFullScreen' && c[1] === true));
  }));

  await test('M1: игра закрылась (>= 30 с), фокус не получен — topmost снят, кнопка мигает', () => {
    const sp = okSpawn();
    const realNow = Date.now;
    return withH({ spawn: sp, isFocused: () => false }, async (h) => {
      h.winHandlers.focus();
      await h.invoke('run', { key: 'epic:e1', kind: 'launch' });
      h.winHandlers.blur(); h.winCalls.length = 0;
      const { mock } = require('node:test');
      mock.timers.enable({ apis: ['setTimeout'] });
      try {
        Date.now = () => realNow() + 31000;
        try { sp.calls[0].child.emit('exit', 0); } finally { Date.now = realNow; }
        mock.timers.tick(700); // активация асинхронна: проверка фокуса по таймеру
        const tops = h.winCalls.filter((c) => c[0] === 'setAlwaysOnTop');
        assert.ok(tops.length && tops[tops.length - 1][1] === false, 'последний topmost = false');
        assert.ok(h.winCalls.some((c) => c[0] === 'flashFrame' && c[1] === true));
      } finally { mock.timers.reset(); }
    });
  });

  await test('L3: spawn завис > 10 с — ключ в recentLaunch (повтор — дубль), поздний spawn делает unref', async () => {
    const { mock } = require('node:test');
    let unrefs = 0;
    const calls = [];
    const spawnFn = (file, args, opts) => { const c = new EventEmitter(); c.unref = () => { unrefs++; }; c.pid = 1; calls.push(c); return c; }; // сам ничего не эмитит
    const h = createHarness({ libraryCache: { games: GAMES }, platform: 'win32', spawn: spawnFn });
    try {
      await h.ready();
      mock.timers.enable({ apis: ['setTimeout'] });
      const p = h.invoke('run', { key: 'epic:e1', kind: 'launch' });
      await new Promise((r) => setImmediate(r));
      mock.timers.tick(10000);
      const r = await p;
      assert.strictEqual(r.ok, false);
      assert.strictEqual(unrefs, 0);
      calls[0].emit('spawn'); // процесс всё-таки стартовал
      assert.strictEqual(unrefs, 1);
      assert.deepStrictEqual(await h.invoke('run', { key: 'epic:e1', kind: 'launch' }), { ok: true, duplicate: true });
      assert.strictEqual(calls.length, 1, 'второго spawn нет');
    } finally { mock.timers.reset(); await h.dispose(); }
  });

  await test('A4: URL без обработчика протокола — NO_CLIENT, openExternal не вызывается', () => withH({ protocolHandler: () => '' }, async (h) => {
    const r = await h.invoke('run', { key: 'steam:1', kind: 'launch' });
    assert.deepStrictEqual([r.ok, r.code], [false, 'NO_CLIENT']);
    assert.ok(/Steam/.test(r.message));
    const g = await h.invoke('run', { key: 'gog:9', kind: 'launch' });
    assert.ok(/GOG Galaxy/.test(g.message));
    assert.deepStrictEqual(h.shellCalls, []);
  }));

  await test('A4: https-страница магазина не проверяется на обработчик; сбой openExternal — OPEN_FAILED', () => withH({ protocolHandler: () => '', openExternal: async () => { throw new Error('boom'); } }, async (h) => {
    const r = await h.invoke('run', { key: 'steam:1', kind: 'store' });
    assert.deepStrictEqual([r.ok, r.code], [false, 'OPEN_FAILED']);
    assert.strictEqual(h.shellCalls.length, 1);
  }));

  await test('A4: URL с обработчиком — openExternal; store/folder открываются, folder через openPath только для папки', () => withH({}, async (h) => {
    assert.deepStrictEqual(await h.invoke('run', { key: 'steam:1', kind: 'launch' }), { ok: true });
    assert.deepStrictEqual(await h.invoke('run', { key: 'steam:1', kind: 'store' }), { ok: true });
    assert.deepStrictEqual(await h.invoke('run', { key: 'steam:1', kind: 'folder' }), { ok: true });
    assert.deepStrictEqual(h.shellCalls, [['openExternal', 'steam://rungameid/1'], ['openExternal', 'https://store.steampowered.com/app/1'], ['openPath', dir]]);
  }));

  await test('A4: .exe никогда не открывается через shell.openPath (UAC)', () => withH({ spawn: okSpawn() }, async (h) => {
    await h.invoke('run', { key: 'epic:e1', kind: 'launch' });
    assert.ok(!h.shellCalls.some((c) => c[0] === 'openPath' && /\.exe$/i.test(c[1])));
    const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
    assert.strictEqual((src.match(/shell\.openPath\(/g) || []).length, 1, 'единственный openPath - для проверенной папки');
    assert.ok(!/runas|Start-Process|-Verb/i.test(src));
  }));

  await test('A4: файла нет -> NOT_FOUND; неизвестная игра/вид -> INVALID; ответ объектом, не throw', () => withH({ spawn: okSpawn() }, async (h) => {
    assert.strictEqual((await h.invoke('run', { key: 'epic:gone', kind: 'launch' })).code, 'NOT_FOUND');
    assert.strictEqual((await h.invoke('run', { key: 'nope:1', kind: 'launch' })).code, 'INVALID');
    assert.strictEqual((await h.invoke('run', { key: 'steam:1', kind: 'rm -rf' })).code, 'INVALID');
    assert.strictEqual((await h.invoke('run', null)).code, 'INVALID');
    await assert.rejects(() => h.invokeFrom('run', { sender: {} }, { key: 'epic:e1', kind: 'launch' }), /отклонён/);
  }));

  await test('A4: open-releases открывает фиксированный URL; get-app-info', () => withH({}, async (h) => {
    assert.strictEqual(await h.invoke('open-releases', 'https://evil.example'), true);
    assert.deepStrictEqual(h.shellCalls, [['openExternal', 'https://github.com/MiyakoK1m/game-launcher/releases']]);
  }));

  await test('A4: внешнее действие store — topmost снят до действия, через 3 с без смены фокуса окно сворачивается', () => withH({}, async (h) => {
    const { mock } = require('node:test');
    h.winHandlers.focus(); h.winCalls.length = 0;
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      await h.invoke('run', { key: 'steam:1', kind: 'store' });
      assert.deepStrictEqual(h.winCalls[0], ['setAlwaysOnTop', false]);
      assert.ok(!h.winCalls.some((c) => c[0] === 'minimize'));
      mock.timers.tick(3000);
      assert.ok(h.winCalls.some((c) => c[0] === 'minimize'));
    } finally { mock.timers.reset(); }
  }));

  await test('A5: GOG через Galaxy — spawn GalaxyClient.exe с аргументами; без клиента из скана — INVALID', async () => {
    const CL = path.join(dir, 'GalaxyClient.exe'); fs.writeFileSync(CL, 'x');
    const game = { platform: 'gog', id: '77', title: 'W', installed: true, installPath: dir, launch: { type: 'client', exe: CL, args: ['/command=runGame', '/gameId=77', `/path=${dir}`], cwd: dir } };
    const sp = okSpawn();
    await withH({ spawn: sp, libraryCache: { games: [game], galaxyClient: CL } }, async (h) => {
      assert.deepStrictEqual(await h.invoke('run', { key: 'gog:77', kind: 'launch' }), { ok: true });
      assert.strictEqual(sp.calls[0].file, CL);
      assert.deepStrictEqual(sp.calls[0].args, ['/command=runGame', '/gameId=77', `/path=${dir}`]);
      assert.strictEqual(sp.calls[0].child.listenerCount('exit'), 0, 'выход клиента Galaxy игрой не считаем');
    });
    const sp2 = okSpawn();
    await withH({ spawn: sp2, libraryCache: { games: [game] } }, async (h) => {
      assert.strictEqual((await h.invoke('run', { key: 'gog:77', kind: 'launch' })).code, 'INVALID');
      assert.strictEqual(sp2.calls.length, 0);
    });
  });

  await test('install: клиент EA из скана запускается без аргументов; после скана с установленной игрой - game-installed один раз', async () => {
    const CL = 'C:\\EA\\EALauncher.exe';
    const game = { platform: 'ea', id: 'galaxy-1', title: 'Dead Space', installed: false, install: { type: 'openClient' } };
    const sp = okSpawn();
    const realStat = fs.statSync;
    fs.statSync = (p, ...a) => (p === CL ? { isFile: () => true, size: 1 } : realStat(p, ...a));
    try {
      await withH({ spawn: sp, libraryCache: { games: [game], clients: { ea: CL } }, steamGames: [{ platform: 'ea', id: '7', title: 'Dead Space', installed: true }] }, async (h) => {
        assert.deepStrictEqual(await h.invoke('run', { key: 'ea:galaxy-1', kind: 'install' }), { ok: true });
        assert.strictEqual(sp.calls[0].file, CL);
        assert.deepStrictEqual(sp.calls[0].args, []);
        await h.invoke('scan');
        await h.invoke('scan');
        assert.deepStrictEqual(h.channel('game-installed'), [{ titles: ['Dead Space'] }]);
      });
    } finally { fs.statSync = realStat; }
    const sp2 = okSpawn();
    await withH({ spawn: sp2, libraryCache: { games: [game] } }, async (h) => {
      const r = await h.invoke('run', { key: 'ea:galaxy-1', kind: 'install' });
      assert.deepStrictEqual([r.ok, r.code], [false, 'NO_CLIENT']);
      assert.strictEqual(sp2.calls.length, 0);
    });
  });

  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed (main.run.test.js)`);
})().catch((e) => { console.error(e); process.exit(1); });
