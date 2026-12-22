// Поддельная файловая система с путями Windows для тестов обхода и сервиса «ПК».
// Дерево: { 'D:\\Games': { 'Hollow': { 'hollow.exe': 100 }, 'link': LINK } } - число = файл такого размера, объект = каталог.
'use strict';
const path = require('path');

const LINK = Symbol('link'); // symlink или junction
// Reparse point, не являющаяся ссылкой (WOF, OneDrive): readdir называет её ссылкой, lstat - обычным файлом или каталогом.
class Reparse { constructor(node) { this.node = node; } }
const reparse = (node) => new Reparse(node);
const unwrap = (node) => (node instanceof Reparse ? node.node : node);
const key = (p) => path.win32.resolve(p).replace(/\\+$/, '').toLowerCase();

function createFakeFs(tree, opts = {}) {
  const fsApi = { calls: [], inflight: 0, maxInflight: 0, hang: new Set(), errors: new Map(), tree, reverse: !!opts.reverse, delays: new Map() };
  const find = (p) => {
    const k = key(p);
    for (const [root, node] of Object.entries(tree)) {
      const r = key(root);
      if (k !== r && !k.startsWith(r + '\\')) continue;
      let cur = node;
      for (const seg of k.slice(r.length).split('\\').filter(Boolean)) {
        const name = cur && typeof cur === 'object' ? Object.keys(cur).find((n) => n.toLowerCase() === seg) : undefined;
        if (name === undefined) return undefined;
        cur = unwrap(cur[name]);
      }
      return cur;
    }
    return undefined;
  };
  const stat = (node, extra = {}) => ({
    isDirectory: () => typeof node === 'object',
    isFile: () => typeof node === 'number',
    isSymbolicLink: () => node === LINK,
    size: typeof node === 'number' ? node : 0,
    mtimeMs: 1000,
    ...extra,
  });
  const run = (op, p, fn) => {
    fsApi.calls.push([op, p]);
    fsApi.inflight++;
    fsApi.maxInflight = Math.max(fsApi.maxInflight, fsApi.inflight);
    if (fsApi.hang.has(key(p))) return new Promise(() => {});
    const later = fsApi.delays.has(key(p)) ? (fn2) => setTimeout(fn2, fsApi.delays.get(key(p))) : setImmediate;
    return new Promise((resolve, reject) => later(() => {
      fsApi.inflight--;
      const code = fsApi.errors.get(key(p));
      const node = find(p);
      if (code || node === undefined) return reject(Object.assign(new Error(code || 'ENOENT'), { code: code || 'ENOENT' }));
      try { resolve(fn(node)); } catch (e) { reject(e); }
    }));
  };
  fsApi.promises = {
    lstat: (p) => run('lstat', p, (node) => stat(node)),
    readdir: (p) => run('readdir', p, (node) => {
      if (typeof node !== 'object') throw Object.assign(new Error('ENOTDIR'), { code: 'ENOTDIR' });
      const names = Object.keys(node);
      if (fsApi.reverse) names.reverse();
      return names.map((name) => stat(node[name] instanceof Reparse ? LINK : node[name], { name }));
    }),
  };
  fsApi.setHang = (p) => fsApi.hang.add(key(p));
  fsApi.setDelay = (p, ms) => fsApi.delays.set(key(p), ms);
  fsApi.setError = (p, code) => fsApi.errors.set(key(p), code);
  return fsApi;
}

module.exports = { createFakeFs, LINK, reparse };
