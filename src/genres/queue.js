// Фоновая очередь загрузки жанров Steam. Чистая логика: fetch, кеш, таймеры и часы внедряются.
//   - 1 запрос за раз, старты не чаще 1 раза в 3 с;
//   - 429/403: пауза = max(Retry-After, бэкофф 5→10→20 мин; 30 достижимо только при maxFailures>3), но не больше 60 мин; 3 неудачи подряд (любого рода) — стоп до перезапуска/cancel();
//   - пауза переживает cancel()/повторный start() (выключение и включение её не сбрасывают); onRateUntil(ts) сообщает время её окончания;
//   - cancel() немедленно отменяет запросы (AbortController) и очищает очередь;
//   - onBatch(appids) вызывается пачками (по batchSize результатов, по таймеру batchMs, при паузе/остановке/конце).
'use strict';

const DEFAULTS = {
  concurrency: 1,
  intervalMs: 3000,
  pauseMs: 5 * 60 * 1000,
  maxBackoffMs: 30 * 60 * 1000, // потолок собственного бэкоффа
  maxPauseMs: 60 * 60 * 1000,   // потолок любой паузы (с учётом Retry-After)
  maxFailures: 3,
  batchSize: 25,
  batchMs: 10000,
};

function createQueue(opts) {
  const o = { ...DEFAULTS, ...opts };
  const {
    fetchOne,                 // async (appid, { signal }) -> { g, c } | { miss: true }; ошибки с .kind: 'rate' | 'net' | 'abort'
    store = () => {},         // (appid, result) -> void (кеш)
    flush = () => {},         // () -> void (запись кеша на диск)
    onBatch = () => {},       // (appids[]) -> void
    onProgress = () => {},    // (progress) -> void
    onRateUntil = () => {},   // (timestampMs) -> void: время окончания паузы после 429/403 (для сохранения на диск)
    now = Date.now,
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = (h) => clearTimeout(h),
  } = o;

  let gen = 0;               // поколение: результаты отменённых запросов игнорируются
  let ac = null;
  let pending = [];
  let queued = new Set();    // appid в pending или в полёте (без дублей в одном запуске)
  let active = 0;
  let done = 0;
  let total = 0;
  let nextStart = 0;
  let pausedUntil = 0;
  let paused = false;
  let stopped = false;
  let error = null;          // 'rate' | 'net' | null
  let fails = 0;             // подряд неудач
  let rateStreak = 0;        // подряд ответов 429/403 (для удвоения паузы)
  let off = true;            // очередь выключена/не запускалась
  let finished = false;
  let wake = null;
  let changed = [];
  let lastBatch = now();

  const state = () => {
    if (off) return 'off';
    if (stopped) return error === 'net' ? 'offline' : 'paused';
    if (paused) return 'paused';
    if (finished) return 'done';
    return pending.length || active ? 'running' : 'idle';
  };
  const progress = () => ({ state: state(), done, total, paused, stopped, error });
  const emit = () => { try { onProgress(progress()); } catch { /* слушатель не должен ломать очередь */ } };

  function clearWake() { if (wake !== null) { clearTimer(wake); wake = null; } }
  function schedule(ms) { clearWake(); wake = setTimer(() => { wake = null; pump(); }, Math.max(0, ms)); }

  function flushBatch() {
    lastBatch = now();
    if (!changed.length) return;
    const list = changed; changed = [];
    try { flush(); } catch { /* ошибка записи кеша не фатальна */ }
    try { onBatch(list); } catch { /* ignore */ }
  }

  function stop(kind) {
    stopped = true; paused = false; error = kind; pending = []; queued = new Set(); clearWake();
    flushBatch(); emit();
  }

  function pump() {
    if (off || stopped) return;
    clearWake();
    if (pausedUntil > now()) { if (!paused) { paused = true; emit(); } schedule(pausedUntil - now()); return; }
    if (paused) { paused = false; emit(); }
    while (active < o.concurrency && pending.length) {
      const wait = nextStart - now();
      if (wait > 0) { schedule(wait); return; }
      launch(pending.shift());
    }
    if (!pending.length && !active && !finished) { finished = true; flushBatch(); emit(); }
  }

  function launch(appid) {
    active++;
    nextStart = now() + o.intervalMs;
    const myGen = gen;
    const signal = ac.signal;
    let p;
    try { p = Promise.resolve(fetchOne(appid, { signal })); } catch (e) { p = Promise.reject(e); }
    p.then((result) => {
      if (myGen !== gen) return;
      active--; fails = 0; rateStreak = 0;
      try { store(appid, result); changed.push(appid); done++; } catch { /* не записали — повторим в следующий запуск */ }
      if (changed.length >= o.batchSize || now() - lastBatch >= o.batchMs) flushBatch();
      emit(); pump();
    }, (err) => {
      if (myGen !== gen) return;
      active--;
      if (stopped) return;
      const kind = err && err.kind;
      if (kind === 'abort') { pump(); return; }
      fails++;
      if (kind === 'rate') {
        rateStreak++;
        pending.unshift(appid); // этот запрос повторим после паузы
        const backoff = Math.min(o.pauseMs * 2 ** (rateStreak - 1), o.maxBackoffMs);
        const ra = err && Number.isFinite(err.retryAfterMs) && err.retryAfterMs > 0 ? err.retryAfterMs : 0;
        pausedUntil = Math.max(pausedUntil, now() + Math.min(Math.max(ra, backoff), o.maxPauseMs));
        try { onRateUntil(pausedUntil); } catch { /* не критично */ }
        if (fails >= o.maxFailures) { stop('rate'); return; }
        paused = true; flushBatch(); emit(); pump();
        return;
      }
      queued.delete(appid); // сеть/плохой ответ: пропускаем, в кеш не пишем, повтор при следующем запуске
      if (fails >= o.maxFailures) { stop('net'); return; }
      emit(); pump();
    });
  }

  return {
    // Добавляет appid в очередь. Возвращает число добавленных. После остановки по неудачам — игнорируется до cancel()/нового запуска приложения.
    start(appids) {
      if (stopped) return 0;
      if (off) {
        off = false; gen++; ac = new AbortController();
        pending = []; queued = new Set(); done = 0; total = 0; finished = false; fails = 0; rateStreak = 0; paused = false; error = null; nextStart = 0; // pausedUntil не сбрасываем: пауза после 429 действует и после выключения/включения
      } else if (finished) { finished = false; done = 0; total = 0; queued = new Set(); }
      let added = 0;
      for (const id of appids || []) {
        const s = String(id);
        if (queued.has(s)) continue;
        queued.add(s); pending.push(s); total++; added++;
      }
      if (!added && !active && !pending.length) { finished = true; }
      emit(); pump();
      return added;
    },
    // Немедленная отмена: запросы прерываются, очередь пуста, состояние 'off'.
    cancel() {
      const wasOff = off;
      gen++;
      if (ac) { try { ac.abort(); } catch { /* ignore */ } ac = null; }
      clearWake();
      flushBatch();
      pending = []; queued = new Set(); active = 0; done = 0; total = 0;
      paused = false; stopped = false; error = null; finished = false; off = true; fails = 0; rateStreak = 0; // pausedUntil остаётся
      if (!wasOff) emit();
    },
    // Восстановление паузы (например, из кеша после перезапуска): только продлевает, не сокращает.
    setPausedUntil(ts) { if (Number.isFinite(ts) && ts > pausedUntil) pausedUntil = ts; },
    getPausedUntil: () => pausedUntil,
    getProgress: progress,
    flush: flushBatch,
  };
}

module.exports = { createQueue, DEFAULTS };
