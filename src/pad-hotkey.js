'use strict';
// Вызов лаунчера удержанием Start (ADR 0005): опрос + детектор + включено/пауза. Без Electron; native приходит из loadNative().
// Ничего не бросает: если XInput не загрузился, приложение работает как без него.
const { createPadPoller } = require('./win/pad-poller');
const { createHoldDetector } = require('./win/hold-detector');
const { loadReason } = require('./win/foreground');

// IPC set-pad-hotkey: ровно { enabled: boolean }.
function validatePadHotkeyRequest(req) {
  if (!req || typeof req !== 'object' || Array.isArray(req) || Object.keys(req).length !== 1 || typeof req.enabled !== 'boolean') throw new Error('Неверный запрос');
  return { enabled: req.enabled };
}

function createPadHotkey({ platform = process.platform, loadNative = () => require('./win/xinput'), timers = { setTimeout, clearTimeout }, now = () => performance.now(), onHold, log = () => {} }) {
  let native = platform === 'win32' ? undefined : null; // undefined - ещё не загружали, null - недоступно
  let poller = null;
  let enabled = false;
  let paused = false;
  const detector = createHoldDetector();

  function onSample(slot, t, state) {
    if (detector.sample(slot, t, state) !== 'hold') return;
    try { onHold(); } catch (e) { console.error('Геймпад:', e); }
  }

  // Вызовы XInput перестали возвращаться: до перезапуска приложения считаем недоступным.
  function onFail() {
    native = null;
    poller = null;
    detector.reset();
    log('timeout');
  }

  function load() {
    if (native !== undefined) return;
    native = null;
    try { native = loadNative() || null; } catch (e) { log(loadReason(e)); }
    if (native) poller = createPadPoller({ native, setTimer: timers.setTimeout, clearTimer: timers.clearTimeout, now, onSample, onFail });
  }

  // Каждый новый запуск опроса - с чистым детектором: Start, зажатый в этот момент, ждёт отпускания.
  function sync() {
    if (!poller) return;
    const wanted = enabled && !paused;
    if (wanted === poller.running) return;
    detector.reset();
    if (wanted) poller.start(); else poller.stop();
  }

  return {
    setEnabled(on) { enabled = on === true; if (enabled) load(); sync(); },
    pause() { paused = true; sync(); },
    resume() { paused = false; sync(); },
    get available() { return native === undefined ? null : !!native; },
  };
}

module.exports = { createPadHotkey, validatePadHotkeyRequest };
