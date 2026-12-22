'use strict';
// Расписание опроса слотов XInput (ADR 0005 5.2): чистая логика, native/таймеры/часы внедряются.
// native.getState(slot) -> Promise<{ code, packet, buttons }>; code 0 - геймпад подключён.

const SLOTS = 4;
const STEP_MS = 100;  // подключённые слоты
const PROBE_MS = 750; // одна проверка пустого слота по кругу: каждый из четырёх раз в 3 с
const CALL_TIMEOUT_MS = 2000; // дольше ответ не ждём: слот занят, пока вызов не вернётся
// Зависший вызов держит поток пула libuv (4 потока, общие с fs), поэтому одновременно их не больше двух, включая просроченные.
const MAX_IN_FLIGHT = 2;
const MAX_TIMEOUTS = 3; // таймаутов подряд - опрос выключается насовсем (onFail)

function createPadPoller({ native, setTimer = setTimeout, clearTimer = clearTimeout, now = () => performance.now(), onSample, onFail = () => {} }) {
  const slots = Array.from({ length: SLOTS }, () => ({ connected: false, call: null, packet: null, buttons: 0 }));
  let running = false;
  let generation = 0;     // ответы, пришедшие после stop(), отбрасываются
  let timer = null;
  let nextProbeAt = 0;
  let cursor = 0;
  let probing = false;    // не больше одной проверки пустого слота за раз
  let queue = [];         // ждут свободного места: { index, probe }
  let inFlight = 0;       // вызовы без ответа, включая просроченные; переживает stop/start
  let timeouts = 0;       // подряд; сбрасывает только своевременный ответ
  let failed = false;

  function apply(index, res) {
    const s = slots[index];
    if (!res || res.code !== 0) {
      s.connected = false; s.packet = null; s.buttons = 0;
    } else {
      if (!s.connected || res.packet !== s.packet) s.buttons = res.buttons; // пакет не менялся - состояние то же
      s.connected = true; s.packet = res.packet;
    }
    try { onSample(index, now(), { connected: s.connected, buttons: s.buttons }); } catch (e) { console.error('Геймпад:', e); }
  }

  function poll(index, probe) {
    if (slots[index].call || queue.some((q) => q.index === index)) return; // на слот не больше одного вызова
    if (probe) probing = true;
    queue.push({ index, probe });
    pump();
  }

  function pump() {
    while (running && queue.length && inFlight < MAX_IN_FLIGHT) launch(queue.shift());
  }

  function launch({ index, probe }) {
    const s = slots[index];
    const call = s.call = { startedAt: now(), probe, expired: false };
    inFlight++;
    const gen = generation;
    const done = (res) => {
      s.call = null;
      inFlight--;
      if (!call.expired) { // поздний ответ отбрасываем; probing уже освобождён
        timeouts = 0;
        if (probe) probing = false;
        if (gen === generation) apply(index, res);
      }
      pump();
    };
    let p;
    try { p = native.getState(index); } catch (e) { p = Promise.reject(e); }
    p.then(done, () => done(null));
  }

  function expire(t) {
    slots.forEach((s, i) => {
      const call = s.call;
      if (!call || call.expired || t - call.startedAt < CALL_TIMEOUT_MS) return;
      call.expired = true;
      timeouts++;
      if (call.probe) probing = false;
      if (s.connected) apply(i, null); // ответа нет: считаем отключённым, удержание сбрасывается
    });
    // Все места заняты просроченными - опрос стоит: забываем подключённые, чтобы удержание не «дотянулось» через паузу.
    if (slots.filter((s) => s.call && s.call.expired).length >= MAX_IN_FLIGHT) {
      slots.forEach((s, i) => { if (s.connected) apply(i, null); });
    }
  }

  function fail() {
    failed = true;
    stop();
    try { onFail(); } catch (e) { console.error('Геймпад:', e); }
  }

  function probeNext(t) {
    if (t < nextProbeAt || probing) return;
    nextProbeAt = Math.max(nextProbeAt + PROBE_MS, t); // без накопления сдвига от шага таймера и без пачки после задержки
    const index = cursor;
    cursor = (cursor + 1) % SLOTS;
    if (!slots[index].connected) poll(index, true);
  }

  function tick() {
    if (!running) return;
    expire(now());
    if (timeouts >= MAX_TIMEOUTS) { fail(); return; }
    slots.forEach((s, i) => { if (s.connected) poll(i, false); });
    probeNext(now());
    // Без геймпадов и вызовов в полёте не просыпаемся каждые 100 мс — только к следующей проверке пустого слота.
    const busy = slots.some((s) => s.connected || s.call) || queue.length > 0 || probing;
    const delay = busy ? STEP_MS : Math.max(STEP_MS, Math.ceil(nextProbeAt - now()));
    timer = setTimer(tick, delay);
    if (timer && timer.unref) timer.unref(); // опрос не держит процесс
  }

  function start() {
    if (running || failed) return;
    running = true;
    for (const s of slots) { s.connected = false; s.packet = null; s.buttons = 0; }
    nextProbeAt = now();
    cursor = 0;
    tick();
  }

  function stop() {
    if (!running) return;
    running = false;
    generation++;
    if (queue.some((q) => q.probe)) probing = false;
    queue = [];
    clearTimer(timer);
    timer = null;
  }

  return { start, stop, get running() { return running; } };
}

module.exports = { createPadPoller, STEP_MS, PROBE_MS, CALL_TIMEOUT_MS, MAX_IN_FLIGHT, MAX_TIMEOUTS };
