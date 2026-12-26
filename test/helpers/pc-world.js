// Настоящий main.js с поддельными дисками X:\, диалогом и spawn - для сквозных тестов игр «ПК».
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { createFakeFs } = require('./fake-fs');
const { createHarness } = require('./main-harness');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

// Настоящие каталоги теста: временная папка (userData) и сам проект (require модулей). На Windows они тоже с буквой диска.
const REAL_DIRS = [os.tmpdir(), path.resolve(__dirname, '..', '..')].map((d) => path.resolve(d).toLowerCase() + path.sep);
// path.isAbsolute: вне Windows поддельный «D:\...» относителен, и resolve приклеил бы к нему текущую папку проекта.
const isReal = (p) => path.isAbsolute(p) && REAL_DIRS.some((d) => (path.resolve(p).toLowerCase() + path.sep).startsWith(d));

// Подмена fs только для путей поддельных дисков (с буквой и вне REAL_DIRS); остальное идёт в настоящую ФС.
function patchFs(fake) {
  const isWin = (p) => typeof p === 'string' && /^[A-Za-z]:[\\/]/.test(p) && !isReal(p);
  const saved = {};
  for (const name of ['lstat', 'readdir']) {
    saved[name] = fs.promises[name];
    fs.promises[name] = (p, o) => (isWin(p) ? fake.promises[name](p, o) : saved[name](p, o));
  }
  const node = (p) => {
    let cur = null;
    for (const [root, tree] of Object.entries(fake.tree)) {
      if (!p.toLowerCase().startsWith(root.toLowerCase())) continue;
      cur = tree;
      for (const seg of p.slice(root.length).split('\\').filter(Boolean)) {
        const k = cur && typeof cur === 'object' ? Object.keys(cur).find((n) => n.toLowerCase() === seg.toLowerCase()) : undefined;
        if (k === undefined) return undefined;
        cur = cur[k];
      }
    }
    return cur === null ? undefined : cur;
  };
  const stat = (p) => {
    const n = node(p);
    if (n === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return { isFile: () => typeof n === 'number', isDirectory: () => typeof n === 'object', isSymbolicLink: () => false, size: Number(n) || 0, mtimeMs: 1000 };
  };
  const syncs = { lstatSync: stat, statSync: stat, existsSync: (p) => node(p) !== undefined, realpathSync: (p) => { stat(p); return p; } };
  for (const [name, fn] of Object.entries(syncs)) {
    saved[`s:${name}`] = fs[name];
    const real = fs[name];
    fs[name] = Object.assign((p, o) => (isWin(p) ? fn(p) : real(p, o)), real.native ? { native: real.native } : {});
  }
  return () => {
    for (const name of ['lstat', 'readdir']) fs.promises[name] = saved[name];
    for (const name of Object.keys(syncs)) fs[name] = saved[`s:${name}`];
  };
}

function createWorld({ tree, roots = [], steamGames, userFiles = {}, onScan, execFile, trashItem } = {}) {
  const fake = createFakeFs(tree);
  const world = { fake, tree, chosen: null, spawnError: null, spawns: [], children: [] };
  const restore = patchFs(fake);
  const spawn = (file, args, opts) => {
    world.spawns.push({ file, args, opts });
    const child = new EventEmitter();
    child.unref = () => {};
    child.pid = 100;
    const code = world.spawnError;
    process.nextTick(() => (code ? child.emit('error', Object.assign(new Error(code), { code })) : child.emit('spawn')));
    world.children.push(child);
    return child;
  };
  world.h = createHarness({
    platform: 'win32', spawn, onScan, execFile, trashItem, userFiles: { 'pc-games.json': { roots }, ...userFiles },
    steamGames: steamGames || [{ platform: 'steam', id: '1', title: 'Alpha Steam', installed: true, launch: { type: 'url', url: 'steam://rungameid/1' } }],
    dialog: async () => (world.chosen ? { canceled: false, filePaths: [world.chosen] } : { canceled: true, filePaths: [] }),
    getFileIcon: async (p) => ({ isEmpty: () => false, toPNG: () => Buffer.concat([PNG, Buffer.from(p)]) }), // настоящий PNG 1x1, у каждого exe свой
  });
  world.dispose = async () => { world.h.beforeQuit(); await world.h.dispose(); restore(); };
  return world;
}

module.exports = { createWorld };
