// Тесты модуля поиска renderer/lib/search.js (AC по сопоставлению из docs/specs/search.md).
// Запуск: node test/search.test.js (входит в npm test).
'use strict';
const assert = require('assert');
const S = require('../renderer/lib/search.js');

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('✓', name); } catch (e) { console.error('✗', name, '\n ', e); process.exitCode = 1; }
};

let seq = 0;
const G = (title, extra) => Object.assign({ platform: 'steam', id: String(++seq), title, installed: false }, extra);
const titles = (hits) => hits.map((h) => h.game.title);
const find = (games, q, opts) => titles(S.search(games, q, opts));

const LIB = [
  G('The Witcher 3: Wild Hunt'),
  G('Ведьмак 3: Дикая Охота', { platform: 'gog' }),
  G('Cyberpunk 2077™'),
  G('Pokémon Legends'),
  G('Grand Theft Auto V'),
  G('Red Dead Redemption 2'),
  G('Call of Duty: Modern Warfare'),
  G('Portal 2'),
  G('Portal'),
  G('Half-Life 2'),
  G('Counter-Strike 2'),
  G("Assassin's Creed Valhalla"),
];

test('normalize: регистр, ё=е, ™®©, диакритика, пунктуация, пробелы, римские цифры', () => {
  assert.strictEqual(S.normalize('  ВЕДЬМАК   3: Дикая  Охота!! '), 'ведьмак 3 дикая охота');
  assert.strictEqual(S.normalize('Ёлка'), 'елка');
  assert.strictEqual(S.normalize('Cyberpunk 2077™'), 'cyberpunk 2077');
  assert.strictEqual(S.normalize('Pokémon®'), 'pokemon');
  assert.strictEqual(S.normalize('Half-Life_2.5, Part: 1'), 'half life 2 5 part 1');
  assert.strictEqual(S.normalize('Grand Theft Auto V'), 'grand theft auto 5');
  assert.strictEqual(S.normalize('Portal II'), 'portal 2');
  assert.strictEqual(S.normalize('Final Fantasy VII'), 'final fantasy 7');
  assert.strictEqual(S.normalize('X-Men'), 'x men', 'одиночное x в начале не число');
  assert.strictEqual(S.normalize('Йод'), 'йод', 'й не превращается в и');
  assert.strictEqual(S.normalize("Assassin's Creed"), 'assassins creed');
  assert.strictEqual(S.normalize(null), '');
  assert.strictEqual(S.normalize(undefined), '');
  assert.strictEqual(S.normalize('™®©:-!?'), '');
});

test('AC1: «ВЕДЬМАК 3» и «ведьмак  3:» находят «Ведьмак 3: Дикая Охота»', () => {
  assert.ok(find(LIB, 'ВЕДЬМАК 3').includes('Ведьмак 3: Дикая Охота'));
  assert.ok(find(LIB, 'ведьмак  3:').includes('Ведьмак 3: Дикая Охота'));
  const lib = [G('Ёжик в тумане')];
  assert.deepStrictEqual(find(lib, 'ежик'), ['Ёжик в тумане'], 'е находит ё');
  assert.deepStrictEqual(find(lib, 'ЁЖИК'), ['Ёжик в тумане']);
});

test('AC2: ™ и диакритика игнорируются', () => {
  assert.strictEqual(find(LIB, 'cyberpunk 2077')[0], 'Cyberpunk 2077™');
  assert.strictEqual(find(LIB, 'pokemon')[0], 'Pokémon Legends');
  assert.strictEqual(find(LIB, 'pokémon')[0], 'Pokémon Legends');
});

test('AC3: «gta», «rdr2», «cod» дают нужную игру первой', () => {
  assert.strictEqual(find(LIB, 'gta')[0], 'Grand Theft Auto V');
  assert.strictEqual(find(LIB, 'rdr2')[0], 'Red Dead Redemption 2');
  assert.strictEqual(find(LIB, 'cod')[0], 'Call of Duty: Modern Warfare');
  assert.strictEqual(find(LIB, 'GTA')[0], 'Grand Theft Auto V');
  assert.strictEqual(find(LIB, 'gta5')[0], 'Grand Theft Auto V');
  assert.strictEqual(find(LIB, 'gta v')[0], 'Grand Theft Auto V');
  assert.strictEqual(find(LIB, 'cs2')[0], 'Counter-Strike 2');
  assert.strictEqual(find(LIB, 'hl2')[0], 'Half-Life 2');
  assert.strictEqual(find(LIB, 'tw3')[0], 'The Witcher 3: Wild Hunt');
  assert.strictEqual(find(LIB, 'ac')[0], "Assassin's Creed Valhalla");
});

test('аббревиатура без алиаса: первые буквы слов, числа целиком', () => {
  const lib = [G('Dead Space Remake'), G('Kingdom Hearts 3'), G('Legend of Zelda')];
  assert.strictEqual(find(lib, 'dsr')[0], 'Dead Space Remake');
  assert.strictEqual(find(lib, 'kh3')[0], 'Kingdom Hearts 3');
  assert.strictEqual(find(lib, 'loz')[0], 'Legend of Zelda');
  assert.strictEqual(find(lib, 'lz')[0], undefined, '2 символа: аббревиатуры не применяются');
});

