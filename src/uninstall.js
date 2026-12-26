// Удаление игр (ADR 0006). Без Electron: fsApi, runPowershell, shell, now передаются параметрами.
// Из renderer приходит только ключ игры: путь, ссылка и команда определяются здесь и перепроверяются при каждом вызове.
'use strict';
const crypto = require('crypto');
const { normPath, within, pathFor } = require('./scanners/folders');
const { defaultRoots } = require('./scanners/epic');
const others = require('./scanners/others');
const egstore = require('./util/egstore');
const { norm } = require('./library');

const EPIC_LIBRARY_URL = 'com.epicgames.launcher://store/library';
const APPS_URL = 'ms-settings:appsfeatures';
const FS_TIMEOUT_MS = 5000;
const UAC_TIMEOUT_MS = 5 * 60 * 1000; // Start-Process ждёт ответа на запрос UAC
const PENDING_MS = 30 * 60 * 1000;
const RESCAN_GAP_MS = 15000;
const MAX_TOKENS = 20; // выданные и ещё не использованные подтверждения
const CHANGED_MESSAGE = 'С момента открытия окна что-то изменилось. Проверьте и подтвердите ещё раз.';
const OTHERS_FAILED = 'Не удалось проверить другие игры: один из дисков не отвечает или к папке нет доступа.';

// Интерпретаторы и системные утилиты: с аргументами из реестра они выполнят что угодно.
const BAD_EXE = new Set(['cmd', 'powershell', 'powershell_ise', 'pwsh', 'wscript', 'cscript', 'mshta', 'rundll32', 'msiexec', 'regsvr32',
  'conhost', 'explorer', 'bash', 'wsl', 'python', 'pythonw', 'java', 'javaw', 'node', 'forfiles', 'msbuild', 'installutil', 'regasm', 'regsvcs',
  'pcalua', 'schtasks', 'reg', 'sc', 'wmic', 'control', 'certutil', 'bitsadmin', 'hh', 'runas', 'mmc', 'cmstp']);

