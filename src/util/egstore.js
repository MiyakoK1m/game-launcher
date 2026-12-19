// Парсер манифестов Epic из папки игры (<игра>\.egstore\*.manifest). Бинарный и старый JSON-формат.
// Чистый модуль без Electron.
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const MAGIC = 0x44bec00c;
const MAX_FILE = 200 * 1024 * 1024; // файл манифеста больше — не трогаем
const HEAD_READ = 64 * 1024; // читаем только начало файла: нужные нам поля лежат в самом начале метаданных
const META_INPUT = 4096; // сколько байт сжатых данных разжимаем (мета-блок: имя, версия, exe — несколько сотен байт)
const MAX_INFLATE = 8 * 1024 * 1024; // потолок разжатого вывода (защита от zip-бомбы; 4 КБ входа дают < 4.2 МБ)
const MAX_JSON = 5 * 1024 * 1024; // старый JSON-формат читаем целиком, но не больше

class Reader {
  constructor(buf) { this.b = buf; this.o = 0; }
  need(n) { if (n < 0 || this.o + n > this.b.length) throw new Error('Манифест обрезан'); }
  u8() { this.need(1); return this.b[this.o++]; }
  u32() { this.need(4); const v = this.b.readUInt32LE(this.o); this.o += 4; return v; }
  i32() { this.need(4); const v = this.b.readInt32LE(this.o); this.o += 4; return v; }
  // FString: len>0 — UTF-8/ANSI с \0, len<0 — UTF-16LE (-len символов с \0), 0 — пусто.
  fstring() {
    const len = this.i32();
    if (len === 0) return '';
    if (len > 0) {
      if (len > 65536) throw new Error('Некорректная строка');
      this.need(len);
      const s = this.b.toString('utf8', this.o, this.o + len);
      this.o += len;
      return s.replace(/\0+$/, '');
    }
    const chars = -len;
    if (chars > 65536) throw new Error('Некорректная строка');
    this.need(chars * 2);
    const s = this.b.toString('utf16le', this.o, this.o + chars * 2);
    this.o += chars * 2;
    return s.replace(/\0+$/, '');
  }
}

function parseBinary(buf) {
  const h = new Reader(buf);
  if (h.u32() !== MAGIC) throw new Error('Не манифест Epic');
  const headerSize = h.u32();
  const sizeUnc = h.u32();
  const sizeComp = h.u32();
  h.o += 20; // SHA1
  h.need(1);
  const storedAs = h.u8();
  if (headerSize < 41 || headerSize > buf.length) throw new Error('Некорректный заголовок');
  // Заявленный размер данных используем как проверку здравого смысла заголовка.
  if (sizeUnc > MAX_FILE * 4) throw new Error('Манифест слишком большой');
  const avail = buf.subarray(headerSize, headerSize + Math.min(sizeComp, buf.length - headerSize));
  const partial = avail.length > META_INPUT || sizeComp > avail.length; // видим только начало данных
  let data = avail.subarray(0, META_INPUT);
  if (storedAs & 1) {
    // Z_SYNC_FLUSH: усечённый поток не считается ошибкой, отдаём то, что успели разжать.
    try {
      data = zlib.inflateSync(data, { finishFlush: zlib.constants.Z_SYNC_FLUSH, maxOutputLength: MAX_INFLATE });
    } catch (e) {
      throw new Error(`Не удалось разжать манифест: ${e.code || e.message}`);
    }
  }
  const r = new Reader(data);
  try {
    r.u32(); // metaSize
    r.u8(); // metaVersion
    r.u32(); // featureLevel
    r.u8(); // isFileData
    const appId = r.u32();
    const appName = r.fstring();
    const buildVersion = r.fstring();
    const launchExe = r.fstring();
    const launchCommand = r.fstring();
    return { appId, appName, buildVersion, launchExe, launchCommand };
  } catch (e) {
    if (partial && /обрезан/.test(e.message)) throw new Error(`Метаданные манифеста не помещаются в первые ${META_INPUT} байт сжатых данных`);
    throw e;
  }
}

