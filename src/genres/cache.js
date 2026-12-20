// Кеш жанров Steam: genres-cache.json { v: 1, steam: { "570": { t, g, c } | { t, miss: true } } }.
// Хранит сырые id Steam; TTL 30 дней; при чтении мусор отбрасывается; запись атомарная.
'use strict';
const fs = require('fs');
const path = require('path');
const { APPID_RE } = require('./steam');

const TTL_MS = 30 * 24 * 3600 * 1000;
const MAX_IDS = 20;
const MAX_FILE_BYTES = 8 * 1024 * 1024; // файл больше — считаем пустым
const MAX_ENTRIES = 100000;
const MAX_RATE_MS = 60 * 60 * 1000 + 60 * 1000; // rateUntil дальше часа (с запасом) — мусор

// Атомарная запись: tmp `${file}.${pid}.tmp` + fsync + rename; при ошибке tmp удаляется.
function writeFileAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'w');
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
    fs.closeSync(fd); fd = null;
    fs.renameSync(tmp, filePath);
  } catch (e) {
    if (fd !== null) { try { fs.closeSync(fd); } catch { /* ignore */ } }
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw e;
  }
}

// Удаляет остатки наших временных файлов (после аварийного завершения). Только известные имена: <файл>.json.<pid>.tmp.
const STALE_TMP_RE = /^(settings|library-cache|epic-catalog|ui-state|genres-cache)\.json\.\d+\.tmp$/;
function cleanStaleTmp(dir) {
  let n = 0;
  let names;
  try { names = fs.readdirSync(dir); } catch { return 0; }
  for (const name of names) {
    if (!STALE_TMP_RE.test(name)) continue;
    try { fs.unlinkSync(path.join(dir, name)); n++; } catch { /* ignore */ }
  }
  return n;
}

const cleanIds = (v) => {
  if (!Array.isArray(v) || v.length > MAX_IDS) return null;
  const out = [];
  for (const x of v) {
    const n = typeof x === 'string' && /^\d{1,6}$/.test(x) ? Number(x) : x;
    if (!Number.isInteger(n) || n < 0 || n > 999999) return null;
    out.push(n);
  }
  return out;
};

// Возвращает нормализованную запись или null.
function validEntry(e, now, ttl) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return null;
  if (typeof e.t !== 'number' || !Number.isFinite(e.t) || e.t > now + 24 * 3600 * 1000 || now - e.t > ttl) return null;
  if (e.miss === true) return { t: e.t, miss: true };
  const g = cleanIds(e.g); const c = cleanIds(e.c);
  return g && c ? { t: e.t, g, c } : null;
}

class GenreCache {
  constructor(filePath, { now = Date.now, ttl = TTL_MS } = {}) {
    this.filePath = filePath; this.now = now; this.ttl = ttl;
    this.steam = Object.create(null);
    this.size = 0;
    this.rateUntil = 0; // время окончания паузы после 429/403 (мс); 0 — паузы нет
    this.dirty = false;
  }
  load() {
    this.steam = Object.create(null); this.size = 0; this.rateUntil = 0;
    let raw;
    try {
      if (fs.statSync(this.filePath).size > MAX_FILE_BYTES) return this;
      raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
    } catch { return this; }
    if (!raw || typeof raw !== 'object' || raw.v !== 1 || !raw.steam || typeof raw.steam !== 'object' || Array.isArray(raw.steam)) return this;
    const t = this.now();
    if (typeof raw.rateUntil === 'number' && Number.isFinite(raw.rateUntil) && raw.rateUntil > t && raw.rateUntil <= t + MAX_RATE_MS) this.rateUntil = raw.rateUntil;
    for (const [id, e] of Object.entries(raw.steam)) {
      if (this.size >= MAX_ENTRIES) break;
      if (!APPID_RE.test(id)) continue;
      const v = validEntry(e, t, this.ttl);
      if (v) { this.steam[id] = v; this.size++; }
    }
    return this;
  }
  setRateUntil(ts) {
    const v = Number.isFinite(ts) && ts > this.now() ? Math.min(ts, this.now() + MAX_RATE_MS) : 0;
    if (v !== this.rateUntil) { this.rateUntil = v; this.dirty = true; }
  }
  // Свежая запись или null.
  get(appid) {
    const id = String(appid);
    const e = Object.prototype.hasOwnProperty.call(this.steam, id) ? this.steam[id] : null;
    return e && validEntry(e, this.now(), this.ttl) ? e : null;
  }
  has(appid) { return !!this.get(appid); }
  // result: { g, c } | { miss: true } (результат fetchAppGenres)
  set(appid, result) {
    const id = String(appid);
    if (!APPID_RE.test(id)) return false;
    const e = validEntry(result && result.miss ? { t: this.now(), miss: true } : { t: this.now(), g: result && result.g, c: result && result.c }, this.now(), this.ttl);
    if (!e) return false;
    if (!Object.prototype.hasOwnProperty.call(this.steam, id)) {
      if (this.size >= MAX_ENTRIES) return false;
      this.size++;
    }
    this.steam[id] = e; this.dirty = true;
    return true;
  }
  get count() { return this.size; }
  toJSON() {
    const o = { v: 1, steam: { ...this.steam } };
    if (this.rateUntil > this.now()) o.rateUntil = this.rateUntil;
    return o;
  }
  // Целый файл для annotate().
  asFile() { return this.toJSON(); }
  bytes() { return Buffer.byteLength(JSON.stringify(this.toJSON())); }
  // Атомарная запись: временный файл + fsync + rename.
  flush() {
    if (!this.dirty) return false;
    writeFileAtomic(this.filePath, JSON.stringify(this.toJSON()));
    this.dirty = false;
    return true;
  }
  // Сбрасывает жанры. Активная пауза после 429 сохраняется (в файле остаётся только rateUntil).
  clear() {
    this.steam = Object.create(null); this.size = 0; this.dirty = false;
    if (this.rateUntil > this.now()) { this.dirty = true; try { this.flush(); } catch { /* ignore */ } return; }
    this.rateUntil = 0;
    try { fs.unlinkSync(this.filePath); } catch { /* файла нет */ }
  }
}

module.exports = { GenreCache, validEntry, writeFileAtomic, cleanStaleTmp, TTL_MS, MAX_FILE_BYTES, MAX_ENTRIES };
