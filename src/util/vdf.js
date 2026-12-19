// Minimal parser for Valve's text KeyValues format (.vdf / .acf).
'use strict';

function tokenize(text) {
  const tokens = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (c === '"') {
      let s = '';
      i++;
      while (i < n && text[i] !== '"') {
        if (text[i] === '\\' && i + 1 < n) {
          const nx = text[i + 1];
          s += nx === 'n' ? '\n' : nx === 't' ? '\t' : nx;
          i += 2;
        } else {
          s += text[i++];
        }
      }
      i++;
      tokens.push({ t: 's', v: s });
    } else if (c === '{' || c === '}') {
      tokens.push({ t: c });
      i++;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < n && text[i] !== '\n') i++;
    } else if (/\s/.test(c)) {
      i++;
    } else {
      // unquoted token
      let s = '';
      while (i < n && !/[\s{}"]/.test(text[i])) s += text[i++];
      tokens.push({ t: 's', v: s });
    }
  }
  return tokens;
}

function parse(text) {
  const tokens = tokenize(text.replace(/^\uFEFF/, ''));
  let pos = 0;
  function readObject() {
    const obj = {};
    while (pos < tokens.length) {
      const tk = tokens[pos];
      if (tk.t === '}') { pos++; return obj; }
      if (tk.t !== 's') { pos++; continue; }
      const key = tk.v;
      pos++;
      const next = tokens[pos];
      if (!next) break;
      if (next.t === '{') { pos++; obj[key] = readObject(); }
      else if (next.t === 's') { pos++; obj[key] = next.v; }
      else { pos++; }
    }
    return obj;
  }
  return readObject();
}

// Case-insensitive property lookup (Valve files are inconsistent with case).
function get(obj, ...keys) {
  let cur = obj;
  for (const k of keys) {
    if (!cur || typeof cur !== 'object') return undefined;
    const found = Object.keys(cur).find((x) => x.toLowerCase() === k.toLowerCase());
    cur = found === undefined ? undefined : cur[found];
  }
  return cur;
}

module.exports = { parse, get };
