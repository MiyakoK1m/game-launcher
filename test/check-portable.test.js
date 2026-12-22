'use strict';
// Тест scripts/check-portable.js на подложенных манифестах. Запуск: node test/check-portable.test.js
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const script = path.join(__dirname, '..', 'scripts', 'check-portable.js');
const { checkDist, KOFFI_VERSION, KOFFI_SHA256 } = require(script);
const manifest = (level, extra = '') =>
  `MZ\0\0junk<?xml version="1.0"?><assembly><trustInfo><security><requestedPrivileges><requestedExecutionLevel level="${level}" uiAccess="false"${extra}/></requestedPrivileges></security></trustInfo></assembly>\0\0`;
const utf16 = (s) => Buffer.from(s, 'utf16le');

// Минимальный заголовок PE с заданной архитектурой.
function pe(machine = 0x8664) {
  const b = Buffer.alloc(0x86);
  b.write('MZ', 0, 'latin1');
  b.writeUInt32LE(0x80, 0x3c);
  b.write('PE\0\0', 0x80, 'latin1');
  b.writeUInt16LE(machine, 0x84);
  return b;
}
const UNPACKED = 'win-unpacked/resources/app.asar.unpacked/node_modules';
const KOFFI_NODE = `${UNPACKED}/@koromix/koffi-win32-x64/win32_x64/koffi.node`;
function put(d, rel, data = pe()) {
  fs.mkdirSync(path.dirname(path.join(d, rel)), { recursive: true });
  fs.writeFileSync(path.join(d, rel), data);
}

function make(opts = {}) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'chk-portable-'));
  const name = opts.name || 'GameLauncher-Portable-1.2.3.exe';
  fs.writeFileSync(path.join(d, name), opts.stub || manifest('asInvoker'));
  fs.mkdirSync(path.join(d, 'win-unpacked', 'resources'), { recursive: true });
  fs.writeFileSync(path.join(d, 'win-unpacked', 'Game Launcher.exe'), opts.inner || manifest('asInvoker'));
  for (const f of opts.extra || []) fs.writeFileSync(path.join(d, f), 'x');
  if (opts.koffi !== null) put(d, KOFFI_NODE, opts.koffi);
  return d;
}
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
// Фикстурный koffi.node заведомо не настоящий: его хэш подставляется ожидаемым. Ответ в форме процесса: status и stderr.
function run(d, v = '1.2.3', koffiSha256 = sha256(pe())) {
  const problems = checkDist(d, v, { koffiSha256 });
  return { status: problems.length ? 1 : 0, stderr: problems.join('\n') };
}
const cli = (d, v = '1.2.3') => spawnSync(process.execPath, [script, d, v], { encoding: 'utf8' });
let n = 0;
function t(name, fn) { fn(); n++; console.log('ok -', name); }

t('валидная сборка проходит', () => assert.strictEqual(run(make()).status, 0));
t('UTF-16 манифест asInvoker проходит', () => assert.strictEqual(run(make({ stub: utf16(manifest('asInvoker')) })).status, 0));
t('requireAdministrator в заглушке - ошибка', () => {
  const r = run(make({ stub: manifest('requireAdministrator') }));
  assert.strictEqual(r.status, 1); assert.match(r.stderr, /requireAdministrator/);
});
t('requireAdministrator во внутреннем exe - ошибка', () => assert.strictEqual(run(make({ inner: manifest('requireAdministrator') })).status, 1));
t('requireAdministrator в UTF-16 - ошибка', () => assert.strictEqual(run(make({ stub: utf16(manifest('requireAdministrator')) })).status, 1));
t('highestAvailable - ошибка', () => assert.strictEqual(run(make({ inner: manifest('highestAvailable') })).status, 1));
t('uiAccess="true" - ошибка', () => assert.strictEqual(run(make({ stub: manifest('asInvoker').replace('uiAccess="false"', 'uiAccess="true"') })).status, 1));
t('нет манифеста - ошибка', () => assert.strictEqual(run(make({ stub: 'MZ nothing' })).status, 1));
t('неверное имя/версия - ошибка', () => assert.strictEqual(run(make(), '9.9.9').status, 1));
t('latest.yml / blockmap / Setup - ошибка', () => {
  for (const f of ['latest.yml', 'GameLauncher-Portable-1.2.3.exe.blockmap', 'GameLauncher-Setup-1.2.3.exe']) {
    assert.strictEqual(run(make({ extra: [f] })).status, 1, f);
  }
});
t('второй exe - ошибка', () => assert.strictEqual(run(make({ extra: ['Other.exe'] })).status, 1));
t('служебные builder-debug.yml и builder-effective-config.yaml - не ошибка', () => {
  assert.strictEqual(run(make({ extra: ['builder-debug.yml', 'builder-effective-config.yaml'] })).status, 0);
});
t('прочий *.yml по-прежнему ошибка', () => assert.strictEqual(run(make({ extra: ['latest.yml'] })).status, 1));

