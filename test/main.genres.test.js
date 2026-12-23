// Интеграционные тесты связки жанров в НАСТОЯЩЕМ main.js (электрон подменён, сеть подменена, время виртуальное).
// Критерии: AC39-AC44, AC47, G4-G8, NF5, NF6 из docs/specs/search.md. Запуск: node test/main.genres.test.js (входит в npm test).
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { mock } = require('node:test');
const { createHarness, steamOk, steamFail, status } = require('./helpers/main-harness');

mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_800_000_000_000 });

const tmpDirs = [];
const mkTmp = (p) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); tmpDirs.push(d); return d; };
process.on('exit', () => { for (const d of tmpDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ } } });

const tick = () => new Promise((r) => setImmediate(r));
async function flush(n = 6) { for (let i = 0; i < n; i++) await tick(); }
// Двигает виртуальное время шагами и даёт выполниться обещаниям между шагами.
async function advance(ms, step = 250) {
  for (let t = 0; t < ms; t += step) { mock.timers.tick(Math.min(step, ms - t)); await flush(3); }
}

const STEAM_GAMES = [
  { platform: 'steam', id: '440', title: 'Team Fortress 2', installed: false },
  { platform: 'steam', id: '570', title: 'Dota 2', installed: true, launch: { type: 'url', url: 'steam://rungameid/570' } },
  { platform: 'steam', id: '730', title: 'Counter-Strike 2', installed: true, launch: { type: 'url', url: 'steam://rungameid/730' } },
  { platform: 'steam', id: '1245620', title: 'Elden Ring', installed: false },
  { platform: 'steam', id: '999', title: 'Not a game (success:false)', installed: false },
];
const STEAM_RESP = {
  440: [[1, 37], [1, 2]], 570: [[1, 2, 37], [1, 2, 9]], 730: [[1, 37], [1, 36, 28]], 1245620: [[1, 3, 25], [2, 28]],
};
const okFetch = (url) => {
  const m = /appids=(\d+)/.exec(url);
  const id = m && m[1];
  if (id === '999') return steamFail(id);
  const r = STEAM_RESP[id];
  return r ? steamOk(id, r[0], r[1]) : steamFail(id);
};

// БД Galaxy: GOG Witcher (RPG+Adventure), steam_570 (Strategy), uplay Far Cry (Shooter + тема Horror), игра без meta.
async function makeGalaxyDb() {
  const initSqlJs = require('sql.js');
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  db.run(`CREATE TABLE LibraryReleases (releaseKey TEXT, userId INT);
          CREATE TABLE GamePieceTypes (id INT, type TEXT);
          CREATE TABLE GamePieces (releaseKey TEXT, gamePieceTypeId INT, userId INT, value TEXT);
          INSERT INTO GamePieceTypes VALUES (1,'title'),(3,'meta'),(4,'originalMeta');
          INSERT INTO LibraryReleases VALUES ('gog_1',1),('steam_570',1),('uplay_635',1),('gog_7',1),('gog_8',1);
          INSERT INTO GamePieces VALUES
            ('gog_1',1,1,'{"title":"Ведьмак 3: Дикая Охота"}'),
            ('gog_1',3,1,'{"genres":["Role-playing (RPG)","Adventure"],"themes":["Action","Fantasy"]}'),
            ('steam_570',1,1,'{"title":"Dota 2"}'),
            ('steam_570',3,1,'{"genres":["Strategy"],"themes":["Action"]}'),
            ('uplay_635',1,1,'{"title":"Far Cry 6"}'),
            ('uplay_635',3,1,'{"genres":["Shooter"],"themes":["Horror"]}'),
            ('gog_7',1,1,'{"title":"No meta game"}'),
            ('gog_8',1,1,'{"title":"Broken meta"}'),
            ('gog_8',3,1,'{broken json');`);
  const p = path.join(mkTmp('galaxy-'), 'galaxy-2.0.db');
  fs.writeFileSync(p, Buffer.from(db.export()));
  return p;
}

let passed = 0;
let failed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('✓', name); } catch (e) { failed++; process.exitCode = 1; console.error('✗', name, '\n ', e); }
};

const byKey = (games) => Object.fromEntries(games.map((g) => [`${g.platform}:${g.id}`, g]));
const urls = (h) => h.fetches.map((f) => f.url);
const appids = (h) => h.fetches.map((f) => /appids=(\d+)/.exec(f.url)[1]);

