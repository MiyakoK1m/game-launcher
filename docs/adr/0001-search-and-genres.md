# ADR 0001: Поиск, фильтры и жанры

Статус: принято (архитектор), 2026-12-20. Спецификация: `docs/specs/search.md` (решения владельца в конце файла).

## 1. Контекст

- Renderer: чистый HTML/CSS/JS без сборщика, `sandbox: true`, `contextIsolation: true`, CSP `script-src 'self'`. `renderer/bigpicture.js` использует глобальные объекты из `renderer/app.js` (`state`, `run`, `esc` и др.).
- Сейчас поиск: `title.toLowerCase().includes(q)` в `app.js#filtered()`. В Big Picture поиск заблокирован.
- Жанры нигде не собираются. GOG Galaxy уже читается в `src/scanners/gog.js` (sql.js, `GamePieces`); Epic-каталог (`bulk/items`) уже запрашивается в `src/scanners/epic.js#fillCatalog`.
- Тесты: `npm test` (Node, без Electron), UI в Playwright (`test/ui_*.py`) с заглушкой `window.api`.

## 2. Спайк по данным (результаты)

### 2.1 Steam Store `appdetails` (проверено запросами 2026-12-20)

Запрос: `GET https://store.steampowered.com/api/appdetails?appids=570&l=russian&filters=genres,categories`.

```json
{"570":{"success":true,"data":{
  "categories":[{"id":1,"description":"Для нескольких игроков"},{"id":9,"description":"Кооператив"}, ...],
  "genres":[{"id":"1","description":"Экшены"},{"id":"2","description":"Стратегии"},{"id":"37","description":"Бесплатные"}]}}}
```

Что установлено:
| Факт | Результат |
|---|---|
| Формат | Ключ верхнего уровня = appid (строка), `success: boolean`, `data.genres[]` и `data.categories[]` |
| Типы id | `genres[].id` — **строка** (`"1"`), `categories[].id` — **число** (`1`). Парсер принимает оба типа |
| Язык | `l=russian` меняет только `description`. Сопоставление ведём **по id**, описания не используем и в UI не показываем. Поэтому параметр `l` **не передаём вовсе**: в запросе остаётся только appid |
| Несуществующий appid (`appids=1`) | `{"1":{"success":false}}` — HTTP 200. Кешируем как пустой результат |
| Несколько appid с `filters=genres` | **HTTP 400** (запрос отклонён). Несколько appid работают только с `filters=price_overview` (`{"570":{"success":true,"data":[]},"730":{...}}`), жанров там нет. Итог: **1 appid = 1 запрос** |
| Пример RPG (292030, The Witcher 3) | `genres: [{id:"3", "RPG"}]`, categories включают 2 Single-player, 18 Partial Controller Support |
| Лимит | Официально не документирован; общеизвестная оценка около 200 запросов за 5 минут с IP, при превышении 429 (иногда 403). Проверить не удалось (нужна серия запросов) |

Важное ограничение: жанры Steam **крупные** (Экшен, Стратегии, RPG, Казуальные, Гонки, Спорт, Инди, Приключения, Симуляторы, MMO + не-жанры Free to Play, Early Access, контентные пометки 71-74, софтовые 51-60). Шутеров, платформеров, головоломок, файтингов, ужасов у Steam **нет** (это пользовательские теги, их `appdetails` не отдаёт). Эти жанры будут только у игр из GOG Galaxy. Записано в риски.

Не проверено (прокси отклонил длинный URL): `api.steampowered.com/IStoreBrowseService/GetItems` умеет пакетные запросы и отдаёт теги (`tagids`). Это недокументированный для сторонних клиентов сервис; по решению владельца неофициальные источники не используем. Вариант на будущее, не в этом объёме.

### 2.2 GOG Galaxy (`galaxy-2.0.db`), реальной БД нет — ожидаемый формат

`GamePieces(releaseKey, gamePieceTypeId, value)` + `GamePieceTypes(id, type)`. Нужные типы: `meta` (основной) и `originalMeta` (запасной). `value` — JSON; метаданные Galaxy берутся из IGDB:

