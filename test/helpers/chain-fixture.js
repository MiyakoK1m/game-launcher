// Печатает JSON с реальной цепочкой жанров для UI-тестов (Playwright): настоящий main.js + настоящий сканер GOG Galaxy
// на синтетической БД + настоящие annotate/очередь, сеть Steam подменена. Вывод: { games, patches, progress, finalGames }.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { mock } = require('node:test');
const { createHarness, steamOk, steamFail } = require('./main-harness');

mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_800_000_000_000 });
const tick = () => new Promise((r) => setImmediate(r));
async function advance(ms, step = 250) { for (let t = 0; t < ms; t += step) { mock.timers.tick(Math.min(step, ms - t)); await tick(); await tick(); await tick(); } }

const STEAM = [
  { id: '570', title: 'Dota 2', installed: true, g: [1, 2, 37], c: [1, 2] },
  { id: '730', title: 'Counter-Strike 2', installed: true, g: [1, 37], c: [1, 36, 28] },
  { id: '440', title: 'Team Fortress 2', installed: false, g: [1, 37], c: [1, 9] },
  { id: '1245620', title: 'Elden Ring', installed: false, g: [1, 3, 25], c: [2, 28] },
  { id: '413150', title: 'Stardew Valley', installed: false, g: [23, 28, 4], c: [2, 9] },
  { id: '1091500', title: 'Cyberpunk 2077', installed: false, g: [3, 25], c: [2] },
  { id: '12', title: 'Not a game', installed: false, g: null, c: null },
];
(async () => {
  const initSqlJs = require('sql.js');
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  db.run(`CREATE TABLE LibraryReleases (releaseKey TEXT, userId INT);
          CREATE TABLE GamePieceTypes (id INT, type TEXT);
          CREATE TABLE GamePieces (releaseKey TEXT, gamePieceTypeId INT, userId INT, value TEXT);
          INSERT INTO GamePieceTypes VALUES (1,'title'),(3,'meta'),(4,'originalMeta');
          INSERT INTO LibraryReleases VALUES ('gog_1',1),('steam_570',1),('uplay_635',1),('gog_7',1),('epic_9',1);
          INSERT INTO GamePieces VALUES
            ('gog_1',1,1,'{"title":"Ведьмак 3: Дикая Охота"}'),
            ('gog_1',3,1,'{"genres":["Role-playing (RPG)","Adventure"],"themes":["Action","Fantasy"]}'),
            ('steam_570',1,1,'{"title":"Dota 2"}'),
            ('steam_570',3,1,'{"genres":["Strategy"],"themes":["Action"]}'),
            ('uplay_635',1,1,'{"title":"Far Cry 6"}'),
            ('uplay_635',3,1,'{"genres":["Shooter"],"themes":["Horror"]}'),
            ('gog_7',1,1,'{"title":"No meta game"}'),
            ('epic_9',1,1,'{"title":"Fortnite"}'),
            ('epic_9',3,1,'{"genres":[{"name":{"*":"Shooter"}}],"themes":null}');`);
  const dbPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'chain-')), 'galaxy-2.0.db');
  fs.writeFileSync(dbPath, Buffer.from(db.export()));

  const h = createHarness({
    galaxyDb: dbPath,
    steamGames: STEAM.map((s) => ({ platform: 'steam', id: s.id, title: s.title, installed: s.installed, ...(s.installed ? { launch: { type: 'url', url: 'steam://rungameid/' + s.id } } : {}) })),
    fetch: (url) => {
      const id = /appids=(\d+)/.exec(url)[1];
      const s = STEAM.find((x) => x.id === id);
      return s && s.g ? steamOk(id, s.g, s.c) : steamFail(id);
    },
  });
  await h.ready();
  const games = JSON.parse(JSON.stringify((await h.invoke('scan')).games)); // снимок до пополнения кеша (main потом меняет игры на месте)
  const startState = await h.invoke('get-genres-state');
  h.sent.length = 0;
  await advance(60000, 500);
  const patches = h.channel('genres-updated');
  const progress = h.channel('genres-progress');
  const finalGames = (await h.invoke('get-state')).library.games;
  const endState = await h.invoke('get-genres-state');
  await h.dispose();
  fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
  process.stdout.write(JSON.stringify({ games, patches, progress, finalGames, startState, endState }));
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