test('«gta 5» <-> «Grand Theft Auto V» в обе стороны', () => {
  assert.ok(find([G('Grand Theft Auto V')], 'gta 5').length === 1);
  assert.ok(find([G('Grand Theft Auto V')], 'grand theft auto 5').length === 1);
  assert.ok(find([G('Grand Theft Auto V')], 'grand theft auto v').length === 1);
  assert.ok(find([G('GTA 5')], 'grand theft auto v').length === 1, 'обратный алиас');
  assert.ok(find([G('GTA5')], 'grand theft auto 5').length === 1);
  assert.ok(find([G('GTA V')], 'gta 5').length === 1);
});

test('AC4: «witcher wild» и «wild witcher»; слова в любом порядке', () => {
  assert.strictEqual(find(LIB, 'witcher wild')[0], 'The Witcher 3: Wild Hunt');
  assert.strictEqual(find(LIB, 'wild witcher')[0], 'The Witcher 3: Wild Hunt');
  assert.strictEqual(find(LIB, 'witcher3')[0], 'The Witcher 3: Wild Hunt', 'слитно с номером');
});

test('AC5: «portl», «protal», «portal ii» находят Portal 2', () => {
  const lib = [G('Portal 2')];
  assert.deepStrictEqual(find(lib, 'portl'), ['Portal 2']);
  assert.deepStrictEqual(find(lib, 'protal'), ['Portal 2']);
  assert.deepStrictEqual(find(lib, 'portal ii'), ['Portal 2']);
  assert.deepStrictEqual(find([G('The Witcher 3')], 'wicther'), ['The Witcher 3']);
  assert.strictEqual(S.search(lib, 'portl')[0].rank, 7);
});

test('опечатки: порог зависит от длины слова', () => {
  const lib = [G('Cyberpunk 2077'), G('Doom')];
  assert.strictEqual(find(lib, 'cyberpnuk').length, 1, 'transposition в длинном слове');
  assert.strictEqual(find(lib, 'cybrpnk').length, 1, 'две правки в слове 7 символов');
  assert.strictEqual(find(lib, 'dmm').length, 0, '3 символа - без опечаток');
  assert.strictEqual(find(lib, 'doim').length, 1, '4 символа - одна правка');
  assert.strictEqual(find(lib, 'dxxm').length, 0, '4 символа - две правки уже много');
});

test('нечёткий поиск только если правил 1-6 дали меньше 5 результатов', () => {
  const lib = [];
  for (let i = 0; i < 5; i++) lib.push(G('Portal Clone ' + i));
  lib.push(G('Portel'));
  const r = S.search(lib, 'portal');
  assert.strictEqual(r.length, 5, 'опечаточный «Portel» не добавлен при 5 точных');
  assert.ok(find([G('Portel'), G('Portal Clone 1')], 'portal').includes('Portel'), 'при <5 добавлен');
});

test('AC6: «гта», «пеф» находят Grand Theft Auto V; «vedmak» -> «Ведьмак»', () => {
  const lib = [G('Grand Theft Auto V'), G('Portal')];
  assert.strictEqual(find(lib, 'гта')[0], 'Grand Theft Auto V');
  assert.strictEqual(find(lib, 'пеф')[0], 'Grand Theft Auto V', 'раскладка: п-е-ф = g-t-a');
  assert.strictEqual(find(lib, 'ПЕФ')[0], 'Grand Theft Auto V');
  const ru = [G('Ведьмак 3: Дикая Охота'), G('Fallout')];
  assert.strictEqual(find(ru, 'vedmak')[0], 'Ведьмак 3: Дикая Охота');
  assert.strictEqual(find(ru, 'vedmak 3')[0], 'Ведьмак 3: Дикая Охота');
  assert.strictEqual(find(ru, 'dikaya okhota')[0], 'Ведьмак 3: Дикая Охота');
  assert.strictEqual(find(ru, 'dtlmvfr')[0], 'Ведьмак 3: Дикая Охота', 'латиницей в раскладке (ведьмак)');
  assert.strictEqual(find(ru, 'fallout')[0], 'Fallout');
  assert.strictEqual(find(ru, 'ауддщге')[0], 'Fallout', 'fallout в русской раскладке');
  assert.strictEqual(S.search(lib, 'пеф')[0].rank, 6);
  assert.strictEqual(S.search(lib, 'гта')[0].rank, 4, 'кириллический алиас');
  const cyrLib = [G('Танки Онлайн'), G('Atom RPG')];
  assert.strictEqual(find(cyrLib, 'tanki')[0], 'Танки Онлайн');
  assert.strictEqual(find(cyrLib, 'ntylb')[0], undefined);
});

test('AC7: порядок рангов и установленные выше внутри ранга', () => {
  const lib = [
    G('Superportal X'),                    // подстрока (5)
    G('Portal Knights'),                   // префикс (2)
    G('Portal'),                           // точное (1)
    G('Aperture Portal'),                  // начало слова (3)
    G('Portal Zero', { installed: true }), // префикс (2), установлена
  ];
  const hits = S.search(lib, 'portal');
  assert.deepStrictEqual(hits.map((h) => h.rank), [1, 2, 2, 3, 5]);
  assert.deepStrictEqual(titles(hits).slice(0, 3), ['Portal', 'Portal Zero', 'Portal Knights']);
  const gta = [G('GTA Online'), G('Grand Theft Auto V', { installed: true }), G('Bigtapes')];
  assert.deepStrictEqual(S.search(gta, 'gta').map((h) => h.rank), [2, 4, 5], 'установленная в ранге 4 не обгоняет ранг 2');
  const fz = S.search([G('Pottal Strike'), G('Aperture Portal'), G('Portal')], 'portal');
  assert.deepStrictEqual(fz.map((h) => h.rank), [1, 3, 7], 'нечёткое последним');
  const a = [G('Portal Alpha'), G('Portal Beta', { installed: true })];
  assert.deepStrictEqual(find(a, 'portal'), ['Portal Beta', 'Portal Alpha']);
  const tr = S.search([G('Gta Online'), G('Игра гта')], 'гта'); // транслит/раскладка не обгоняют прямое совпадение
  assert.strictEqual(tr[0].game.title, 'Игра гта');
});