```json
{"criticsScore": 92.1, "developers": ["CD PROJEKT RED"], "publishers": ["CD PROJEKT RED"],
 "genres": ["Role-playing (RPG)", "Adventure"], "themes": ["Action", "Fantasy", "Open world"],
 "releaseDate": 1431993600}
```

Берём только `genres` и `themes`. Парсер обязан быть устойчивым:
- `genres`/`themes` могут отсутствовать, быть `null`, массивом строк или массивом объектов `{name: "Shooter"}`, `{name: {"*": "Shooter", "en-US": "Shooter"}}`, `{slug: "shooter"}`. Берём первую непустую строку из `name` (строка), `name["en-US"]`, `name["*"]`, `slug`;
- приоритет `meta`, если в нём есть хоть один жанр/тема, иначе `originalMeta`;
- не более 20 значений, каждое не длиннее 64 символов, обрезка пробелов; невалидный JSON строки игнорируется (как сейчас в `readGalaxy`);
- сравнение без регистра; неизвестное значение отбрасывается (в «Другое» идёт только если у игры совсем нет сопоставленных жанров, но есть несопоставленные).
- Важно: у IGDB «Action» и «Horror» — это **темы**, а не жанры, поэтому темы тоже сопоставляются (таблица в 4.3).

Galaxy хранит метаданные и для игр Steam/Epic/Ubisoft/EA/Battle.net, подключённых к Galaxy (`steam_570`, `uplay_…`). Они идут в `result.extra`; в `library.merge` такие записи сейчас **пропускаются**, если игра уже есть (по id или названию). Нужно: при пропуске переносить жанры Galaxy на существующую запись.

### 2.3 Epic (`bulk/items`)

Ответ содержит `categories[].path` (`games`, `games/edition/base`, `applications`, `addons`, `digitalextras` …): это тип товара, а не жанр. Жанровые теги Epic есть только в магазинном GraphQL (отдельные запросы, без гарантий). Решение (совпадает с решением владельца): **Epic = «Без жанра»**, если игра не подключена к Galaxy. `epic.js` не меняем.

## 3. Варианты и решения

### 3.1 Где живёт логика поиска

| Вариант | Плюсы | Минусы |
|---|---|---|
| A. Логика в `app.js` и отдельно в `bigpicture.js` | Просто | Два набора правил, тесты только через Playwright |
| B. Модуль в `src/search.js`, renderer подключает `<script src="../src/search.js">` | Общий код с main | Renderer зависит от раскладки папок в asar; `src/` — код main (Node), смешивание сред |
| **C. UMD-модуль `renderer/lib/search.js`** | Один код для обоих режимов и для Node-тестов; без сборщика; путь в пределах `renderer/` | Main им не пользуется (и не нужно) |

**Решение: C.** Файл без зависимостей, без доступа к DOM и `window.api`:
```js
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GLSearch = factory();
})(typeof self !== 'undefined' ? self : this, function () { 'use strict'; /* ... */ return { /* API */ }; });
```
Подключается в `renderer/index.html` **до** `app.js`: `<script src="lib/search.js"></script>`. CSP не меняется (`'self'`). Тесты: `require('../renderer/lib/search.js')`. Папка `renderer/**` уже входит в сборку.

Контракт модуля (имена фиксированы, реализация на исполнителе):
```js
GLSearch.normalize(str) -> string                       // правила раздела 6 спеки
GLSearch.indexFor(games) -> Index                        // кеш по identity массива (WeakMap): строится 1 раз на библиотеку
GLSearch.search(games, query, opts) -> Hit[]             // opts: { tiebreak(a,b) }  // тайбрейк задаёт UI (установлена, recent)
//   Hit = { game, rank: 1..7, ranges: [[start, end], ...] }   // ranges в ИСХОДНОМ title для подсветки ([] если нечёткое)
GLSearch.matchFilters(game, f) -> boolean                // f: { status:'all'|'installed'|'notinstalled', platforms:string[], genres:string[], features:string[] }
//   genres: ИЛИ внутри группы, 'none' = игра без жанров; группы между собой — И; пустой массив = группа не активна
GLSearch.ALIASES                                          // { 'gta': ['grand theft auto'], 'cod': ['call of duty'], ... } ~50 записей
```
Обычный режим и Big Picture используют один и тот же `search` и `matchFilters`; поэтому `bigpicture.js` не зависит от того, как `app.js` хранит свои фильтры.

