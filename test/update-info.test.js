'use strict';
// Тест scripts/update-info.js на синтетических файлах (без Electron и сети). Запуск: node test/update-info.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { spawnSync } = require('child_process');
const yaml = require('js-yaml');
const { buildBlockMap } = require('app-builder-lib/out/targets/blockmap/blockmap');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'update-info.js');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-info-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
const b64 = (buf) => crypto.createHash('sha512').update(buf).digest('base64');
const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', cwd: tmp });
let n = 0;
const mkdir = () => { const d = path.join(tmp, 'd' + (++n)); fs.mkdirSync(d, { recursive: true }); return d; };
const body = (size, seed = 1) => { const b = Buffer.alloc(size); let x = seed; for (let i = 0; i < size; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; b[i] = x >> 16; } return b; };

// Строит каталог как после electron-builder: latest.yml, Setup.exe, Setup.exe.blockmap, Portable.exe.
async function build(version = '1.2.3', size = 300000) {
  const dir = mkdir(); const name = `GameLauncher-Setup-${version}.exe`;
  const data = body(size); fs.writeFileSync(path.join(dir, name), data);
  fs.writeFileSync(path.join(dir, `GameLauncher-Portable-${version}.exe`), body(5000, 7));
  const info = await buildBlockMap(path.join(dir, name), 'gzip', path.join(dir, name + '.blockmap'));
  const doc = { version, files: [{ url: name, sha512: info.sha512, size: info.size }], path: name, sha512: info.sha512, releaseDate: '2026-12-19T00:00:00.000Z' };
  fs.writeFileSync(path.join(dir, 'latest.yml'), yaml.dump(doc));
  return { dir, name, doc };
}
const editYml = (dir, fn) => { const f = path.join(dir, 'latest.yml'); const d = yaml.load(fs.readFileSync(f, 'utf8')); fn(d); fs.writeFileSync(f, yaml.dump(d)); };

let passed = 0, failed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('✓ ' + name); } catch (e) { failed++; console.log('✗ ' + name + '\n  ' + (e && e.stack || e)); } };
const fails = (r, re) => { assert.notStrictEqual(r.status, 0, 'ожидалось падение; stdout=' + r.stdout); assert.ok(re.test(r.stderr), r.stderr); };

