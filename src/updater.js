'use strict';
// Автообновление из GitHub Releases (electron-updater, провайдер github, репозиторий MiyakoK1m/game-launcher).
// Модуль не зависит от Electron: autoUpdater, таймеры и отправка статуса передаются снаружи (см. main.js), поэтому логика тестируется в test/run.js.
//
// БЕЗОПАСНОСТЬ
// - Источник обновлений задан только сборкой (build.publish в package.json -> app-update.yml). setFeedURL не вызывается,
//   renderer не может указать URL или канал. Загрузка идёт по HTTPS с github.com (и редиректом на *.githubusercontent.com).
//   disableWebInstaller = true: web-установщики (докачка пакета по произвольному URL из latest.yml) отключены. Хука для проверки
//   абсолютных URL в latest.yml у electron-updater нет; целостность держит sha512 из latest.yml (он приходит по HTTPS из релиза
//   нашего репозитория), а перед установкой мы перехэшируем файл на диске (см. install()).
// - Проверка подписи: electron-updater (NsisUpdater.verifySignature) вызывает проверку подписи скачанного установщика только если
//   в app-update.yml есть publisherName; иначе пропускает (возвращает null). Пока приложение НЕ подписано, publisherName НЕ
//   указываем, иначе неподписанные обновления будут отвергаться.
//   TODO после получения сертификата SignPath Foundation: добавить в package.json build.publish.publisherName = ['SignPath Foundation']
//   (в electron-builder 26 такого поля нет в build.win; оно есть в опциях провайдера публикации, scheme.json: GithubOptions.publisherName).
//   devops-engineer добавит проверку наличия publisherName в app-update.yml готовой сборки в CI.
//   Встроенная проверка electron-updater при ошибке PowerShell молча пропускает проверку (fail-open), поэтому подставляем свою
//   (verifyInstallerSignature): Status == Valid, CN сертификата из списка издателей, ProductName == «Game Launcher»; любая ошибка
//   или таймаут = отказ. Она вызывается библиотекой только когда publisherName есть в app-update.yml, т. е. до подписи ни на что не влияет.
// - Установка выполняется в двух случаях, и в обоих сначала проходит НАША проверка (verifyDownloaded): перехэш файла на диске
//   против sha512 из latest.yml и, если в app-update.yml есть publisherName, повторная проверка подписи:
//   1) по кнопке «Перезапустить и обновить» (install(): quitAndInstall(тихо, с запуском после установки));
//   2) при реальном выходе из приложения (installOnQuit(), вызывается из main в before-quit: quitAndInstall(тихо, без запуска)).
//   Встроенная установка при выходе библиотеки (autoInstallOnAppQuit) ОТКЛЮЧЕНА: она ставила бы файл без перехэша.
//   Если проверка не прошла, обновление не ставится, приложение просто закрывается (причина пишется в лог).
// - Установщик NSIS собирается «только для текущего пользователя» (build/installer.nsh, allowElevation: false): обновление
//   ставится без UAC и прав администратора в %LOCALAPPDATA%\Programs.

const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const { execFile } = require('child_process');

const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;   // повторная проверка раз в 6 часов
const RETRY_AFTER_ERROR_MS = 15 * 60 * 1000;    // после ошибки фоновой проверки один повтор через 15 минут
const START_DELAY_MS = 10 * 1000;               // первая проверка через ~10 с после показа окна
const HIDDEN_START_DELAY_MS = 60 * 1000;        // при запуске свёрнутым (--hidden) через 60 с, не мешая сканированию библиотеки
const PRODUCT_NAME = 'Game Launcher';           // ожидаемый ProductName в свойствах подписанного установщика
const SIGNATURE_TIMEOUT_MS = 30 * 1000;
const INSTALL_START_TIMEOUT_MS = 10 * 1000;    // после quitAndInstall приложение должно выйти; иначе считаем, что установка не запустилась
const STATES = ['checking', 'available', 'not-available', 'downloading', 'downloaded', 'error', 'unsupported'];

