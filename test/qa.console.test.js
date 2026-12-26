'use strict';
// QA консольного режима (docs/qa/console-mode.md): стыковка preload.js <-> main.js и свойства автомата окна.
// Запуск: node test/qa.console.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { createPolicy } = require('../src/window-policy');

const root = path.join(__dirname, '..');
const preload = fs.readFileSync(path.join(root, 'preload.js'), 'utf8');
const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
const pcService = fs.readFileSync(path.join(root, 'src', 'pc', 'service.js'), 'utf8'); // IPC «ПК» регистрируется там (pc.registerIpc)

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('✓', name); } catch (e) { failed++; process.exitCode = 1; console.error('✗', name, '\n ', e); }
};

test('IPC: каждый invoke из preload.js имеет handle() в main.js и наоборот', () => {
  const inv = new Set([...preload.matchAll(/ipcRenderer\.invoke\('([\w-]+)'/g)].map((m) => m[1]));
  const handled = new Set([...(main + pcService).matchAll(/^\s*handle\('([\w-]+)'/gm)].map((m) => m[1]));
  assert.match(main, /^pc\.registerIpc\(handle\);/m);
  assert.deepStrictEqual([...inv].filter((c) => !handled.has(c)), [], 'invoke без handle');
  assert.deepStrictEqual([...handled].filter((c) => !inv.has(c)), [], 'handle без invoke в preload');
});

test('IPC: каждое событие, которое слушает preload.js, main.js отправляет (send/webContents.send)', () => {
  const on = new Set([...preload.matchAll(/ipcRenderer\.on\('([\w-]+)'/g)].map((m) => m[1]));
  const sent = new Set([...main.matchAll(/(?:send|webContents\.send)\('([\w-]+)'/g)].map((m) => m[1]));
  assert.deepStrictEqual([...on].filter((c) => !sent.has(c)), [], 'слушаем то, чего main не шлёт');
});

test('IPC: preload не экспортирует методов обновлений и «свёрнутым»', () => {
  assert.ok(!/update|hidden|updater/i.test(preload.replace(/onGenresUpdated|genres-updated|onLibraryUpdated|library-updated|storage-updated/g, '')), 'в preload остались следы обновлений');
});

test('game-state: все состояния, которые шлёт main, обрабатывает renderer', () => {
  const states = new Set([...main.matchAll(/state: '(\w+)'/g)].map((m) => m[1]));
  const policy = fs.readFileSync(path.join(root, 'src', 'window-policy.js'), 'utf8');
  for (const m of policy.matchAll(/state: '(away|returned|timeout)'/g)) states.add(m[1]);
  const bp = fs.readFileSync(path.join(root, 'renderer', 'bigpicture.js'), 'utf8');
  // renderer реагирует на away и returned; остальные (launching/started/exited) должны быть безвредно проигнорированы
  assert.ok(states.has('away') && states.has('returned'));
  for (const s of ['away', 'returned', 'timeout', 'exited']) assert.ok(bp.includes(`'${s}'`), s);
});

// ---- Автомат окна: свойства на случайных последовательностях ----
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
const EVENTS = [
  ['start'], ['focus'], ['blur'], ['externalAction', { kind: 'game', key: 'steam:1' }], ['externalAction', { kind: 'store' }],
  ['externalAction', { kind: 'modal' }], ['externalCancel'], ['gameExit', { aliveMs: 100 }], ['gameExit', { aliveMs: 60000 }],
  ['secondInstance', { autostart: true }], ['secondInstance', { autostart: false }], ['open'], ['resume'], ['unlockScreen'], ['displayChange'],
  ['mode', { bigPicture: true }], ['mode', { bigPicture: false }], ['hidden'], ['minimize'], ['osMinimize'],
  ['timer', { id: 'refocus' }], ['timer', { id: 'minimize-check' }], ['timer', { id: 'launch-wait' }], ['timer', { id: 'refullscreen' }],
  ['leaveFullscreen', { minimized: false }], ['leaveFullscreen', { minimized: true }], ['externalAction', { kind: 'install', key: 'steam:2' }],
];

test('Автомат: случайные последовательности (20000 шагов x 3 режима) не бросают и не оставляют topmost без фокуса', () => {
  for (const autostart of [false, true]) {
    for (let seed = 1; seed <= 3; seed++) {
      const r = rng(seed * 7919 + (autostart ? 1 : 0));
      let t = 0;
      const p = createPolicy({ autostart, now: () => t });
      let topmost = false, focused = false;
      for (let i = 0; i < 20000 / 6; i++) {
        const [ev, data] = EVENTS[Math.floor(r() * EVENTS.length)];
        t += Math.floor(r() * 5000);
        let cmds;
        assert.doesNotThrow(() => { cmds = p.handle(ev, data); }, `${ev} ${JSON.stringify(data)}`);
        if (ev === 'focus') focused = true;
        if (ev === 'blur' || ev === 'hidden') focused = false;
        for (const c of cmds) {
          assert.ok(c && typeof c.cmd === 'string');
          if (c.cmd === 'topmost') topmost = c.value === true;
          if (c.cmd === 'bringToFront') topmost = true; // main сам снимет, если фокус не получен
          if (c.cmd === 'gameState') assert.ok(typeof c.key === 'string' && ['away', 'returned', 'timeout'].includes(c.state), JSON.stringify(c));
        }
        // свойства (AC-12): после потери фокуса и после запуска внешнего действия окно не topmost
        if (ev === 'blur' || ev === 'hidden') assert.strictEqual(topmost, false, `после ${ev} topmost остался (seed ${seed})`);
        if (ev === 'externalAction') assert.strictEqual(topmost, false, `после externalAction (${data.kind}) topmost остался`);
        if (ev === 'mode' && data.bigPicture === false) assert.strictEqual(topmost, false, 'обычный режим: topmost остался');
        if (ev === 'start' || ev === 'open') topmost = topmost; // fullscreen/show/focus; topmost придёт событием focus
      }
    }
  }
});

test('Автомат: второй запуск и возврат из трея всегда ведут в Big Picture (AC-28, AC-43)', () => {
  const p = createPolicy({ autostart: false });
  p.handle('start'); p.handle('focus'); p.handle('mode', { bigPicture: false });
  for (const ev of ['open', 'secondInstance']) {
    const cmds = p.handle(ev, { autostart: false }).map((c) => c.cmd);
    assert.ok(cmds.includes('enterBigPicture') && cmds.includes('fullscreen') && cmds.includes('focus'), `${ev}: ${cmds}`);
  }
});

console.log(`\n${passed} passed, ${failed} failed (qa.console.test.js)`);