const keyOf = (g) => `${g.platform}:${g.id}`;
const isLocalPath = (p) => typeof p === 'string' && p.length < 1024 && !/[\u0000-\u001f"<>|*?]/.test(p)
  && (/^[A-Za-z]:[\\/]/.test(p) || (process.platform !== 'win32' && /^\/(?!\/)/.test(p))) && !p.split(/[\\/]/).includes('..');

// Строки попадают в скрипт только как base64.
const b64 = (s) => `[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(String(s), 'utf8').toString('base64')}'))`;
const PS_HEAD = "$ErrorActionPreference = 'SilentlyContinue'\n[Console]::OutputEncoding = [Text.Encoding]::UTF8\n";

// Значения одной записи из HKLM (HKCU не читаем: туда пишут без прав администратора) и буквы локальных дисков.
function hklmScript(roots, subKey, value) {
  return `${PS_HEAD}$k = ${b64(subKey)}
$p = $null
foreach ($r in ${roots.map((r) => `'${r}'`).join(', ')}) {
  $x = Get-ItemProperty -LiteralPath (Join-Path $r $k)
  if ($x.'${value}') { $p = $x; break }
}
$d = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object { $_.DeviceID })
ConvertTo-Json -Compress -InputObject @{ value = "$($p.'${value}')"; name = "$($p.DisplayName)"; publisher = "$($p.Publisher)"; location = "$($p.InstallLocation)"; drives = $d }
`;
}
const GOG_ROOTS = ['HKLM:\\SOFTWARE\\WOW6432Node\\GOG.com\\Games', 'HKLM:\\SOFTWARE\\GOG.com\\Games'];
const UNINSTALL_ROOTS = ['HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall', 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall'];

// Все программы из «Установленных приложений» (здесь HKCU нужен: это только запрет на Корзину). ok - обе ветки HKLM прочитаны.
const LOCATIONS_SCRIPT = `${PS_HEAD}$ok = $true
foreach ($r in ${UNINSTALL_ROOTS.map((r) => `'${r}'`).join(', ')}) {
  try { $null = (Get-Item -LiteralPath $r -ErrorAction Stop).GetSubKeyNames() } catch { $ok = $false }
}
$k = @(foreach ($r in ${[...UNINSTALL_ROOTS, 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall'].map((r) => `'${r}'`).join(', ')}) { Get-ChildItem -LiteralPath $r })
function Values($name) { @($k | ForEach-Object { "$($_.GetValue($name))" } | Where-Object { $_ }) }
ConvertTo-Json -Compress -InputObject @{ ok = $ok; locations = @(Values 'InstallLocation'); commands = @(Values 'UninstallString'); icons = @(Values 'DisplayIcon') }
`;

// PowerShell 5.1 не сохраняет Win32Exception внутри ошибки Start-Process, поэтому кроме кода сверяем системный текст ошибки 1223.
function startScript(file, args, dir) {
  return `${PS_HEAD}$ErrorActionPreference = 'Stop'
$p = @{ FilePath = ${b64(file)} }
$a = ${b64(args)}
$d = ${b64(dir)}
if ($a) { $p.ArgumentList = $a }
if ($d -notmatch '[\\[\\]]') { $p.WorkingDirectory = $d }
try {
  Start-Process @p
  'STARTED'
} catch {
  $e = $_.Exception
  while ($e) {
    if ($e -is [ComponentModel.Win32Exception] -and $e.NativeErrorCode -eq 1223) { 'CANCELLED'; exit 0 }
    $e = $e.InnerException
  }
  if ($_.Exception.Message.Contains((New-Object ComponentModel.Win32Exception 1223).Message)) { 'CANCELLED'; exit 0 }
  [Console]::Error.WriteLine($_.Exception.Message)
  'FAILED'
}
`;
}

async function readJsonFrom(ctx, script) {
  const out = await ctx.runPowershell(script, { timeout: 20000 });
  return JSON.parse(String(out).replace(/^\uFEFF/, '').trim());
}

// UninstallString -> { exe, args } или null.
function parseCommand(cmd) {
  if (typeof cmd !== 'string' || cmd.length > 4096 || /[\u0000-\u001f]/.test(cmd)) return null;
  const m = /^\s*"([^"]+\.exe)"(?:\s+(.*))?$/i.exec(cmd) || /^\s*([^"]+?\.exe)(?:\s+(.*))?$/i.exec(cmd);
  return m ? { exe: m[1], args: (m[2] || '').trim() } : null;
}

// Обращение к диску с таймаутом: зависший диск не должен держать ответ.
function timed(promise, ms = FS_TIMEOUT_MS) {
  let t;
  return Promise.race([promise, new Promise((_r, reject) => { t = setTimeout(() => reject(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })), ms); })])
    .finally(() => clearTimeout(t));
}
const lstat = (ctx, p) => timed(ctx.fsApi.promises.lstat(p));
const realpath = (ctx, p) => timed(ctx.fsApi.promises.realpath(p));

// exe - обычный файл (не ссылка) на локальном диске. Возвращает раскрытый путь или null.
async function checkExe(ctx, exe) {
  if (!isLocalPath(exe) || !/\.exe$/i.test(exe) || ctx.isHung(exe)) return null;
  try {
    const st = await lstat(ctx, exe);
    if (!st.isFile() || st.isSymbolicLink()) return null;
    return await realpath(ctx, exe);
  } catch { return null; }
}

const onLocalDrive = (drives, p) => [].concat(drives || []).map((d) => String(d).toUpperCase()).includes(normPath(p).slice(0, 2).toUpperCase());