const UNSUPPORTED_TEXT = {
  dev: 'Режим разработки: автообновление отключено',
  portable: 'Портативная версия не обновляется автоматически',
  platform: 'Автообновление доступно только в Windows',
  error: 'Не удалось загрузить модуль автообновления',
};

// Автообновление работает только в упакованном NSIS-приложении на Windows (не portable, не `electron .`).
function decideSupport({ isPackaged, portableFile, platform = 'win32' } = {}) {
  if (platform !== 'win32') return { supported: false, reason: 'platform' };
  if (!isPackaged) return { supported: false, reason: 'dev' };
  if (typeof portableFile === 'string' && portableFile.trim() !== '') return { supported: false, reason: 'portable' };
  return { supported: true, reason: null };
}

// Строгая проверка запроса set-auto-update: только { enabled: boolean }, лишние поля отбрасываем.
function validateAutoUpdateRequest(req) {
  if (!req || typeof req !== 'object' || Array.isArray(req)) throw new Error('Неверный запрос настройки обновлений');
  if (typeof req.enabled !== 'boolean') throw new Error('Параметр enabled должен быть true/false');
  return { enabled: req.enabled };
}

const NET_RE = /net::|ENOTFOUND|ECONN|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|socket hang up|ERR_INTERNET|getaddrinfo/i;
const NO_RELEASES_TEXT = 'Пока нет опубликованных версий';
const NO_UPDATE_FILE_TEXT = 'В последнем релизе нет файла обновления';

function httpStatus(err, raw) {
  if (err && Number.isInteger(err.statusCode)) return err.statusCode;
  const c = err && typeof err.code === 'string' ? /^HTTP_ERROR_(\d{3})$/.exec(err.code) : null;
  if (c) return Number(c[1]);
  const m = /\b(?:HttpError:\s*|HTTP error:\s*)?(403|404|429|5\d\d)\s+[A-Za-z]/.exec(raw);
  return m ? Number(m[1]) : null;
}