function parseJson(text) {
  const m = JSON.parse(text);
  const str = (v) => (typeof v === 'string' ? v : '');
  return {
    appId: 0,
    appName: str(m.AppNameString),
    buildVersion: str(m.BuildVersionString),
    launchExe: str(m.LaunchExeString),
    launchCommand: str(m.LaunchCommand),
  };
}

// Разбирает файл манифеста. Бросает Error при неподдерживаемом/битом файле.
function parseManifestBuffer(buf) {
  let i = 0;
  while (i < buf.length && (buf[i] === 0x20 || buf[i] === 0x0a || buf[i] === 0x0d || buf[i] === 0x09)) i++;
  if (buf[i] === 0x7b) return parseJson(buf.toString('utf8').replace(/^\uFEFF/, ''));
  return parseBinary(buf);
}

// Читает начало файла манифеста (до 64 КБ); JSON-формат (начинается с «{») — целиком, но не больше 5 МБ.
function parseManifestFile(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > MAX_FILE) throw new Error('Файл манифеста недоступен или слишком большой');
    const head = Buffer.alloc(Math.min(st.size, HEAD_READ));
    const n = fs.readSync(fd, head, 0, head.length, 0);
    let buf = head.subarray(0, n);
    let i = 0;
    while (i < buf.length && (buf[i] === 0x20 || buf[i] === 0x0a || buf[i] === 0x0d || buf[i] === 0x09)) i++;
    if (buf[i] === 0x7b && st.size > buf.length) {
      if (st.size > MAX_JSON) throw new Error('JSON-манифест слишком большой');
      const full = Buffer.alloc(st.size);
      const m = fs.readSync(fd, full, 0, st.size, 0);
      buf = full.subarray(0, m);
    }
    const info = parseManifestBuffer(buf);
    if (!info.appName) throw new Error('В манифесте нет AppName');
    return info;
  } finally {
    fs.closeSync(fd);
  }
}

// Ищет .mancpn (JSON) рядом с манифестами: namespace/catalogItemId. Берём тот, чей AppName совпадает с выбранной игрой
// (в папке могут лежать данные и игры, и DLC); без AppName в файле — подходит по имени, совпадающему с манифестом.
function readMancpn(dir, appName, baseName) {
  let files;
  try { files = fs.readdirSync(dir).filter((f) => /\.mancpn$/i.test(f)); } catch { return null; }
  let byName = null;
  for (const f of files) {
    try {
      const full = path.join(dir, f);
      if (fs.statSync(full).size > 1024 * 1024) continue;
      const j = JSON.parse(fs.readFileSync(full, 'utf8').replace(/^\uFEFF/, ''));
      if (!j || !(j.CatalogNamespace || j.CatalogItemId)) continue;
      const rec = { appName: j.AppName || null, ns: j.CatalogNamespace || null, catalogId: j.CatalogItemId || null };
      if (j.AppName === appName) return rec;
      if (!j.AppName && baseName && f.slice(0, -7) === baseName && !byName) byName = rec;
    } catch { /* пропускаем */ }
  }
  return byName;
}

// Читает установку игры из папки gameDir (с подпапкой .egstore). Манифестов может быть несколько (игра + DLC):
// выбираем тот, у которого есть launchExe, при равенстве — самый большой файл. Возвращает null, если не найдено.
function readInstall(gameDir) {
  const store = path.join(gameDir, '.egstore');
  let files;
  try { files = fs.readdirSync(store).filter((f) => /\.manifest$/i.test(f)); } catch { return null; }
  const found = [];
  for (const f of files) {
    try {
      const full = path.join(store, f);
      const info = parseManifestFile(full);
      found.push({ info, base: f.replace(/\.manifest$/i, ''), size: fs.statSync(full).size });
    } catch { /* битый манифест — пробуем следующий */ }
  }
  if (!found.length) return null;
  found.sort((a, b) => (!!b.info.launchExe - !!a.info.launchExe) || (b.size - a.size));
  const best = found[0];
  const cpn = readMancpn(store, best.info.appName, best.base);
  return { ...best.info, ns: (cpn && cpn.ns) || null, catalogId: (cpn && cpn.catalogId) || null, dir: gameDir };
}

module.exports = { parseManifestBuffer, parseManifestFile, readInstall, readMancpn };
