#!/usr/bin/env node
'use strict';
// Проверка портативной сборки (ADR 0002, 3.3; AC-64).
// Использование: node scripts/check-portable.js <dist> <version>
//
// Проверяет:
//  1. в <dist> ровно один *.exe с именем GameLauncher-Portable-<version>.exe;
//  2. нет latest.yml, *.yml (кроме builder-debug.yml и builder-effective-config.yaml), *.blockmap, *Setup* (следов установщика и автообновления);
//  3. имя файла не содержит setup|install|update|patch;
//  4. в манифесте заглушки и <dist>/win-unpacked/Game Launcher.exe есть requestedExecutionLevel level="asInvoker"
//     и нет requireAdministrator / highestAvailable / uiAccess="true".
// Манифест хранится в .rsrc открытым текстом (UTF-8, иногда UTF-16LE), поэтому ищем по байтам.

const fs = require('fs');
const path = require('path');

const FORBIDDEN_NAME = /setup|install|update|patch/i;
// Служебные файлы electron-builder (журнал и итоговый конфиг), не метаданные автообновления; в артефакт не попадают.
const BUILDER_SERVICE_FILES = new Set(['builder-debug.yml', 'builder-effective-config.yaml']);
const QUOTE = '["\']';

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

function checkDist(dist, version) {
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
  return problems;
}

module.exports = { checkDist, manifestProblems };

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
  console.log(`OK: GameLauncher-Portable-${version}.exe, asInvoker, без установщика и файлов автообновления`);
}