test('tiebreak: пользовательский вариант и порядок по названию', () => {
  const lib = [G('Aaa Portal', { lastPlayed: 1 }), G('Bbb Portal', { lastPlayed: 9 })];
  assert.deepStrictEqual(find(lib, 'portal'), ['Bbb Portal', 'Aaa Portal'], 'недавние выше');
  assert.deepStrictEqual(find(lib, 'portal', { tiebreak: (a, b) => a.title.localeCompare(b.title) }), ['Aaa Portal', 'Bbb Portal']);
  const eq = [G('Zed Portal'), G('Abe Portal')];
  assert.deepStrictEqual(find(eq, 'portal'), ['Abe Portal', 'Zed Portal'], 'при равенстве по названию');
});

test('AC8: 1-2 символа - только префикс слова и подстрока, без нечёткого поиска', () => {
  const lib = [G('Doom'), G('Portal 2'), G('Abc')];
  assert.deepStrictEqual(find(lib, 'do'), ['Doom']);
  assert.deepStrictEqual(find(lib, 'oo'), ['Doom'], 'подстрока');
  assert.deepStrictEqual(find(lib, 'dx'), [], 'опечатка не допускается');
  assert.deepStrictEqual(find(lib, 'ac'), ['Abc'].filter(() => false), 'аббревиатуры не применяются');
  assert.deepStrictEqual(find(lib, 'пе'), [], 'раскладка не применяется');
  assert.deepStrictEqual(find(lib, 'p'), ['Portal 2']);
  const lib2 = [G('Counter-Strike 2'), G('Resident Evil 4')];
  assert.strictEqual(find(lib2, 'cs')[0], 'Counter-Strike 2', 'точный ключ ALIASES работает и для 2 символов');
  assert.strictEqual(find(lib2, 're')[0], 'Resident Evil 4');
});

test('AC9: заведомо несуществующий запрос даёт пустую выдачу', () => {
  assert.deepStrictEqual(S.search(LIB, 'zzzzqq'), []);
  assert.deepStrictEqual(S.search(LIB, 'ъъъъъъ'), []);
});

test('AC10: пустой/пробельный/спецсимвольный запрос возвращает все игры (rank 0) в исходном порядке', () => {
  for (const q of ['', '   ', '™®©', ':-!?', null, undefined]) {
    const r = S.search(LIB, q);
    assert.strictEqual(r.length, LIB.length, JSON.stringify(q));
    assert.deepStrictEqual(r.map((h) => h.game), LIB);
    assert.ok(r.every((h) => h.rank === 0 && h.ranges.length === 0));
  }
});

test('спецсимволы в запросе безопасны (регулярные выражения, HTML, юникод)', () => {
  for (const q of ['.*', '(', '[a-z]+', '\\', '$^', '<script>', '"; DROP', '%', '🎮', '\u0000', 'a\nb', '\u202e']) {
    assert.doesNotThrow(() => S.search(LIB, q), q);
  }
  assert.strictEqual(find(LIB, '.*').length, LIB.length, 'одни знаки = пустой запрос');
  assert.deepStrictEqual(find(LIB, '.*zzzzqq'), []);
  assert.strictEqual(find([G('Half-Life: Alyx')], 'half-life:')[0], 'Half-Life: Alyx');
  assert.strictEqual(find([G('Baldur’s Gate 3')], "baldur's gate")[0], 'Baldur’s Gate 3');
  assert.strictEqual(find([G('Baldur’s Gate 3')], 'bg3')[0], 'Baldur’s Gate 3');
});

test('очень длинный запрос не ломает и укладывается в бюджет', () => {
  const long = 'abcdefghij '.repeat(5000);
  const t0 = Date.now();
  assert.deepStrictEqual(S.search(LIB, long), []);
  assert.deepStrictEqual(S.search(LIB, 'x'.repeat(100000)), []);
  assert.ok(Date.now() - t0 < 500, 'длинный запрос: ' + (Date.now() - t0) + ' мс');
  const r = S.search([G('Witcher')], 'witcher ' + 'zzz '.repeat(300));
  assert.ok(Array.isArray(r));
});

test('некорректные данные: игры без названия, нестроковые title, не-массив', () => {
  const lib = [G(''), { platform: 'x', id: '1' }, { title: 123 }, null, G('Portal')];
  assert.deepStrictEqual(find(lib.filter(Boolean), 'portal'), ['Portal']);
  assert.doesNotThrow(() => S.search([null, undefined, {}], 'a'));
  assert.throws(() => S.search(null, 'a'), TypeError);
  assert.deepStrictEqual(S.search([], 'abc'), []);
});

