// Игры без лаунчера в выбранной папке (ADR 0004, разделы 3 и 4): правила имён и обход.
// Без Electron: ФС внедряется (fsApi.promises.lstat/readdir). Файлы не открываются и не запускаются, symlink и junction не обходятся.
'use strict';
const path = require('path');
const crypto = require('crypto');

const LIMITS = { maxDepth: 4, maxEntriesPerGame: 20000, maxGamesPerRoot: 500, rootTimeMs: 60000, firstOpTimeoutMs: 20000, opTimeoutMs: 5000, maxCandidatesPerGame: 50 };

// Имена без «.exe»: эти файлы никогда не кандидаты (спека 6.3).
const NEVER_NAMES = [
  /^unins/, /^uninstall/, /^setup/, /_setup$/, /^install/, /^dxsetup$/, /^dxwebsetup$/,
  /^vcredist/, /^vc_redist/, /^dotnetfx/, /^ndp/, /^oalinst$/, /^physx/,
  /^unitycrashhandler/, /^crashreport/, /^crashsender/, /^crashpad/,
  /^java$/, /^javaw$/, /^createdump$/, /^gamelauncher-portable-/, /^game launcher$/,
  /^steam$/, /^steamwebhelper$/, /^steamerrorreporter/, /^epicgameslauncher$/, /^epicwebhelper$/, /^galaxyclient/, /^upc$/,
  /^ubisoftconnect$/, /^uplaywebcore$/, /^eadesktop$/, /^ealauncher$/, /^origin$/, /^battle\.net/, /^agent$/,
  // Подпроцессы встроенного браузера (CEF, Qt WebEngine): игрой не бывают.
  /cefsubprocess/, /browsersubprocess/, /^cefprocess/, /^cefclient/, /cef.*helper/, /web_?helper/, /^qtwebengineprocess$/, /helper \((gpu|renderer|plugin)\)$/,
];
const HELPER_NAMES = [/launcher/, /helper/, /updater/, /config/, /settings/, /server/, /editor/, /benchmark/];
// Каталоги с установщиками и средами: не обходятся вовсе.
const NEVER_DIRS = ['_commonredist', 'commonredist', 'redist', 'redistributables', 'directx', 'dotnet', 'support',
  'easyanticheat', 'easyanticheat_eos', 'battleye', 'jre', 'jdk', 'runtime', '__installer', 'installers'];
const SKIP_DIRS = ['steamapps', '$recycle.bin', 'system volume information', '.git', 'node_modules', '__macosx'];
const EXE_RE = /\.exe$/i;
// Файлы данных игр: среди reparse point их не проверяем lstat (в сжатой CompactGUI игре так помечены тысячи файлов).
const DATA_RE = /\.(dll|pak|ucas|utoc|assets|ress|resource|bank|bik|dds|png|jpg|ogg|wav|mp3|mp4|json|xml|txt|ini|cfg|lua|pdb|dat)$/i;

// Клиенты платформ по составу папки (FS-32). has(имя) - в папке есть такой файл или каталог.
const CLIENT_MARKERS = [
  (has) => has('steam.exe') && (has('steamui.dll') || has('gameoverlayui.exe') || has('steamapps')),
  (has) => has('epicgameslauncher.exe') || has('epiconlineserviceshost.exe'),
  (has) => has('galaxyclient.exe'),
  (has) => has('ubisoftconnect.exe') || has('upc.exe') || has('ubisoftgamelauncher.exe'),
  (has) => has('eadesktop.exe') || (has('origin.exe') && (has('originwebhelperservice.exe') || has('originclientservice.exe'))),
  (has) => has('battle.net.exe') || has('battle.net launcher.exe'),
  (has) => has('rockstarservice.exe'),
  (has) => has('amazon games.exe'),
];

const lower = (s) => String(s).toLowerCase().normalize('NFC');