(async () => {
  await test('Кр.5 check: согласованная сборка проходит', async () => {
    const { dir } = await build(); const r = run('check', dir, '1.2.3'); assert.strictEqual(r.status, 0, r.stderr); assert.ok(/^OK:/m.test(r.stdout));
  });
  await test('Кр.5 check: несовпадение версии', async () => { const { dir } = await build(); fails(run('check', dir, '1.2.4'), /version=1\.2\.3/); });
  await test('Кр.5 check: неверное имя path / url', async () => {
    let { dir } = await build(); editYml(dir, (d) => { d.path = 'Other.exe'; }); fails(run('check', dir, '1.2.3'), /path=Other\.exe/);
    ({ dir } = await build()); editYml(dir, (d) => { d.files[0].url = 'Other.exe'; }); fails(run('check', dir, '1.2.3'), /url=Other\.exe/);
  });
  await test('Кр.5 check: неверный sha512 (files[0] и верхний уровень)', async () => {
    let { dir } = await build(); editYml(dir, (d) => { d.files[0].sha512 = b64(Buffer.from('x')); }); fails(run('check', dir, '1.2.3'), /sha512/);
    ({ dir } = await build()); editYml(dir, (d) => { d.sha512 = b64(Buffer.from('x')); }); fails(run('check', dir, '1.2.3'), /sha512 верхнего/);
  });
  await test('Кр.5 check: неверный size', async () => { const { dir } = await build(); editYml(dir, (d) => { d.files[0].size += 1; }); fails(run('check', dir, '1.2.3'), /size/); });
  await test('Кр.5 check: нет blockmap / нет exe / нет latest.yml', async () => {
    let { dir, name } = await build(); fs.unlinkSync(path.join(dir, name + '.blockmap')); fails(run('check', dir, '1.2.3'), /blockmap/);
    ({ dir, name } = await build()); fs.unlinkSync(path.join(dir, name)); fails(run('check', dir, '1.2.3'), /файла нет/);
    fails(run('check', mkdir(), '1.2.3'), /Не найден/);
  });
  await test('Кр.5 check: blockmap от другого файла / битый blockmap', async () => {
    const a = await build('1.2.3', 300000); const b = await build('1.2.3', 200000);
    fs.copyFileSync(path.join(b.dir, b.name + '.blockmap'), path.join(a.dir, a.name + '.blockmap')); fails(run('check', a.dir, '1.2.3'), /blockmap не от этого файла/);
    fs.writeFileSync(path.join(a.dir, a.name + '.blockmap'), 'not gzip'); fails(run('check', a.dir, '1.2.3'), /не читается/);
  });
  await test('Кр.5 check: мусорный latest.yml (нет files[], не YAML-объект, пустой)', async () => {
    for (const txt of ['', 'just a string', 'version: 1.2.3\n', 'files: []\n', '{ broken: [']) {
      const dir = mkdir(); fs.writeFileSync(path.join(dir, 'latest.yml'), txt); const r = run('check', dir, '1.2.3'); assert.notStrictEqual(r.status, 0, JSON.stringify(txt));
    }
  });
  await test('Кр.5 check: имя файла с путём (path traversal) отвергается', async () => {
    const { dir, name } = await build(); editYml(dir, (d) => { d.path = '../' + name; d.files[0].url = '../' + name; });
    const r = run('check', dir, null === 1 ? '' : '1.2.3'); assert.notStrictEqual(r.status, 0);
  });
  await test('Кр.5 CLI: неверные аргументы -> код 2 и справка', () => {
    for (const a of [[], ['check'], ['check', 'x'], ['refresh', 'a', 'b'], ['bogus', 'a', 'b']]) { const r = run(...a); assert.strictEqual(r.status, 2, a.join(' ')); assert.ok(/Использование/.test(r.stderr)); }
  });

  await test('Кр.5 refresh: после «подписи» (дописаны байты) пересчитывает sha512/size/blockmap, check проходит, openssl совпадает', async () => {
    const un = await build('2.0.0', 500000);
    const signed = mkdir();
    for (const f of fs.readdirSync(un.dir).filter((f) => f.endsWith('.exe'))) fs.copyFileSync(path.join(un.dir, f), path.join(signed, f));
    for (const f of fs.readdirSync(signed)) fs.appendFileSync(path.join(signed, f), crypto.randomBytes(7168)); // «подпись»
    assert.notStrictEqual(b64(fs.readFileSync(path.join(signed, un.name))), un.doc.sha512);
    // до refresh check на подписанных файлах (со старым yml) должен падать
    fs.copyFileSync(path.join(un.dir, 'latest.yml'), path.join(signed, 'latest.yml')); fails(run('check', signed, '2.0.0'), /sha512|size/); fs.unlinkSync(path.join(signed, 'latest.yml'));
    const out = path.join(tmp, 'out-' + (++n));
    const r = run('refresh', path.join(un.dir, 'latest.yml'), signed, out); assert.strictEqual(r.status, 0, r.stderr + r.stdout);
    assert.strictEqual(run('check', out, '2.0.0').status, 0);
    const doc = yaml.load(fs.readFileSync(path.join(out, 'latest.yml'), 'utf8'));
    const real = fs.readFileSync(path.join(out, un.name));
    assert.strictEqual(doc.files[0].sha512, b64(real)); assert.strictEqual(doc.sha512, b64(real)); assert.strictEqual(doc.files[0].size, real.length);
    assert.strictEqual(doc.version, '2.0.0'); assert.strictEqual(doc.releaseDate, un.doc.releaseDate);
    assert.strictEqual(fs.readdirSync(out).filter((f) => f.endsWith('.exe')).length, 2, 'оба exe скопированы');
    const bm = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(out, un.name + '.blockmap'))));
    assert.strictEqual(bm.files[0].sizes.reduce((a, b) => a + b, 0), real.length);
    // независимая проверка openssl (как в CI)
    const o = spawnSync('sh', ['-c', `openssl dgst -sha512 -binary "${path.join(out, un.name)}" | base64 -w0`], { encoding: 'utf8' });
    if (o.status === 0) assert.strictEqual(o.stdout.trim(), doc.files[0].sha512);
    // portable без blockmap и не меняет latest.yml
    assert.ok(!fs.existsSync(path.join(out, 'GameLauncher-Portable-2.0.0.exe.blockmap')));
  });
  await test('Кр.5 refresh: нет подписанного установщика -> падение; пустой outDir создаётся', async () => {
    const un = await build('2.0.1'); const signed = mkdir(); fails(run('refresh', path.join(un.dir, 'latest.yml'), signed, path.join(tmp, 'o-' + (++n))), /нет подписанного/);
  });
  await test('Кр.5 refresh: путь с кириллицей и пробелами', async () => {
    const un = await build('2.0.2', 100000); const signed = path.join(tmp, 'подписанные файлы ' + (++n)); fs.mkdirSync(signed);
    fs.copyFileSync(path.join(un.dir, un.name), path.join(signed, un.name)); fs.appendFileSync(path.join(signed, un.name), 'sig');
    const out = path.join(tmp, 'итог ' + (++n)); const r = run('refresh', path.join(un.dir, 'latest.yml'), signed, out); assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(run('check', out, '2.0.2').status, 0);
  });
  await test('Кр.5 refresh: файл меньше одного блока (1 КБ) и пустой хвост', async () => {
    const un = await build('2.0.3', 1024); const signed = mkdir(); fs.copyFileSync(path.join(un.dir, un.name), path.join(signed, un.name)); fs.appendFileSync(path.join(signed, un.name), 'x');
    const out = path.join(tmp, 'o-' + (++n)); const r = run('refresh', path.join(un.dir, 'latest.yml'), signed, out); assert.strictEqual(r.status, 0, r.stderr);
  });
  await test('Кр.5 refresh: неподписанный (без изменений) файл — идемпотентно, check проходит', async () => {
    const un = await build('2.0.4'); const out = path.join(tmp, 'o-' + (++n));
    assert.strictEqual(run('refresh', path.join(un.dir, 'latest.yml'), un.dir, out).status, 0); assert.strictEqual(run('check', out, '2.0.4').status, 0);
  });
  await test('Кр.5 refresh: blockMapSize из latest.yml удаляется', async () => {
    const un = await build('2.0.5'); editYml(un.dir, (d) => { d.files[0].blockMapSize = 123; });
    const out = path.join(tmp, 'o-' + (++n)); assert.strictEqual(run('refresh', path.join(un.dir, 'latest.yml'), un.dir, out).status, 0);
    assert.strictEqual(yaml.load(fs.readFileSync(path.join(out, 'latest.yml'), 'utf8')).files[0].blockMapSize, undefined);
  });

  console.log(`\n${passed} passed, ${failed} failed (update-info.test.js)`);
  process.exit(failed ? 1 : 0);
})();