test('ranges: диапазоны в исходном названии (префикс, слово, подстрока, ™, римские)', () => {
  const sub = (title, r) => r.map(([s, e]) => title.slice(s, e));
  let t = 'Cyberpunk 2077™';
  assert.deepStrictEqual(sub(t, S.search([G(t)], 'cyber')[0].ranges), ['Cyber']);
  assert.deepStrictEqual(sub(t, S.search([G(t)], 'punk')[0].ranges), ['punk']);
  assert.deepStrictEqual(sub(t, S.search([G(t)], 'cyberpunk 2077')[0].ranges), ['Cyberpunk 2077']);
  t = 'The Witcher 3: Wild Hunt';
  assert.deepStrictEqual(sub(t, S.search([G(t)], 'wild witcher')[0].ranges).sort(), ['Wild', 'Witcher']);
  assert.deepStrictEqual(sub(t, S.search([G(t)], 'witcher3')[0].ranges), ['Witcher', '3']);
  t = 'Grand Theft Auto V';
  const r = S.search([G(t)], 'gta')[0];
  assert.deepStrictEqual(sub(t, r.ranges), ['Grand Theft Auto'], 'алиас: подсвечена расшифровка');
  t = 'Dead Space Remake';
  assert.deepStrictEqual(sub(t, S.search([G(t)], 'dsr')[0].ranges), ['D', 'S', 'R']);
  t = 'Portal II';
  assert.deepStrictEqual(sub(t, S.search([G(t)], 'portal 2')[0].ranges), ['Portal II']);
  t = 'Pokémon Go';
  assert.deepStrictEqual(sub(t, S.search([G(t)], 'pokemon')[0].ranges), ['Pokémon']);
  t = 'Ёжик';
  assert.deepStrictEqual(sub(t, S.search([G(t)], 'еж')[0].ranges), ['Ёж']);
  assert.deepStrictEqual(S.search([G('Portal 2')], 'portl')[0].ranges, [], 'нечёткое: без подсветки');
  const all = S.search(LIB, 'o');
  for (const h of all) for (const [s, e] of h.ranges) { assert.ok(s >= 0 && e <= h.game.title.length && s < e); }
});

test('indexFor: кеш по массиву, пересборка при изменении состава', () => {
  const a = [G('One'), G('Two')];
  const i1 = S.indexFor(a);
  assert.strictEqual(S.indexFor(a), i1, 'тот же массив - тот же индекс');
  assert.notStrictEqual(S.indexFor([...a]), i1, 'другой массив - другой индекс');
  a.push(G('Three'));
  assert.deepStrictEqual(find(a, 'three'), ['Three'], 'добавление в массив учтено');
  a[0] = G('Alpha');
  assert.deepStrictEqual(find(a, 'alpha'), ['Alpha'], 'замена элемента учтена');
});

test('ALIASES: ~50 записей, ключи из задачи на месте и нормализуются', () => {
  assert.ok(Object.keys(S.ALIASES).length >= 50);
  for (const k of ['gta', 'rdr2', 'cod', 'cs', 'csgo', 'cs2', 'pubg', 'lol', 'wow', 'ac', 'bf', 'nfs', 'tes', 'tlou', 'mgs', 'dmc', 're', 'ff', 'dbd', 'r6']) {
    assert.ok(Array.isArray(S.ALIASES[k]) && S.ALIASES[k].length, k);
  }
  assert.strictEqual(find([G("PUBG: BATTLEGROUNDS"), G('Other')], 'pubg')[0], 'PUBG: BATTLEGROUNDS');
  assert.strictEqual(find([G('Counter-Strike: Global Offensive')], 'csgo')[0], 'Counter-Strike: Global Offensive');
  assert.strictEqual(find([G('Resident Evil 4')], 're4')[0], 'Resident Evil 4');
  assert.strictEqual(find([G('FINAL FANTASY VII')], 'ff7')[0], 'FINAL FANTASY VII');
  assert.strictEqual(find([G('Rainbow Six Siege')], 'r6')[0], 'Rainbow Six Siege');
  assert.strictEqual(find([G('The Last of Us Part I')], 'tlou')[0], 'The Last of Us Part I');
  assert.strictEqual(find([G('Grand Theft Auto V')], 'ГТА')[0], 'Grand Theft Auto V');
});