// Корень ветки клиента по папке, где найден его exe (результат normPath), или null.
function clientBranch(dir, names) {
  const set = new Set(names.map(lower));
  if (!CLIENT_MARKERS.some((m) => m((n) => set.has(n)))) return null;
  const n = normPath(dir)
    .replace(/\\portal\\binaries\\win(32|64)$/, '')   // Epic Games\Launcher\Portal\Binaries\Win64
    .replace(/\\battle\.net\.\d+$/, '');                // Battle.net\Battle.net.12345
  const ea = n.indexOf('\\ea desktop\\');               // EA Desktop\<версия>\EA Desktop
  return ea < 0 ? n : n.slice(0, ea + '\\ea desktop'.length);
}
const isSkippedDirName = (name) => NEVER_DIRS.includes(lower(name)) || SKIP_DIRS.includes(lower(name));

// 'never' - не кандидат и не предлагается; 'helper' - только если других нет; 'ok'.
function classifyExe(name, dirSegments = []) {
  if (!EXE_RE.test(name)) return 'never';
  if (dirSegments.some((d) => NEVER_DIRS.includes(lower(d)))) return 'never';
  const base = lower(name).slice(0, -4);
  if (NEVER_NAMES.some((r) => r.test(base))) return 'never';
  return HELPER_NAMES.some((r) => r.test(base)) ? 'helper' : 'ok';
}

// Имя для сравнения exe с папкой: только буквы и цифры, без хвостов x64/x86/win64/win32/shipping.
function normName(s) {
  let n = lower(s).replace(/[^\p{L}\p{N}]/gu, '');
  for (;;) {
    const cut = n.replace(/(x64|x86|win64|win32|shipping)$/, '');
    if (cut === n || !cut) return n;
    n = cut;
  }
}

function cleanTitle(dirName) {
  const t = String(dirName).replace(/\[[^\]]*\]/g, ' ').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  return t || String(dirName);
}

// Ключ сравнения путей Windows: NTFS нечувствительна к регистру.
function normPath(p) {
  let r = path.win32.resolve(String(p));
  if (!/^[A-Za-z]:\\$/.test(r)) r = r.replace(/\\+$/, '');
  return r.toLowerCase().normalize('NFC');
}
// true, если p равен base или лежит внутри (оба - результаты normPath).
const within = (base, p) => p === base || p.startsWith(base.endsWith('\\') ? base : base + '\\');
// Библиотека путей по виду пути: пути с буквой диска - win32 и вне Windows (тесты).
const pathFor = (p) => (/^[A-Za-z]:|^\\\\/.test(p) ? path.win32 : path);
// Относительные пути внутри выбранной папки всегда с «\».
const joinRel = (base, rel) => (rel ? pathFor(base).join(base, ...rel.split('\\')) : base);