// Запускается раскрытый путь (после ссылок), и он же проверяется на локальность.
async function gogInstaller(game, ctx) {
  if (!/^\d+$/.test(String(game.id))) return null;
  const { value, drives } = await readJsonFrom(ctx, hklmScript(GOG_ROOTS, String(game.id), 'path'));
  // У склеенной записи id может быть от другой копии: папка из реестра должна совпасть с папкой игры.
  if (!isLocalPath(value) || !isLocalPath(game.installPath) || normPath(value) !== normPath(game.installPath)) return null;
  if (!onLocalDrive(drives, value)) return null;
  const real = await checkExe(ctx, pathFor(value).join(value, 'unins000.exe'));
  if (!real || !onLocalDrive(drives, real)) return null;
  const dir = normPath(await realpath(ctx, value));
  if (normPath(real) === dir || !within(dir, normPath(real))) return null;
  return { file: real, args: '', dir: pathFor(real).dirname(real) };
}

// Запись Windows всё ещё про эту игру: название и платформа по правилу сканера.
function sameEntry(game, entry) {
  const found = others.scan({ registry: { ubisoft: [], uninstall: [entry] } })[1].games[0];
  return !!found && found.platform === game.platform && norm(found.title) === norm(game.title);
}

async function registryInstaller(game, ctx) {
  const id = String(game.id);
  if (!id || id === '.' || id === '..' || id.length > 255 || /[\\/\u0000-\u001f]/.test(id)) return null;
  const { value, name, publisher, location, drives } = await readJsonFrom(ctx, hklmScript(UNINSTALL_ROOTS, id, 'UninstallString'));
  if (!sameEntry(game, { _key: id, DisplayName: name, Publisher: publisher, InstallLocation: location })) return null;
  const cmd = parseCommand(value);
  if (!cmd || !/^[A-Za-z]:[\\/]/.test(cmd.exe)) return null;
  const real = await checkExe(ctx, cmd.exe);
  if (!real) return null;
  for (const p of [cmd.exe, real]) {
    const n = normPath(p);
    const exeName = n.slice(n.lastIndexOf('\\') + 1).replace(/\.exe$/, '');
    if (!onLocalDrive(drives, p) || BAD_EXE.has(exeName) || (ctx.sysDirs.windows || []).some((d) => within(normPath(d), n))) return null;
  }
  return { file: real, args: cmd.args, dir: pathFor(real).dirname(real) };
}

// ---- Корзина (AC-4) ----
// Почему папку с путём n (результат normPath) нельзя удалить; null - можно.
function refusal(n, others, own) {
  const touches = (d) => within(d, n) || within(n, d);
  const drive = /^[a-z]:/.exec(n);
  if (/^([a-z]:)?\\$/.test(n)) return 'Это корень диска.';
  const chosen = [...own.chosen, ...(drive ? defaultRoots([drive[0]], 'win32').map(normPath) : [])];
  if (chosen.some((d) => within(n, d))) return 'Это общая папка с играми, а не папка одной игры.';
  if (own.personal.some((d) => within(n, d))) return 'Это ваша личная папка (документы, загрузки, OneDrive и т. п.) или она лежит внутри.';
  if (own.system.some(touches) || own.general.some((d) => within(n, d))) return 'Это системная или общая папка.';
  if (own.launcher.some(touches) || own.self.some((d) => within(n, d))) return 'Это папка самого лаунчера.';
  if (others.some((o) => within(n, o))) return 'В этой папке лежит другая игра из библиотеки.';
  if (own.stores.some((d) => within(d, n))) return 'Эта папка лежит внутри игры магазина.';
  return null;
}

