// Ожидающие установки (спека install-games, IN-8..IN-10). Только в памяти, без Electron: часы и таймер внедряются.
'use strict';
const { norm } = require('./library');

const WAIT_MS = 6 * 60 * 60 * 1000;   // сколько ждём установки после действия «Установить»
const FOCUS_GAP_MS = 60 * 1000;       // при возврате фокуса сканируем не чаще
const INTERVAL_MS = 5 * 60 * 1000;    // пока окно видимо

// Номер игры из Galaxy после установки меняется, поэтому сравниваем по платформе и нормализованному названию.
const watchKey = (g) => `${g.platform}:${norm(g.title)}`;

// scan() - фоновый скан (результат приходит в update); isVisible() - окно на экране; onInstalled(titles) - стали установленными.
function createInstallWatch({ scan, isVisible, onInstalled, now = Date.now, setTimer = setInterval, clearTimer = clearInterval }) {
  const requested = new Map();  // ключ -> срок ожидания
  let downloading = new Set();  // ключи игр со статусом «Скачивается» в последней библиотеке
  let timer = null;
  let lastScanAt = null;
  let stopped = false;

  function hasPending() {
    for (const [key, until] of requested) if (now() >= until) requested.delete(key);
    return requested.size > 0 || downloading.size > 0;
  }
  function syncTimer() {
    const want = !stopped && hasPending();
    if (want && !timer) {
      timer = setTimer(tick, INTERVAL_MS);
      if (timer && timer.unref) timer.unref();
    } else if (!want && timer) { clearTimer(timer); timer = null; }
  }
  function startScan() {
    lastScanAt = now();
    scan();
  }
  function tick() {
    syncTimer(); // срок ожидания мог истечь
    if (timer && isVisible()) startScan();
  }

  return {
    hasPending,
    expect(game) {
      requested.set(watchKey(game), now() + WAIT_MS);
      syncTimer();
    },
    focus() {
      if (stopped || !hasPending()) { syncTimer(); return; }
      const since = lastScanAt === null ? Infinity : now() - lastScanAt;
      if (since >= 0 && since < FOCUS_GAP_MS) return;
      startScan();
    },
    // Каждый новый результат сканирования.
    update(library) {
      const games = library && Array.isArray(library.games) ? library.games.filter(Boolean) : []; // кеш с диска может быть повреждён
      lastScanAt = now();
      hasPending(); // убрать просроченные до сравнения
      const done = new Map(); // ключ -> название
      for (const g of games) {
        if (!g.installed) continue;
        const key = watchKey(g);
        if (requested.has(key) || downloading.has(key)) done.set(key, g.title);
      }
      for (const key of done.keys()) requested.delete(key);
      downloading = new Set(games.filter((g) => g.downloading && !g.installed).map(watchKey));
      syncTimer();
      if (done.size) onInstalled([...done.values()]);
    },
    stop() {
      stopped = true;
      syncTimer();
    },
  };
}

module.exports = { createInstallWatch, WAIT_MS, FOCUS_GAP_MS, INTERVAL_MS };