test('matchFilters: статус, платформы (мультивыбор), жанры (ИЛИ), «Без жанра», признаки', () => {
  const a = G('A', { platform: 'steam', installed: true, genres: ['shooter', 'action'], features: ['coop'] });
  const b = G('B', { platform: 'gog', installed: false, genres: ['rpg'], features: ['single'] });
  const c = G('C', { platform: 'epic', installed: true, genres: [] });
  const d = G('D', { platform: 'epic', installed: false });
  const m = (g, f) => S.matchFilters(g, f);
  assert.ok(m(a, null) && m(a, {}) && m(a, { status: 'all', platforms: [], genres: [], features: [] }));
  assert.ok(m(a, { status: 'installed' }) && !m(b, { status: 'installed' }));
  assert.ok(m(b, { status: 'notinstalled' }) && !m(a, { status: 'notinstalled' }));
  // AC15: жанр + платформа + статус = пересечение
  const f15 = { genres: ['shooter'], platforms: ['steam'], status: 'installed' };
  assert.ok(m(a, f15));
  assert.ok(!m(a, { ...f15, platforms: ['gog'] }) && !m(b, f15));
  assert.ok(m(a, { genres: ['shooter'], platforms: ['steam'], status: 'all' }), 'снятие чипа расширяет');
  // AC16: два жанра = ИЛИ
  assert.ok(m(a, { genres: ['rpg', 'action'] }) && m(b, { genres: ['rpg', 'action'] }) && !m(c, { genres: ['rpg', 'action'] }));
  // AC17: две платформы
  assert.ok(m(a, { platforms: ['steam', 'gog'] }) && m(b, { platforms: ['steam', 'gog'] }) && !m(c, { platforms: ['steam', 'gog'] }));
  // AC23: «Без жанра»
  assert.ok(m(c, { genres: ['none'] }) && m(d, { genres: ['none'] }) && !m(a, { genres: ['none'] }));
  assert.ok(m(a, { genres: ['none', 'shooter'] }) && m(c, { genres: ['none', 'shooter'] }));
  // признаки: ИЛИ внутри группы, И с остальными
  assert.ok(m(a, { features: ['coop'] }) && !m(b, { features: ['coop'] }) && !m(d, { features: ['coop'] }));
  // признаки: И (все выбранные)
  assert.ok(!m(a, { features: ['coop', 'multi'] }), 'coop+multi: у A нет multi');
  const e2 = G('E', { platform: 'steam', installed: true, genres: [], features: ['coop', 'multi'] });
  assert.ok(m(e2, { features: ['coop', 'multi'] }) && !m(e2, { features: ['coop', 'controller'] }));
  assert.ok(!m(a, { features: ['coop'], genres: ['rpg'] }));
  // не-массив вместо списка: не падает и фильтр игнорируется (пропускает и совпадающие, и несовпадающие игры)
  for (const g of [a, b, c, d]) {
    assert.strictEqual(m(g, { platforms: 'steam', genres: 'rpg', features: 'coop' }), true, 'не-массив: ' + g.title);
  }
  assert.strictEqual(m(c, { platforms: 'steam' }), true, 'платформа-строка не фильтрует');
});

test('поиск + фильтры вместе (F2)', () => {
  const lib = [
    G('Portal', { installed: true, genres: ['puzzle'] }),
    G('Portal Knights', { platform: 'gog', genres: ['rpg'] }),
    G('Doom', { installed: true, genres: ['shooter'] }),
  ];
  const f = { status: 'installed', genres: ['puzzle'], platforms: [], features: [] };
  const hits = S.search(lib, 'portal').filter((h) => S.matchFilters(h.game, f));
  assert.deepStrictEqual(titles(hits), ['Portal']);
});

// ---------- Эталонный набор: 30+ реальных запросов -> ожидаемая игра первой (метрика спецификации: 90% в топ-3) ----------

const REF_TITLES = ['The Witcher 3: Wild Hunt', 'Ведьмак 3: Дикая Охота', 'The Witcher 2: Assassins of Kings', 'The Witcher: Enhanced Edition',
  'Grand Theft Auto V', 'Grand Theft Auto: San Andreas', 'Grand Theft Auto IV: The Complete Edition', 'Red Dead Redemption 2', 'Red Dead Redemption',
  'Call of Duty: Modern Warfare II', 'Call of Duty: Black Ops III', 'Call of Duty: Warzone', 'Counter-Strike 2', 'Counter-Strike: Global Offensive', 'Dota 2',
  'Half-Life 2', 'Half-Life: Alyx', 'Portal 2', 'Portal', 'Cyberpunk 2077', 'Elden Ring', 'Dark Souls III', 'DARK SOULS™: REMASTERED',
  "Assassin's Creed Valhalla", "Assassin's Creed Odyssey", 'Battlefield 2042', 'Battlefield 4', 'Fallout 4', 'Fallout: New Vegas',
  'The Elder Scrolls V: Skyrim Special Edition', 'Cities: Skylines', 'Stardew Valley', 'Terraria', 'Hollow Knight', 'Hades', "Baldur's Gate 3",
  'Resident Evil 4', 'Resident Evil Village', 'Metro Exodus', 'Metro 2033 Redux', 'Mass Effect Legendary Edition', 'Rocket League', 'Apex Legends',
  'Fortnite', "Tom Clancy's Rainbow Six Siege", 'PUBG: BATTLEGROUNDS', 'Euro Truck Simulator 2', 'Need for Speed Heat', 'Hearts of Iron IV',
  "Sid Meier's Civilization VI", 'Death Stranding', 'Disco Elysium', 'Divinity: Original Sin 2', 'S.T.A.L.K.E.R.: Shadow of Chernobyl', 'Atomic Heart',
  'Escape from Tarkov', 'Atom RPG', 'Танки Онлайн', 'Pokémon Legends: Arceus', 'The Last of Us Part I', 'Dead by Daylight', 'Team Fortress 2',
  'Left 4 Dead 2', "Garry's Mod", 'Sekiro: Shadows Die Twice', 'Monster Hunter: World', 'Final Fantasy VII Remake', 'Max Payne 3', 'Hitman 3', 'Doom Eternal'];
