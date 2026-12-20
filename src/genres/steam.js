// Загрузка жанров одной игры из публичного Steam Store API (только из main).
// Передаётся один номер игры: без языка, ключа, SteamID и cookies. Описания (description) не сохраняются.
'use strict';

const BASE_URL = 'https://store.steampowered.com/api/appdetails';
const APPID_RE = /^\d{1,10}$/;
const ID_RE = /^\d{1,6}$/;
const MAX_BODY = 256 * 1024;
const MAX_IDS = 20;
const TIMEOUT_MS = 15000;

// kind: 'rate' (429/403), 'net' (сеть, таймаут, 4xx/5xx, редирект, плохой ответ), 'abort' (отмена нами).
// retryAfterMs — только для 'rate': значение заголовка Retry-After в миллисекундах (если сервер его прислал).
class GenreFetchError extends Error {
  constructor(kind, message, retryAfterMs) {
    super(message); this.name = 'GenreFetchError'; this.kind = kind;
    if (Number.isFinite(retryAfterMs) && retryAfterMs > 0) this.retryAfterMs = retryAfterMs;
  }
}

const MAX_RETRY_AFTER_MS = 24 * 3600 * 1000;

// Retry-After: целое число секунд или HTTP-дата -> миллисекунды от now (0 — нет/некорректно/в прошлом).
function parseRetryAfter(value, now = Date.now()) {
  if (typeof value !== 'string') return 0;
  const v = value.trim();
  let ms;
  if (/^\d{1,9}$/.test(v)) ms = Number(v) * 1000;
  else if (v.length <= 64 && /[A-Za-z]/.test(v)) { const t = Date.parse(v); ms = Number.isFinite(t) ? t - now : 0; } else return 0;
  return ms > 0 ? Math.min(ms, MAX_RETRY_AFTER_MS) : 0;
}

// Версия приложения -> безопасное значение User-Agent: GameLauncher/<версия>.
function buildUserAgent(version) {
  const v = typeof version === 'string' && /^[\w.+-]{1,32}$/.test(version) ? version : '';
  return v ? `GameLauncher/${v}` : 'GameLauncher';
}

function buildUrl(appid) {
  const id = String(appid);
  if (!APPID_RE.test(id)) throw new TypeError('Неверный номер игры Steam');
  return `${BASE_URL}?appids=${id}&filters=genres,categories`;
}

// Читает тело не больше MAX_BODY байт; при превышении обрывает поток.
async function readLimited(res, signal) {
  const len = Number(res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-length') : NaN);
  if (Number.isFinite(len) && len > MAX_BODY) { try { await res.body?.cancel?.(); } catch { /* ignore */ } throw new GenreFetchError('net', 'Ответ слишком большой'); }
  if (!res.body || typeof res.body.getReader !== 'function') {
    const t = await res.text();
    if (Buffer.byteLength(t) > MAX_BODY) throw new GenreFetchError('net', 'Ответ слишком большой');
    return t;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      if (signal && signal.aborted) throw new GenreFetchError('abort', 'Отменено');
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY) { try { await reader.cancel(); } catch { /* ignore */ } throw new GenreFetchError('net', 'Ответ слишком большой'); }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
  } finally { try { reader.releaseLock(); } catch { /* ignore */ } }
  return Buffer.concat(chunks).toString('utf8');
}

function pickIds(arr, asNumber) {
  const out = [];
  if (!Array.isArray(arr)) return out;
  for (const x of arr.slice(0, MAX_IDS)) {
    const raw = x && typeof x === 'object' ? x.id : undefined;
    const s = typeof raw === 'number' && Number.isInteger(raw) ? String(raw) : raw;
    if (typeof s === 'string' && ID_RE.test(s)) out.push(asNumber ? Number(s) : s);
  }
  return out;
}

// Проверка формы ответа -> { g: ['1','2'], c: [1, 9] } | { miss: true }; иначе GenreFetchError('net').
function parseResponse(text, appid) {
  let json;
  try { json = JSON.parse(text); } catch { throw new GenreFetchError('net', 'Некорректный ответ'); }
  const entry = json && typeof json === 'object' && !Array.isArray(json) && Object.prototype.hasOwnProperty.call(json, appid) ? json[appid] : null;
  if (!entry || typeof entry !== 'object' || typeof entry.success !== 'boolean') throw new GenreFetchError('net', 'Некорректный ответ');
  if (!entry.success) return { miss: true };
  const data = entry.data;
  if (Array.isArray(data)) return { g: [], c: [] }; // Steam отдаёт [] когда данных нет
  if (!data || typeof data !== 'object') throw new GenreFetchError('net', 'Некорректный ответ');
  return { g: pickIds(data.genres, false), c: pickIds(data.categories, true) };
}

async function fetchAppGenres(appid, { fetch: fetchFn = globalThis.fetch, signal, timeoutMs = TIMEOUT_MS, appVersion, now = Date.now } = {}) {
  const id = String(appid);
  const url = buildUrl(id);
  if (signal && signal.aborted) throw new GenreFetchError('abort', 'Отменено');
  const ac = new AbortController();
  let timedOut = false;
  const onAbort = () => ac.abort();
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => { timedOut = true; ac.abort(); }, timeoutMs);
  try {
    let res;
    try {
      res = await fetchFn(url, { redirect: 'error', credentials: 'omit', signal: ac.signal, headers: { Accept: 'application/json', 'User-Agent': buildUserAgent(appVersion) } });
    } catch (e) {
      if (e instanceof GenreFetchError) throw e;
      if (signal && signal.aborted) throw new GenreFetchError('abort', 'Отменено');
      throw new GenreFetchError('net', timedOut ? 'Таймаут' : 'Сеть недоступна');
    }
    if (res.status === 429 || res.status === 403) {
      const ra = res.headers && typeof res.headers.get === 'function' ? parseRetryAfter(res.headers.get('retry-after'), now()) : 0;
      throw new GenreFetchError('rate', `HTTP ${res.status}`, ra);
    }
    if (!res.ok) throw new GenreFetchError('net', `HTTP ${res.status}`);
    let text;
    try { text = await readLimited(res, ac.signal); } catch (e) {
      if (e instanceof GenreFetchError) throw e;
      if (signal && signal.aborted) throw new GenreFetchError('abort', 'Отменено');
      throw new GenreFetchError('net', timedOut ? 'Таймаут' : 'Ошибка чтения ответа');
    }
    return parseResponse(text, id);
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

// Строгая проверка запроса set-genre-fetch: обычный объект ровно с одним булевым полем enabled.
function validateFetchRequest(req) {
  if (!req || typeof req !== 'object' || Array.isArray(req) || Object.getPrototypeOf(req) !== Object.prototype) throw new Error('Неверный запрос настройки жанров');
  const keys = Object.keys(req);
  if (keys.length !== 1 || keys[0] !== 'enabled') throw new Error('Неверный запрос настройки жанров');
  if (typeof req.enabled !== 'boolean') throw new Error('Параметр enabled должен быть true/false');
  return { enabled: req.enabled };
}

module.exports = { parseRetryAfter, buildUserAgent, validateFetchRequest, fetchAppGenres, buildUrl, parseResponse, GenreFetchError, APPID_RE, MAX_BODY, BASE_URL };
