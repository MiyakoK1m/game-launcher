'use strict';
// Удержание Start на геймпаде (ADR 0005 5.3): чистая логика без Electron и koffi.
// На вход - выборки кнопок по слотам с монотонным временем, на выход - одно событие 'hold'.

const { STEP_MS } = require('./pad-poller');

const HOLD_MS = 1500;
const MAX_GAP_MS = 3 * STEP_MS; // между выборками прошло больше (главный поток замер) - что было с кнопкой, неизвестно
const COOLDOWN_MS = 2000; // общий на все слоты: два зажатых геймпада - одно срабатывание
const START = 0x0010;     // XINPUT_GAMEPAD_START
// Прочие цифровые кнопки wButtons: крестовина, Back, нажатия стиков, LB/RB, A/B/X/Y.
// Триггеры и стики - отдельные аналоговые поля XINPUT_STATE, в игре их держат постоянно, поэтому не учитываются.
const OTHER_MASK = 0x000F | 0x0020 | 0x00C0 | 0x0300 | 0xF000;

function createHoldDetector({ holdMs = HOLD_MS, cooldownMs = COOLDOWN_MS, maxGapMs = MAX_GAP_MS } = {}) {
  const slots = new Map(); // slot -> { downAt, armed, fired, lastAt }
  let lastHoldAt = -Infinity;

  function sample(slot, t, { connected, buttons } = {}) {
    if (!connected) { slots.delete(slot); return null; }
    let s = slots.get(slot);
    // armed=false: Start, увиденный впервые уже нажатым, не считается, пока его не отпустят.
    if (!s) slots.set(slot, s = { downAt: null, armed: false, fired: false, lastAt: t });
    if (t - s.lastAt > maxGapMs) s.downAt = null; // непрерывность удержания через паузу не засчитываем
    s.lastAt = t;
    if (!(buttons & START)) { s.downAt = null; s.armed = true; s.fired = false; return null; }
    if (buttons & OTHER_MASK) { s.downAt = null; s.armed = false; return null; } // сочетание: ждём отпускания Start
    if (!s.armed || s.fired) return null;
    if (s.downAt === null) s.downAt = t;
    if (t - s.downAt < holdMs) return null;
    s.fired = true; // и во время cooldown: это удержание проглочено
    if (t - lastHoldAt < cooldownMs) return null;
    lastHoldAt = t;
    return 'hold';
  }

  function reset(slot) {
    if (slot === undefined) slots.clear(); else slots.delete(slot);
  }

  return { sample, reset };
}

module.exports = { createHoldDetector, HOLD_MS, COOLDOWN_MS, MAX_GAP_MS, START, OTHER_MASK };
