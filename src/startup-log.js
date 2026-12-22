'use strict';
// Журнал старта при --autostart (ADR 0003 5.4): почему окно получило или не получило фокус и увидел ли renderer геймпад.
// В файл попадают только коды событий из белого списка, числа, булевы и несколько фиксированных слов - без путей, имён и id устройств.
const fs = require('fs');
const path = require('path');

const MAX_BYTES = 16 * 1024;
const WINDOW_MS = 120 * 1000;

// Команды автомата окна (src/window-policy.js) пишутся как 'cmd:<имя>'.
const COMMANDS = ['fullscreen', 'show', 'focus', 'restore', 'minimize', 'topmost', 'bringToFront', 'flashFrame', 'enterBigPicture', 'timer', 'cancelTimer', 'gameState'];
const RENDERER_CODES = ['gamepad-connected', 'first-poll'];
const CODES = new Set(['start', 'ready-to-show', 'show', 'focus', 'blur', 'force', 'check', 'xinput', ...RENDERER_CODES, ...COMMANDS.map((c) => 'cmd:' + c)]);
const KEYS = new Set(['value', 'force', 'ms', 'ok', 'step', 'error', 'reason', 'winFocused', 'wcFocused', 'foreground', 'mapping', 'hasFocus', 'visible']);
const WORDS = new Set(['standard', 'unavailable', 'input', 'set', 'done', 'throttled', 'MODULE_NOT_FOUND', 'ERR_DLOPEN_FAILED', 'not_found', 'dlopen', 'other', 'timeout']);
const RENDERER_KEYS = new Set(['mapping', 'hasFocus', 'visible']);

const okValue = (v) => typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && WORDS.has(v));

// Проверка сообщения renderer (IPC log-startup): код и ключи из белого списка, значения - boolean, число или 'standard'.
function sanitizeRendererEvent(code, data) {
  if (!RENDERER_CODES.includes(code)) return null;
  if (data === undefined) return { code, data: {} };
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const clean = {};
  for (const k of Object.keys(data)) {
    const v = data[k];
    if (!RENDERER_KEYS.has(k) || !okValue(v) || (typeof v === 'string' && v !== 'standard')) return null;
    clean[k] = v;
  }
  return { code, data: clean };
}

// enabled=false (запуск не при входе в Windows) - ничего не пишется и файл не трогается.
// Файл перезаписывается первой же строкой. Ошибки записи глотаются: журнал не должен мешать запуску.
function createStartupLog({ enabled, file, now = () => performance.now(), fsApi = fs } = {}) {
  const startedAt = enabled ? now() : 0;
  let bytes = 0;
  let closed = !enabled;
  const seen = new Set(); // коды renderer: каждый один раз за запуск, чтобы поток IPC не вытеснил события main
  const active = () => !closed && now() - startedAt <= WINDOW_MS;

  function log(code, data = {}) {
    if (!active() || !CODES.has(code) || seen.has(code)) return false;
    let line = `+${Math.max(0, Math.round(now() - startedAt))} ${code}`;
    for (const k of Object.keys(data)) if (KEYS.has(k) && okValue(data[k])) line += ` ${k}=${data[k]}`;
    line += '\n';
    const size = Buffer.byteLength(line);
    if (bytes + size > MAX_BYTES) { closed = true; return false; }
    try {
      const target = typeof file === 'function' ? file() : file;
      if (!bytes) { fsApi.mkdirSync(path.dirname(target), { recursive: true }); fsApi.writeFileSync(target, line); }
      else fsApi.appendFileSync(target, line);
    } catch { closed = true; return false; }
    bytes += size;
    if (RENDERER_CODES.includes(code)) seen.add(code);
    return true;
  }

  return { log, active };
}

module.exports = { createStartupLog, sanitizeRendererEvent, MAX_BYTES, WINDOW_MS };
