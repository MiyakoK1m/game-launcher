// AC46 (docs/specs/search.md): CODE_SIGNING.md описывает запросы к Steam Store, выключатель и файл кеша жанров.
// По умолчанию только предупреждает (документация - задача T1 после QA); STRICT_DOCS=1 (релиз) делает отсутствие ошибкой.
'use strict';
const fs = require('fs');
const path = require('path');
const doc = fs.readFileSync(path.join(__dirname, '..', 'CODE_SIGNING.md'), 'utf8');
const need = [
  ['store.steampowered.com', 'адрес запросов к Steam Store'],
  ['genres-cache.json', 'файл кеша жанров'],
  [/Загружать жанры/i, 'название выключателя в настройках'],
  [/GOG Galaxy/i, 'жанры GOG берутся локально из Galaxy'],
];
const missing = need.filter(([k]) => (typeof k === 'string' ? !doc.includes(k) : !k.test(doc))).map(([, d]) => d);
if (missing.length) {
  console.warn(`⚠ AC46 открыт: в CODE_SIGNING.md нет: ${missing.join('; ')}`);
  if (process.env.STRICT_DOCS === '1') { console.error('✗ AC46 (STRICT_DOCS=1)'); process.exitCode = 1; }
} else console.log('✓ AC46: CODE_SIGNING.md описывает запросы к Steam Store, выключатель и кеш жанров');