Устройство индекса (для исполнителя, обязательно):
- на игру один раз: `n` (нормализованное название), `words`, `acr` (первые буквы слов, числа целиком, римские → арабские), `lat` (латинская транслитерация для кириллических названий: «ведьмак» → «vedmak», ь/ъ выпадают), таблица соответствия позиций `n` → позиции исходного `title` (для `ranges`);
- словарь уникальных слов библиотеки `Map<word, gameIdx[]>` — нечёткий поиск (правило 7) идёт по уникальным словам, а не по всем играм;
- варианты запроса: исходный, транслит в латиницу, смена раскладки (йцукен↔qwerty). Каждый вариант прогоняется по правилам 1-5; ранг правила 6 = совпадение только через вариант.

### 3.2 Производительность

Замер прототипа (Node 22, наивная реализация правил 1-5 + Дамерау-Левенштейн по всем словам, синтетические названия):

| Игр | Предвычисление | Правила 1-5, на запрос | Нечёткий, на запрос |
|---|---|---|---|
| 2000 | 9.5 мс | 0.4-1.3 мс | 0.6-12.5 мс |
| 5000 | 16 мс | 0.4-1.7 мс | 3.2-7.9 мс |

С тремя вариантами запроса худший случай около 40 мс (бюджет NF1: 50/100 мс). **Решение: без Web Worker**, синхронно в renderer, индекс считается один раз при `applyLibrary` (лениво через `indexFor`). Узкое место не поиск, а перерисовка `innerHTML` для 2000 карточек: исполнитель B замеряет; если перерисовка больше 50 мс, рисует первые ~120 карточек сразу, остальные порциями через `requestIdleCallback`. Debounce ввода не нужен (не больше одного пересчёта на кадр через `requestAnimationFrame`).

### 3.3 Где живут жанры

**Решение: в main, `src/genres/*`.** Renderer получает в каждой игре уже готовые поля:
```js
game.genres   = ['rpg', 'adventure']        // канонические id, 0..4, [] = «Без жанра»
game.features = ['single', 'controller']    // 'single'|'coop'|'multi'|'controller', может отсутствовать
```
Модули:
| Файл | Ответственность |
|---|---|
| `src/genres/canon.js` | Канонический список (id → русская подпись, порядок), таблицы Steam genre id → id, Steam category id → feature, GOG/IGDB имя → id |
| `src/genres/index.js` | `annotate(games, { steamCache })`: объединяет сырые жанры Galaxy (`game.galaxyGenres`) и Steam (из кеша) → `genres`/`features`. Чистая функция |
| `src/genres/steam.js` | `fetchAppGenres(appid, { fetch, signal })`: построение URL, запрос, валидация, результат `{ g:[...], c:[...] }` / `{ miss:true }` / ошибка с типом `rate`/`net` |
| `src/genres/cache.js` | Чтение/запись `genres-cache.json` (валидация, атомарная запись, TTL) |
| `src/genres/queue.js` | Фоновая очередь Steam: ≤2 одновременных запроса, пауза, приоритет, отмена, прогресс. Время и `fetch` внедряются (тестируется без сети) |

Порядок объединения жанров: сначала Galaxy (IGDB точнее: шутер, платформер), затем Steam; без повторов; `other` только если других нет; не больше 4. Не-жанры Steam (37 Free to Play, 70 Early Access, 71-74 контентные пометки) игнорируются; софтовые (51-60) → `other`.

Кеш `%APPDATA%\Game Launcher\genres-cache.json`:
```json
{ "v": 1, "steam": { "570": { "t": 1766200000000, "g": [1, 2, 37], "c": [1, 9] },
                     "1":   { "t": 1766200000000, "miss": true } } }
```
- храним **сырые id Steam**, а не канонические: изменение таблицы сопоставления не требует повторной загрузки;
- около 40-60 байт на игру, 5000 игр ≈ 300 КБ (NF6: ≤ 2 МБ);
- TTL 30 дней и для данных, и для `miss`; 429/403/5xx/сеть **не** пишутся;
- запись атомарная (`*.tmp` + `rename`), не чаще раза в 10 с или каждые 25 результатов, плюс при выходе; битый файл = пустой кеш (файл перезаписывается);
- при чтении отбрасываются записи с невалидной формой (appid не `^\d{1,10}$`, `t` не число, `g`/`c` не массивы целых ≤ 20 элементов).

