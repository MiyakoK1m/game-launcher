// Обращения к дискам, которые могут не отвечать (ADR 0004, раздел 3.5, риск R21). Зависший вызов держит поток libuv:
// пока он не завершился, новых обращений к тому же диску не делаем.
'use strict';
const path = require('path');
const { normPath, pathFor } = require('../scanners/folders');

function createDiskGuard(fsApi, { timeoutMs }) {
  const hung = new Map(); // диск -> число проходов с зависшим обращением
  // Диск по букве; путь другого вида (вне Windows - тесты) считается отдельным «диском».
  const driveOf = (p) => { const m = /^([A-Za-z0-9]+:)[\\/]/.exec(p); return m ? m[1].toLowerCase() : normPath(p); };
  const isHung = (p) => hung.has(driveOf(p));

  // Обёртка ФС, помнящая незавершённые вызовы. markHung() - после таймаута.
  function tracked(p) {
    const pending = new Set();
    const wrap = (name) => (...args) => {
      const call = fsApi.promises[name](...args);
      pending.add(call);
      const forget = () => pending.delete(call);
      call.then(forget, forget);
      return call;
    };
    return {
      api: { promises: { lstat: wrap('lstat'), stat: wrap('stat'), readdir: wrap('readdir') } },
      markHung() {
        if (!pending.size) return;
        const drive = driveOf(p);
        hung.set(drive, (hung.get(drive) || 0) + 1);
        Promise.allSettled([...pending]).then(() => { const n = hung.get(drive) - 1; if (n) hung.set(drive, n); else hung.delete(drive); });
      },
    };
  }

  // Обращение с таймаутом; бросает ошибку ФС или { code: 'ETIMEDOUT' }.
  function timed(p, run, ms = timeoutMs) {
    const timeout = () => Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' });
    if (isHung(p)) return Promise.reject(timeout());
    const t = tracked(p);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { t.markHung(); reject(timeout()); }, ms);
      run(t.api.promises).then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
    });
  }
  const stat = (p, ms) => timed(p, (fsp) => fsp.lstat(p), ms);

  // Файл без reparse point: по записи каталога, а не lstat. На Windows readdir помечает ссылкой любую reparse point
  // (в том числе облачную заглушку OneDrive), lstat такую заглушку показывает обычным файлом. Нужно только для значков.
  async function isPlainFile(p) {
    const P = pathFor(p);
    const name = P.basename(p).toLowerCase();
    const entries = await timed(p, (fsp) => fsp.readdir(P.dirname(p), { withFileTypes: true }));
    return entries.some((e) => e.name.toLowerCase() === name && e.isFile() && !e.isSymbolicLink());
  }

  // Состояние вручную добавленного файла (FS-54): «файл не найден» отличается от «диск недоступен».
  async function fileStatus(p, ms) {
    try {
      const st = await stat(p, ms);
      return st.isFile() && !st.isSymbolicLink() ? 'ok' : 'missing';
    } catch (e) {
      if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') return 'unavailable';
      try { await stat(path.win32.parse(p).root); return 'missing'; } catch { return 'unavailable'; }
    }
  }

  return { isHung, driveOf, timed, tracked, stat, isPlainFile, fileStatus };
}

module.exports = { createDiskGuard };
