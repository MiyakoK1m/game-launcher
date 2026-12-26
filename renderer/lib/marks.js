// Отметки «Избранное» и «Скрытые»: разбор, проверка, переключение, список видимых игр.
// UMD без DOM и без localStorage: в браузере глобальный GLMarks (после lib/search.js), в Node - require().
// Правила и формат: docs/specs/favorites-hidden.md.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./search.js'));
  else root.GLMarks = factory(root.GLSearch);
})(typeof self !== 'undefined' ? self : this, function (GLSearch) {
  'use strict';

  const LIMIT = 5000; // записей в каждом списке
  const MAX_KEY = 300;
  const MAX_TITLE = 300;

  // Списки: объекты без прототипа (ключ «platform:id» приходит извне). После создания не меняются:
  // переключение возвращает новый объект, поэтому списки и производные от них можно кешировать по ссылке.
  const emptyList = () => Object.create(null);
  const empty = () => ({ v: 1, fav: emptyList(), hid: emptyList() });
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const isPlain = (x) => !!x && typeof x === 'object' && !Array.isArray(x);

  const keyOf = (g) => `${g.platform}:${g.id}`;
  const platformOfKey = (k) => k.slice(0, k.indexOf(':'));
  const clip = (s) => String(s == null ? '' : s).slice(0, MAX_TITLE);
  // Игры «ПК» с одним названием бывают разными: для них сравнивается только ключ.
  const byName = (platform) => platform !== 'pc';
  const canMark = (kind, g) => kind === 'fav' || g.platform !== 'pc'; // у «ПК» вместо «Скрыть» - «Это не игра»

  function parseList(src, kind) {
    const out = emptyList();
    if (!isPlain(src)) return out;
    let n = 0;
    for (const k of Object.keys(src)) {
      if (n >= LIMIT) break;
      const t = src[k];
      const colon = k.indexOf(':');
      if (typeof t !== 'string' || k.length > MAX_KEY || colon < 1 || colon === k.length - 1) continue;
      if (kind === 'hid' && platformOfKey(k) === 'pc') continue;
      out[k] = clip(t);
      n++;
    }
    return out;
  }

  // raw - строка из хранилища; всё непонятное отбрасывается без ошибки.
  function parse(raw) {
    let s = null;
    try { s = JSON.parse(raw); } catch { return empty(); }
    if (!isPlain(s) || s.v !== 1) return empty();
    return { v: 1, fav: parseList(s.fav, 'fav'), hid: parseList(s.hid, 'hid') };
  }

  const serialize = (marks) => JSON.stringify({ v: 1, fav: marks.fav, hid: marks.hid });

  const nameCache = new WeakMap(); // игра -> { title, n }
  function normName(g) {
    let c = nameCache.get(g);
    if (!c || c.title !== g.title) { c = { title: g.title, n: GLSearch.normalize(clip(g.title)) }; nameCache.set(g, c); }
    return c.n;
  }

  const indexCache = new WeakMap(); // список -> Set «платформа\nназвание»
  function nameIndex(list) {
    let set = indexCache.get(list);
    if (set) return set;
    set = new Set();
    for (const k of Object.keys(list)) {
      const p = platformOfKey(k);
      const n = byName(p) ? GLSearch.normalize(list[k]) : '';
      if (n) set.add(`${p}\n${n}`);
    }
    indexCache.set(list, set);
    return set;
  }

  // kind: 'fav' | 'hid'.
  function has(marks, kind, g) {
    if (!canMark(kind, g)) return false;
    const list = marks[kind];
    if (own(list, keyOf(g))) return true;
    if (!byName(g.platform)) return false;
    const set = nameIndex(list);
    if (!set.size) return false;
    const n = normName(g);
    return !!n && set.has(`${g.platform}\n${n}`);
  }

  // Возвращает { marks, on, changed, full }. Снятие убирает и запись по ключу, и записи с тем же названием (смена id).
  function toggle(marks, kind, g) {
    const was = has(marks, kind, g);
    const same = { marks, on: was, changed: false, full: false };
    if (!canMark(kind, g)) return same;
    const old = marks[kind];
    const key = keyOf(g);
    const list = emptyList();
    if (was) {
      const name = byName(g.platform) ? normName(g) : '';
      for (const k of Object.keys(old)) {
        if (k === key || (name && platformOfKey(k) === g.platform && GLSearch.normalize(old[k]) === name)) continue;
        list[k] = old[k];
      }
    } else {
      if (Object.keys(old).length >= LIMIT) return { ...same, full: true };
      if (key.length > MAX_KEY) return same;
      Object.assign(list, old);
      list[key] = clip(g.title);
    }
    return { marks: { ...marks, [kind]: list }, on: !was, changed: true, full: false };
  }

  // { visible, hidden }. Если скрывать нечего, visible - тот же массив games (кеши по ссылке остаются в силе).
  function split(games, marks) {
    const visible = [];
    const hidden = [];
    for (const g of games) (has(marks, 'hid', g) ? hidden : visible).push(g);
    return { visible: hidden.length ? visible : games, hidden };
  }

  return { LIMIT, empty, parse, serialize, has, toggle, split };
});
