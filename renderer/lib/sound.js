// Звуки интерфейса: синтез Web Audio, без файлов. Спецификация: docs/specs/sounds.md.
// UMD: в браузере глобальный GLSound, в Node - require() (чистые части: уровень, приоритет, разница снимков, описание и рендер звуков).
// Ни одна функция движка не бросает исключений: ошибка звука не должна ломать ввод.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(root);
  else root.GLSound = factory(root);
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  const KEY = 'soundLevel';
  const LEVELS = ['off', 'low', 'mid', 'high'];
  const LABELS = { off: 'выключены', low: 'тихо', mid: 'средне', high: 'громко' };
  const GAIN = { off: 0, low: 0.25, mid: 0.5, high: 1 };
  const PRIORITY = ['error', 'launch', 'done', 'on', 'open', 'back', 'tab', 'select', 'key', 'move']; // важные раньше

  // Ноты: f - частота, t - начало, d - длительность (с), a - пик на «Громко» (предел -9 dBFS = 0.355 с учётом наложений).
  const C5 = 523.25; const Eb4 = 311.13; const B3 = 246.94; const E5 = 659.26; const G5 = 783.99; const A5 = 880; const C6 = 1046.5;
  const note = (f, t, d, a, type = 'sine') => ({ f, t, d, a, type });
  const SOUNDS = {
    move: [note(E5, 0, 0.045, 0.07)],
    key: [note(A5, 0, 0.03, 0.045)],
    tab: [note(G5, 0, 0.07, 0.16, 'triangle')],
    select: [note(C6, 0, 0.08, 0.18)],
    on: [note(G5, 0, 0.07, 0.2), note(C6, 0.055, 0.075, 0.2)],
    open: [note(C5, 0, 0.07, 0.22), note(G5, 0.055, 0.075, 0.22)],
    back: [note(G5, 0, 0.07, 0.15), note(C5, 0.055, 0.075, 0.15)],
    launch: [note(C5, 0, 0.18, 0.17), note(G5, 0.09, 0.22, 0.17), note(C6, 0.18, 0.32, 0.17)],
    done: [note(E5, 0, 0.2, 0.18), note(C6, 0.1, 0.25, 0.18)],
    error: [note(Eb4, 0, 0.15, 0.2, 'triangle'), note(B3, 0.12, 0.18, 0.2, 'triangle')],
  };
  const ATTACK = 0.004;

  const parseLevel = (raw) => (LEVELS.includes(raw) ? raw : 'mid');
  const nextLevel = (l) => LEVELS[(LEVELS.indexOf(parseLevel(l)) + 1) % LEVELS.length];
  const pickSound = (names) => PRIORITY.find((n) => names.includes(n)) || null;

  // Снимки Big Picture до и после ввода: { depth, screen, section, q, filters, focus } или null (режим не активен).
  function soundForChange(a, b) {
    if (!a || !b) return null; // вход и выход озвучивают bpEnter / bpExit
    if (b.depth !== a.depth) return b.depth > a.depth ? 'open' : 'back';
    if (b.screen !== a.screen) return 'open';
    // значение важнее зоны: клик по чипу или ввод с клавиатуры меняют и то и другое
    if (b.q !== a.q) return 'key';
    if (b.filters !== a.filters) return 'select';
    if (b.section !== a.section) return 'tab';
    return b.focus !== a.focus ? 'move' : null;
  }

  // Ставит звук в произвольный AudioContext / OfflineAudioContext; возвращает длительность в секундах.
  function render(ctx, name, { level = 'high', at = ctx.currentTime, soft = false } = {}) {
    const notes = SOUNDS[name];
    const gain = GAIN[parseLevel(level)] * (soft ? 0.5 : 1);
    if (!notes || !gain) return 0;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 4000;
    lp.Q.value = 0; // без подъёма у частоты среза
    lp.connect(ctx.destination);
    let end = 0;
    for (const n of notes) {
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      const from = at + n.t;
      const to = from + n.d;
      osc.type = n.type;
      osc.frequency.value = n.f;
      // от нуля до нуля: без щелчков на концах
      env.gain.value = 0;
      env.gain.setValueAtTime(0, from);
      env.gain.linearRampToValueAtTime(n.a * gain, from + ATTACK);
      env.gain.exponentialRampToValueAtTime(n.a * gain * 0.01, to - 0.004);
      env.gain.linearRampToValueAtTime(0, to);
      osc.connect(env);
      env.connect(lp);
      osc.start(from);
      osc.stop(to);
      end = Math.max(end, n.t + n.d);
    }
    return end;
  }

  /* ---------- движок ---------- */

  const GAP_MS = 60; // move и key не чаще
  const IDLE_MS = 5000; // тишина, после которой устройство освобождается
  const LATE_MS = 250; // дольше просыпались - звук уже не к месту

  let level = null;
  let ctx = null;
  let sleeping = false;
  let pending = [];
  let timer = 0;
  let idle = 0;
  let waiting = null; // звук, который ждёт пробуждения контекста: { name, soft, asked }
  const lastAt = {};
  const clock = () => root.performance.now(); // не зависит от перевода системных часов

  function getLevel() {
    if (level === null) {
      try { level = parseLevel(root.localStorage.getItem(KEY)); } catch { level = 'mid'; }
    }
    return level;
  }

  function setLevel(v) {
    level = parseLevel(v);
    try { root.localStorage.setItem(KEY, level); } catch { /* действует до закрытия */ }
    pending = [];
    play('select'); // образец; при «off» тишина
    return level;
  }

  // Собирает запросы одного действия: прозвучит только самый важный.
  function play(name, opts) {
    try {
      if (getLevel() === 'off' || !SOUNDS[name]) return;
      pending.push({ name, repeat: !!(opts && opts.repeat) });
      if (!timer) timer = setTimeout(flush, 0);
    } catch { /* звук не обязателен */ }
  }

  function flush() {
    timer = 0;
    const batch = pending;
    pending = [];
    try {
      const name = pickSound(batch.map((x) => x.name));
      if (!name || getLevel() === 'off' || !root.document.hasFocus()) return; // поверх игры молчим
      const now = clock();
      if (name === 'move' || name === 'key') {
        if (now - (lastAt[name] ?? -Infinity) < GAP_MS) return;
        lastAt[name] = now;
      }
      emit(name, name === 'move' && batch.some((x) => x.name === name && x.repeat));
    } catch { /* нет устройства, ошибка Web Audio: тишина */ }
  }

  function emit(name, soft) {
    if (!ctx) {
      const AC = root.AudioContext || root.webkitAudioContext;
      if (!AC) return;
      ctx = new AC();
    }
    if (ctx.state === 'running' && !sleeping && !waiting) { start(name, soft); return; }
    // Контекст просыпается: ждёт один звук, самый важный из запрошенных, а при равных последний.
    const first = !waiting;
    if (first || pickSound([waiting.name, name]) === name) waiting = { name, soft, asked: clock() };
    if (!first) return;
    sleeping = false;
    clearTimeout(idle);
    ctx.resume().then(() => {
      const w = waiting;
      waiting = null;
      if (clock() - w.asked <= LATE_MS) start(w.name, w.soft); else arm(0);
    }).catch(() => { waiting = null; });
  }

  function start(name, soft) {
    try {
      arm(render(ctx, name, { level: getLevel(), soft }));
      if (api.onPlay) api.onPlay(name, { soft });
    } catch { /* тишина */ }
  }

  // Сон через IDLE_MS после последнего звука, в том числе пропущенного.
  function arm(sec) {
    clearTimeout(idle);
    idle = setTimeout(sleep, IDLE_MS + sec * 1000);
  }

  function sleep() {
    sleeping = true;
    try { ctx.suspend().catch(() => {}); } catch { /* ignore */ }
  }

  const api = {
    LEVELS, LABELS, PRIORITY, SOUNDS,
    parseLevel, nextLevel, pickSound, soundForChange, render,
    level: getLevel, setLevel, play,
    onPlay: null, // хук для тестов: имя реально проигранного звука
  };
  return api;
});
