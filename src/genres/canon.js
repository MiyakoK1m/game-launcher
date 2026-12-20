// Канонический список жанров и таблицы сопоставления (ADR 0001, раздел 4). Чистые данные и функции, без сети.
'use strict';

// Порядок = порядок чипов в UI и порядок game.genres.
const CANON = [
  { id: 'action', label: 'Экшен' },
  { id: 'shooter', label: 'Шутеры' },
  { id: 'rpg', label: 'Ролевые' },
  { id: 'adventure', label: 'Приключения' },
  { id: 'strategy', label: 'Стратегии' },
  { id: 'simulation', label: 'Симуляторы' },
  { id: 'racing', label: 'Гонки' },
  { id: 'sports', label: 'Спорт' },
  { id: 'platformer', label: 'Платформеры' },
  { id: 'puzzle', label: 'Головоломки' },
  { id: 'fighting', label: 'Файтинги' },
  { id: 'horror', label: 'Ужасы' },
  { id: 'casual', label: 'Казуальные' },
  { id: 'indie', label: 'Инди' },
  { id: 'mmo', label: 'Онлайн (MMO)' },
  { id: 'other', label: 'Другое' },
];
const CANON_IDS = CANON.map((c) => c.id);
const CANON_ORDER = new Map(CANON_IDS.map((id, i) => [id, i]));

// Признаки (порядок = порядок чипов).
const FEATURES = [
  { id: 'single', label: 'Одиночная' },
  { id: 'coop', label: 'Кооператив' },
  { id: 'multi', label: 'Мультиплеер' },
  { id: 'controller', label: 'Геймпад' },
];
const FEATURE_ORDER = new Map(FEATURES.map((f, i) => [f.id, i]));

const MAX_GENRES = 4;

// Steam genre id -> канон. Сопоставление по id, не по тексту.
const STEAM_GENRES = {
  1: 'action', 2: 'strategy', 3: 'rpg', 4: 'casual', 9: 'racing', 18: 'sports', 23: 'indie', 25: 'adventure', 28: 'simulation', 29: 'mmo',
  51: 'other', 52: 'other', 53: 'other', 54: 'other', 55: 'other', 56: 'other', 57: 'other', 58: 'other', 59: 'other', 60: 'other',
};
// Не жанры: Free to Play, Early Access, контентные пометки.
const STEAM_GENRES_IGNORED = new Set([37, 70, 71, 72, 73, 74]);

// Steam category id -> признак.
const STEAM_CATEGORIES = {
  2: 'single',
  1: 'multi', 36: 'multi', 49: 'multi', 20: 'multi', 37: 'multi', 47: 'multi',
  9: 'coop', 38: 'coop', 39: 'coop', 48: 'coop',
  28: 'controller', 18: 'controller',
};

// Нормализация имени GOG/IGDB: без регистра, всё кроме букв/цифр -> пробел. Так совпадают и имена, и slug
// ("Role-playing (RPG)" и "role-playing-rpg" дают "role playing rpg").
function normName(s) {
  return String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9\u0400-\u04ff]+/g, ' ').trim();
}

const GOG_GENRE_SRC = {
  shooter: ['Shooter'],
  rpg: ['Role-playing (RPG)', 'Role-playing', 'RPG'],
  adventure: ['Adventure', 'Point-and-click', 'Visual Novel'],
  strategy: ['Strategy', 'Real Time Strategy (RTS)', 'Turn-based strategy (TBS)', 'Tactical', 'MOBA'],
  simulation: ['Simulator', 'Simulation'],
  racing: ['Racing'],
  sports: ['Sport', 'Sports'],
  puzzle: ['Puzzle', 'Quiz/Trivia'],
  platformer: ['Platform', 'Platformer'],
  fighting: ['Fighting', "Hack and slash/Beat 'em up"],
  indie: ['Indie'],
  casual: ['Arcade', 'Card & Board Game', 'Pinball', 'Music'],
  action: ['Action'], // вариант магазина GOG
  horror: ['Horror'],
  mmo: ['MMO', 'Massively Multiplayer Online (MMO)'],
};
const GOG_THEME_SRC = {
  action: ['Action'],
  horror: ['Horror', 'Survival horror'],
};
function buildTable(src) {
  const t = new Map();
  for (const [id, names] of Object.entries(src)) for (const n of names) t.set(normName(n), id);
  return t;
}
const GOG_GENRES = buildTable(GOG_GENRE_SRC);
const GOG_THEMES = buildTable(GOG_THEME_SRC);

// Возвращает канонический id или null.
const mapGogGenre = (name) => GOG_GENRES.get(normName(name)) || null;
const mapGogTheme = (name) => GOG_THEMES.get(normName(name)) || null;
const mapSteamGenre = (id) => {
  const n = Number(id);
  return Number.isInteger(n) && STEAM_GENRES[n] ? STEAM_GENRES[n] : null;
};
const isSteamGenreIgnored = (id) => STEAM_GENRES_IGNORED.has(Number(id));
const mapSteamCategory = (id) => {
  const n = Number(id);
  return Number.isInteger(n) && STEAM_CATEGORIES[n] ? STEAM_CATEGORIES[n] : null;
};

module.exports = {
  CANON, CANON_IDS, CANON_ORDER, FEATURES, FEATURE_ORDER, MAX_GENRES,
  STEAM_GENRES, STEAM_GENRES_IGNORED, STEAM_CATEGORIES, GOG_GENRES, GOG_THEMES,
  normName, mapGogGenre, mapGogTheme, mapSteamGenre, isSteamGenreIgnored, mapSteamCategory,
};
