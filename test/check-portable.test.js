'use strict';
// Тест scripts/check-portable.js на подложенных манифестах. Запуск: node test/check-portable.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const script = path.join(__dirname, '..', 'scripts', 'check-portable.js');
const manifest = (level, extra = '') =>
  `MZ\0\0junk<?xml version="1.0"?><assembly><trustInfo><security><requestedPrivileges><requestedExecutionLevel level="${level}" uiAccess="false"${extra}/></requestedPrivileges></security></trustInfo></assembly>\0\0`;
const utf16 = (s) => Buffer.from(s, 'utf16le');

function make(opts = {}) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'chk-portable-'));
  const name = opts.name || 'GameLauncher-Portable-1.2.3.exe';
  fs.writeFileSync(path.join(d, name), opts.stub || manifest('asInvoker'));
  fs.mkdirSync(path.join(d, 'win-unpacked', 'resources'), { recursive: true });
  fs.writeFileSync(path.join(d, 'win-unpacked', 'Game Launcher.exe'), opts.inner || manifest('asInvoker'));
  for (const f of opts.extra || []) fs.writeFileSync(path.join(d, f), 'x');
  return d;
}
const run = (d, v = '1.2.3') => spawnSync(process.execPath, [script, d, v], { encoding: 'utf8' });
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
console.log(`check-portable: ${n} тестов пройдено`);
