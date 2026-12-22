// Клиенты платформ и CEF (FS-32), спящий HDD, перепроверка «недоступных», скан платформ после обхода папок.
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createFakeFs } = require('./helpers/fake-fs');
const { createHarness } = require('./helpers/main-harness');
const { createWorld } = require('./helpers/pc-world');
const { scanRoot, classifyExe } = require('../src/scanners/folders');
const { createPcService } = require('../src/pc/service');
const { writeFileAtomic } = require('../src/genres/cache');

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('✓', name); } catch (e) { failed++; process.exitCode = 1; console.error('✗', name, '\n ', e); }
};
const tmp = [];
process.on('exit', () => { for (const d of tmp) fs.rmSync(d, { recursive: true, force: true }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (cond, ms = 3000) => { const t = Date.now(); while (!(await cond())) { if (Date.now() - t > ms) throw new Error('не дождались'); await sleep(5); } };

function make({ tree, games, limits, platformLib = null, retryDelayMs }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gl-pcr-'));
  tmp.push(dir);
  const file = (n) => path.join(dir, n);
  fs.writeFileSync(file('pc-games.json'), JSON.stringify(games));
  const fsApi = createFakeFs(tree);
  const ev = { folders: [], libs: [], epic: 0 };
  const env = { platformLib };
  const svc = createPcService({
    fsApi, file, writeAtomic: writeFileAtomic, sysDirs: {}, limits, retryDelayMs,
    readJson: (n, def) => { try { return JSON.parse(fs.readFileSync(file(n), 'utf8')); } catch { return def; } },
    getPlatformLib: () => env.platformLib, getFileIcon: async () => { throw new Error('нет значка'); },
    onLibraryChanged: (l) => ev.libs.push(l), onFoldersChanged: (s) => ev.folders.push(s), onIcons: () => {},
    onEpicDirsChanged: () => { ev.epic++; },
  });
  svc.load();
  const status = () => ev.folders.length && ev.folders.at(-1).folders.map((f) => f.status).join();
  const probes = (p) => fsApi.calls.filter(([op, x]) => op === 'lstat' && x === p).length;
  return { svc, fsApi, env, ev, status, probes };
}

(async () => {
  await test('FS-32: ветки клиентов всех платформ не дают игр, соседняя игра остаётся', async () => {
    const clients = {
      Steam: { 'steam.exe': 1, 'steamui.dll': 1, bin: { cef: { 'x.exe': 5 } }, tools: { 'tool.exe': 5 } },
      GOG: { 'GalaxyClient.exe': 1, 'GalaxyCommunication.exe': 5 },
      Ubi: { 'UbisoftConnect.exe': 1, 'UbisoftExtension.exe': 5 },
      EA: { 'EA Desktop': { '13.1': { 'EA Desktop': { 'EADesktop.exe': 1, 'EABackgroundService.exe': 5 } } }, 'other.exe': 2 },
      Bnet: { 'Battle.net.123': { 'Battle.net.exe': 1, 'BlizzardBrowser.exe': 5 }, 'Battle.net Launcher.exe': 1 },
      Rockstar: { Launcher: { 'RockstarService.exe': 1, 'Launcher.exe': 5 } },
    };
    for (const [name, content] of Object.entries(clients)) {
      const r = await scanRoot('D:\\G', { fsApi: createFakeFs({ 'D:\\G': { [name]: content, Game: { 'game.exe': 1 } } }) });
      const left = r.games.map((g) => g.rel);
      // EA: в ветке только «EA Desktop», посторонний exe рядом с ней остаётся
      assert.deepStrictEqual(left, name === 'EA' ? ['EA', 'Game'] : ['Game'], name);
      if (name === 'EA') assert.deepStrictEqual(r.games[0].cands.map((c) => c.rel), ['other.exe']);
    }
  });

  await test('FS-32: выбрана сама папка клиента - игр нет; steam.exe без состава клиента - обычная игра', async () => {
    let r = await scanRoot('D:\\Steam', { fsApi: createFakeFs({ 'D:\\Steam': { 'steam.exe': 1, 'GameOverlayUI.exe': 1, bin: { 'a.exe': 1 } } }) });
    assert.deepStrictEqual([r.games, r.layout], [[], 'none']);
    r = await scanRoot('D:\\G', { fsApi: createFakeFs({ 'D:\\G': { Old: { 'steam.exe': 1, 'old.exe': 2 } } }) });
    assert.deepStrictEqual(r.games.map((g) => g.cands.map((c) => c.rel)), [['old.exe']]);
  });

  await test('CEF-подпроцессы никогда не кандидаты, обычные helper/launcher - запасные', () => {
    for (const n of ['UnrealCEFSubProcess.exe', 'CefSharp.BrowserSubprocess.exe', 'QtWebEngineProcess.exe', 'gog_web_helper.exe', 'cef_helper.exe', 'App Helper (GPU).exe']) assert.strictEqual(classifyExe(n), 'never', n);
    for (const n of ['GameHelper.exe', 'Launcher.exe']) assert.strictEqual(classifyExe(n), 'helper', n);
  });

  await test('Спящий HDD: первые обращения ждут firstOpTimeoutMs, последующие - opTimeoutMs', async () => {
    const tree = { 'D:\\G': { A: { 'a.exe': 1 } } };
    const limits = { opTimeoutMs: 30, firstOpTimeoutMs: 400 };
    let fsApi = createFakeFs(tree); fsApi.setDelay('D:\\G', 80);
    let r = await scanRoot('D:\\G', { fsApi, limits });
    assert.deepStrictEqual([r.status, r.games.length], ['ok', 1]);
    fsApi = createFakeFs(tree); fsApi.setDelay('D:\\G\\A', 80);
    r = await scanRoot('D:\\G', { fsApi, limits });
    assert.deepStrictEqual([r.status, r.reason], ['partial', 'timeout']);
  });

  await test('«Недоступна»: перепроверяется сама и оживает; не больше 5 раз подряд; «Обновить» сбрасывает счётчик', async () => {
    const tree = {};
    const h = make({ tree, games: { roots: ['D:\\G'] }, retryDelayMs: 15 });
    try {
      h.svc.rescanAll();
      await until(() => h.probes('D:\\G') === 6);
      await sleep(80);
      assert.deepStrictEqual([h.probes('D:\\G'), h.status()], [6, 'unavailable']);
      h.svc.rescanAll();
      await until(() => h.probes('D:\\G') === 8);
      tree['D:\\G'] = { A: { 'a.exe': 1 } };
      await until(() => h.status() === 'ok');
      assert.deepStrictEqual(h.ev.libs.at(-1).games.map((g) => g.title), ['A']);
      const n = h.probes('D:\\G');
      await sleep(60);
      assert.strictEqual(h.probes('D:\\G'), n, 'после успеха повторов нет');
    } finally { h.svc.abortAll(); }
  });

  await test('Установки Epic в папках «ПК»: просит платформенный скан один раз; после удаления папки - ещё раз', async () => {
    const tree = { 'D:\\G': { Fort: { '.egstore': {}, 'f.exe': 1 } } };
    const h = make({ tree, games: { roots: ['D:\\G'] }, platformLib: { games: [] } });
    const pass = async () => { const n = h.ev.folders.length; h.svc.rescanAll(); await until(() => h.ev.folders.length > n && !h.ev.folders.at(-1).scanning); };
    await pass();
    assert.strictEqual(h.ev.epic, 1);
    assert.deepStrictEqual(h.svc.epicDirs(), ['D:\\G\\Fort']);
    await pass(); // скан игру не нашёл (например, битый манифест): повторно не просим
    assert.strictEqual(h.ev.epic, 1);
    h.svc.epicDirs(); // скан забрал папку, но диска не дождался: один повтор после обхода
    h.env.platformLib = { games: [] };
    await pass();
    assert.strictEqual(h.ev.epic, 1, 'ради тех же ненайденных второй раз не просим');
    h.env.platformLib = { games: [{ platform: 'epic', id: 'f', title: 'F', installed: true, installPath: 'D:\\G\\Fort' }] };
    await pass();
    await pass();
    assert.deepStrictEqual([h.ev.epic, h.svc.epicDirs()], [1, ['D:\\G\\Fort']], 'найденная Epic папка не выпадает из списка: цикла нет');
    h.env.platformLib.games[0].source = 'egstore';
    await pass();
    assert.strictEqual(h.ev.epic, 1);
    const ipc = new Map();
    h.svc.registerIpc((c, fn) => ipc.set(c, fn));
    ipc.get('remove-pc-folder')({}, { path: 'D:\\G' });
    assert.strictEqual(h.ev.epic, 2);
    assert.deepStrictEqual(h.svc.epicDirs(), []);
  });

  await test('main: добавили папку с игрой Epic - платформенный скан сам, с этой папкой и без цикла; во время скана - после него', async () => {
    const tree = { 'D:\\': { Games: { Fort: { '.egstore': {}, 'f.exe': 1 } } } };
    const scans = [];
    let gate = null;
    const w = createWorld({ tree, onScan: async (o) => { scans.push(o.pcEpicDirs); if (gate) await gate; } });
    try {
      await w.h.ready();
      await w.h.invoke('set-fullscreen', false);
      let open;
      gate = new Promise((r) => { open = r; });
      const first = w.h.invoke('scan');
      w.chosen = 'D:\\Games';
      const added = await w.h.invoke('add-pc-folder'); assert.strictEqual(added.ok, true, JSON.stringify(added));
      await until(async () => !(await w.h.invoke('get-pc-folders')).scanning);
      assert.strictEqual(scans.length, 1);
      gate = null;
      open();
      await first;
      await until(() => scans.length === 2);
      await sleep(150);
      assert.deepStrictEqual(scans.slice(0, 2), [[], ['D:\\Games\\Fort']]);
      assert.ok(scans.length <= 3, `без цикла: ${scans.length}`);
    } finally { await w.dispose(); }
  });

  console.log(`\n${passed} passed, ${failed} failed (pc-recheck.test.js)`);
})();