// [запрос, ожидаемый первый результат, категория]
const REFERENCE = [
  ['witcher 3', 'The Witcher 3: Wild Hunt', 'название'],
  ['ведьмак', 'Ведьмак 3: Дикая Охота', 'кириллица'],
  ['vedmak', 'Ведьмак 3: Дикая Охота', 'транслит'],
  ['gta 5', 'Grand Theft Auto V', 'сокращение'],
  ['gta sa', 'Grand Theft Auto: San Andreas', 'сокращение'],
  ['rdr2', 'Red Dead Redemption 2', 'сокращение'],
  ['cod mw2', 'Call of Duty: Modern Warfare II', 'сокращение+римская'],
  ['cs2', 'Counter-Strike 2', 'сокращение'],
  ['csgo', 'Counter-Strike: Global Offensive', 'сокращение'],
  ['hl2', 'Half-Life 2', 'сокращение'],
  ['portl 2', 'Portal 2', 'опечатка'],
  ['cyberpnk', 'Cyberpunk 2077', 'опечатка'],
  ['eldn ring', 'Elden Ring', 'опечатка'],
  ['skirim', 'The Elder Scrolls V: Skyrim Special Edition', 'опечатка'],
  ['hollow knigt', 'Hollow Knight', 'опечатка'],
  ['dark souls 3', 'Dark Souls III', 'римская цифра'],
  ['ds3', 'Dark Souls III', 'сокращение+римская'],
  ['civ 6', "Sid Meier's Civilization VI", 'римская цифра'],
  ['hoi4', 'Hearts of Iron IV', 'сокращение+римская'],
  ['ff7', 'Final Fantasy VII Remake', 'сокращение+римская'],
  ['ac valhalla', "Assassin's Creed Valhalla", 'сокращение+слово'],
  ['skyrim', 'The Elder Scrolls V: Skyrim Special Edition', 'слово в середине'],
  ['bg3', "Baldur's Gate 3", 'сокращение, апостроф'],
  ['re4', 'Resident Evil 4', 'сокращение'],
  ['ets2', 'Euro Truck Simulator 2', 'сокращение'],
  ['pubg', 'PUBG: BATTLEGROUNDS', 'префикс'],
  ['r6', "Tom Clancy's Rainbow Six Siege", 'сокращение'],
  ['tlou', 'The Last of Us Part I', 'сокращение'],
  ['пеф 5', 'Grand Theft Auto V', 'раскладка'],
  ['ыефквуц', 'Stardew Valley', 'раскладка'],
  ['сталкер', 'S.T.A.L.K.E.R.: Shadow of Chernobyl', 'транслит'],
  ['танки', 'Танки Онлайн', 'кириллица'],
  ['pokemon', 'Pokémon Legends: Arceus', 'диакритика'],
  ['mass effect', 'Mass Effect Legendary Edition', 'название'],
];

test('Эталон: 30+ запросов рус/англ, сокращения, опечатки, раскладка, римские цифры — ожидаемая игра ПЕРВОЙ; доля в топ-3 не ниже 90%', () => {
  assert.ok(REFERENCE.length >= 30);
  const lib = REF_TITLES.map((t, i) => G(t, { installed: i % 3 === 0 }));
  const misses = [];
  let top3 = 0;
  for (const [q, want, cat] of REFERENCE) {
    const r = titles(S.search(lib, q));
    if (r.slice(0, 3).includes(want)) top3++;
    if (r[0] !== want) misses.push(`«${q}» (${cat}): ожидали «${want}», первый «${r[0]}», позиция ${r.indexOf(want) + 1}`);
  }
  console.log(`  эталон: в топ-3 ${top3}/${REFERENCE.length} (${Math.round(top3 / REFERENCE.length * 100)}%), первым ${REFERENCE.length - misses.length}/${REFERENCE.length}`);
  assert.ok(top3 / REFERENCE.length >= 0.9, 'топ-3: ' + top3 + '/' + REFERENCE.length);
  assert.deepStrictEqual(misses, [], 'не первым:\n' + misses.join('\n'));
});

test('Эталон: результаты не зависят от порядка игр и от того, какие игры установлены (только тайбрейк внутри ранга)', () => {
  const lib = REF_TITLES.map((t) => G(t));
  const rev = lib.slice().reverse();
  for (const [q, want] of REFERENCE) {
    assert.strictEqual(find(rev, q)[0], want, q + ' (обратный порядок)');
    const allInst = lib.map((g) => ({ ...g, installed: true }));
    assert.strictEqual(find(allInst, q)[0], want, q + ' (все установлены)');
  }
});

test('Эталон: запросы, которых нет в библиотеке, не дают ложных совпадений', () => {
  const lib = REF_TITLES.map((t) => G(t));
  for (const q of ['minecraft', 'майнкрафт', 'zxcvbnm', 'qqqqq', 'ёёёёё', 'xyzzy', 'yyyy zzzz']) assert.deepStrictEqual(find(lib, q), [], q);
});

// ---------- Краевые случаи ввода и данных ----------

test('Юникод: разложенные (NFD) и составные (NFC) формы, ё/е, диакритика находят друг друга; подсветка не выходит за название', () => {
  const nfd = 'Pokémon'.normalize('NFD');
  const lib = [G('Pokémon Go'), G(nfd + ' Quest'), G('Ёлки-палки'), G('Café Owner Simulator')];
  assert.deepStrictEqual(find(lib, 'pokemon').sort(), ['Pokémon Go', nfd + ' Quest'].sort());
  assert.deepStrictEqual(find(lib, nfd).length, 2, 'запрос в NFD');
  assert.deepStrictEqual(find(lib, 'елки'), ['Ёлки-палки']);
  assert.deepStrictEqual(find(lib, 'cafe owner'), ['Café Owner Simulator']);
  for (const h of S.search(lib, 'pokemon')) for (const [s, e] of h.ranges) assert.ok(s >= 0 && e <= h.game.title.length && s < e);
});