Очередь Steam:
- источник appid: игры `platform === 'steam'` с `id` вида `^\d{1,10}$`, без свежей записи в кеше;
- приоритет: установленные без жанров → установленные → остальные без жанров → остальные; внутри — по `lastPlayed`/`playtime`;
- не больше 2 запросов одновременно **и** не чаще одного старта запроса в 1.5 с (≈200 за 5 минут). 1000 игр ≈ 25 минут, видно в прогрессе;
- 429/403: пауза 5 минут, дальше удвоение до 30 минут; после 3 подряд — стоп до следующего запуска (`state: 'paused'`);
- сетевая ошибка/таймаут 15 с: 3 подряд → стоп до следующего запуска (`state: 'offline'`), без сообщений об ошибке библиотеки;
- старт: через 10 с после `ready-to-show` (при `--hidden` через 60 с) и после каждого `runScan`; не блокирует скан (NF5);
- выключатель «Выкл.» → `AbortController.abort()` для текущих запросов, очередь очищается немедленно.

Сырые жанры Galaxy пишутся сканером GOG в `game.galaxyGenres = { genres: [...], themes: [...] }` и переносятся `library.merge` (в том числе на записи, где Galaxy-дубликат пропущен). `annotate` вызывается в `scanAll` (с текущим кешем Steam) и в main после пополнения кеша. `library-cache.json` хранит уже размеченные игры, поэтому жанры видны сразу при старте без сети.

### 3.4 IPC-контракт (main ↔ preload ↔ renderer)

| Канал | Тип | Вход | Выход |
|---|---|---|---|
| `get-genres-state` | invoke | — | `GenresState` |
| `set-genre-fetch` | invoke | `{ enabled: boolean }` (строгая проверка: объект, ровно булево поле) | `GenresState` |
| `clear-genre-cache` | invoke | — | `GenresState`; файл удалён, Steam-жанры сняты с игр (Galaxy остаются), рассылается `genres-updated` со всеми изменёнными играми. Загрузка заново — при следующем запуске/скане |
| `genres-progress` | событие main→renderer | — | `GenresProgress`, не чаще 2 раз в секунду |
| `genres-updated` | событие main→renderer | — | `{ patch: { "steam:570": { genres: [...], features: [...] }, ... } }`, пачками не чаще раза в 2 с |

```ts
GenresState = {
  enabled: boolean,                            // settings.json: genreFetch !== false (по умолчанию true)
  canon: { id: string, label: string }[],      // порядок чипов
  features: { id: string, label: string }[],
  progress: GenresProgress,
  cache: { count: number, bytes: number },
}
GenresProgress = { state: 'off'|'idle'|'running'|'paused'|'offline'|'done', done: number, total: number }
```
preload: `getGenresState()`, `setGenreFetch(req)` (проверка, что `req` — объект, как у `setAutoUpdate`), `clearGenreCache()`, `onGenresProgress(cb)`, `onGenresUpdated(cb)`. Все `handle()` — через существующую обёртку с проверкой отправителя. Флаг `genreFetch` пишется в `settings.json` так же, как `autoUpdate` (без перешифровки секретов); `saveSettings` должен его сохранять.

Renderer: `app.js` применяет `patch` к объектам `state.games` (по `keyOf`) и перерисовывает; если активен Big Picture, вызывает `bpRefreshSearch()` (если функция определена; её реализует `bigpicture.js`). Названия игр не меняются, поэтому индекс поиска остаётся действительным.

### 3.5 Безопасность

- Запросы к Steam Store делает только main (Node `fetch`); renderer в сеть не ходит, CSP не меняется, новых хостов в CSP нет.
- URL строится из константы `https://store.steampowered.com/api/appdetails` и appid, прошедшего `^\d{1,10}$`; параметры только `appids` и `filters=genres,categories`. Ни ключа Steam, ни SteamID, ни языка, ни cookies.
- Ответ: `res.ok`, тело не больше 256 КБ (читать с ограничением), `JSON.parse` в `try`, проверка формы; `description` не сохраняется и не попадает в renderer. В UI выводятся только наши подписи из `canon.js` (через `esc`).
- `redirect: 'error'`: редиректы на другой хост не следуют.
- Galaxy: значения JSON ограничены по числу и длине (2.2), в renderer попадают только канонические id.
- Кеш — не секрет, хранится открыто; при чтении валидируется.

