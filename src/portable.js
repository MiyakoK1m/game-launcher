'use strict';
// Portable-сборка (electron-builder, NSIS-заглушка): признак «мы в portable» и путь к настоящему файлу (ADR 0002, раздел 5.1).
// Чистые функции без Electron; main подставляет app.isPackaged, process.execPath, os.tmpdir().
const path = require('path');
const fs = require('fs');

const PORTABLE_ENV = ['PORTABLE_EXECUTABLE_FILE', 'PORTABLE_EXECUTABLE_DIR', 'PORTABLE_EXECUTABLE_APP_FILENAME'];

// Читает путь к portable-файлу и удаляет PORTABLE_EXECUTABLE_* из env, чтобы их не унаследовали игры и клиенты (ADR 4.2).
function takePortableEnv(env = process.env) {
  const v = env.PORTABLE_EXECUTABLE_FILE;
  for (const k of PORTABLE_ENV) delete env[k];
  return typeof v === 'string' ? v : '';
}

// Копия env без PORTABLE_EXECUTABLE_*: для дочерних процессов (иначе Electron-игры и клиенты решат, что они portable).
function cleanEnv(env = process.env) {
  const e = { ...env };
  for (const k of PORTABLE_ENV) delete e[k];
  return e;
}

// target лежит строго внутри dir (по-платформенно; на Windows регистр не важен).
function isUnder(dir, target, p = path) {
  if (typeof dir !== 'string' || typeof target !== 'string' || !dir || !target) return false;
  const norm = (x) => (p === path.win32 ? x.toLowerCase() : x);
  const rel = p.relative(norm(p.resolve(dir)), norm(p.resolve(target)));
  return !!rel && rel !== '..' && !rel.startsWith('..' + p.sep) && !p.isAbsolute(rel);
}

// Мы в portable, если путь абсолютный *.exe и существует, приложение упаковано, а execPath лежит во временной папке
// (иначе это npm start или win-unpacked: перенацеливание и снятие пометки выключены). Возвращает путь или null.
function detectPortable({ portableFile, isPackaged, execPath, tmpDir, fsApi = fs, pathApi = path }) {
  if (!isPackaged || typeof portableFile !== 'string' || !portableFile.trim()) return null;
  const f = portableFile.trim();
  if (!pathApi.isAbsolute(f) || !/\.exe$/i.test(f) || f.includes('\0')) return null;
  try { if (!fsApi.statSync(f).isFile()) return null; } catch { return null; }
  if (!isUnder(tmpDir, execPath, pathApi)) return null;
  return f;
}

// ---- Пометка «из интернета» (Zone.Identifier, ADR 9): только собственный portable-файл, путь извне не принимается ----
const ZONE_STREAM = ':Zone.Identifier';
const zonePath = (file) => file + ZONE_STREAM;

// { supported, marked, zoneId }. supported:false не на Windows и вне portable (file === null).
function getUnblockState(file, { platform = process.platform, fsApi = fs } = {}) {
  if (platform !== 'win32' || typeof file !== 'string' || !file) return { supported: false, marked: false, zoneId: null };
  let text;
  try { text = fsApi.readFileSync(zonePath(file), 'utf8'); } catch (e) {
    if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return { supported: true, marked: false, zoneId: null };
    return { supported: true, marked: true, zoneId: null }; // прочитать не удалось: считаем помеченным, чтобы можно было нажать «Снять» и увидеть причину
  }
  const m = /^\s*ZoneId\s*=\s*(\d+)\s*$/im.exec(String(text));
  return { supported: true, marked: true, zoneId: m ? Number(m[1]) : null };
}

// Удаляет только поток Zone.Identifier (файл остаётся). { ok: true } или { ok: false, message }.
function unblockSelf(file, { platform = process.platform, fsApi = fs } = {}) {
  if (platform !== 'win32' || typeof file !== 'string' || !file) return { ok: false, message: 'Недоступно в этой версии.' };
  try { fsApi.unlinkSync(zonePath(file)); return { ok: true }; } catch (e) {
    const code = e && e.code;
    if (code === 'ENOENT') return { ok: true }; // пометки уже нет
    if (code === 'EACCES' || code === 'EPERM') return { ok: false, message: 'Нет доступа к файлу: переместите его в свою папку (например, Документы\\Games).' };
    console.error('Zone.Identifier:', code);
    return { ok: false, message: 'Не удалось снять пометку. Свойства файла → Разблокировать.' };
  }
}

// ---- Уборка старых папок распаковки portable в %TEMP% (ADR 6.2, AC-53) ----
const KSUID_RE = /^[0-9A-Za-z]{27}$/;
const OLD_SUFFIX = '.gl-old';
const MIN_AGE_MS = 10 * 60 * 1000;
const MAX_PER_RUN = 5;

// Папка распаковки: KSUID-имя, внутри Game Launcher.exe и resources/app.asar.
function looksLikeUnpackDir(dir, fsApi = fs) {
  try {
    return fsApi.statSync(path.join(dir, 'Game Launcher.exe')).isFile() && fsApi.statSync(path.join(dir, 'resources', 'app.asar')).isFile();
  } catch { return false; }
}

// Возвращает { removed: [имена], skipped: число }. Ошибки не бросает (только в log).
async function cleanOldUnpackDirs({ tmpDir, execPath, now = Date.now(), fsApi = fs, log = () => {} } = {}) {
  const res = { removed: [], skipped: 0 };
  if (typeof tmpDir !== 'string' || !tmpDir || typeof execPath !== 'string') return res;
  let names;
  try { names = fsApi.readdirSync(tmpDir); } catch (e) { log('Уборка %TEMP%:', e && e.code); return res; }
  const cur = path.resolve(execPath).toLowerCase();
  for (const name of names) {
    if (res.removed.length >= MAX_PER_RUN) break;
    const renamedBefore = name.endsWith(OLD_SUFFIX);
    const base = renamedBefore ? name.slice(0, -OLD_SUFFIX.length) : name;
    if (!KSUID_RE.test(base)) continue;
    const full = path.join(tmpDir, name);
    try {
      const st = (fsApi.lstatSync || fsApi.statSync)(full); // ссылки (symlink/junction) не разворачиваем
      if (st.isSymbolicLink() || !st.isDirectory() || now - st.mtimeMs < MIN_AGE_MS) { res.skipped++; continue; }
      const isCurrent = (d) => cur === path.resolve(d).toLowerCase() || cur.startsWith(path.resolve(d).toLowerCase() + path.sep);
      if (isCurrent(full) || isCurrent(path.join(tmpDir, base))) { res.skipped++; continue; }
      if (!looksLikeUnpackDir(full, fsApi)) { res.skipped++; continue; }
      let target = full;
      if (!renamedBefore) {
        // Переименование - проверка занятости: у папки с работающим экземпляром (занятые файлы) оно не удаётся.
        target = full + OLD_SUFFIX;
        try { if (fsApi.existsSync(target)) { res.skipped++; continue; } fsApi.renameSync(full, target); } catch { res.skipped++; continue; }
      }
      await fsApi.promises.rm(target, { recursive: true, force: true });
      res.removed.push(name);
    } catch (e) { res.skipped++; log('Уборка %TEMP%:', name, e && e.code); }
  }
  return res;
}

module.exports = { getUnblockState, unblockSelf, cleanOldUnpackDirs, looksLikeUnpackDir, KSUID_RE, OLD_SUFFIX, MIN_AGE_MS, MAX_PER_RUN, PORTABLE_ENV, takePortableEnv, cleanEnv, isUnder, detectPortable };