// Разбор ошибки electron-updater: { kind: 'none' (не ошибка, состояние not-available) | 'error', message }.
// Коды: ERR_UPDATER_NO_PUBLISHED_VERSIONS ("No published versions on GitHub") — релизов ещё нет;
// ERR_UPDATER_CHANNEL_FILE_NOT_FOUND (404 на latest.yml) — в релизе нет файла обновления;
// ERR_UPDATER_LATEST_VERSION_NOT_FOUND — обёртка над ошибкой запроса последней версии (при 404 — релизов нет).
function classifyError(err, opts) {
  try { return classifyErrorUnsafe(err, opts); } catch { return { kind: 'error', message: 'Не удалось проверить обновления' }; }
}
function classifyErrorUnsafe(err, opts) {
  const prefix = opts && opts.phase === 'downloading' ? 'Не удалось загрузить обновление' : 'Не удалось проверить обновления';
  const msg = err && typeof err === 'object' && typeof err.message === 'string' ? err.message : '';
  const codeStr = err && typeof err === 'object' && typeof err.code === 'string' ? err.code : '';
  const raw = typeof err === 'string' ? err : (msg || codeStr);
  const code = codeStr;
  if (code === 'ERR_UPDATER_NO_PUBLISHED_VERSIONS' || /^No published versions on GitHub/i.test(raw)) return { kind: 'none', message: NO_RELEASES_TEXT };
  if (code === 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND') return { kind: 'none', message: NO_UPDATE_FILE_TEXT };
  // Обёртка GitHubProvider: "...please ensure a production release exists: ${e.stack || e.message}" — статус смотрим только в первой строке, после исключения сетевых ошибок.
  const firstLine = raw.split('\n')[0];
  // electron-updater оборачивает её ещё раз в ERR_UPDATER_INVALID_RELEASE_FEED («Cannot parse releases feed: …») — первая строка та же.
  if ((code === 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND' || code === 'ERR_UPDATER_INVALID_RELEASE_FEED') && !NET_RE.test(firstLine) && /exists:\s*(?:HttpError:\s*)?404\b/i.test(firstLine)) return { kind: 'none', message: NO_RELEASES_TEXT };
  if (NET_RE.test(raw) || NET_RE.test(code)) return { kind: 'error', message: 'Нет связи с GitHub. Проверьте подключение к интернету.' };
  const st = httpStatus(err, raw.split('\nXML:\n')[0]); // XML фида (заметки к релизам) в разбор статуса не берём
  if (st === 429 || (st === 403 && /rate limit|<html|<!doctype/i.test(raw)) || /rate limit exceeded/i.test(raw)) return { kind: 'error', message: 'GitHub временно ограничил число запросов. Попробуйте позже.' };
  if (st === 403) return { kind: 'error', message: 'GitHub отказал в доступе к обновлениям (403). Попробуйте позже.' };
  if (st === 404) return { kind: 'error', message: 'Файлы обновления не найдены на GitHub (404).' };
  if (st && st >= 500) return { kind: 'error', message: 'Сервер GitHub временно недоступен. Попробуйте позже.' };
  // Неизвестная ошибка: только короткая причина из первой строки (без стека, HTML и путей).
  const first = firstLine.trim();
  if (!first || /<\s*(html|!doctype)/i.test(first)) return { kind: 'error', message: prefix };
  return { kind: 'error', message: `${prefix}: ${first.slice(0, 120)}` };
}
// Короткое сообщение без стека и без подробностей: в UI не выводим сырой текст сетевых ошибок.
function errorMessage(err) { return classifyError(err).message; }

function installErrorMessage(err) {
  const raw = String((err && (err.message || err.code)) || err || '');
  const first = raw.split('\n')[0].trim().slice(0, 120);
  return first ? `Не удалось запустить установку: ${first}` : 'Не удалось запустить установку';
}

// Маппинг событий autoUpdater в статус для renderer. Возвращает null для неизвестных событий.
function mapEvent(name, payload, ctx) {
  const p = payload || {};
  switch (name) {
    case 'checking-for-update': return { state: 'checking' };
    case 'update-available': return { state: 'available', version: typeof p.version === 'string' ? p.version : null };
    case 'update-not-available': return { state: 'not-available' };
    case 'download-progress': {
      const n = Number(p.percent);
      return { state: 'downloading', percent: Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : 0 };
    }
    case 'update-downloaded': return { state: 'downloaded', version: typeof p.version === 'string' ? p.version : null, percent: 100 };
    case 'error': {
      const c = classifyError(payload, { phase: ctx && ctx.phase });
      return c.kind === 'none' ? { state: 'not-available', message: c.message } : { state: 'error', message: c.message };
    }
    default: return null;
  }
}

const EVENTS = ['checking-for-update', 'update-available', 'update-not-available', 'download-progress', 'update-downloaded', 'error'];

// Ожидаемый sha512 (base64) установщика из информации об обновлении (latest.yml, событие update-downloaded).
// files[].url — имя файла; берём запись, совпадающую с именем скачанного файла, иначе единственную .exe; запасной вариант — sha512 верхнего уровня.
function expectedInstallerSha512(info, installerPath) {
  if (!info || typeof info !== 'object') return null;
  const ok = (v) => (typeof v === 'string' && /^[A-Za-z0-9+/]{86}==$/.test(v) ? v : null);
  const files = Array.isArray(info.files) ? info.files.filter((f) => f && typeof f.url === 'string' && /\.exe$/i.test(f.url)) : [];
  const base = typeof installerPath === 'string' ? path.win32.basename(installerPath.replace(/\//g, '\\')).toLowerCase() : '';
  const name = (f) => { let u = f.url; try { u = decodeURIComponent(u); } catch { /* оставляем как есть */ } return path.win32.basename(u.replace(/\//g, '\\')).toLowerCase(); };
  const exact = files.find((f) => base && name(f) === base);
  if (exact) return ok(exact.sha512);
  if (files.length === 1) return ok(files[0].sha512); // одно имя: если файл подменён, хэш всё равно не совпадёт
  if (files.length === 0) return ok(info.sha512);
  return null; // несколько .exe и ни один не совпал с файлом: не угадываем
}

function sha512File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha512');
    const s = fs.createReadStream(file);
    s.on('error', reject);
    s.on('data', (c) => h.update(c));
    s.on('end', () => resolve(h.digest('base64')));
  });
}

// --- Проверка подписи установщика (включается библиотекой только при publisherName в app-update.yml) ---
const POWERSHELL = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
// Путь к файлу передаётся через переменную окружения, не подстановкой в текст команды: инъекция через имя файла невозможна.
const SIGNATURE_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  'try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }',
  '$f = $env:GL_UPDATE_FILE',
  '$s = Get-AuthenticodeSignature -LiteralPath $f',
  '$cn = $null',
  'if ($s.SignerCertificate) { $cn = $s.SignerCertificate.GetNameInfo([System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false) }',
  '$pn = (Get-Item -LiteralPath $f).VersionInfo.ProductName',
  '@{ status = [string]$s.Status; cn = $cn; productName = $pn } | ConvertTo-Json -Compress',
].join('; ');

// Чистое решение по выводу PowerShell: null = подпись принята, строка = причина отказа.
function evaluateSignatureOutput(stdout, publisherNames, productName = PRODUCT_NAME) {
  let d;
  try { d = JSON.parse(String(stdout == null ? '' : stdout).replace(/^\uFEFF/, '').trim()); } catch { return 'Не удалось разобрать результат проверки подписи'; }
  if (!d || typeof d !== 'object' || Array.isArray(d)) return 'Не удалось разобрать результат проверки подписи';
  if (d.status !== 'Valid') return `Подпись установщика недействительна (${typeof d.status === 'string' ? d.status.slice(0, 40) : 'нет данных'})`;
  const names = Array.isArray(publisherNames) ? publisherNames.filter((n) => typeof n === 'string' && n !== '') : [];
  if (names.length === 0) return 'Не задан допустимый издатель';
  if (typeof d.cn !== 'string' || !names.includes(d.cn)) return 'Установщик подписан другим издателем';
  if (d.productName !== productName) return 'Имя продукта в установщике не совпадает';
  return null;
}

// Возвращает Promise<string|null>; никогда не отклоняется: любая ошибка или таймаут = отказ.
function verifyInstallerSignature(publisherNames, file, opts = {}) {
  const run = opts.execFile || execFile;
  return new Promise((resolve) => {
    if (typeof file !== 'string' || file === '') return resolve('Не указан файл установщика');
    try {
      run(opts.powershell || POWERSHELL, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SIGNATURE_SCRIPT],
        { timeout: opts.timeoutMs || SIGNATURE_TIMEOUT_MS, windowsHide: true, maxBuffer: 1024 * 1024, env: { ...process.env, GL_UPDATE_FILE: file } },
        (error, stdout) => {
          if (error) return resolve(error.killed ? 'Проверка подписи не уложилась в отведённое время' : 'Не удалось проверить подпись установщика');
          resolve(evaluateSignatureOutput(stdout, publisherNames, opts.productName));
        });
    } catch { resolve('Не удалось проверить подпись установщика'); }
  });
}

function unsupportedInfo(reason, currentVersion) {
  return { state: 'unsupported', version: null, percent: null, message: UNSUPPORTED_TEXT[reason] || null, manual: false, reason, currentVersion: currentVersion || null, autoUpdate: false, supported: false };
}

// deps:
//   isPackaged, portableFile, platform — для decideSupport
//   getAutoUpdater() — возвращает объект autoUpdater (вызывается только если автообновление поддерживается; если бросает — состояние unsupported/'error')
//   getAutoUpdate() — включена ли автоматическая проверка (читается из настроек при каждом срабатывании таймера)
//   onStatus(status) — получатель статусов (main отправляет их в renderer и обновляет трей)
//   onBeforeInstall() — необязательно: вызывается прямо перед quitAndInstall
//   onInstallFailed() — необязательно: вызывается, если установка не запустилась (откат того, что сделал onBeforeInstall)
//   installStartTimeoutMs — необязательно: сколько ждать выхода приложения после quitAndInstall (по умолчанию 10 с)
//   hashFile(path) — необязательно: Promise<base64 sha512> (по умолчанию потоковый crypto)
//   currentVersion, timers {setTimeout, clearTimeout}, log
function createUpdater(deps) {
  const timers = deps.timers || { setTimeout, clearTimeout };
  const log = deps.log || (() => {});
  const hashFile = deps.hashFile || sha512File;
  let support = decideSupport(deps);
  let au = null;
  if (support.supported) {
    try {
      au = deps.getAutoUpdater();
      if (!au) throw new Error('autoUpdater недоступен');
      au.autoDownload = true;
      au.autoInstallOnAppQuit = false; // установку при выходе делаем сами (installOnQuit) с перехэшем и проверкой подписи
      au.allowPrerelease = false;
      au.allowDowngrade = false;
      au.disableWebInstaller = true;
      // Своя проверка подписи; библиотека вызывает её только если в app-update.yml есть publisherName (до подписи не используется).
      try { au.verifyUpdateCodeSignature = (names, file) => verifyInstallerSignature(names, file); } catch (e) { log('verifyUpdateCodeSignature:', e); }
      for (const ev of EVENTS) au.on(ev, (payload) => onEvent(ev, payload));
    } catch (e) {
      log('electron-updater:', e);
      au = null;
      support = { supported: false, reason: 'error' };
    }
  }
  let timer = null;
  let manual = false;
  let checking = false;
  let installing = false;
  let installTimer = null;   // таймаут «quitAndInstall молча проигнорирован / приложение не вышло»
  let errorSeen = false;     // в текущей проверке уже пришло событие 'error'
  let retried = false;       // следующий запуск таймера уже был повтором после ошибки
  let downloadedInfo = null; // payload update-downloaded (путь к файлу и sha512)
  let status = { state: support.supported ? 'idle' : 'unsupported', version: null, percent: null, message: support.supported ? null : UNSUPPORTED_TEXT[support.reason], manual: false };
  if (!support.supported) status.reason = support.reason;

  const autoOn = () => { try { return !!deps.getAutoUpdate(); } catch (e) { log('getAutoUpdate:', e); return false; } };

  function emit(patch) {
    const keepVersion = patch.state === 'downloading' ? status.version : null; // версия известна из 'available'
    status = { state: patch.state, version: patch.version !== undefined ? patch.version : keepVersion, percent: patch.percent !== undefined ? patch.percent : null, message: patch.message !== undefined ? patch.message : null, manual };
    if (patch.reason) status.reason = patch.reason;
    try { deps.onStatus && deps.onStatus({ ...status }); } catch (e) { log('onStatus:', e); }
  }

  // Установка не запустилась: откатываем флаги, остаёмся в downloaded с сообщением (кнопка снова доступна).
  function clearInstallTimer() { if (installTimer != null) { timers.clearTimeout(installTimer); installTimer = null; } }

  function failInstall(err, text) {
    installing = false;
    clearInstallTimer();
    // Библиотека оставляет quitAndInstallCalled = true при асинхронном сбое запуска, и повторный quitAndInstall молча игнорируется.
    try { if (au) au.quitAndInstallCalled = false; } catch { /* поле необязательное */ }
    try { deps.onInstallFailed && deps.onInstallFailed(); } catch (e) { log('onInstallFailed:', e); }
    const message = text || installErrorMessage(err);
    emit({ state: 'downloaded', version: status.version, percent: 100, message });
    return message;
  }

  function onEvent(name, payload) {
    if (installing && name === 'error') { failInstall(payload); return; }
    if (name === 'error') errorSeen = true;
    const m = mapEvent(name, payload, { phase: ['available', 'downloading'].includes(status.state) ? 'downloading' : status.state });
    if (!m) return;
    if (status.state === 'downloaded' && m.state !== 'downloaded') return; // загруженное обновление не затираем поздними событиями
    if (name === 'update-downloaded') downloadedInfo = payload && typeof payload === 'object' ? payload : null;
    emit(m);
  }

  async function checkNow({ manual: isManual = false } = {}) {
    if (!support.supported) { emit({ state: 'unsupported', message: UNSUPPORTED_TEXT[support.reason], reason: support.reason }); return getInfo(); }
    if (checking) { if (isManual) manual = true; return getInfo(); } // ручная проверка во время фоновой: результат покажем тостом
    if (['available', 'downloading', 'downloaded'].includes(status.state)) return getInfo(); // уже идёт загрузка или всё готово
    checking = true;
    manual = !!isManual;
    errorSeen = false;
    try {
      const res = await au.checkForUpdates();
      if (res == null && status.state === 'checking') emit({ state: 'not-available' }); // updater неактивен — событий не будет
    } catch (e) {
      if (!errorSeen && status.state !== 'error') emit(mapEvent('error', e, { phase: 'checking' })); // обычно 'error' уже пришёл событием
    } finally {
      checking = false;
    }
    return getInfo();
  }

  function clearTimer() { if (timer != null) { timers.clearTimeout(timer); timer = null; } }
  function schedule(delay) {
    clearTimer();
    if (!support.supported || !autoOn()) return;
    timer = timers.setTimeout(async () => {
      timer = null;
      let next = CHECK_INTERVAL_MS;
      try {
        if (autoOn()) {
          await checkNow({ manual: false });
          if (status.state === 'error') { if (!retried) next = RETRY_AFTER_ERROR_MS; retried = !retried; } else retried = false;
        }
      } catch (e) {
        log('автопроверка обновлений:', e);
      } finally {
        try { schedule(next); } catch (e) { log('schedule:', e); }
      }
    }, delay);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  // Запуск расписания: первая проверка через initialDelayMs (по умолчанию 10 с), далее раз в 6 часов
  // (после ошибки фоновой проверки один повтор через 15 минут).
  function start({ initialDelayMs = START_DELAY_MS } = {}) {
    if (!support.supported) { emit({ state: 'unsupported', message: UNSUPPORTED_TEXT[support.reason], reason: support.reason }); return; }
    retried = false;
    schedule(initialDelayMs);
  }

  // Вызывается после сохранения настройки. Включение запускает проверку вскоре, выключение гасит таймер (загрузка в процессе не прерывается).
  function setAutoUpdate(enabled) {
    retried = false;
    if (enabled) schedule(2000); else clearTimer();
  }

  // Перед установкой перехэшируем файл и сверяем с sha512 из информации об обновлении. Возвращает текст отказа или null.
  async function verifyDownloaded() {
    let file = null;
    try { file = au.installerPath || null; } catch { file = null; }
    if (!file && downloadedInfo && typeof downloadedInfo.downloadedFile === 'string') file = downloadedInfo.downloadedFile;
    if (!file) return 'Файл обновления не найден';
    const expected = expectedInstallerSha512(downloadedInfo, file);
    if (!expected) return 'Нет контрольной суммы обновления: установка отменена';
    let actual;
    try { actual = await hashFile(file); } catch (e) { log('hashFile:', e); return 'Не удалось прочитать файл обновления'; }
    if (actual !== expected) return 'Файл обновления повреждён (контрольная сумма не совпала): установка отменена';
    // Повторная проверка подписи: библиотека сама решает по publisherName из app-update.yml (нет publisherName -> null).
    if (typeof au.verifySignature === 'function') {
      let sig;
      try { sig = await au.verifySignature(file); } catch (e) { log('verifySignature:', e); return 'Не удалось проверить подпись обновления: установка отменена'; }
      if (sig) return `${String(sig).split('\n')[0].slice(0, 120)}: установка отменена`;
    }
    return null;
  }

  // Общая часть установки. silent/runAfter передаются в quitAndInstall(isSilent, isForceRunAfter).
  async function runInstall({ silent, runAfter }) {
    installing = true;
    try {
      const bad = await verifyDownloaded();
      if (!installing) return false; // за время проверки пришёл 'error' (failInstall уже выполнен)
      if (bad) throw Object.assign(new Error(bad), { userText: bad });
      if (deps.onBeforeInstall) deps.onBeforeInstall();
      au.quitAndInstall(silent, runAfter); // асинхронные сбои придут событием 'error'
      if (!installing) return false; // 'error' пришёл синхронно внутри quitAndInstall, откат уже выполнен
      // Если приложение не вышло за отведённое время (quitAndInstall проигнорирован), откатываемся: кнопка снова доступна.
      clearInstallTimer();
      installTimer = timers.setTimeout(() => {
        installTimer = null;
        if (installing) failInstall(null, 'Установка не запустилась: приложение не завершилось. Попробуйте ещё раз');
      }, deps.installStartTimeoutMs || INSTALL_START_TIMEOUT_MS);
      if (installTimer && typeof installTimer.unref === 'function') installTimer.unref();
    } catch (e) {
      const message = failInstall(e, e && e.userText);
      throw new Error(message);
    }
    return true;
  }

  // Кнопка «Перезапустить и обновить»: тихая установка и запуск приложения после неё.
  async function install({ silent = true, runAfter = true } = {}) {
    if (!support.supported || status.state !== 'downloaded') throw new Error('Обновление ещё не загружено');
    if (installing) return true;
    return runInstall({ silent: silent !== false, runAfter: runAfter !== false });
  }

  // Нужна ли установка при выходе: обновление скачано и установка ещё не идёт.
  function canInstallOnQuit() { return support.supported && status.state === 'downloaded' && !installing; }

  // Вызывается из main при реальном выходе (before-quit, не завершение сеанса Windows). Тихая установка без запуска после неё.
  // Никогда не отклоняется: true = quitAndInstall вызван (приложение закроет сама библиотека), false = не ставим (причина в логе), выходим как обычно.
  async function installOnQuit() {
    if (!canInstallOnQuit()) return false;
    try { return await runInstall({ silent: true, runAfter: false }); } catch (e) { log('установка при выходе отменена:', e && e.message); return false; }
  }

  function getInfo() {
    return { ...status, currentVersion: deps.currentVersion || null, autoUpdate: autoOn(), supported: support.supported, reason: support.reason };
  }

  return { start, checkNow, setAutoUpdate, install, installOnQuit, canInstallOnQuit, getInfo, getStatus: () => ({ ...status }), isInstalling: () => installing, dispose: clearTimer };
}

module.exports = {
  CHECK_INTERVAL_MS, RETRY_AFTER_ERROR_MS, START_DELAY_MS, HIDDEN_START_DELAY_MS, PRODUCT_NAME, INSTALL_START_TIMEOUT_MS, STATES, UNSUPPORTED_TEXT,
  decideSupport, validateAutoUpdateRequest, errorMessage, classifyError, NO_RELEASES_TEXT, NO_UPDATE_FILE_TEXT, installErrorMessage, mapEvent, expectedInstallerSha512,
  evaluateSignatureOutput, verifyInstallerSignature, unsupportedInfo, createUpdater,
};
