// Обложки приходят из чужих данных (базы GOG Galaxy и её плагинов, каталог Epic, кеш на диске) и попадают в <img src> и CSS url().
// Пропускаем только https: file:, UNC и //host на Windows могли бы отправить NTLM-хэш на чужой SMB.
'use strict';
const MAX_COVER_URL = 2048;

// Нормализованный URL (пробелы и кавычки закодированы) или null.
function safeCoverUrl(value) {
  if (typeof value !== 'string' || value.length > MAX_COVER_URL || !/^https:\/\//i.test(value)) return null;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && u.href.length <= MAX_COVER_URL ? u.href : null;
  } catch { return null; }
}

// Правит записи на месте; негодное поле удаляется - интерфейс покажет заглушку.
function sanitizeCovers(games) {
  for (const g of Array.isArray(games) ? games : []) {
    if (!g || typeof g !== 'object') continue;
    for (const k of ['cover', 'coverFallback']) {
      if (g[k] === undefined) continue;
      const url = safeCoverUrl(g[k]);
      if (url) g[k] = url; else delete g[k];
    }
  }
  return games;
}

module.exports = { safeCoverUrl, sanitizeCovers, MAX_COVER_URL };