test('Юникод: эмодзи, суррогатные пары, RTL и невидимые знаки в названиях не ломают поиск и подсветку', () => {
  const lib = [G('😀 Happy Game'), G('Game 🎮 Pad'), G('لعبة Arabic Game'), G('Zero\u200bWidth Game'), G('Tab\tand\nNewline Game')];
  assert.deepStrictEqual(find(lib, 'happy'), ['😀 Happy Game']);
  assert.deepStrictEqual(find(lib, 'pad'), ['Game 🎮 Pad']);
  assert.ok(find(lib, 'arabic').includes('لعبة Arabic Game'));
  assert.ok(find(lib, 'newline').includes('Tab\tand\nNewline Game'));
  for (const q of ['happy', 'pad', 'game', '😀', '🎮 pad', 'arabic']) {
    for (const h of S.search(lib, q)) for (const [s, e] of h.ranges) {
      assert.ok(s >= 0 && e <= h.game.title.length && s < e, q);
      const sub = h.game.title.slice(s, e);
      assert.ok(!/[\ud800-\udbff]$/.test(sub) && !/^[\udc00-\udfff]/.test(sub), 'подсветка режет суррогатную пару: ' + JSON.stringify(sub));
    }
  }
});

test('Ввод: пробелы по краям, неразрывный пробел, табуляция, переводы строк, регистр — как обычный пробел/регистр', () => {
  const lib = [G('Cyberpunk 2077'), G('Игра с неразрывным пробелом')];
  for (const q of [' cyberpunk', 'cyberpunk ', '\tcyberpunk\n', 'CYBERPUNK\u00a02077', 'cyberpunk\u20032077', 'CyBeRpUnK']) assert.deepStrictEqual(find(lib, q), ['Cyberpunk 2077'], JSON.stringify(q));
  assert.deepStrictEqual(find(lib, 'неразрывным пробелом'), ['Игра с неразрывным пробелом']);
});

test('Большая библиотека: 5000 игр с одинаковыми названиями и очень длинными названиями — порядок стабилен, время в рамках', () => {
  const lib = [];
  for (let i = 0; i < 3000; i++) lib.push(G('Same Name', { id: 'd' + i, platform: ['steam', 'epic', 'gog'][i % 3] }));
  for (let i = 0; i < 20; i++) lib.push(G('Long ' + 'слово '.repeat(2000) + i));
  for (let i = 0; i < 2000; i++) lib.push(G('Unique ' + i));
  const t0 = Date.now();
  const a = S.search(lib, 'same name');
  const b = S.search(lib, 'same name');
  assert.strictEqual(a.length, 3000);
  assert.deepStrictEqual(a.map((h) => h.game.id), b.map((h) => h.game.id), 'порядок повторяем');
  assert.ok(S.search(lib, 'long слово').length >= 20);
  assert.ok(Date.now() - t0 < 1500, 'время ' + (Date.now() - t0));
});

test('Поиск не мутирует игры и входной массив (индекс — отдельная структура)', () => {
  const lib = [G('Portal 2'), G('Doom')];
  const snap = JSON.stringify(lib);
  S.search(lib, 'portl'); S.search(lib, 'пеф'); S.search(lib, '');
  assert.strictEqual(JSON.stringify(lib), snap);
  assert.strictEqual(lib.length, 2);
});