t('app-update.yml в win-unpacked - ошибка', () => {
  const d = make(); fs.writeFileSync(path.join(d, 'win-unpacked', 'resources', 'app-update.yml'), 'x');
  assert.strictEqual(run(d).status, 1);
});
t('имя с update/install - ошибка', () => assert.strictEqual(run(make({ name: 'GameLauncher-Portable-1.2.3-update.exe' }), '1.2.3-update').status, 1));

t('нет koffi.node - ошибка', () => {
  const r = run(make({ koffi: null }));
  assert.strictEqual(r.status, 1); assert.match(r.stderr, /нет win-unpacked.*koffi\.node/);
});
t('koffi.node только в другом месте (сборка из исходников) - ошибка', () => {
  const d = make({ koffi: null });
  put(d, `${UNPACKED}/koffi/build/koffi/win32_x64/koffi.node`);
  const r = run(d);
  assert.strictEqual(r.status, 1); assert.match(r.stderr, /нет win-unpacked/); assert.match(r.stderr, /лишний нативный модуль/);
});
t('koffi.node не x64 или не PE - ошибка', () => {
  for (const bad of [pe(0xaa64), pe(0x14c), Buffer.from('not a binary')]) {
    const r = run(make({ koffi: bad }));
    assert.strictEqual(r.status, 1); assert.match(r.stderr, /не является PE/);
  }
});
t('koffi другой платформы - ошибка', () => {
  for (const [pkg, triplet] of [['koffi-linux-x64', 'linux_x64'], ['koffi-win32-arm64', 'win32_arm64']]) {
    const d = make();
    put(d, `${UNPACKED}/@koromix/${pkg}/${triplet}/koffi.node`);
    const r = run(d);
    assert.strictEqual(r.status, 1, pkg); assert.match(r.stderr, /другой платформы/); assert.match(r.stderr, /лишний нативный модуль/);
  }
});
t('пустая папка другого @koromix без .node - ошибка', () => {
  const d = make(); put(d, `${UNPACKED}/@koromix/koffi-darwin-x64/index.js`, 'x');
  assert.strictEqual(run(d).status, 1);
});
t('JS-файлы koffi вне asar - не ошибка', () => {
  const d = make();
  put(d, `${UNPACKED}/koffi/index.cjs`, 'x');
  put(d, `${UNPACKED}/@koromix/koffi-win32-x64/index.js`, 'x');
  assert.strictEqual(run(d).status, 0);
});
t('koffi.node с другим хэшем (подменён) - ошибка', () => {
  const tampered = Buffer.concat([pe(), Buffer.from('x')]);
  const r = run(make({ koffi: tampered }));
  assert.strictEqual(r.status, 1); assert.match(r.stderr, /SHA-256 koffi\.node/);
});
t('командная строка сверяет с закреплённым хэшем и выходит с кодом 1', () => {
  const r = cli(make());
  assert.strictEqual(r.status, 1); assert.ok(r.stderr.includes(KOFFI_SHA256), r.stderr);
});
t('закреплённый хэш относится к версии koffi из package.json', () => {
  assert.strictEqual(require('../package.json').dependencies.koffi, KOFFI_VERSION);
});
console.log(`check-portable: ${n} тестов пройдено`);
