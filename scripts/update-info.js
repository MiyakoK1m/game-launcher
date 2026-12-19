#!/usr/bin/env node
'use strict';
// Проверка и пересчёт метаданных автообновления (latest.yml + .blockmap) для NSIS-установщика.
//
//   node scripts/update-info.js check   <dir> <version>
//     Проверяет сборку electron-builder в <dir>: latest.yml, установщик и blockmap согласованы.
//
//   node scripts/update-info.js refresh <latest.yml> <signedDir> <outDir>
//     После подписи .exe хэш и размер установщика изменились. Копирует подписанные .exe в <outDir>,
//     строит для установщика новый .blockmap, переписывает sha512/size в latest.yml и проверяет результат.
//
// Нужны установленные зависимости проекта (npm ci --ignore-scripts): js-yaml и app-builder-lib
// (из них же electron-builder строит blockmap, поэтому формат совпадает).

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const yaml = require('js-yaml');

function fail(msg) {
  console.error(`::error::${msg}`);
  process.exit(1);
}

function sha512Base64(file) {
  const h = crypto.createHash('sha512');
  h.update(fs.readFileSync(file));
  return h.digest('base64');
}

function loadYml(file) {
  if (!fs.existsSync(file)) fail(`Не найден ${file}`);
  const doc = yaml.load(fs.readFileSync(file, 'utf8'));
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.files) || doc.files.length === 0) {
    fail(`${file}: неожиданный формат (нет files[])`);
  }
  return doc;
}

// Проверка согласованности: latest.yml <-> установщик <-> blockmap. version == null: версию не сверять.
function verifyDir(dir, version) {
  const ymlPath = path.join(dir, 'latest.yml');
  const doc = loadYml(ymlPath);
  const entry = doc.files[0];
  const name = entry.url;
  if (version != null) {
    const expected = `GameLauncher-Setup-${version}.exe`;
    if (String(doc.version) !== version) fail(`latest.yml: version=${doc.version}, ожидалось ${version}`);
    if (doc.path !== expected) fail(`latest.yml: path=${doc.path}, ожидалось ${expected}`);
    if (name !== expected) fail(`latest.yml: files[0].url=${name}, ожидалось ${expected}`);
  }
  if (doc.path !== name) fail(`latest.yml: path (${doc.path}) != files[0].url (${name})`);
  if (path.basename(name) !== name) fail(`latest.yml: имя файла не должно содержать путь: ${name}`);

  const exe = path.join(dir, name);
  if (!fs.existsSync(exe)) fail(`latest.yml ссылается на ${name}, но файла нет в ${dir}`);
  const size = fs.statSync(exe).size;
  const hash = sha512Base64(exe);
  if (entry.size !== size) fail(`${name}: size в latest.yml (${entry.size}) != фактический (${size})`);
  if (entry.sha512 !== hash) fail(`${name}: files[0].sha512 в latest.yml не совпадает с файлом`);
  if (doc.sha512 !== undefined && doc.sha512 !== hash) fail(`${name}: sha512 верхнего уровня в latest.yml не совпадает с файлом`);

  const bm = path.join(dir, `${name}.blockmap`);
  if (!fs.existsSync(bm)) fail(`Нет ${name}.blockmap (дифференциальные обновления требуют его)`);
  let map;
  try {
    map = JSON.parse(zlib.gunzipSync(fs.readFileSync(bm)).toString('utf8'));
  } catch (e) {
    fail(`${name}.blockmap не читается как gzip+JSON: ${e.message}`);
  }
  if (map.version !== '2' || !Array.isArray(map.files) || map.files.length !== 1) fail(`${name}.blockmap: неожиданная структура`);
  const total = map.files[0].sizes.reduce((a, b) => a + b, 0);
  if (total !== size) fail(`${name}.blockmap описывает ${total} байт, а файл ${size}: blockmap не от этого файла`);
  console.log(`OK: ${name}, size=${size}, sha512 совпадает, blockmap согласован (${map.files[0].sizes.length} блоков)`);
}

async function refresh(ymlIn, signedDir, outDir) {
  const doc = loadYml(ymlIn);
  const name = doc.files[0].url;
  const signedExe = path.join(signedDir, name);
  if (!fs.existsSync(signedExe)) fail(`В ${signedDir} нет подписанного ${name}`);

  fs.mkdirSync(outDir, { recursive: true });
  const exes = fs.readdirSync(signedDir).filter((f) => f.toLowerCase().endsWith('.exe'));
  for (const f of exes) fs.copyFileSync(path.join(signedDir, f), path.join(outDir, f));

  const outExe = path.join(outDir, name);
  // ВНУТРЕННИЙ путь app-builder-lib (не публичный API): при обновлении electron-builder проверьте,
  // что модуль out/targets/blockmap/blockmap и функция buildBlockMap(file, compression, outFile) на месте
  // (и что test/update-info.test.js проходит), иначе job update-info упадёт и подписанный релиз не выйдет.
  let buildBlockMap;
  try {
    ({ buildBlockMap } = require('app-builder-lib/out/targets/blockmap/blockmap'));
    if (typeof buildBlockMap !== 'function') throw new Error('buildBlockMap не экспортируется');
  } catch (e) {
    fail('Не удалось загрузить app-builder-lib/out/targets/blockmap/blockmap (' + e.message + '). '
      + 'Вероятно, версия electron-builder изменила внутреннюю структуру: проверьте путь модуля в '
      + 'node_modules/app-builder-lib/out/targets/blockmap/ и обновите scripts/update-info.js. '
      + 'Также убедитесь, что выполнен npm ci --ignore-scripts.');
  }
  const info = await buildBlockMap(outExe, 'gzip', `${outExe}.blockmap`);

  doc.files[0].sha512 = info.sha512;
  doc.files[0].size = info.size;
  if (doc.sha512 !== undefined) doc.sha512 = info.sha512;
  if (doc.sha2 !== undefined) doc.sha2 = crypto.createHash('sha256').update(fs.readFileSync(outExe)).digest('hex');
  // blockMapSize относится к встроенному blockmap; у нас отдельный файл.
  delete doc.files[0].blockMapSize;
  fs.writeFileSync(path.join(outDir, 'latest.yml'), yaml.dump(doc, { lineWidth: -1 }));

  verifyDir(outDir, null);
}

(async () => {
  const [cmd, ...args] = process.argv.slice(2);
  if (cmd === 'check' && args.length === 2) return verifyDir(args[0], args[1]);
  if (cmd === 'refresh' && args.length === 3) return refresh(args[0], args[1], args[2]);
  console.error('Использование:\n  update-info.js check <dir> <version>\n  update-info.js refresh <latest.yml> <signedDir> <outDir>');
  process.exit(2);
})().catch((e) => fail(e.stack || String(e)));
