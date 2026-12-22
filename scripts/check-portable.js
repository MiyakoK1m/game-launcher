#!/usr/bin/env node
'use strict';
// Проверка портативной сборки (ADR 0002, 3.3; AC-64; ADR 0003, 6; AC-80).
// Использование: node scripts/check-portable.js <dist> <version>
//
// Проверяет:
//  1. в <dist> ровно один *.exe с именем GameLauncher-Portable-<version>.exe;
//  2. нет latest.yml, *.yml (кроме builder-debug.yml и builder-effective-config.yaml), *.blockmap, *Setup* (следов установщика и автообновления);
//  3. имя файла не содержит setup|install|update|patch;
//  4. в манифесте заглушки и <dist>/win-unpacked/Game Launcher.exe есть requestedExecutionLevel level="asInvoker"
//     и нет requireAdministrator / highestAvailable / uiAccess="true";
//  5. koffi.node для win32-x64 лежит в win-unpacked вне asar (из asar .node не грузится), это PE x64
//     и его SHA-256 совпадает с опубликованным в npm;
//  6. в win-unpacked/resources нет других .node и пакетов @koromix/koffi-* других платформ
//     (лишний .node появляется и тогда, когда install-скрипт koffi собрал его из исходников).
// Новая нативная зависимость требует добавить её файл в проверку 6 осознанно.
// Манифест хранится в .rsrc открытым текстом (UTF-8, иногда UTF-16LE), поэтому ищем по байтам.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const FORBIDDEN_NAME = /setup|install|update|patch/i;
// Служебные файлы electron-builder (журнал и итоговый конфиг), не метаданные автообновления; в артефакт не попадают.
const BUILDER_SERVICE_FILES = new Set(['builder-debug.yml', 'builder-effective-config.yaml']);
const QUOTE = '["\']';
const KOFFI_PACKAGE = 'koffi-win32-x64';
// Путь относительно win-unpacked/resources.
const KOFFI_NODE = `app.asar.unpacked/node_modules/@koromix/${KOFFI_PACKAGE}/win32_x64/koffi.node`;
const PE_MACHINE_X64 = 0x8664;
// SHA-256 koffi.node из @koromix/koffi-win32-x64. Обновлять вместе с версией koffi в package.json
// (npm pack @koromix/koffi-win32-x64@<версия>, sha256 файла win32_x64/koffi.node).
const KOFFI_VERSION = '3.5.1';
const KOFFI_SHA256 = '196305a93e64abcdbf4eec855df93546903c2dc31c511e076e609c9ceb7856e1';

function manifestProblems(buf, label) {
  const problems = [];
  const texts = [buf.toString('latin1'), buf.toString('utf16le'), buf.subarray(1).toString('utf16le')];
  const any = (re) => texts.some((t) => re.test(t));
  if (!any(new RegExp(`requestedExecutionLevel[^>]*level\\s*=\\s*${QUOTE}asInvoker${QUOTE}`))) {
    problems.push(`${label}: в манифесте нет requestedExecutionLevel level="asInvoker"`);
  }
  if (any(/requireAdministrator/)) problems.push(`${label}: в манифесте requireAdministrator`);
  if (any(/highestAvailable/)) problems.push(`${label}: в манифесте highestAvailable`);
  if (any(new RegExp(`uiAccess\\s*=\\s*${QUOTE}true${QUOTE}`, 'i'))) problems.push(`${label}: в манифесте uiAccess="true"`);
  return problems;
}

function isPeX64(buf) {
  if (buf.length < 0x40 || buf.toString('latin1', 0, 2) !== 'MZ') return false;
  const pe = buf.readUInt32LE(0x3c);
  return pe + 6 <= buf.length && buf.toString('latin1', pe, pe + 4) === 'PE\0\0' && buf.readUInt16LE(pe + 4) === PE_MACHINE_X64;
}

// Все файлы и папки внутри dir: относительные пути через '/'.
function walk(dir, prefix = '') {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const rel = prefix + e.name;
    const self = { rel, name: e.name, isDir: e.isDirectory() };
    return self.isDir ? [self, ...walk(path.join(dir, e.name), `${rel}/`)] : [self];
  });
}