test('BUG-4: реалистичные запросы находят игру (сокращение слова, тысячи, невидимые знаки, NFKC, точки аббревиатур)', () => {
  const must = (lib, q, want) => assert.ok(find(lib, q).includes(want), `«${q}» -> «${want}»: ${JSON.stringify(find(lib, q))}`);
  const fnv = [G('Fallout: New Vegas'), G('Fallout 4')];
  must(fnv, 'nv', 'Fallout: New Vegas');
  must(fnv, 'fallout nv', 'Fallout: New Vegas');
  assert.ok(!find(fnv, 'fallout nv').includes('Fallout 4'));
  const wh = [G('Warhammer 40,000: Space Marine 2')];
  for (const q of ['warhammer 40000', 'warhammer 40,000', 'warhammer 40 000', 'warhammer 40\u00a0000', 'warhammer 40']) must(wh, q, 'Warhammer 40,000: Space Marine 2');
  must([G('Warhammer 40 000: Dawn of War')], 'warhammer 40,000', 'Warhammer 40 000: Dawn of War');
  assert.strictEqual(S.normalize('1,000,000 Games'), '1000000 games');
  assert.strictEqual(S.normalize('Resident Evil 4, 2'), 'resident evil 4 2', 'запятая со следующей одиночной цифрой - не тысячи');
  assert.strictEqual(S.normalize('Windows 10 100'), 'windows 10100', 'две цифры + группа из 3 - по правилу склеиваются');
  const st = [G('S.T.A.L.K.E.R.: Shadow of Chernobyl')];
  for (const q of ['stalker', 'stalkr', 's.t.a.l.k.e.r', 'stalkr shadow']) must(st, q, 'S.T.A.L.K.E.R.: Shadow of Chernobyl');
  assert.strictEqual(S.normalize('S.T.A.L.K.E.R.: Shadow'), 'stalker shadow');
  assert.strictEqual(S.normalize('v1.5 Dr. Mario'), 'v1 5 dr mario', 'версии и сокращения с точкой не склеиваются');
  assert.strictEqual(S.normalize('F.E.A.R. 3'), 'fear 3');
  const cp = [G('Cyberpunk 2077')];
  for (const q of ['cyber\u200bpunk', 'cyber\u200c\u200dpunk', '\ufeffcyberpunk', 'cyber\u00adpunk', 'cyberpunk\u2060 2077']) must(cp, q, 'Cyberpunk 2077');
  must([G('Zero\u200bWidth Game')], 'zerowidth', 'Zero\u200bWidth Game');
  must([G('ＦＩＦＡ 24')], 'fifa', 'ＦＩＦＡ 24');
  must([G('FIFA 24')], 'ＦＩＦＡ', 'FIFA 24');
  assert.strictEqual(S.normalize('ﬁre Ⅲ'), 'fire 3');
  assert.strictEqual(S.normalize('Game™ ® ©'), 'game', 'знаки ™ ® © по-прежнему отбрасываются (до NFKC)');
  // подсветка после удаления точек и склейки цифр не выходит за название
  for (const [t, q] of [['S.T.A.L.K.E.R.: Shadow of Chernobyl', 'stalker'], ['Warhammer 40,000: Space Marine 2', 'warhammer 40000'], ['Zero\u200bWidth Game', 'zerow']]) {
    for (const h of S.search([G(t)], q)) for (const [x, y] of h.ranges) assert.ok(x >= 0 && y <= t.length && x < y, t + '|' + q);
  }
});

// ---------- Производительность ----------

const WORDS = ['Dark', 'Light', 'Shadow', 'Dragon', 'Quest', 'Legend', 'Hero', 'Space', 'Star', 'War', 'Craft', 'City', 'Kingdom', 'Blade',
  'Storm', 'Frozen', 'Cyber', 'Neon', 'Ghost', 'Rogue', 'Tactics', 'Racing', 'Football', 'Empire', 'Ancient', 'Lost', 'Last', 'Rising',
  'Fallen', 'Eternal', 'Ведьмак', 'Дикая', 'Охота', 'Тёмный', 'Мир', 'Война', 'Город', 'Королевство'];
function synth(n) {
  let x = 12345;
  const rnd = () => { x = (x * 1103515245 + 12345) & 0x7fffffff; return x / 0x7fffffff; };
  const out = [];
  for (let i = 0; i < n; i++) {
    const k = 1 + Math.floor(rnd() * 4);
    const w = [];
    for (let j = 0; j < k; j++) w.push(WORDS[Math.floor(rnd() * WORDS.length)]);
    if (rnd() < 0.3) w.push(String(1 + Math.floor(rnd() * 9)));
    if (rnd() < 0.1) w.push('™');
    out.push(G(w.join(' ') + (i % 50 === 0 ? ': Part ' + i : ''), { installed: rnd() < 0.2 }));
  }
  return out;
}
const median = (a) => a.slice().sort((p, q) => p - q)[Math.floor(a.length / 2)];
const time = (fn, reps) => { const ts = []; for (let i = 0; i < reps; i++) { const t = process.hrtime.bigint(); fn(); ts.push(Number(process.hrtime.bigint() - t) / 1e6); } return median(ts); };

for (const N of [2000, 5000]) {
  test(`производительность на ${N} игр: индекс, запрос, нечёткий запрос`, () => {
    const lib = synth(N);
    S.search(synth(300), 'warm'); // прогрев JIT на другой библиотеке
    const prep = time(() => S.indexFor(synth(N)) /* генерация входит в замер, поэтому бюджет с запасом */, 1);
    const fresh = synth(N);
    const tIdx = time(() => S.indexFor(fresh.slice()), 1);
    S.indexFor(lib);
    const exact = ['dark', 'wor', 'd', 'dragon quest 3', 'gta', 'ведьмак', 'vedmak', 'пеф', 'shadow war', 'a'];
    const fuzzy = ['dragn', 'frozne', 'cybr nonn', 'shaddow', 'zzzzqq', 'ghost kingdon'];
    const worstExact = Math.max(...exact.map((q) => time(() => S.search(lib, q), 5)));
    const worstFuzzy = Math.max(...fuzzy.map((q) => time(() => S.search(lib, q), 3)));
    console.log(`  N=${N}: индекс ${tIdx.toFixed(1)} мс (генерация+индекс ${prep.toFixed(1)}), запрос ${worstExact.toFixed(1)} мс, нечёткий ${worstFuzzy.toFixed(1)} мс`);
    // Бюджеты спецификации: индекс 20 мс на 2000, запрос 50 мс, нечёткий 100 мс; здесь с запасом x3 (медленный CI).
    const k = N / 2000;
    assert.ok(tIdx < 60 * k, `индекс ${tIdx} мс`);
    assert.ok(worstExact < 150, `запрос ${worstExact} мс`);
    assert.ok(worstFuzzy < 300, `нечёткий запрос ${worstFuzzy} мс`);
  });
}

console.log(`\n${passed} passed`);
