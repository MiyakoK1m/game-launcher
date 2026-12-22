'use strict';
// Сделать наше окно активным (ADR 0003 5.1): после синтезированного нажатия Windows разрешает SetForegroundWindow.
// Чистая логика без Electron и koffi: системные вызовы приходят из loadNative() и в тестах подменяются.
// Ничего не бросает: если библиотека не загрузилась или вызов упал, приложение работает как без неё.

const MIN_INTERVAL_MS = 500; // защита от циклов

const errorText = (e) => String((e && (e.code || e.message)) || e);

// Почему не загрузилась библиотека: только фиксированные слова для журнала (без текста ошибки и путей).
// koffi при отсутствии бинарника бросает либо MODULE_NOT_FOUND, либо ошибку без code.
function loadReason(e) {
  const code = e && e.code;
  if (code === 'ERR_DLOPEN_FAILED') return 'dlopen';
  if (code === 'MODULE_NOT_FOUND' || /Cannot find the native Koffi module/.test(String(e && e.message))) return 'not_found';
  return 'other';
}

function createForeground({ platform = process.platform, loadNative = () => require('./user32'), now = () => performance.now() } = {}) {
  let native;          // undefined - ещё не загружали, null - недоступно
  let loadError;
  let reason;            // только если загрузка бросила исключение
  let lastForceAt = -Infinity;

  function load() {
    if (native !== undefined) return native;
    native = null;
    if (platform !== 'win32') return native;
    try { native = loadNative() || null; } catch (e) { loadError = errorText(e); reason = loadReason(e); }
    return native;
  }

  // step: 'unavailable' | 'throttled' | 'input' (нажатие не прошло) | 'set' (Windows не отдал передний план) | 'done'
  function force(hwnd) {
    if (!load()) return { ok: false, step: 'unavailable', error: loadError, ...(reason && { reason }) };
    if (typeof hwnd !== 'bigint' || hwnd === 0n) return { ok: false, step: 'set', error: 'bad hwnd' };
    const t = now();
    if (t - lastForceAt < MIN_INTERVAL_MS) return { ok: false, step: 'throttled' };
    lastForceAt = t;
    let step = 'input';
    try {
      const sent = native.sendDummyKey();
      step = 'set';
      if (native.setForeground(hwnd)) return { ok: true, step: 'done' };
      return { ok: false, step: sent === 2 ? 'set' : 'input' };
    } catch (e) {
      return { ok: false, step, error: errorText(e) };
    }
  }

  // Для журнала: активно ли наше окно. null - узнать нечем.
  function isForeground(hwnd) {
    if (!load()) return null;
    try { return native.getForeground() === hwnd; } catch { return null; }
  }

  return { get available() { return !!load(); }, force, isForeground };
}

module.exports = { createForeground, loadReason, MIN_INTERVAL_MS };