### 3.6 Приватность

`CODE_SIGNING.md`, раздел «Политика приватности», добавить пункт **Steam Store**: адрес `store.steampowered.com/api/appdetails`; что передаётся (публичный номер игры, IP и User-Agent как в любом HTTP-запросе); когда (фоном после запуска и обновления библиотеки, только для игр без свежих данных, повтор не раньше чем через 30 дней); как отключить («Загружать жанры игр из Steam» в настройках); где кеш (`%APPDATA%\Game Launcher\genres-cache.json`, кнопка «Очистить кеш жанров»). В пункте **GOG** добавить: жанры читаются из локальной базы Galaxy без сети. Обновить строку про данные в `%APPDATA%`.

## 4. Таблицы сопоставления (начальные, правит `canon.js`; состав подписей утверждает ui-ux-designer)

### 4.1 Канонический список
`action` Экшен, `adventure` Приключения, `rpg` Ролевые, `strategy` Стратегии, `simulation` Симуляторы, `shooter` Шутеры, `racing` Гонки, `sports` Спорт, `puzzle` Головоломки, `platformer` Платформеры, `fighting` Файтинги, `horror` Ужасы, `casual` Казуальные, `indie` Инди, `mmo` Онлайн (MMO), `other` Другое. Особое значение фильтра `none` = «Без жанра».

### 4.2 Steam genre id → canon
1 action, 2 strategy, 3 rpg, 4 casual, 9 racing, 18 sports, 23 indie, 25 adventure, 28 simulation, 29 mmo; 51-60 other; игнорировать 37, 70, 71, 72, 73, 74; прочие неизвестные → other (только если нет других). Проверены запросом: 1, 2, 3, 37. Остальные — по известному списку Steam, QA сверяет на 5-10 реальных играх.

Steam category id → feature: 2 → single; 1, 36, 49, 20, 37, 47 → multi; 9, 38, 39, 48 → coop; 28, 18 → controller. Проверены: 1, 2, 9, 18.

### 4.3 GOG/IGDB → canon (без регистра)
Жанры: Shooter → shooter; Role-playing (RPG) → rpg; Adventure, Point-and-click, Visual Novel → adventure; Strategy, Real Time Strategy (RTS), Turn-based strategy (TBS), Tactical, MOBA → strategy; Simulator → simulation; Racing → racing; Sport → sports; Puzzle, Quiz/Trivia → puzzle; Platform → platformer; Fighting, Hack and slash/Beat 'em up → fighting; Indie → indie; Arcade, Card & Board Game, Pinball, Music → casual. Темы: Action → action; Horror, Survival horror → horror. Остальные темы игнорируются. Названия сопоставляются также в варианте GOG-магазина (Action, Role-playing, Simulation, Sports, Platformer) — те же id.

## 5. Последствия

- Плюсы: один набор правил поиска и фильтров для двух режимов с Node-тестами; жанры работают офлайн из кеша; без новых зависимостей; renderer не получает сетевых прав.
- Минусы и риски:
  1. Жанры Steam крупные: фильтры «Шутеры», «Платформеры», «Головоломки», «Файтинги», «Ужасы» почти не покажут Steam-игры без Galaxy. Сообщить владельцу; варианты на будущее — теги через `IStoreBrowseService` (неофициально) или ручные жанры.
  2. Лимит Steam не документирован: первая загрузка большой библиотеки занимает десятки минут; возможны 429/403 — предусмотрены паузы.
  3. Формат Galaxy `meta` не проверен на реальной БД: парсер толерантный, QA проверяет на реальной установке Galaxy (Windows), при расхождении правится только `gog.js`/`canon.js`.
  4. Новый сетевой хост — обновить `CODE_SIGNING.md` до релиза (влияет на SignPath).
  5. Регион: Steam может отвечать `success:false` для игр, недоступных в регионе пользователя; это «Без жанра» на 30 дней.