// Пути как записаны и они же после раскрытия ссылок (normPath). null - какой-то путь проверить не удалось
// (кроме случая, когда его просто нет): тогда удалять нельзя.
async function expand(ctx, list) {
  const out = new Set();
  let failed = false;
  await Promise.all([...new Set(list)].filter((p) => typeof p === 'string' && p).map(async (p) => {
    out.add(normPath(p));
    if (ctx.isHung(p)) { failed = true; return; }
    try { out.add(normPath(await realpath(ctx, p))); } catch (e) { if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') failed = true; }
  }));
  return failed ? null : [...out];
}

// Пути остальных игр библиотеки, в том числе папки незавершённых загрузок.
function otherPaths(game, ctx) {
  const key = keyOf(game);
  const paths = [...ctx.pc.manual];
  for (const g of ctx.games) {
    if (keyOf(g) === key) continue;
    if (g.installed) paths.push(g.installPath, g.launch && g.launch.path);
    paths.push(g.downloadPath); // expand отбросит undefined
  }
  return expand(ctx, paths);
}

// Полная проверка папки. Вызывается при построении плана и ещё раз прямо перед trashItem. -> { dir } | { reason }
async function checkTrash(game, ctx) {
  const no = (reason, how) => ({ reason, how });
  const dir = game.installPath;
  if (!isLocalPath(dir)) return no('Неизвестно, где лежит игра.');
  if (dir.split(/[\\/]/).some((x) => /[. ]$/.test(x))) return no('Имя папки заканчивается точкой или пробелом, Windows может спутать её с другой.');
  if (ctx.isHung(dir)) return no('Диск не отвечает. Попробуйте позже.');
  const n = normPath(dir);
  const isPc = game.platform === 'pc';
  let root = null;
  if (isPc) {
    if ((game.pc && game.pc.manual) || String(game.id).startsWith('m')) return no('Игра добавлена вручную, и лаунчер не знает, какие файлы к ней относятся.', 'Удалите её сами через папку.');
    if (ctx.pc.roots.some((r) => normPath(r) === n)) return no('Папка игры совпадает с папкой, которую вы добавили в настройках.');
    root = ctx.pc.roots.find((r) => within(normPath(r), n));
    if (!root) return no('Папка этой игры убрана из списка. Обновите библиотеку.');
  }
  const others = await otherPaths(game, ctx);
  if (!others) return no(OTHERS_FAILED);
  const own = {
    chosen: await expand(ctx, [...ctx.pc.roots, ...ctx.extraDirs]),
    launcher: await expand(ctx, ctx.ownDirs),
    personal: await expand(ctx, ctx.personalDirs),
    system: await expand(ctx, [...(ctx.sysDirs.windows || []), ...(ctx.sysDirs.temp || [])]),
    general: await expand(ctx, ctx.sysDirs.general || []),
    self: await expand(ctx, ctx.sysDirs.self || []),
    stores: await expand(ctx, ctx.games.filter((g) => g.installed && g.platform !== 'pc' && keyOf(g) !== keyOf(game)).map((g) => g.installPath)),
  };
  if (Object.values(own).some((x) => !x)) return no('Не удалось проверить системные и личные папки.');
  let real;
  let reason = refusal(n, others, own);
  if (reason) return no(reason);
  try {
    const st = await lstat(ctx, dir);
    if (st.isSymbolicLink() || !st.isDirectory()) return no('Вместо папки игры здесь ссылка или файл.');
    real = normPath(await realpath(ctx, dir));
    reason = refusal(real, others, own);
    if (reason) return no(reason);
    if (isPc) {
      const realRoot = normPath(await realpath(ctx, root)); // саму выбранную папку разрешено задать ссылкой
      if (real === realRoot || !within(realRoot, real)) return no('Папка игры ведёт за пределы выбранной папки.');
    } else {
      const store = await lstat(ctx, pathFor(dir).join(dir, '.egstore'));
      const exe = game.launch && game.launch.path;
      const bad = () => no('Не удалось подтвердить, что это папка игры Epic.');
      if (store.isSymbolicLink() || !store.isDirectory() || typeof exe !== 'string' || !within(n, normPath(exe))) return bad();
      const inst = ctx.readEgstore(dir);
      const file = await lstat(ctx, exe);
      if (!inst || inst.appName !== String(game.id) || !file.isFile() || file.isSymbolicLink()) return bad();
    }
  } catch (e) {
    console.error('Удаление, проверка папки:', e && e.code);
    return no('Папка игры не найдена или недоступна. Обновите библиотеку.');
  }
  return { dir: pathFor(dir).normalize(dir), real };
}

// Решение, как удалять. ctx: { fsApi, runPowershell, games, pc: { roots, manual, isHung }, extraDirs, sysDirs, ownDirs }.
async function planUninstall(game, ctx) {
  const c = {
    games: [], extraDirs: [], ownDirs: [], personalDirs: [], sysDirs: {}, readEgstore: egstore.readInstall, ...ctx,
    pc: { roots: [], manual: [], ...(ctx && ctx.pc) },
  };
  c.isHung = c.pc.isHung || (() => false);
  const t = `«${game.title}»`;
  const plan = (method, text, confirm, extra = {}) => ({ method, title: 'Удалить игру?', text, confirm, ...extra });
  const unavailable = (why, how = 'Удалите её сами через Проводник.') => ({ method: 'unavailable', title: 'Отсюда удалить нельзя', text: `${why} ${how}`, confirm: null });
  const settings = () => ({ ...plan('settings', `Откроются «Установленные приложения» Windows. Найдите ${t} и нажмите «Удалить».`, 'Открыть список Windows', { url: APPS_URL }), title: 'Удалить через Windows?' });
  const installer = async (find) => {
    let cmd = null;
    try { cmd = await find(game, c); } catch (e) { console.error('Деинсталлятор:', e && e.message); }
    return cmd ? plan('installer', `Запустится программа удаления ${t}. Windows может спросить разрешение.`, 'Запустить удаление', cmd) : settings();
  };
  const id = String(game.id);
  const launch = game.launch || {};
  const trash = async () => {
    const r = await checkTrash(game, c);
    if (r.reason) return unavailable(r.reason, r.how);
    return plan('trash', `Папка «${r.dir}» со всем содержимым, включая сохранения внутри неё, переместится в Корзину. Место на диске освободится, когда вы очистите Корзину.`, 'Переместить в Корзину', { dir: r.dir, real: r.real });
  };

  // У склеенной записи id может быть от неустановленной копии: номер берём из ссылки запуска установленной.
  const launchId = (re) => {
    const url = launch.type === 'url' ? String(launch.url) : null;
    const found = url === null ? id : (re.exec(url) || [])[1];
    return /^\d+$/.test(found) ? found : null;
  };

  switch (game.platform) {
    case 'steam': {
      const sid = launchId(/^steam:\/\/rungameid\/(\d+)$/);
      return sid ? plan('steam', `Откроется Steam и попросит подтвердить удаление ${t}.`, 'Удалить в Steam', { url: `steam://uninstall/${sid}` }) : unavailable('Неизвестен номер игры в Steam.');
    }
    case 'ubisoft': {
      const uid = launchId(/^uplay:\/\/launch\/(\d+)\/0$/);
      return uid ? plan('ubisoft', `Откроется Ubisoft Connect и попросит подтвердить удаление ${t}.`, 'Удалить в Ubisoft Connect', { url: `uplay://uninstall/${uid}` }) : unavailable('Неизвестен номер игры в Ubisoft Connect.');
    }
    case 'epic':
      if (launch.type === 'url') return { ...plan('epic', `Лаунчер не может удалить игру Epic сам. Откроется библиотека Epic Games Launcher: найдите ${t}, нажмите «⋯» и выберите «Удалить».`, 'Открыть Epic Games Launcher', { url: EPIC_LIBRARY_URL }), title: 'Удалить игру через Epic?' };
      if (game.source === 'egstore' && launch.type === 'exe') return trash();
      return unavailable('Не хватает данных об установке игры.');
    case 'gog':
      return installer(gogInstaller);
    case 'ea':
    case 'battlenet':
      return installer(registryInstaller);
    case 'pc': {
      const first = await trash();
      if (first.method !== 'trash') return first;
      try {
        const { ok, locations, commands, icons } = await readJsonFrom(c, LOCATIONS_SCRIPT);
        if (ok !== true) throw new Error('ветки HKLM не прочитаны');
        const unquote = (x) => String(x).trim().replace(/^"+|"+$/g, '');
        const raw = [
          ...[].concat(locations || []).map(unquote),
          ...[].concat(commands || []).map((x) => (parseCommand(x) || {}).exe),
          ...[].concat(icons || []).map((x) => unquote(unquote(x).replace(/,\s*-?\d+$/, ''))),
        ].filter(isLocalPath);
        // Папка игры и пути Windows сравниваются как записаны и в раскрытом виде: любой из них может идти через ссылку.
        const mine = [normPath(game.installPath), first.real];
        const paths = new Set(raw.map(normPath));
        await Promise.all([...new Set(raw)].map(async (p) => { try { paths.add(normPath(await realpath(c, p))); } catch { /* остаётся как записан */ } }));
        const roots = await expand(c, c.pc.roots);
        if (!roots) throw new Error('выбранные папки не проверены');
        const inRoot = (p) => roots.some((x) => x !== p && within(x, p));
        const listed = [...paths].some((p) => mine.some((n) => within(n, p) || (inRoot(p) && within(p, n))))
          // команда вида rundll32 "...\игра\un.dll": ищем папку игры в тексте
          || [].concat(commands || []).some((x) => mine.some((n) => String(x).toLowerCase().replace(/\//g, '\\').split(n).slice(1).some((rest) => !rest || /^[\\" ]/.test(rest))));
        return listed ? settings() : first;
      } catch (e) {
        console.error('Список программ Windows:', e && e.message);
        return unavailable('Не удалось проверить список программ Windows.');
      }
    }
    default:
      return unavailable('Для этой платформы удаление не поддерживается.');
  }
}

const DONE = {
  steam: 'Подтвердите удаление в Steam',
  ubisoft: 'Подтвердите удаление в Ubisoft Connect',
  epic: 'В Epic: «⋯» у игры → «Удалить»',
  installer: 'Продолжите в окне программы удаления',
  settings: 'Найдите игру в списке и удалите её',
};
const no = (code, message) => ({ ok: false, code, message });
const changed = () => no('PLAN_CHANGED', CHANGED_MESSAGE);
// Что именно подтвердил пользователь.
const printOf = (p) => JSON.stringify([p.method, p.dir, p.real, p.url, p.file, p.args]);

// deps: fsApi, runPowershell, shell, getGames, getPcCtx, getExtraDirs, sysDirs, getOwnDirs, isRunning(key),
// getPersonalDirs, readEgstore, hasProtocol(url), beforeExternal(method), externalStarted(method), externalFailed(), onExternal(key), onTrashed(game).
function createUninstaller(deps) {
  const busy = new Set();
  const tokens = new Map(); // одноразовый token -> { key, print }
  const context = () => ({
    fsApi: deps.fsApi, runPowershell: deps.runPowershell, games: deps.getGames() || [], pc: deps.getPcCtx(),
    extraDirs: deps.getExtraDirs(), sysDirs: deps.sysDirs, ownDirs: deps.getOwnDirs(),
    personalDirs: deps.getPersonalDirs ? deps.getPersonalDirs() : [], readEgstore: deps.readEgstore || egstore.readInstall,
  });
  // Игра по ключу из запроса или готовый отказ.
  function find(req) {
    const key = req && typeof req.key === 'string' ? req.key : '';
    const game = (deps.getGames() || []).find((g) => keyOf(g) === key);
    if (!game) return { error: no('NOT_FOUND', 'Игра не найдена. Обновите библиотеку.') };
    if (!game.installed) return { error: no('NOT_INSTALLED', 'Игра не установлена.') };
    if (deps.isRunning(key)) return { error: no('RUNNING', 'Сначала закройте игру.') };
    return { key, game };
  }

  async function getPlan(req) {
    const { error, key, game } = find(req);
    if (error) return error;
    try {
      const p = await planUninstall(game, context());
      const { method, title, text, confirm } = p;
      if (!confirm) return { ok: true, method, title, text, confirm };
      const token = crypto.randomUUID();
      tokens.set(token, { key, print: printOf(p) });
      while (tokens.size > MAX_TOKENS) tokens.delete(tokens.keys().next().value);
      return { ok: true, method, title, text, confirm, token };
    } catch (e) {
      console.error('План удаления:', e);
      return no('FAILED', 'Не удалось проверить игру.');
    }
  }

  async function toTrash(key, game, confirmed) {
    const r = await checkTrash(game, { ...context(), isHung: deps.getPcCtx().isHung || (() => false) });
    if (r.reason) return no('UNAVAILABLE', r.reason);
    if (r.dir !== confirmed.dir || r.real !== confirmed.real) return changed();
    if (deps.isRunning(key)) return no('RUNNING', 'Сначала закройте игру.');
    try { await deps.shell.trashItem(r.dir); } catch (e) {
      console.error('Корзина:', e && e.message);
      return no('TRASH_FAILED', 'Не удалось переместить папку в Корзину. Файлы остались на месте. Закройте программы, которые используют папку, и попробуйте снова.');
    }
    deps.onTrashed(game);
    return { ok: true, method: 'trash', message: `«${game.title}» в Корзине. Очистите её, чтобы освободить место` };
  }

  async function external(key, p) {
    const fail = (code, message) => { deps.externalFailed(); return no(code, message); };
    if (p.method !== 'installer' && p.url !== APPS_URL && deps.hasProtocol && !deps.hasProtocol(p.url)) {
      return no('NO_CLIENT', 'Не найдена программа магазина. Установите её и попробуйте снова.');
    }
    deps.beforeExternal(p.method);
    try {
      if (p.method === 'installer') {
        const out = String(await deps.runPowershell(startScript(p.file, p.args, p.dir), { timeout: UAC_TIMEOUT_MS }));
        const result = out.trim().split(/\s+/).pop();
        if (result === 'CANCELLED') return fail('CANCELLED', 'Удаление отменено');
        if (result !== 'STARTED') return fail('FAILED', 'Не удалось запустить удаление.');
      } else {
        await deps.shell.openExternal(p.url);
      }
    } catch (e) {
      console.error('Удаление:', e && e.message);
      return fail('FAILED', p.method === 'installer' ? 'Не удалось запустить удаление.' : 'Не удалось открыть программу удаления.');
    }
    deps.externalStarted(p.method);
    deps.onExternal(key);
    return { ok: true, method: p.method, message: DONE[p.method] };
  }

  async function uninstall(req) {
    const { error, key, game } = find(req);
    if (error) return error;
    if (busy.has(key)) return no('BUSY', 'Удаление этой игры уже выполняется.');
    const token = typeof req.token === 'string' ? req.token : '';
    const saved = tokens.get(token);
    tokens.delete(token);
    if (!saved || saved.key !== key) return changed();
    busy.add(key);
    try {
      const p = await planUninstall(game, context());
      if (printOf(p) !== saved.print) return changed();
      if (deps.isRunning(key)) return no('RUNNING', 'Сначала закройте игру.');
      return p.method === 'trash' ? await toTrash(key, game, p) : await external(key, p);
    } catch (e) {
      console.error('Удаление:', e);
      return no('FAILED', 'Не удалось удалить игру.');
    } finally { busy.delete(key); }
  }

  return { getPlan, uninstall };
}

// После магазина или деинсталлятора: при фокусе окна перечитываем библиотеку, пока игра числится установленной (не дольше 30 минут).
function createPendingRefresh({ isInstalled, rescan, now = Date.now }) {
  const pending = new Map(); // ключ -> срок
  let last = null;
  let timer = null;
  function run() {
    for (const [key, until] of pending) if (now() >= until || !isInstalled(key)) pending.delete(key);
    if (!pending.size || (last !== null && now() - last >= 0 && now() - last < RESCAN_GAP_MS - 100)) return;
    last = now();
    rescan([...pending.keys()]);
  }
  return {
    add(key) { pending.set(key, now() + PENDING_MS); },
    onFocus() {
      if (!pending.size) return;
      run();
      if (timer) return;
      timer = setTimeout(() => { timer = null; run(); }, RESCAN_GAP_MS);
      if (timer.unref) timer.unref();
    },
    stop() { clearTimeout(timer); timer = null; pending.clear(); },
  };
}

module.exports = { planUninstall, createUninstaller, createPendingRefresh, parseCommand };