const hashId = (prefix, s) => prefix + crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
const normRel = (rel) => lower(String(rel).replace(/\//g, '\\').replace(/^\\+|\\+$/g, ''));
const gameId = (root, rel) => hashId('d', `${normPath(root)}\0${normRel(rel)}`);
const manualId = (exePath) => hashId('m', normPath(exePath));

const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const reasonOf = (e) => (e && (e.code === 'EACCES' || e.code === 'EPERM') ? 'denied' : 'missing');

class Stop extends Error {
  constructor(reason) { super(reason); this.reason = reason; }
}

// Обход одной выбранной папки. Никогда не бросает. В любой момент не больше одного обращения к ФС.
async function scanRoot(root, { fsApi, skipDirs = [], limits, signal, now = Date.now } = {}) {
  const lim = { ...LIMITS, ...limits };
  const P = pathFor(root);
  const started = now();
  const stats = { entries: 0, dirs: 0, ms: 0 };
  const result = { status: 'ok', layout: 'none', games: [], egstoreDirs: [], stats };
  const found = []; // { rel, cands } - наполняется по ходу обхода, чтобы прерывание не теряло найденное
  const skip = new Set(skipDirs.map(normPath));
  let opened = false; // верхний уровень прочитан: дальше прерывание означает «проверена не полностью»
  let soft = null;    // limit-entries | limit-games: обход продолжается или уже закончен

  const branches = new Set(); // ветки клиентов платформ
  const inClient = (p) => { const n = normPath(p); return [...branches].some((b) => within(b, n)); };
  const ownCands = (game) => game.cands.filter((c) => !inClient(joinRel(joinRel(root, game.rel), c.rel)));
  let awake = false; // диск ответил: до первого прочитанного каталога ждём дольше (HDD раскручивается)

  // Операция ФС с таймаутом и отменой. Ошибки самой ФС пробрасываются, прерывания - как Stop.
  const call = (fn) => {
    if (signal && signal.aborted) return Promise.reject(new Stop('aborted'));
    if (now() - started >= lim.rootTimeMs) return Promise.reject(new Stop('limit-time'));
    return new Promise((resolve, reject) => {
      const onAbort = () => done(reject, new Stop('aborted'));
      const timer = setTimeout(() => done(reject, new Stop('timeout')), awake ? lim.opTimeoutMs : lim.firstOpTimeoutMs);
      function done(f, v) {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        f(v);
      }
      if (signal) signal.addEventListener('abort', onAbort);
      let p;
      try { p = fn(); } catch (e) { p = Promise.reject(e); }
      p.then((v) => done(resolve, v), (e) => done(reject, e));
    });
  };
  const list = async (dir) => {
    const entries = await call(() => fsApi.promises.readdir(dir, { withFileTypes: true }));
    awake = true;
    stats.dirs++;
    entries.sort(byName);
    const out = [];
    for (const e of entries) {
      if (out.length > lim.maxEntriesPerGame) break; // дальше всё равно отрежет walk
      const known = e.isSymbolicLink() ? await resolveReparse(dir, e.name) : e;
      if (known) out.push(known);
    }
    const branch = clientBranch(dir, out.map((e) => e.name));
    if (branch) branches.add(branch);
    return out;
  };
  // На Windows readdir помечает ссылкой любую reparse point: и junction, и файл, сжатый WOF (compact /exe, CompactGUI),
  // и файлы OneDrive. lstat считает ссылкой только symlink и junction; остальное - обычный файл или каталог. Содержимое не читается.
  const resolveReparse = async (dir, name) => {
    const entry = (isDir, isFile) => ({ name, isDirectory: () => isDir, isFile: () => isFile });
    if (DATA_RE.test(name) && lower(name) !== 'unityplayer.dll') return entry(false, true);
    let st;
    try { st = await call(() => fsApi.promises.lstat(P.join(dir, name))); } catch (err) { if (err instanceof Stop) throw err; return null; }
    return st.isSymbolicLink() ? null : entry(st.isDirectory(), st.isFile());
  };
  const childAllowed = (parent, name) => !isSkippedDirName(name) && !skip.has(normPath(P.join(parent, name)));
  const hasEgstore = (entries) => entries.some((e) => e.isDirectory() && e.name.toLowerCase() === '.egstore');

  // Обход папки игры в ширину. Возвращает true, если это установка Epic (.egstore).
  async function walk(gameDir, game, firstEntries) {
    const queue = [{ dir: gameDir, segs: [] }];
    let count = 0;
    for (let i = 0; i < queue.length; i++) {
      const { dir, segs } = queue[i];
      let entries;
      if (i === 0 && firstEntries) entries = firstEntries;
      else {
        try { entries = await list(dir); } catch (e) { if (e instanceof Stop) throw e; continue; } // нет доступа к подпапке
      }
      if (i === 0 && hasEgstore(entries)) return true;
      if (inClient(dir)) continue;
      const over = count + entries.length > lim.maxEntriesPerGame;
      if (over) entries = entries.slice(0, lim.maxEntriesPerGame - count);
      count += entries.length;
      stats.entries += entries.length;
      for (const e of entries) {
        if (e.isDirectory()) {
          if (segs.length < lim.maxDepth && childAllowed(dir, e.name)) queue.push({ dir: P.join(dir, e.name), segs: [...segs, e.name] });
          continue;
        }
        if (!e.isFile()) continue;
        const cls = classifyExe(e.name, segs);
        if (cls === 'never') continue;
        let st;
        try { st = await call(() => fsApi.promises.lstat(P.join(dir, e.name))); } catch (err) { if (err instanceof Stop) throw err; continue; }
        if (!st.isFile() || st.isSymbolicLink()) continue;
        game.cands.push({ rel: [...segs, e.name].join('\\'), size: st.size, depth: segs.length, helper: cls === 'helper' });
      }
      if (over) { soft = soft || 'limit-entries'; break; }
    }
    return false;
  }

  async function run() {
    // Проба: саму выбранную папку разрешено задать ссылкой - пользователь выбрал её сам.
    const st = await call(() => fsApi.promises.lstat(root));
    if (!st.isDirectory() && !st.isSymbolicLink()) { result.status = 'unavailable'; result.reason = 'not-dir'; return; }
    const top = await list(root);
    opened = true;
    if (hasEgstore(top)) { result.egstoreDirs.push(root); return; }

    const exes = top.filter((e) => e.isFile() && classifyExe(e.name) !== 'never').map((e) => e.name);
    const dirs = top.filter((e) => e.isDirectory());
    const dirNames = new Set(dirs.map((e) => lower(e.name)));
    const rootName = normName(P.basename(root));
    // FS-9: вся папка - одна игра.
    const single = exes.length > 0 && (dirNames.has('engine') || top.some((e) => e.isFile() && lower(e.name) === 'unityplayer.dll')
      || exes.some((n) => (rootName && normName(n.slice(0, -4)) === rootName) || dirNames.has(`${lower(n.slice(0, -4))}_data`)));
    if (single) {
      result.layout = 'single';
      const game = { rel: '', cands: [] };
      found.push(game);
      await walk(root, game, top);
      return;
    }
    let games = 0;
    for (const d of dirs) {
      if (!childAllowed(root, d.name)) continue;
      if (games >= lim.maxGamesPerRoot) { soft = 'limit-games'; break; }
      const game = { rel: d.name, cands: [] };
      found.push(game);
      if (await walk(P.join(root, d.name), game)) { found.pop(); result.egstoreDirs.push(P.join(root, d.name)); } else if (ownCands(game).length) { games++; result.layout = 'multi'; } else found.pop();
    }
    if (!games && exes.length) { // FS-11
      result.layout = 'single';
      const game = { rel: '', cands: [] };
      found.push(game);
      await walk(root, game, top.filter((e) => !e.isDirectory()));
    }
  }

  try {
    if (String(root).split(/[\\/]/).some((s) => lower(s) === 'steamapps')) { result.status = 'skipped'; result.reason = 'steam-library'; } else await run();
  } catch (e) {
    if (e instanceof Stop && e.reason === 'aborted') result.status = 'aborted';
    else {
      result.status = opened ? 'partial' : 'unavailable';
      result.reason = e instanceof Stop ? e.reason : reasonOf(e);
    }
  }
  if (soft && result.status === 'ok') { result.status = 'partial'; result.reason = soft; }
  for (const g of found) g.cands = ownCands(g); // клиент мог обнаружиться уже после соседних папок
  result.games = found.filter((g) => g.cands.length).map((g) => ({
    rel: g.rel,
    cands: g.cands.sort((a, b) => a.depth - b.depth).slice(0, lim.maxCandidatesPerGame), // сортировка устойчивая: внутри уровня порядок обхода
  }));
  if (!result.games.length) result.layout = 'none';
  stats.ms = now() - started;
  return result;
}

module.exports = { scanRoot, LIMITS, classifyExe, isSkippedDirName, normName, cleanTitle, normPath, within, pathFor, joinRel, gameId, manualId };