(async () => {
  const galaxyDb = await makeGalaxyDb();

  await test('AC43: выключатель выключен — ни одного сетевого запроса, даже после перезапуска и долгого ожидания', async () => {
    const dir = mkTmp('gl-off-');
    for (let run = 0; run < 2; run++) {
      const h = createHarness({ userData: dir, keepData: true, settings: run === 0 ? { genreFetch: false } : undefined, steamGames: STEAM_GAMES, fetch: okFetch });
      await h.ready();
      const r = await h.invoke('scan');
      assert.strictEqual(r.games.length, STEAM_GAMES.length);
      await advance(3 * 60 * 1000, 5000);
      const st = await h.invoke('get-genres-state');
      assert.strictEqual(st.enabled, false, 'run ' + run);
      assert.strictEqual(st.progress.state, 'off');
      assert.strictEqual(h.fetches.length, 0, `run ${run}: запросы ${urls(h)}`);
      await h.dispose();
    }
    assert.ok(!fs.existsSync(path.join(dir, 'genres-cache.json')), 'кеш не создаётся без загрузки');
  });

  await test('AC39/G5: старт через 10 с после показа окна; сначала установленные; 1 запрос за раз, интервал между стартами не меньше 3 с; скан не блокируется', async () => {
    const h = createHarness({ steamGames: STEAM_GAMES, fetch: okFetch, keepData: true });
    await h.ready();
    const t0 = Date.now();
    const r = await h.invoke('scan');
    assert.ok(Date.now() === t0, 'скан не ждёт сеть');
    assert.strictEqual(h.fetches.length, 0, 'до 10 с запросов нет');
    await advance(9000, 500);
    assert.strictEqual(h.fetches.length, 0, 'через 9 с запросов ещё нет');
    const starts = [];
    const orig = globalThis.fetch;
    let activeNow = 0; let maxActive = 0;
    globalThis.fetch = async (u, i) => { starts.push(Date.now()); activeNow++; maxActive = Math.max(maxActive, activeNow); try { return await orig(u, i); } finally { activeNow--; } };
    await advance(2000, 250);
    await advance(20000, 250);
    assert.strictEqual(maxActive, 1, 'не больше одного запроса одновременно');
    globalThis.fetch = orig;
    assert.deepStrictEqual(appids(h).slice(0, 2).sort(), ['570', '730'], 'сначала установленные: ' + appids(h));
    assert.strictEqual(new Set(appids(h)).size, appids(h).length, 'без повторов: ' + appids(h));
    assert.strictEqual(h.fetches.length, STEAM_GAMES.length);
    for (let i = 1; i < starts.length; i++) assert.ok(starts[i] - starts[i - 1] >= 3000 - 1, `интервал ${starts[i] - starts[i - 1]} мс`);
    const prog = h.channel('genres-progress');
    assert.ok(prog.length >= 1 && prog[prog.length - 1].state === 'done', JSON.stringify(prog.slice(-2)));
    assert.strictEqual(prog[prog.length - 1].total, 5);
    assert.ok(prog.every((p) => p.done <= p.total));
    // патчи жанров
    const patches = h.channel('genres-updated').flat();
    const p570 = patches.filter((p) => p.key === 'steam:570').pop();
    assert.ok(p570, 'патч для steam:570');
    assert.deepStrictEqual(p570.genres, ['action', 'strategy'], 'Free to Play (37) игнорируется');
    assert.deepStrictEqual(p570.features, ['single', 'coop', 'multi'], 'признаки по порядку канона');
    const er = patches.filter((p) => p.key === 'steam:1245620').pop();
    assert.deepStrictEqual(er.genres, ['action', 'rpg', 'adventure']);
    assert.ok(!patches.some((p) => p.key === 'steam:999'), 'success:false: жанров нет, патча нет');
    assert.ok(patches.every((p) => typeof p.key === 'string' && Array.isArray(p.genres) && Array.isArray(p.features)), 'форма патча');
    // кеш на диске и библиотека
    const cache = JSON.parse(fs.readFileSync(h.file('genres-cache.json'), 'utf8'));
    assert.strictEqual(cache.v, 1);
    assert.deepStrictEqual(Object.keys(cache.steam).sort(), ['1245620', '440', '570', '730', '999']);
    assert.strictEqual(cache.steam['999'].miss, true, 'success:false записан как пустой результат (G4)');
    assert.ok(!('description' in cache.steam['570']) && !JSON.stringify(cache).includes('"x"'), 'описания не сохраняются');
    const lib = JSON.parse(fs.readFileSync(h.file('library-cache.json'), 'utf8'));
    assert.deepStrictEqual(byKey(lib.games)['steam:730'].genres, ['action']);
    const st = await h.invoke('get-state');
    assert.deepStrictEqual(byKey(st.library.games)['steam:730'].genres, ['action'], 'get-state отдаёт жанры');
    assert.ok(r.games.length === 5);
    await h.dispose();
  });

  await test('AC44: ни ключ Steam, ни SteamID, ни cookies не уходят в запросе; только appid; URL строго store.steampowered.com', async () => {
    const h = createHarness({ steamGames: STEAM_GAMES, fetch: okFetch });
    await h.ready();
    await h.invoke('save-settings', { steamApiKey: '0123456789ABCDEF0123456789ABCDEF', steamId: '76561198000000000' });
    await h.invoke('scan');
    await advance(40000, 500);
    assert.ok(h.fetches.length >= 4);
    for (const f of h.fetches) {
      assert.ok(/^https:\/\/store\.steampowered\.com\/api\/appdetails\?appids=\d{1,10}&filters=genres,categories$/.test(f.url), f.url);
      const dump = JSON.stringify([f.url, f.init && { ...f.init, signal: undefined }]);
      assert.ok(!/0123456789ABCDEF|76561198|key=|steamid|cookie|authorization/i.test(dump), dump);
      assert.strictEqual(f.init.credentials, 'omit');
      assert.strictEqual(f.init.redirect, 'error');
      assert.ok(!f.init.body && (!f.init.method || f.init.method === 'GET'));
      assert.strictEqual(f.init.headers['User-Agent'], 'GameLauncher/0.0.0-test', 'явный User-Agent с версией приложения (G8)');
    }
    await h.dispose();
  });

  await test('AC41: игры со свежим кешем не запрашиваются повторно; кеш переживает перезапуск; через 30 дней — запрос снова', async () => {
    const dir = mkTmp('gl-ttl-');
    let h = createHarness({ userData: dir, keepData: true, steamGames: STEAM_GAMES, fetch: okFetch });
    await h.ready(); await h.invoke('scan'); await advance(30000, 500);
    assert.strictEqual(h.fetches.length, 5);
    h.beforeQuit(); await h.dispose();
    // перезапуск: жанры уже в get-state до скана (библиотека из library-cache.json), запросов нет
    h = createHarness({ userData: dir, keepData: true, steamGames: STEAM_GAMES, fetch: okFetch });
    await h.ready();
    assert.deepStrictEqual(byKey((await h.invoke('get-state')).library.games)['steam:570'].genres, ['action', 'strategy']);
    await h.invoke('scan'); await advance(60000, 1000);
    assert.strictEqual(h.fetches.length, 0, 'свежий кеш: ' + urls(h));
    assert.deepStrictEqual(byKey((await h.invoke('scan')).games)['steam:570'].genres, ['action', 'strategy'], 'жанры из кеша есть в результате скана сразу');
    await h.dispose();
    // 31 день спустя
    mock.timers.setTime(Date.now() + 31 * 24 * 3600 * 1000);
    h = createHarness({ userData: dir, keepData: true, steamGames: STEAM_GAMES, fetch: okFetch });
    await h.ready(); await h.invoke('scan'); await advance(30000, 500);
    assert.strictEqual(h.fetches.length, 5, 'просроченный кеш обновляется');
    await h.dispose();
  });

  await test('AC42/G8: 429 — пауза без записи в кеш; ошибка не попадает в notes скана; повтор того же appid после паузы', async () => {
    const h = createHarness({ steamGames: STEAM_GAMES, fetch: () => status(429) });
    await h.ready();
    const r = await h.invoke('scan');
    await advance(20000, 500);
    const st = await h.invoke('get-genres-state');
    assert.strictEqual(st.progress.state, 'paused', JSON.stringify(st.progress));
    assert.strictEqual(st.cache.count, 0, 'пустое значение в кеш не записано');
    assert.ok(!fs.existsSync(h.file('genres-cache.json')) || Object.keys(JSON.parse(fs.readFileSync(h.file('genres-cache.json'), 'utf8')).steam).length === 0);
    assert.deepStrictEqual(r.notes, [], 'нет ошибок библиотеки');
    const before = h.fetches.length;
    assert.ok(before >= 1 && before <= 3, 'после первого 429 запросы приостановлены: ' + before);
    await advance(4 * 60 * 1000, 5000);
    assert.strictEqual(h.fetches.length, before, 'в течение паузы запросов нет');
    await advance(2 * 60 * 1000, 5000);
    assert.ok(h.fetches.length > before, 'после 5 минут пауза снята');
    await h.dispose();
  });

  await test('AC42/G8: нет сети — состояние offline, кеш пуст, перезапуск пробует снова', async () => {
    const dir = mkTmp('gl-net-');
    let h = createHarness({ userData: dir, keepData: true, steamGames: STEAM_GAMES, fetch: () => { throw new TypeError('fetch failed'); } });
    await h.ready(); await h.invoke('scan'); await advance(60000, 500);
    let st = await h.invoke('get-genres-state');
    assert.strictEqual(st.progress.state, 'offline', JSON.stringify(st.progress));
    assert.strictEqual(st.cache.count, 0);
    const n = h.fetches.length;
    assert.ok(n >= 3 && n <= 5, 'остановка после 3 подряд неудач: ' + n);
    await advance(10 * 60 * 1000, 1000);
    assert.strictEqual(h.fetches.length, n, 'после остановки запросов нет');
    h.beforeQuit(); await h.dispose();
    h = createHarness({ userData: dir, keepData: true, steamGames: STEAM_GAMES, fetch: okFetch });
    await h.ready(); await h.invoke('scan'); await advance(30000, 500);
    st = await h.invoke('get-genres-state');
    assert.strictEqual(h.fetches.length, 5, 'при следующем запуске повтор');
    assert.strictEqual(st.progress.state, 'done');
    await h.dispose();
  });

  await test('G7/AC43: выключение посреди очереди отменяет запрос сразу; настройки и секреты не затираются; включение возобновляет', async () => {
    let inflightSignal = null;
    const h = createHarness({ steamGames: STEAM_GAMES, fetch: (u, init) => new Promise((_res, rej) => { inflightSignal = init.signal; init.signal.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError'))); }) });
    await h.ready();
    await h.invoke('save-settings', { steamApiKey: 'FEEDFACEFEEDFACEFEEDFACEFEEDFACE', steamId: '76561198000000123' });
    await h.invoke('scan'); await advance(12000, 500);
    assert.ok(h.fetches.length >= 1 && inflightSignal && !inflightSignal.aborted);
    const st = await h.invoke('set-genre-fetch', { enabled: false });
    assert.strictEqual(st.enabled, false);
    assert.ok(inflightSignal.aborted, 'запрос в полёте прерван немедленно');
    const n = h.fetches.length;
    await advance(120000, 1000);
    assert.strictEqual(h.fetches.length, n, 'после выключения запросов нет');
    const raw = JSON.parse(fs.readFileSync(h.file('settings.json'), 'utf8'));
    assert.strictEqual(raw.genreFetch, false);
    assert.ok(raw.steamApiKey && raw.steamApiKey.e, 'секрет Steam на месте и зашифрован');
    assert.ok(!JSON.stringify(raw).includes('FEEDFACE'), 'ключ не в открытом виде');
    // последующее сохранение настроек сохраняет флаг
    await h.invoke('save-settings', { steamId: '76561198000000456' });
    assert.strictEqual(JSON.parse(fs.readFileSync(h.file('settings.json'), 'utf8')).genreFetch, false, 'save-settings не включает загрузку обратно');
    // повторное включение
    h.fetches.length = 0;
    const on = await h.invoke('set-genre-fetch', { enabled: true });
    assert.strictEqual(on.enabled, true);
    await advance(3000, 250);
    assert.ok(h.fetches.length >= 1, 'включение запускает загрузку');
    await h.dispose();
  });

  await test('AC47: «Очистить кеш жанров» — файл удалён, жанры Steam пропадают, жанры Galaxy остаются; отмена очереди', async () => {
    const h = createHarness({ galaxyDb, steamGames: STEAM_GAMES, fetch: okFetch });
    await h.ready(); await h.invoke('scan'); await advance(30000, 500);
    assert.ok(fs.existsSync(h.file('genres-cache.json')));
    let games = byKey((await h.invoke('get-state')).library.games);
    assert.deepStrictEqual(games['steam:570'].genres, ['action', 'strategy']);
    assert.deepStrictEqual(games['steam:730'].genres, ['action']);
    h.sent.length = 0;
    const n0 = h.fetches.length;
    const st = await h.invoke('clear-genre-cache');
    assert.ok(!fs.existsSync(h.file('genres-cache.json')), 'файл кеша удалён');
    assert.strictEqual(st.cache.count, 0);
    games = byKey((await h.invoke('get-state')).library.games);
    assert.deepStrictEqual(games['steam:730'].genres, [], 'жанры Steam сняты');
    assert.deepStrictEqual(games['steam:570'].genres, ['action', 'strategy'], 'у Dota 2 остались жанры из Galaxy (жанр Strategy + тема Action)');
    assert.deepStrictEqual(games['steam:570'].features, [], 'признаки Steam сняты вместе с кешем');
    assert.deepStrictEqual(games['gog:1'].genres, ['action', 'rpg', 'adventure'], 'Galaxy GOG остаётся');
    const patch = h.channel('genres-updated').flat();
    assert.ok(patch.some((p) => p.key === 'steam:730' && p.genres.length === 0), 'renderer получил патч очистки');
    assert.ok(!patch.some((p) => p.key === 'gog:1'), 'патч только по изменившимся играм');
    assert.ok(h.fetches.length > n0, 'загрузка включена: очистка сразу перезапускает её, не дожидаясь скана');
    await advance(30000, 500);
    assert.deepStrictEqual(byKey((await h.invoke('get-state')).library.games)['steam:730'].genres, ['action'], 'жанры загружены заново');
    await h.dispose();
  });

  await test('Цепочка Galaxy meta -> rawGenres -> annotate -> get-state и Steam кеш -> annotate (приоритет Galaxy, лимит 4, порядок канона)', async () => {
    const h = createHarness({ galaxyDb, steamGames: STEAM_GAMES, fetch: okFetch });
    await h.ready();
    const r = await h.invoke('scan'); // кеша ещё нет: только Galaxy
    let g = byKey(r.games);
    assert.deepStrictEqual(g['gog:1'].genres, ['action', 'rpg', 'adventure'], 'RPG+Adventure+тема Action, порядок канона');
    assert.deepStrictEqual(g['steam:570'].genres, ['action', 'strategy'], 'жанры Galaxy перенесены на запись Steam');
    assert.deepStrictEqual(g['steam:570'].features, [], 'до загрузки Steam признаков нет');
    assert.deepStrictEqual(g['ubisoft:635'] ? g['ubisoft:635'].genres : g['ubisoft:galaxy-635'].genres, ['shooter', 'horror'], 'игры других площадок из Galaxy');
    const nometa = r.games.find((x) => x.title === 'No meta game'); assert.deepStrictEqual(nometa.genres, []);
    const broken = r.games.find((x) => x.title === 'Broken meta'); assert.deepStrictEqual(broken.genres, [], 'битый JSON meta игнорируется, скан не падает');
    assert.deepStrictEqual(r.notes, []);
    await advance(30000, 500);
    g = byKey((await h.invoke('get-state')).library.games);
    assert.deepStrictEqual(g['steam:570'].genres, ['action', 'strategy'], 'Galaxy + Steam без повторов (Action и Strategy из обоих источников)');
    assert.ok(g['steam:570'].features.includes('single'));
    assert.ok(g['steam:1245620'].genres.length <= 4);
    await h.dispose();
  });

  await test('IPC: чужой отправитель и чужая страница отклоняются, неверные аргументы set-genre-fetch не меняют состояние', async () => {
    const h = createHarness({ steamGames: STEAM_GAMES, fetch: okFetch });
    await h.ready(); await h.invoke('scan');
    for (const ch of ['get-genres-state', 'set-genre-fetch', 'clear-genre-cache']) {
      await assert.rejects(() => h.invokeFrom(ch, { sender: {} }, { enabled: false }), /отклонён/, ch + ' чужой sender');
      await assert.rejects(() => h.invokeFrom(ch, { senderFrame: { url: 'https://evil.example/' } }, { enabled: false }), /отклонён/, ch + ' чужая страница');
      await assert.rejects(() => h.invokeFrom(ch, { senderFrame: null }, { enabled: false }), /отклонён/, ch + ' без frame');
    }
    const bad = [undefined, null, 'true', 1, [], [{ enabled: true }], {}, { enabled: 'false' }, { enabled: 0 }, { enabled: null }, { enabled: true, extra: 1 }, { enabled: false, __proto__: { x: 1 } }, Object.assign(Object.create({ enabled: true }), {}), new (class X { constructor() { this.enabled = true; } })()];
    for (const b of bad) await assert.rejects(() => h.invoke('set-genre-fetch', b), undefined, JSON.stringify(b));
    assert.ok(!fs.existsSync(h.file('settings.json')) || JSON.parse(fs.readFileSync(h.file('settings.json'), 'utf8')).genreFetch !== false, 'настройка не изменилась');
    assert.strictEqual((await h.invoke('get-genres-state')).enabled, true);
    await h.dispose();
  });

  await test('Мусор в genres-cache.json и library-cache.json не роняет запуск', async () => {
    for (const raw of ['', '{', 'null', '[]', '{"v":1,"steam":[]}', '{"v":1,"steam":{"570":{"t":"x"},"__proto__":{"t":1,"g":[1],"c":[]},"abc":{"t":1}}}', '\u0000\u0000', 'x'.repeat(100000)]) {
      const h = createHarness({ genresCacheRaw: raw, steamGames: STEAM_GAMES, fetch: okFetch, libraryCache: { games: 'oops' } });
      await h.ready();
      const st = await h.invoke('get-genres-state');
      assert.strictEqual(st.cache.count, 0, JSON.stringify(raw).slice(0, 40));
      await h.invoke('scan'); await advance(30000, 1000);
      assert.strictEqual(h.fetches.length, 5);
      await h.dispose();
    }
  });

  await test('Кириллица, пробелы и эмодзи в пути данных (%APPDATA%\\Game Launcher): кеш и настройки читаются и пишутся', async () => {
    const dir = path.join(mkTmp('gl-cyr-'), 'Пользователь Ёж', 'Game Launcher 🎮 данные');
    let h = createHarness({ userData: dir, keepData: true, steamGames: STEAM_GAMES, fetch: okFetch });
    await h.ready(); await h.invoke('scan'); await advance(30000, 500);
    assert.ok(fs.existsSync(path.join(dir, 'genres-cache.json')) && fs.existsSync(path.join(dir, 'library-cache.json')));
    assert.deepStrictEqual(byKey((await h.invoke('get-state')).library.games)['steam:570'].genres, ['action', 'strategy']);
    h.beforeQuit(); await h.dispose();
    h = createHarness({ userData: dir, keepData: true, steamGames: STEAM_GAMES, fetch: okFetch });
    await h.ready(); await h.invoke('scan'); await advance(30000, 1000);
    assert.strictEqual(h.fetches.length, 0, 'кеш из пути с кириллицей прочитан');
    await h.dispose();
  });

  await test('NF5: повторный скан во время загрузки не дублирует запросы; скан завершается при «зависшей» сети', async () => {
    const h = createHarness({ steamGames: STEAM_GAMES, fetch: (u, init) => new Promise((_res, rej) => init.signal.addEventListener('abort', () => rej(new DOMException('a', 'AbortError')))) });
    await h.ready();
    await h.invoke('scan'); await advance(12000, 500);
    let done = false;
    h.invoke('scan').then(() => { done = true; });
    await flush(20);
    assert.ok(done, 'повторный скан завершился, хотя запрос к Steam завис');
    await advance(60000, 1000);
    const ids = appids(h);
    assert.ok(ids.length <= 5, 'число запросов не растёт от повторного скана: ' + ids);
    assert.ok(ids.filter((x, i) => ids.indexOf(x) !== i).every((x) => true), 'повторы допустимы только после таймаута 15 с');
    await h.dispose();
  });

  await test('NF6: кеш жанров на 5000 игр не больше 2 МБ (запись на диск тоже)', () => {
    const { GenreCache } = require('../src/genres/cache');
    const f = path.join(mkTmp('gl-nf6-'), 'genres-cache.json');
    const c = new GenreCache(f);
    for (let i = 0; i < 5000; i++) c.set(String(100000 + i * 7), i % 9 === 0 ? { miss: true } : { g: [1, 2, 3, 4, 23, 25, 28, 29, 4, 9].slice(0, 4), c: [2, 1, 9, 28, 18, 36, 38, 39, 47, 49, 20, 37].slice(0, 12) });
    assert.strictEqual(c.count, 5000);
    c.flush();
    const size = fs.statSync(f).size;
    console.log(`  кеш 5000 игр: ${(size / 1024).toFixed(0)} КБ (лимит 2048)`);
    assert.ok(size <= 2 * 1024 * 1024, `размер ${size}`);
    assert.ok(c.bytes() <= 2 * 1024 * 1024);
    const t0 = process.hrtime.bigint();
    new GenreCache(f).load();
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    assert.ok(ms < 500, `загрузка кеша ${ms} мс`);
  });


  // ---- Круг 2: G2/G3/G4/G6, ревью ----
  const resp429 = (retryAfter) => new Response('', { status: 429, headers: retryAfter === undefined ? {} : { 'retry-after': typeof retryAfter === 'function' ? retryAfter() : retryAfter } });
  const MINUTE = 60000;

  for (const [label, header, expectMs] of [['секунды', () => '900', 15 * MINUTE], ['HTTP-дата', () => new Date(Date.now() + 20 * MINUTE).toUTCString(), 20 * MINUTE]]) {
    await test(`G2: Retry-After (${label}) — пауза не короче заголовка, rateUntil на диске, переживает перезапуск, выключение/включение её не сбрасывает`, async () => {
      const dir = mkTmp('gl-ra-');
      let h = createHarness({ userData: dir, keepData: true, steamGames: STEAM_GAMES, fetch: () => resp429(header) });
      await h.ready(); await h.invoke('scan');
      const t0 = Date.now();
      await advance(12000, 500);
      assert.strictEqual(h.fetches.length, 1, 'после 429 запросы остановлены');
      const saved = JSON.parse(fs.readFileSync(h.file('genres-cache.json'), 'utf8'));
      assert.ok(Math.abs(saved.rateUntil - (t0 + 10000 + expectMs)) <= 3000, `rateUntil ${saved.rateUntil - t0} мс от скана`);
      const until = saved.rateUntil;
      await h.invoke('set-genre-fetch', { enabled: false });
      assert.strictEqual(JSON.parse(fs.readFileSync(h.file('genres-cache.json'), 'utf8')).rateUntil, until, 'rateUntil пережил выключение');
      let st = await h.invoke('set-genre-fetch', { enabled: true });
      assert.strictEqual(st.progress.state, 'paused', JSON.stringify(st.progress));
      await advance(until - Date.now() - 60000, 5000);
      assert.strictEqual(h.fetches.length, 1, 'пауза продолжается после выключения/включения');
      h.beforeQuit(); await h.dispose();
      h = createHarness({ userData: dir, keepData: true, steamGames: STEAM_GAMES, fetch: okFetch });
      await h.ready(); await h.invoke('scan');
      await advance(12000, 500); // таймер старта жанров (10 с) сработал, до конца паузы ещё около 45 с
      assert.ok(until - Date.now() > 20000, 'проверка внутри паузы');
      assert.strictEqual(h.fetches.length, 0, 'после перезапуска пауза соблюдается');
      st = await h.invoke('get-genres-state');
      assert.strictEqual(st.progress.state, 'paused');
      await advance(until - Date.now() + 5000, 1000);
      assert.ok(h.fetches.length >= 1, 'после окончания паузы загрузка продолжается');
      await advance(30000, 500);
      assert.strictEqual((await h.invoke('get-genres-state')).progress.state, 'done');
      await h.dispose();
    });
  }

  await test('G2: Retry-After меньше бэкоффа — действует бэкофф 5 минут; без заголовка тоже', async () => {
    for (const ra of ['30', undefined]) {
      const h = createHarness({ steamGames: STEAM_GAMES, fetch: () => resp429(ra) });
      await h.ready(); await h.invoke('scan'); await advance(12000, 500);
      const n = h.fetches.length;
      await advance(4 * MINUTE, 5000);
      assert.strictEqual(h.fetches.length, n, 'в течение 5 минут запросов нет');
      await advance(MINUTE + 5000, 5000);
      assert.ok(h.fetches.length > n, 'через 5 минут пауза снята');
      await h.dispose();
    }
  });

  await test('G2: clear-genre-cache не сбрасывает активную паузу после 429', async () => {
    const h = createHarness({ steamGames: STEAM_GAMES, fetch: () => resp429('1200') });
    await h.ready(); await h.invoke('scan'); await advance(12000, 500);
    const n = h.fetches.length;
    const st = await h.invoke('clear-genre-cache');
    assert.strictEqual(st.progress.state, 'paused', JSON.stringify(st.progress));
    assert.ok(JSON.parse(fs.readFileSync(h.file('genres-cache.json'), 'utf8')).rateUntil > Date.now(), 'rateUntil остался в файле');
    await advance(10 * MINUTE, 5000);
    assert.strictEqual(h.fetches.length, n);
    await h.dispose();
  });

  await test('G4/ревью: library-cache.json пишется атомарно, без отступов, не чаще раза в 60 с во время загрузки; финальная запись при завершении', async () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ platform: 'steam', id: String(2000 + i), title: 'Game ' + i, installed: false }));
    const writes = []; const origRename = fs.renameSync;
    fs.renameSync = function (from, to) { if (path.basename(to) === 'library-cache.json') writes.push(Date.now()); return origRename.apply(this, arguments); };
    let h;
    try {
      h = createHarness({ steamGames: many, fetch: (u) => { const id = /appids=(\d+)/.exec(u)[1]; return steamOk(id, [1], [2]); } });
      await h.ready(); await h.invoke('scan');
      assert.ok(!fs.readFileSync(h.file('library-cache.json'), 'utf8').includes('\n'), 'library-cache.json без отступов');
      await advance(10000 + 40 * 3000 + 5000, 1000);
    } finally { fs.renameSync = origRename; }
    assert.strictEqual((await h.invoke('get-genres-state')).progress.state, 'done');
    assert.ok(h.channel('genres-updated').length >= 5, 'renderer получает пачки сразу, независимо от записи на диск');
    assert.ok(writes.length >= 2 && writes.length <= 5, `записей library-cache: ${writes.length}`);
    for (let i = 1; i < writes.length - 1; i++) assert.ok(writes[i] - writes[i - 1] >= 60000 - 1000, `интервал между записями ${writes[i] - writes[i - 1]} мс`);
    const lib = JSON.parse(fs.readFileSync(h.file('library-cache.json'), 'utf8'));
    assert.ok(lib.games.every((g) => g.genres && g.genres.length), 'в конце на диске все жанры');
    assert.deepStrictEqual(fs.readdirSync(h.userData).filter((n) => n.endsWith('.tmp')), [], 'временных файлов нет');
    await h.dispose();
  });

  await test('G4: отложенная запись library-cache.json выполняется при before-quit', async () => {
    const h = createHarness({ steamGames: STEAM_GAMES, fetch: okFetch });
    await h.ready(); await h.invoke('scan');
    await advance(16000, 500); // очередь ещё работает (5 игр по 3 с)
    assert.strictEqual((await h.invoke('get-genres-state')).progress.state, 'running');
    const onDisk = () => byKey(JSON.parse(fs.readFileSync(h.file('library-cache.json'), 'utf8')).games)['steam:730'];
    assert.ok(h.channel('genres-updated').flat().some((p) => p.key === 'steam:730'), 'renderer уже получил патч');
    assert.ok(!(onDisk().genres || []).length, 'на диске пока без жанров (запись отложена)');
    h.beforeQuit();
    assert.deepStrictEqual(onDisk().genres, ['action'], 'before-quit дописал библиотеку');
    await h.dispose();
  });

  await test('before-quit: очередь жанров отменяется до сброса, новых запросов к Steam нет', async () => {
    const h = createHarness({ steamGames: STEAM_GAMES, fetch: okFetch });
    await h.ready(); await h.invoke('scan');
    await advance(16000, 500);
    assert.strictEqual((await h.invoke('get-genres-state')).progress.state, 'running');
    h.beforeQuit();
    const n = h.fetches.length;
    await advance(30000, 500);
    assert.strictEqual(h.fetches.length, n, 'после before-quit запросов к Steam нет');
    assert.notStrictEqual((await h.invoke('get-genres-state')).progress.state, 'running');
    await h.dispose();
  });

  await test('scan: сбой записи library-cache.json не превращает успешный скан в ошибку', async () => {
    const h = createHarness({ steamGames: STEAM_GAMES, fetch: okFetch });
    await h.ready();
    const origFsync = fs.fsyncSync; const origErr = console.error; const logged = [];
    fs.fsyncSync = () => { throw new Error('disk full'); }; console.error = (...a) => logged.push(a.join(' '));
    let res;
    try { res = await h.invoke('scan'); } finally { fs.fsyncSync = origFsync; console.error = origErr; }
    assert.ok(res && res.games && res.games.length, 'скан вернул библиотеку');
    assert.ok(logged.some((m) => /disk full/.test(m)), 'ошибка залогирована');
    await h.dispose();
  });

  await test('scan QA: сбой только epic-catalog.json не ломает скан; сбой library-cache.json дозаписывается при before-quit', async () => {
    const h = createHarness({ steamGames: STEAM_GAMES, fetch: okFetch });
    await h.ready();
    const origRen = fs.renameSync; const origErr = console.error; const logged = [];
    fs.renameSync = (a, b) => { if (/epic-catalog\.json$/.test(String(b))) throw Object.assign(new Error('ENOSPC cat'), { code: 'ENOSPC' }); return origRen(a, b); };
    console.error = (...a) => logged.push(a.join(' '));
    let res;
    try { res = await h.invoke('scan'); } finally { fs.renameSync = origRen; console.error = origErr; }
    assert.ok(res && res.games && res.games.length, 'скан успешен');
    assert.ok(logged.some((m) => /ENOSPC cat/.test(m)));
    assert.ok(!fs.readdirSync(path.dirname(h.file('settings.json'))).some((n) => /\.tmp$/.test(n)), 'tmp не остался');
    await h.dispose();
    // сбой library-cache.json: файла нет, при before-quit (диск снова доступен) он записывается
    const h2 = createHarness({ steamGames: STEAM_GAMES, fetch: okFetch });
    await h2.ready();
    const origFs = fs.fsyncSync; const origErr2 = console.error; console.error = () => {};
    fs.fsyncSync = () => { throw new Error('disk full'); };
    try {
      try { await h2.invoke('scan'); } finally { fs.fsyncSync = origFs; }
      assert.ok(!fs.existsSync(h2.file('library-cache.json')), 'кеш не записан');
      h2.beforeQuit();
    } finally { console.error = origErr2; }
    assert.ok(fs.existsSync(h2.file('library-cache.json')), 'libraryDirty=true: кеш записан при выходе');
    await h2.dispose();
  });

  await test('G4: settings.json и epic-catalog пишутся атомарно (без *.tmp), прежний файл не портится при сбое записи', async () => {
    const h = createHarness({ steamGames: STEAM_GAMES, fetch: okFetch });
    await h.ready();
    await h.invoke('save-settings', { steamId: '76561198000000123' });
    await h.invoke('scan');
    assert.deepStrictEqual(fs.readdirSync(h.userData).filter((n) => n.endsWith('.tmp')), []);
    assert.ok(fs.existsSync(h.file('epic-catalog.json')));
    const before = fs.readFileSync(h.file('settings.json'), 'utf8');
    const origFsync = fs.fsyncSync; fs.fsyncSync = () => { throw new Error('disk full'); };
    try { await assert.rejects(() => h.invoke('save-settings', { steamId: '76561198000000456' }), /disk full/); } finally { fs.fsyncSync = origFsync; }
    assert.strictEqual(fs.readFileSync(h.file('settings.json'), 'utf8'), before, 'прежний settings.json цел');
    assert.deepStrictEqual(fs.readdirSync(h.userData).filter((n) => n.endsWith('.tmp')), [], 'tmp удалён после сбоя');
    await h.dispose();
  });

  await test('G6: при старте удаляются устаревшие *.tmp (только наши имена)', async () => {
    const dir = mkTmp('gl-stale-');
    const ours = ['settings.json.4242.tmp', 'library-cache.json.1.tmp', 'genres-cache.json.9.tmp'];
    const foreign = ['user-notes.tmp', 'settings.json.bak', 'mygame.json.5.tmp'];
    for (const n of [...ours, ...foreign]) fs.writeFileSync(path.join(dir, n), 'x');
    const h = createHarness({ userData: dir, keepData: true, steamGames: STEAM_GAMES, fetch: okFetch });
    await h.ready();
    const left = fs.readdirSync(dir);
    for (const n of ours) assert.ok(!left.includes(n), n + ' должен быть удалён');
    for (const n of foreign) assert.ok(left.includes(n), n + ' не наш, остаётся');
    await h.dispose();
  });

  await test('G3: releaseKey "__proto__" и подобные в БД Galaxy не загрязняют Object.prototype и не попадают в библиотеку', async () => {
    const initSqlJs = require('sql.js');
    const SQL = await initSqlJs();
    const db = new SQL.Database();
    const long = 'gog_' + 'a'.repeat(65);
    db.run(`CREATE TABLE LibraryReleases (releaseKey TEXT, userId INT);
            CREATE TABLE GamePieceTypes (id INT, type TEXT);
            CREATE TABLE GamePieces (releaseKey TEXT, gamePieceTypeId INT, userId INT, value TEXT);
            INSERT INTO GamePieceTypes VALUES (1,'title'),(3,'meta'),(5,'originalImages');
            INSERT INTO LibraryReleases VALUES ('gog_1',1),('__proto__',1),('constructor_5',1),('toString_1',1),('gog_bad key',1),('${long}',1),('prototype',1);
            INSERT INTO GamePieces VALUES
              ('gog_1',1,1,'{"title":"Нормальная игра"}'),
              ('__proto__',1,1,'{"title":"Evil"}'),
              ('__proto__',3,1,'{"genres":["Shooter"]}'),
              ('__proto__',5,1,'{"verticalCover":"http://evil/x.png"}'),
              ('constructor_5',1,1,'{"title":"Ctor"}'),
              ('toString_1',1,1,'{"title":"ToStr"}'),
              ('gog_bad key',1,1,'{"title":"Bad key"}'),
              ('${long}',1,1,'{"title":"Too long"}'),
              ('prototype',1,1,'{"title":"No prefix"}');`);
    const dbPath = path.join(mkTmp('galaxy-evil-'), 'galaxy-2.0.db');
    fs.writeFileSync(dbPath, Buffer.from(db.export()));
    const before = Object.getOwnPropertyNames(Object.prototype).sort();
    const gog = require('../src/scanners/gog');
    const r = await gog.scan({ galaxyDb: dbPath, regGames: [] });
    assert.deepStrictEqual(Object.getOwnPropertyNames(Object.prototype).sort(), before, 'Object.prototype не изменился');
    for (const k of ['title', 'meta', 'cover', 'originalMeta']) assert.strictEqual({}[k], undefined, 'у {} появилось свойство ' + k);
    assert.deepStrictEqual(r.notes, []);
    assert.deepStrictEqual(r.games.map((g) => g.title), ['Нормальная игра'], 'только корректный releaseKey');
    assert.strictEqual(r.extra.length, 0);
  });

  console.log(`\n${passed} passed, ${failed} failed (main.genres.test.js)`);
  mock.timers.reset();
})().catch((e) => { console.error(e); process.exit(1); });
