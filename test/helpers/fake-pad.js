// Поддельные часы с таймерами и поддельный XInput для тестов опроса геймпада.
'use strict';

function createClock() {
  let t = 0, seq = 0;
  const timers = new Map(); // id -> { at, fn }
  const flush = () => new Promise((r) => setImmediate(r)); // дать отработать then() у поддельных промисов
  return {
    now: () => t,
    setTimeout: (fn, ms) => { timers.set(++seq, { at: t + ms, fn }); return seq; },
    clearTimeout: (id) => { timers.delete(id); },
    get pending() { return timers.size; },
    async advance(ms) {
      const end = t + ms;
      await flush();
      for (;;) {
        let next = null;
        for (const [id, x] of timers) if (x.at <= end && (!next || x.at < next[1].at)) next = [id, x];
        if (!next) break;
        timers.delete(next[0]);
        t = next[1].at;
        next[1].fn();
        await flush();
      }
      t = end;
    },
  };
}

// pads[slot] = { buttons, packet } - подключён; нет записи - код 1167.
function createFakeXInput(clock) {
  const pads = {};
  const calls = []; // { slot, t }
  let packet = 0;
  return {
    pads, calls,
    press(slot, buttons) { pads[slot] = { buttons, packet: ++packet }; },
    unplug(slot) { delete pads[slot]; },
    getState(slot) {
      calls.push({ slot, t: clock ? clock.now() : 0 });
      const p = pads[slot];
      return Promise.resolve(p ? { code: 0, packet: p.packet, buttons: p.buttons } : { code: 1167, packet: 0, buttons: 0 });
    },
  };
}

module.exports = { createClock, createFakeXInput };