function nativeProblems(resources, koffiSha256) {
  const problems = [];
  const koffi = path.join(resources, KOFFI_NODE);
  if (!fs.existsSync(koffi)) problems.push(`нет win-unpacked/resources/${KOFFI_NODE}`);
  else {
    const data = fs.readFileSync(koffi);
    const sha256 = crypto.createHash('sha256').update(data).digest('hex');
    if (!isPeX64(data)) problems.push('koffi.node не является PE для x64');
    else if (sha256 !== koffiSha256) problems.push(`SHA-256 koffi.node ${sha256} не совпадает с koffi ${KOFFI_VERSION} (${koffiSha256})`);
  }
  for (const e of walk(resources)) {
    if (!e.isDir && /\.node$/i.test(e.name) && e.rel !== KOFFI_NODE) {
      problems.push(`лишний нативный модуль win-unpacked/resources/${e.rel}`);
    }
    if (e.isDir && /(^|\/)@koromix\/[^/]+$/.test(e.rel) && e.name !== KOFFI_PACKAGE) {
      problems.push(`пакет koffi другой платформы: win-unpacked/resources/${e.rel}`);
    }
  }
  return problems;
}

// koffiSha256 подменяют только тесты на фикстурах; из командной строки и окружения его изменить нельзя.
function checkDist(dist, version, { koffiSha256 = KOFFI_SHA256 } = {}) {
  const problems = [];
  if (!fs.existsSync(dist) || !fs.statSync(dist).isDirectory()) return [`нет папки ${dist}`];
  const expected = `GameLauncher-Portable-${version}.exe`;
  if (FORBIDDEN_NAME.test(expected)) problems.push(`имя ${expected} содержит setup|install|update|patch`);

  const top = fs.readdirSync(dist, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);
  const exes = top.filter((n) => /\.exe$/i.test(n));
  if (exes.length !== 1) problems.push(`в ${dist} ожидался ровно один .exe, найдено ${exes.length}: ${exes.join(', ') || '-'}`);
  else if (exes[0] !== expected) problems.push(`имя файла ${exes[0]}, ожидалось ${expected}`);
  for (const n of top) {
    if (/\.ya?ml$/i.test(n) && !BUILDER_SERVICE_FILES.has(n.toLowerCase())) problems.push(`лишний файл ${n} (метаданные автообновления)`);
    if (/\.blockmap$/i.test(n)) problems.push(`лишний файл ${n}`);
    if (/setup/i.test(n)) problems.push(`лишний файл ${n} (установщик)`);
  }
  for (const n of exes) problems.push(...manifestProblems(fs.readFileSync(path.join(dist, n)), n));

  const inner = path.join(dist, 'win-unpacked', 'Game Launcher.exe');
  if (!fs.existsSync(inner)) problems.push('нет dist/win-unpacked/Game Launcher.exe');
  else problems.push(...manifestProblems(fs.readFileSync(inner), 'win-unpacked/Game Launcher.exe'));
  if (fs.existsSync(path.join(dist, 'win-unpacked', 'resources', 'app-update.yml'))) {
    problems.push('в win-unpacked/resources есть app-update.yml (автообновление должно быть удалено)');
  }
  problems.push(...nativeProblems(path.join(dist, 'win-unpacked', 'resources'), koffiSha256));
  return problems;
}

module.exports = { checkDist, manifestProblems, KOFFI_VERSION, KOFFI_SHA256 };

if (require.main === module) {
  const [dist, version] = process.argv.slice(2);
  if (!dist || !version) {
    console.error('Использование: node scripts/check-portable.js <dist> <version>');
    process.exit(2);
  }
  const problems = checkDist(dist, version);
  if (problems.length) {
    for (const p of problems) console.error(`::error::${p}`);
    process.exit(1);
  }
  console.log(`OK: GameLauncher-Portable-${version}.exe, asInvoker, koffi.node (win32-x64) вне asar, без установщика и файлов автообновления`);
}
