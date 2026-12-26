// Установка игр из лаунчера (спека install-games): клиенты, действия, «Скачивается», ожидающие установки.
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const clients = require('../src/clients');
const actions = require('../src/actions');
const steam = require('../src/scanners/steam');
const { merge } = require('../src/library');
const { createInstallWatch, WAIT_MS, FOCUS_GAP_MS, INTERVAL_MS } = require('../src/install-watch');

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('✓', name); } catch (e) { failed++; process.exitCode = 1; console.error('✗', name, '\n ', e); }
};

// Подставной диск: перечисленные пути - обычные файлы.
const fakeFs = (...files) => {
  const set = new Set(files.map((f) => f.toLowerCase()));
  return { statSync: (p) => { if (!set.has(String(p).toLowerCase())) throw new Error('ENOENT'); return { isFile: () => true, isDirectory: () => false }; } };
};
const UBI = 'C:\\Ubisoft\\upc.exe';
const EA = 'C:\\EA\\EA Desktop\\EALauncher.exe';
const BNET = 'D:\\Battle.net\\Battle.net.exe';

(async () => {
  await test('IN-2: клиент из команды протокола', () => {
    const registry = { clientCommands: { uplay: `"${UBI}" "%1"`, link2ea: `"${EA}" "%1"`, battlenet: `${BNET} "%1"` } };
    assert.deepStrictEqual(clients.findClients(registry, fakeFs(UBI, EA, BNET)), { ubisoft: UBI, ea: EA, battlenet: BNET });
  });

  await test('IN-2: чужое имя, не буква диска, нет файла - отклоняются', () => {
    for (const bad of ['C:\\x\\cmd.exe', '\\\\server\\share\\upc.exe', 'upc.exe', '.\\upc.exe']) {
      assert.deepStrictEqual(clients.findClients({ clientCommands: { uplay: `"${bad}" "%1"` } }, fakeFs(bad)), {}, bad);
    }
    assert.deepStrictEqual(clients.findClients({ clientCommands: { uplay: `"${UBI}"` } }, fakeFs()), {});
    assert.deepStrictEqual(clients.findClients({}, fakeFs()), {});
    assert.strictEqual(clients.isClientExe('steam', UBI, fakeFs(UBI)), false);
  });

  await test('IN-2: запасной путь - запись Uninstall (InstallLocation, значок, вложенная папка EA)', () => {
    const registry = {
      clientCommands: { link2ea: '"C:\\EA\\Link2EA.exe" "%1"' },
      uninstall: [
        { DisplayName: 'EA app', InstallLocation: 'C:\\EA\\' },
        { DisplayName: 'Ubisoft Connect', DisplayIcon: `"${UBI}",0` },
        { DisplayName: 'Battle.net', InstallLocation: '"D:\\Battle.net"' },
        { DisplayName: 'Battle.net Game', InstallLocation: 'E:\\other' },
      ],
    };
    assert.deepStrictEqual(clients.findClients(registry, fakeFs(UBI, EA, BNET, 'C:\\EA\\Link2EA.exe')), { ubisoft: UBI, ea: EA, battlenet: BNET });
  });

  await test('IN-1: неустановленные игры трёх магазинов получают openClient, установленные и прочие - нет', () => {
    const games = merge([{ games: [{ platform: 'ea', id: '1', title: 'A', installed: true }] }], [
      { platform: 'ubisoft', id: 'u', title: 'U', installed: false },
      { platform: 'ea', id: 'e', title: 'E', installed: false },
      { platform: 'battlenet', id: 'b', title: 'B', installed: false },
      { platform: 'xbox', id: 'x', title: 'X', installed: false },
    ]);
    const by = Object.fromEntries(games.map((g) => [g.title, g.install]));
    for (const t of ['U', 'E', 'B']) assert.deepStrictEqual(by[t], { type: 'openClient' });
    assert.strictEqual(by.A, undefined);
    assert.strictEqual(by.X, undefined);
  });

  await test('IN-3: путь только из скана, без аргументов; нет клиента - NO_CLIENT', () => {
    const games = [{ platform: 'ea', id: 'e', title: 'E', installed: false, install: { type: 'openClient', exe: 'C:\\evil.exe' } }];
    const picked = actions.pickAction(games, { key: 'ea:e', kind: 'install' });
    assert.deepStrictEqual(picked, { type: 'openClient', platform: 'ea' });
    assert.deepStrictEqual(actions.validateAction(picked, fakeFs(EA), { clients: { ea: EA } }), { type: 'client', exe: EA, args: [], cwd: 'C:\\EA\\EA Desktop' });
    for (const [fsApi, ctx] of [
      [fakeFs(EA), {}], [fakeFs(), { clients: { ea: EA } }], [fakeFs(UBI), { clients: { ea: UBI } }], [fakeFs(EA), { clients: { ubisoft: EA } }],
    ]) {
      let err;
      try { actions.validateAction(picked, fsApi, ctx); } catch (e) { err = e; }
      assert.deepStrictEqual(actions.describeActionError(err), { ok: false, code: 'NO_CLIENT', message: 'Не найден клиент EA app. Установите его и попробуйте снова.' });
    }
    assert.throws(() => actions.validateAction({ type: 'openClient', platform: '__proto__' }, fakeFs(), {}), /Недопустимое/);
    assert.throws(() => actions.pickAction([{ platform: 'gog', id: '1', installed: false, install: { type: 'openClient' } }], { key: 'gog:1', kind: 'install' }));
  });

  await test('IN-7: steam://open/downloads - только точное совпадение', () => {
    assert.ok(actions.isAllowedUrl('steam://open/downloads'));
    for (const u of ['steam://open/downloads/', 'steam://open/downloads?x=1', 'steam://open/console', 'STEAM://open/downloads']) assert.ok(!actions.isAllowedUrl(u), u);
  });

  await test('IN-5: StateFlags без бита 4 - «Скачивается»; нет или не число - установлена; обновление статус не меняет', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gl-inst-'));
    const apps = path.join(root, 'steamapps');
    fs.mkdirSync(apps);
    const flags = { 10: '1026', 11: '4', 12: '6', 13: null, 14: 'abc', 15: '2', 16: '1030' };
    for (const [id, f] of Object.entries(flags)) {
      fs.writeFileSync(path.join(apps, `appmanifest_${id}.acf`), `"AppState" { "appid" "${id}" "name" "G${id}" "installdir" "d${id}" "SizeOnDisk" "5"${f === null ? '' : ` "StateFlags" "${f}"`} }`);
    }
    try {
      const r = await steam.scan({ regSteamPath: root });
      const by = Object.fromEntries(r.games.map((g) => [g.id, g]));
      for (const id of ['10', '15']) {
        assert.strictEqual(by[id].installed, false, id);
        assert.strictEqual(by[id].downloading, true, id);
        assert.ok(!('installPath' in by[id]) && !('size' in by[id]), id);
        assert.deepStrictEqual(by[id].install, { type: 'url', url: 'steam://open/downloads' });
      }
      for (const id of ['11', '12', '13', '14', '16']) assert.ok(by[id].installed && !by[id].downloading && by[id].installPath, id);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  await test('IN-5: папка скачиваемой игры Steam не даёт записи «ПК»', () => {
    const { platformPaths } = require('../src/pc/compose');
    const p = 'D:\\SteamLibrary\\steamapps\\common\\G';
    assert.deepStrictEqual(platformPaths({ games: [{ platform: 'steam', installed: false, downloading: true, downloadPath: p }] }), [p]);
  });

  await test('IN-9: магазин не ответил - прежние неустановленные игры остаются', () => {
    const { keepOwned } = require('../src/library');
    const prev = { games: [
      { platform: 'steam', id: '1', title: 'Своя', installed: false, install: { type: 'url', url: 'steam://install/1' } },
      { platform: 'steam', id: '2', title: 'Качалась', installed: false, downloading: true, downloadPath: 'D:\\x', install: { type: 'url', url: 'steam://open/downloads' } },
      { platform: 'steam', id: '3', title: 'Стояла', installed: true, playtime: 90 },
      { platform: 'epic', id: 'e', title: 'Epic', installed: false },
    ] };
    const groups = [{ platform: 'steam', ownedFailed: true, games: [{ platform: 'steam', id: '1', title: 'Своя', installed: true }, { platform: 'steam', id: '3', title: 'Стояла', installed: true }] }, { platform: 'epic', games: [] }];
    keepOwned(groups, prev);
    const by = Object.fromEntries(merge(groups).map((g) => [g.title, g]));
    assert.deepStrictEqual(Object.keys(by).sort(), ['Качалась', 'Своя', 'Стояла']);
    assert.strictEqual(by['Стояла'].playtime, 90);
    assert.strictEqual(by['Своя'].installed, true);
    assert.ok(!by['Качалась'].downloading && !by['Качалась'].downloadPath);
    assert.strictEqual(by['Качалась'].install.url, 'steam://install/2');
    keepOwned(groups, null);
  });

  await test('IN-7: слияние не теряет downloading и действие; реальная установка снимает статус', () => {
    const dl = { platform: 'steam', id: '1', title: 'G', installed: false, downloading: true, ...steam.launchInfo('1'), install: { type: 'url', url: 'steam://open/downloads' } };
    const api = { platform: 'steam', id: '1', title: 'G', installed: false, owned: true, ...steam.launchInfo('1') };
    const inst = { platform: 'steam', id: '1', title: 'G', installed: true, installPath: '/g', ...steam.launchInfo('1') };
    for (const order of [[dl, api], [api, dl]]) {
      const [g] = merge([{ games: order }]);
      assert.strictEqual(g.downloading, true);
      assert.strictEqual(g.install.url, 'steam://open/downloads');
    }
    for (const order of [[dl, inst], [inst, dl], [dl, api, inst]]) {
      const [g] = merge([{ games: order }]);
      assert.strictEqual(g.installed, true);
      assert.ok(!g.downloading);
      assert.strictEqual(g.install.url, 'steam://install/1');
    }
  });

  // ---- ожидающие установки ----
  const rig = () => {
    const r = { t: 1000, scans: 0, done: [], visible: true, timer: null, unref: 0 };
    r.w = createInstallWatch({
      now: () => r.t, scan: () => { r.scans++; }, isVisible: () => r.visible, onInstalled: (t) => r.done.push(t),
      setTimer: (fn, ms) => (r.timer = { fn, ms, unref: () => { r.unref++; } }),
      clearTimer: (x) => { if (r.timer === x) r.timer = null; },
    });
    return r;
  };
  const game = (over) => ({ platform: 'steam', id: '1', title: 'Half-Life', installed: false, ...over });

  await test('IN-8, IN-9: без ожидающих нет ни таймера, ни сканов', () => {
    const r = rig();
    r.w.update({ games: [game()] });
    r.t += FOCUS_GAP_MS * 2;
    r.w.focus();
    assert.strictEqual(r.scans, 0);
    assert.strictEqual(r.timer, null);
  });

  await test('IN-9: фокус не чаще раза в 60 с, таймер 5 мин только при видимом окне, unref, снимается', () => {
    const r = rig();
    r.w.expect(game());
    assert.strictEqual(r.timer.ms, INTERVAL_MS);
    assert.strictEqual(r.unref, 1);
    r.w.focus(); r.w.focus();
    assert.strictEqual(r.scans, 1);
    r.t += FOCUS_GAP_MS; r.w.focus();
    assert.strictEqual(r.scans, 2);
    r.visible = false; r.timer.fn();
    assert.strictEqual(r.scans, 2);
    r.visible = true; r.timer.fn();
    assert.strictEqual(r.scans, 3);
    r.w.stop();
    assert.strictEqual(r.timer, null);
  });

  await test('IN-8: ожидание истекает через 6 часов', () => {
    const r = rig();
    r.w.expect(game());
    r.t += WAIT_MS;
    r.timer.fn();
    assert.strictEqual(r.scans, 0);
    assert.strictEqual(r.timer, null);
    r.w.update({ games: [game({ installed: true })] });
    assert.deepStrictEqual(r.done, []);
  });

  await test('IN-10: сообщение один раз, сравнение по платформе и названию (номер Galaxy меняется)', () => {
    const r = rig();
    r.w.expect({ platform: 'ea', id: 'galaxy-7', title: 'Dead Space™' });
    r.w.update({ games: [{ platform: 'steam', id: '3', title: 'Dead Space', installed: true }] });
    assert.deepStrictEqual(r.done, []);
    const lib = { games: [{ platform: 'ea', id: '{reg}', title: 'Dead Space', installed: true }] };
    r.w.update(lib); r.w.update(lib);
    assert.deepStrictEqual(r.done, [['Dead Space']]);
    assert.strictEqual(r.timer, null);
  });

  await test('IN-8: игра с downloading ожидается; отменённая загрузка забывается', () => {
    const r = rig();
    r.w.update({ games: [game({ downloading: true })] });
    assert.ok(r.w.hasPending() && r.timer);
    r.w.update({ games: [game({ installed: true })] });
    assert.deepStrictEqual(r.done, [['Half-Life']]);
    r.w.update({ games: [game({ downloading: true })] });
    r.w.update({ games: [game()] });
    assert.ok(!r.w.hasPending());
    assert.strictEqual(r.timer, null);
    assert.strictEqual(r.done.length, 1);
  });

  console.log(`\n${passed} passed, ${failed} failed (install.test.js)`);
})().catch((e) => { console.error(e); process.exit(1); });
