// Поиск и фильтры библиотеки (обычный режим и Big Picture используют один и тот же код).
// UMD без зависимостей и без DOM: в браузере глобальный GLSearch, в Node - require().
// Правила: docs/specs/search.md раздел 6, контракт: docs/adr/0001-search-and-genres.md 3.1.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GLSearch = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------- Нормализация ----------

  const ROMAN = {
    i: '1', ii: '2', iii: '3', iv: '4', v: '5', vi: '6', vii: '7', viii: '8', ix: '9', x: '10',
    xi: '11', xii: '12', xiii: '13', xiv: '14', xv: '15', xvi: '16', xvii: '17', xviii: '18', xix: '19', xx: '20',
  };
  const SPECIAL = { 'ß': 'ss', 'æ': 'ae', 'œ': 'oe', 'ø': 'o', 'ł': 'l', 'đ': 'd', 'ð': 'd', 'þ': 'th', 'ı': 'i' };
  // Не разделяют слово: «Assassin's» = «assassins»; невидимые знаки (нулевой пробел, ZWNJ/ZWJ, BOM, мягкий перенос, word joiner) пропадают при вставке из браузера.
  const DROP = new Set(['™', '®', '©', "'", '’', '‘', 'ʼ', '`', '´', '\u200b', '\u200c', '\u200d', '\ufeff', '\u00ad', '\u2060']);
  const LETTER_OR_DIGIT = /^[\p{L}\p{N}]$/u;
  const charCache = new Map();

  function foldChar(ch) {
    let r = charCache.get(ch);
    if (r !== undefined) return r;
    r = '';
    if (DROP.has(ch)) { charCache.set(ch, r); return r; } // до NFKC: «™» иначе стало бы «TM»
    // NFKC: полноширинные и совместимые формы («ＦＩＦＡ», «ﬁ», «Ⅲ») приводятся к обычным буквам.
    for (const cp of ch.normalize('NFKC').toLowerCase()) {
      if (DROP.has(cp)) continue;
      if (cp === 'й') { r += 'й'; continue; } // NFD разобрал бы й на и + бреве
      if (cp === 'ё') { r += 'е'; continue; }
      if (SPECIAL[cp]) { r += SPECIAL[cp]; continue; }
      const d = cp.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      if (!d) continue;
      for (const c of d) r += LETTER_OR_DIGIT.test(c) ? c : ' ';
    }
    charCache.set(ch, r);
    return r;
  }

  // Можно ли склеить цифры после разделителя: слева группа из 1-3 цифр (для пробела 2-3) на границе слова либо продолжение цепочки.
  function joinsThousands(out, sep, merged) {
    let n = 0;
    while (n < out.length && out.charCodeAt(out.length - 1 - n) >= 48 && out.charCodeAt(out.length - 1 - n) <= 57) n++;
    if (!n) return false;
    if (out.length > n && out[out.length - n - 1] !== ' ') return false; // «abc12 345» - не число
    if (merged) return true;
    return n <= 3 && (sep === 44 || n >= 2);
  }
  // «S.T.A.L.K.E.R.»: точка между одиночной буквой и следующей буквой не разделяет слово («v1.5», «Dr. Mario» не затрагиваются).
  function dotInAbbr(out, s, i, dotPos) {
    const n = out.length;
    if (n < 1 || !/[a-z\u0430-\u044f]/.test(out[n - 1])) return false;
    const single = n === 1 || out[n - 2] === ' ' || (dotPos >= 0 && n - dotPos === 1); // одиночная буква или следующая в цепочке «S.T.A…»
    const next = s[i + 1];
    return single && !!next && /^\p{L}$/u.test(next);
  }

  const THOUSANDS_SEP = new Set([44, 0x20, 0xa0, 0x2009, 0x202f]); // «,» и пробелы между группами цифр
  const isDigitCp = (c) => c >= 48 && c <= 57;

  // Нормализация: регистр, ё=е, ™®©, невидимые знаки, NFKC, диакритика, пунктуация -> пробел, римские цифры -> арабские,
  // «40,000» / «40 000» -> «40000», «S.T.A.L.K.E.R.» -> «stalker».
  // withMap: для каждого символа результата вернуть диапазон [ms[i], me[i]) в исходной строке (для подсветки).
  function normalizeCore(str, withMap) {
    const s = String(str == null ? '' : str);
    let out = '';
    const ms = withMap ? [] : null;
    const me = withMap ? [] : null;
    let lastSpace = true;
    let dotPos = -1; // длина out в момент последней отброшенной точки аббревиатуры
    let merged = false; // идёт цепочка групп цифр («1,000,000»)
    for (let i = 0; i < s.length;) {
      const cp = s.codePointAt(i);
      const len = cp > 0xffff ? 2 : 1;
      let r;
      if (THOUSANDS_SEP.has(cp) && i + 4 <= s.length && isDigitCp(s.charCodeAt(i + 1)) && isDigitCp(s.charCodeAt(i + 2)) && isDigitCp(s.charCodeAt(i + 3)) && !isDigitCp(s.charCodeAt(i + 4) || 0) && joinsThousands(out, cp, merged)) {
        merged = true; i += len; continue; // разделитель тысяч: цифры склеиваются
      }
      if (cp === 46 && dotInAbbr(out, s, i, dotPos)) { dotPos = out.length; i += len; continue; } // точка внутри аббревиатуры
      if (cp < 128) {
        if ((cp >= 97 && cp <= 122) || (cp >= 48 && cp <= 57)) r = s[i];
        else if (cp >= 65 && cp <= 90) r = String.fromCharCode(cp + 32);
        else if (cp === 39 || cp === 96) r = '';
        else r = ' ';
      } else r = foldChar(String.fromCodePoint(cp));
      for (let k = 0; k < r.length; k++) {
        const c = r[k];
        if (c === ' ') { if (lastSpace) continue; lastSpace = true; } else lastSpace = false;
        if (merged && !(c >= '0' && c <= '9')) merged = false;
        out += c;
        if (withMap) { ms.push(i); me.push(i + len); }
      }
      i += len;
    }
    if (out.endsWith(' ')) { out = out.slice(0, -1); if (withMap) { ms.pop(); me.pop(); } }

    // Римские цифры: целое слово (одиночные i/v/x - только не первое слово, чтобы не ломать «X-Men», «I Am Alive»).
    if (out) {
      const toks = out.split(' ');
      let any = false;
      for (let t = 0; t < toks.length; t++) {
        if (ROMAN[toks[t]] && (toks[t].length > 1 || t > 0)) { any = true; break; }
      }
      if (any) {
        let res = '';
        const rms = withMap ? [] : null;
        const rme = withMap ? [] : null;
        let pos = 0;
        for (let t = 0; t < toks.length; t++) {
          const tok = toks[t];
          if (t > 0) { res += ' '; if (withMap) { rms.push(ms[pos]); rme.push(me[pos]); } pos += 1; }
          const conv = ROMAN[tok] && (tok.length > 1 || t > 0) ? ROMAN[tok] : tok;
          res += conv;
          if (withMap) {
            for (let k = 0; k < conv.length; k++) {
              if (conv === tok) { rms.push(ms[pos + k]); rme.push(me[pos + k]); } else { rms.push(ms[pos]); rme.push(me[pos + tok.length - 1]); }
            }
          }
          pos += tok.length;
        }
        out = res;
        if (withMap) return { n: out, ms: rms, me: rme };
      }
    }
    return { n: out, ms, me };
  }

  function normalize(str) { return normalizeCore(str, false).n; }

  // ---------- Транслит и раскладка ----------

  const CYR_TO_LAT = {
    а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o',
    п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ъ: '', ы: 'y', ь: '',
    э: 'e', ю: 'yu', я: 'ya',
  };
  const LAT_TO_CYR_MULTI = [['shch', 'щ'], ['sch', 'щ'], ['sh', 'ш'], ['ch', 'ч'], ['zh', 'ж'], ['kh', 'х'], ['ts', 'ц'], ['yu', 'ю'], ['ya', 'я'], ['yo', 'е'], ['ye', 'е']];
  const LAT_TO_CYR = {
    a: 'а', b: 'б', c: 'к', d: 'д', e: 'е', f: 'ф', g: 'г', h: 'х', i: 'и', j: 'й', k: 'к', l: 'л', m: 'м', n: 'н', o: 'о',
    p: 'п', q: 'к', r: 'р', s: 'с', t: 'т', u: 'у', v: 'в', w: 'в', x: 'кс', y: 'ы', z: 'з',
  };
  const EN_KEYS = "qwertyuiop[]asdfghjkl;'zxcvbnm,.";
  const RU_KEYS = 'йцукенгшщзхъфывапролджэячсмитьбю';
  const EN2RU = {}; const RU2EN = {};
  for (let i = 0; i < EN_KEYS.length; i++) { EN2RU[EN_KEYS[i]] = RU_KEYS[i]; RU2EN[RU_KEYS[i]] = EN_KEYS[i]; }
  const HAS_CYR = /[\u0400-\u04ff]/;
  const HAS_LAT = /[a-z]/;

  function translitToLat(s) {
    let r = '';
    for (const ch of s) { const t = CYR_TO_LAT[ch]; r += t === undefined ? ch : t; }
    return r;
  }
  function translitToCyr(s) {
    let r = '';
    for (let i = 0; i < s.length;) {
      let hit = false;
      for (const [lat, cyr] of LAT_TO_CYR_MULTI) {
        if (s.startsWith(lat, i)) { r += cyr; i += lat.length; hit = true; break; }
      }
      if (hit) continue;
      const t = LAT_TO_CYR[s[i]];
      r += t === undefined ? s[i] : t; i++;
    }
    return r;
  }
  // Раскладка: только буквы (знаки препинания клавиатуры не трогаем, чтобы «gta.» не превращалось в «пеюю»).
  function swapLayout(s, map, letters) {
    let r = '';
    for (const ch of s) r += letters.test(ch) && map[ch] !== undefined ? map[ch] : ch;
    return r;
  }
  const EN_LETTER = /[a-z]/;
  const RU_LETTER = /[а-яё]/;
  const enToRu = (s) => swapLayout(s, EN2RU, EN_LETTER);
  const ruToEn = (s) => swapLayout(s.replace(/ё/g, 'е'), RU2EN, RU_LETTER);

  // ---------- Алиасы ----------

  // Сокращение -> варианты полного названия (без номера: «gta 5», «gta5», «re4», «ff7» достраиваются автоматически).
  const ALIASES = {
    gta: ['grand theft auto'], gtasa: ['grand theft auto san andreas'], gtavc: ['grand theft auto vice city'],
    gtao: ['grand theft auto online'],
    rdr: ['red dead redemption'], rdr2: ['red dead redemption 2'],
    cod: ['call of duty'], mw: ['modern warfare'], mw2: ['modern warfare 2'], mw3: ['modern warfare 3'], bo: ['black ops'],
    bo2: ['black ops 2'], bo3: ['black ops 3'], bo4: ['black ops 4'], cw: ['black ops cold war'],
    cs: ['counter strike'], csgo: ['counter strike global offensive'], cs2: ['counter strike 2'], css: ['counter strike source'],
    pubg: ['playerunknowns battlegrounds', 'pubg battlegrounds'],
    lol: ['league of legends'], wow: ['world of warcraft'], wc: ['warcraft'], wc3: ['warcraft 3'], sc: ['starcraft'], sc2: ['starcraft 2'],
    ow: ['overwatch'], hs: ['hearthstone'], d2: ['dota 2', 'destiny 2', 'diablo 2'], dota: ['dota 2'], d3: ['diablo 3'], d4: ['diablo 4'],
    ac: ['assassins creed'], acb: ['assassins creed brotherhood'], acu: ['assassins creed unity'], acv: ['assassins creed valhalla'],
    bf: ['battlefield'], bf1: ['battlefield 1'], bfv: ['battlefield 5'],
    nfs: ['need for speed'], tes: ['the elder scrolls'], tesv: ['the elder scrolls 5 skyrim'], eso: ['the elder scrolls online'],
    tlou: ['the last of us'], mgs: ['metal gear solid'], mgsv: ['metal gear solid 5'], dmc: ['devil may cry'],
    re: ['resident evil'], ff: ['final fantasy'], ffxiv: ['final fantasy 14'], ffx: ['final fantasy 10'], ffxv: ['final fantasy 15'],
    dbd: ['dead by daylight'], r6: ['rainbow six'], r6s: ['rainbow six siege'],
    tf: ['team fortress'], tf2: ['team fortress 2'], hl: ['half life'], hl2: ['half life 2'], hla: ['half life alyx'],
    l4d: ['left 4 dead'], l4d2: ['left 4 dead 2'], poe: ['path of exile'], tw: ['total war'], tw3: ['witcher 3'], tw2: ['witcher 2'],
    fh: ['forza horizon'], fh5: ['forza horizon 5'], fm: ['football manager'], ets2: ['euro truck simulator 2'],
    ats: ['american truck simulator'], hoi4: ['hearts of iron 4'], eu4: ['europa universalis 4'], ck3: ['crusader kings 3'],
    civ: ['civilization', 'sid meiers civilization'], kcd: ['kingdom come deliverance'], dos2: ['divinity original sin 2'],
    bg: ['baldurs gate'], bg3: ['baldurs gate 3'], ds: ['dark souls'], er: ['elden ring'], sw: ['star wars'],
    kotor: ['star wars knights of the old republic'], hk: ['hollow knight'], mc: ['minecraft'], gow: ['god of war'],
    hzd: ['horizon zero dawn'], ror2: ['risk of rain 2'], fc: ['far cry'], cp: ['cyberpunk 2077'], cp77: ['cyberpunk 2077'],
    cp2077: ['cyberpunk 2077'], fnv: ['fallout new vegas'], nv: ['new vegas'], fo: ['fallout'], sts: ['slay the spire'], ut: ['unreal tournament'],
    sims: ['the sims'], mhw: ['monster hunter world'], mh: ['monster hunter'], sf: ['street fighter'],
    mk: ['mortal kombat'], lis: ['life is strange'], aoe: ['age of empires'], coh: ['company of heroes'], nba: ['nba 2k'],
    wd: ['watch dogs'], wh: ['warhammer'], wh40k: ['warhammer 40000'], sh: ['silent hill'], dl: ['dying light'],
    jc: ['just cause'], msfs: ['microsoft flight simulator'],
    // кириллические сокращения
    гта: ['grand theft auto'], кс: ['counter strike'], кодыч: ['call of duty'], вов: ['world of warcraft'], дота: ['dota 2'],
    ведьмак: ['witcher'], скайрим: ['skyrim'], майнкрафт: ['minecraft'], майн: ['minecraft'],
  };

  const WORD_ALIASES = Object.assign(Object.create(null), { nv: 'new vegas' }); // сокращения, понятные и внутри запроса
  const ALIAS_N = Object.create(null);   // ключ -> нормализованные фразы
  const ALIAS_REV = Object.create(null); // первое слово фразы -> [{ phrase, key }]
  (function compileAliases() {
    for (const key of Object.keys(ALIASES)) {
      const phrases = ALIASES[key].map(normalize);
      ALIAS_N[normalize(key)] = phrases;
      for (const p of phrases) {
        const first = p.split(' ')[0];
        (ALIAS_REV[first] = ALIAS_REV[first] || []).push({ phrase: p, key: normalize(key) });
      }
    }
  })();

  // ---------- Индекс ----------

  const STOP = new Set(['the', 'of', 'a', 'an', 'and', 'in', 'on', 'to', 'for', 'at', 'и', 'в', 'на']);
  const isNum = (w) => /^\d+$/.test(w);

  function buildView(n) {
    const words = n ? n.split(' ') : [];
    let acr = ''; let acr2 = '';
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      const piece = isNum(w) ? w : w[0];
      acr += piece;
      if (!STOP.has(w) || words.length === 1) acr2 += piece;
    }
    return { n, words, compact: words.length > 1 ? n.replace(/ /g, '') : n, acr, acr2: acr2 === acr ? '' : acr2 };
  }

  const indexCache = new WeakMap();

  function buildIndex(games) {
    const entries = new Array(games.length);
    let hasCyr = false;
    for (let i = 0; i < games.length; i++) {
      const g = games[i];
      const n = normalizeCore(g && g.title, false).n;
      const v = buildView(n);
      let lat = null;
      if (HAS_CYR.test(n)) {
        hasCyr = true;
        const ln = translitToLat(n).replace(/ +/g, ' ').trim();
        lat = buildView(ln);
      }
      entries[i] = { g, v, lat, map: null };
    }
    return { games, entries, hasCyr, dict: null };
  }

  function indexFor(games) {
    if (!Array.isArray(games)) throw new TypeError('GLSearch: games must be an array');
    let idx = indexCache.get(games);
    if (idx && idx.entries.length === games.length) {
      let ok = true;
      for (let i = 0; i < games.length; i++) if (idx.entries[i].g !== games[i]) { ok = false; break; }
      if (ok) return idx;
    }
    idx = buildIndex(games);
    indexCache.set(games, idx);
    return idx;
  }

  function getDict(idx) {
    if (idx.dict) return idx.dict;
    const dict = new Map();
    const add = (view, i) => {
      for (const w of view.words) {
        let a = dict.get(w);
        if (!a) dict.set(w, (a = []));
        if (a[a.length - 1] !== i) a.push(i);
      }
    };
    idx.entries.forEach((e, i) => { add(e.v, i); if (e.lat) add(e.lat, i); });
    idx.dict = [...dict.entries()];
    return idx.dict;
  }

  // ---------- Запрос ----------

  const MAX_QUERY = 200;
  const MAX_TOKENS = 10;

  function makeQ(n) {
    if (n.length > MAX_QUERY) n = n.slice(0, MAX_QUERY);
    const tokens = n ? n.split(' ').slice(0, MAX_TOKENS) : [];
    n = tokens.join(' ');
    return { n, tokens, qc: n.replace(/ /g, '') };
  }

  const tokensIn = (words, tokens) => {
    for (const t of tokens) {
      let f = false;
      for (let i = 0; i < words.length; i++) if (words[i].startsWith(t)) { f = true; break; }
      if (!f) return false;
    }
    return true;
  };

  // Правила 1-3: точное, префикс, слова. [rank, kind, data]
  function base(v, Q) {
    if (v.n === Q.n) return [1, 'p', Q.n.length];
    if (v.n.startsWith(Q.n)) return [2, 'p', Q.n.length];
    if (tokensIn(v.words, Q.tokens)) return [3, 't', Q.tokens];
    return null;
  }

  // Правила 4 (аббревиатура) и 5 (подстрока).
  function rest(v, Q, noAcr) {
    const qc = Q.qc;
    if (!noAcr && qc.length >= 3) {
      if (v.acr.startsWith(qc)) return [4, 'a', qc.length, false];
      if (v.acr2 && v.acr2.startsWith(qc)) return [4, 'a', qc.length, true];
    }
    const i = v.n.indexOf(Q.n);
    if (i >= 0) return [5, 's', i, Q.n.length];
    if (Q.tokens.length === 1 && qc.length >= 3) {
      const j = v.compact.indexOf(qc);
      if (j >= 0) return [5, 'c', j, qc.length];
    }
    return null;
  }

  // Алиасы: запрос -> альтернативные запросы (прямые: «gta 5» -> «grand theft auto 5»; обратные: «grand theft auto v» -> «gta 5»).
  function aliasAlts(Q, exactOnly) {
    const alts = [];
    const first = Q.tokens[0];
    if (!first) return alts;
    const rest = Q.tokens.slice(1).join(' ');
    const add = (n) => { if (n !== Q.n && !alts.some((a) => a.n === n)) alts.push(makeQ(n)); };
    let phrases = ALIAS_N[first];
    let suffix = '';
    if (!phrases && !exactOnly) {
      const m = /^([^\d]+?)(\d+)$/.exec(first);
      if (m && ALIAS_N[m[1]]) { phrases = ALIAS_N[m[1]]; suffix = m[2]; }
    }
    if (phrases && (!exactOnly || Q.n === first)) {
      for (const p of phrases) add([p, suffix, rest].filter(Boolean).join(' '));
    }
    if (!exactOnly) {
      // Сокращение отдельным словом после первого: «fallout nv» -> «fallout new vegas».
      for (let t = 1; t < Q.tokens.length; t++) {
        const ph = WORD_ALIASES[Q.tokens[t]];
        if (ph) add([...Q.tokens.slice(0, t), ph, ...Q.tokens.slice(t + 1)].join(' '));
      }
      const cands = ALIAS_REV[first];
      if (cands) {
        for (const { phrase, key } of cands) {
          if (Q.n === phrase || Q.n.startsWith(phrase + ' ')) {
            const tail = Q.n.slice(phrase.length).trim();
            add(tail ? `${key} ${tail}` : key);
            if (isNum(tail)) add(key + tail);
          }
        }
      }
    }
    return alts;
  }

  function tryQ(v, Q, alts, noAcr) {
    const b = base(v, Q);
    if (b) return b;
    for (const a of alts) {
      const m = base(v, a);
      if (m) return [4, m[1], m[2]];
    }
    return rest(v, Q, noAcr);
  }

  // ---------- Нечёткий поиск (правило 7) ----------

  // Дамерау-Левенштейн (OSA) с отсечкой по max.
  function dl(a, b, max) {
    const al = a.length; const bl = b.length;
    if (Math.abs(al - bl) > max) return max + 1;
    let p2 = null; let p1 = new Array(bl + 1); let cur = new Array(bl + 1);
    for (let j = 0; j <= bl; j++) p1[j] = j;
    for (let i = 1; i <= al; i++) {
      cur[0] = i;
      let rowMin = i;
      for (let j = 1; j <= bl; j++) {
        const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
        let v = Math.min(p1[j] + 1, cur[j - 1] + 1, p1[j - 1] + cost);
        if (i > 1 && j > 1 && a.charCodeAt(i - 1) === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === b.charCodeAt(j - 1)) v = Math.min(v, p2[j - 2] + 1);
        cur[j] = v;
        if (v < rowMin) rowMin = v;
      }
      if (rowMin > max) return max + 1;
      p2 = p1; p1 = cur; cur = new Array(bl + 1);
    }
    return p1[bl];
  }

  const maxTypos = (len) => (len <= 3 ? 0 : len <= 6 ? 1 : 2);

  // Возвращает Map(индекс игры -> суммарное расстояние); игры без единой опечатки не включаются (их ловят правила 1-6).
  function fuzzyGames(idx, Q) {
    if (Q.qc.length < 3 || !Q.tokens.length) return new Map();
    const dict = getDict(idx);
    let acc = null;
    for (const t of Q.tokens) {
      if (t.length > 32) return new Map();
      const k = maxTypos(t.length);
      const cur = new Map();
      for (let wi = 0; wi < dict.length; wi++) {
        const w = dict[wi][0];
        let d = -1;
        if (w.startsWith(t)) d = 0;
        else if (k > 0) {
          let x = dl(t, w, k);
          if (w.length > t.length) { const y = dl(t, w.slice(0, t.length), k); if (y < x) x = y; }
          if (x <= k) d = x;
        }
        if (d < 0) continue;
        for (const gi of dict[wi][1]) { const old = cur.get(gi); if (old === undefined || d < old) cur.set(gi, d); }
      }
      if (acc === null) acc = cur;
      else {
        const next = new Map();
        for (const [gi, d] of acc) { const d2 = cur.get(gi); if (d2 !== undefined) next.set(gi, d + d2); }
        acc = next;
      }
      if (!acc.size) return acc;
    }
    for (const [gi, d] of acc) if (d === 0) acc.delete(gi);
    return acc;
  }

  // ---------- Диапазоны подсветки ----------

  function wordStarts(words) {
    const st = []; let p = 0;
    for (const w of words) { st.push(p); p += w.length + 1; }
    return st;
  }

  function rangesFor(e, hit) {
    if (!hit || hit.view !== 'v') return [];
    const v = e.v;
    const raw = [];
    const [, kind, a, b] = hit.how;
    if (kind === 'p') raw.push([0, a]);
    else if (kind === 't') {
      const st = wordStarts(v.words);
      for (const t of a) {
        const wi = v.words.findIndex((w) => w.startsWith(t));
        if (wi >= 0) raw.push([st[wi], st[wi] + t.length]);
      }
    } else if (kind === 's') raw.push([a, a + b]);
    else if (kind === 'c') {
      let cnt = 0;
      for (let i = 0; i < v.n.length && cnt < a + b; i++) {
        if (v.n[i] === ' ') continue;
        if (cnt >= a) raw.push([i, i + 1]);
        cnt++;
      }
    } else if (kind === 'a') {
      const st = wordStarts(v.words);
      let left = a;
      for (let i = 0; i < v.words.length && left > 0; i++) {
        const w = v.words[i];
        if (b && STOP.has(w) && v.words.length > 1) continue;
        const take = Math.min(isNum(w) ? w.length : 1, left);
        raw.push([st[i], st[i] + take]);
        left -= take;
      }
    }
    if (!raw.length) return [];
    raw.sort((x, y) => x[0] - y[0]);
    if (!e.map) { const m = normalizeCore(e.g.title, true); e.map = m; }
    const m = e.map;
    const out = [];
    for (const [s, en] of raw) {
      if (en <= s || en > m.ms.length) continue;
      const os = m.ms[s]; const oe = m.me[en - 1];
      const last = out[out.length - 1];
      if (last && os <= last[1]) { if (oe > last[1]) last[1] = oe; } else out.push([os, oe]);
    }
    return out;
  }

  // ---------- Поиск ----------

  const defaultTiebreak = (a, b) => {
    const ia = a.installed ? 1 : 0; const ib = b.installed ? 1 : 0;
    if (ia !== ib) return ib - ia;
    const la = Number(a.lastPlayed) || 0; const lb = Number(b.lastPlayed) || 0;
    return lb - la;
  };

  function buildVariants(idx, Q0) {
    const out = [];
    const raw = Q0.n;
    const push = (n) => {
      const q = makeQ(normalize(n));
      if (q.n && q.n !== Q0.n && !out.some((x) => x.n === q.n)) out.push(q);
    };
    if (HAS_LAT.test(raw)) {
      if (idx.hasCyr) { push(enToRu(raw)); push(translitToCyr(raw)); }
    }
    if (HAS_CYR.test(raw)) { push(ruToEn(raw)); push(translitToLat(raw)); }
    return out;
  }

  function search(games, query, opts) {
    const idx = indexFor(games);
    const tb = opts && typeof opts.tiebreak === 'function' ? opts.tiebreak : defaultTiebreak;
    const Q0 = makeQ(normalize(query));
    if (!Q0.n) return idx.entries.map((e) => ({ game: e.g, rank: 0, ranges: [] }));

    const short = Q0.qc.length <= 2; // AC8: 1-2 символа - только префикс слова и подстрока (+ точное сокращение из ALIASES)
    const alts0 = aliasAlts(Q0, short);
    const variants = short ? [] : buildVariants(idx, Q0).map((Q) => ({ Q, alts: aliasAlts(Q, false) }));
    const hits = [];
    const seen = new Set();

    for (let i = 0; i < idx.entries.length; i++) {
      const e = idx.entries[i];
      let m = tryQ(e.v, Q0, alts0, short);
      let rank; let view = 'v';
      if (m) rank = m[0];
      else if (!short) {
        if (e.lat) { m = tryQ(e.lat, Q0, alts0, false); if (m) { rank = 6; view = 'lat'; } }
        if (!m) {
          for (const { Q, alts } of variants) {
            m = tryQ(e.v, Q, alts, false);
            if (m) { rank = 6; break; }
            if (e.lat) { m = tryQ(e.lat, Q, alts, false); if (m) { rank = 6; view = 'lat'; break; } }
          }
        }
      }
      if (m) { hits.push({ i, game: e.g, rank, how: m, view, dist: 0 }); seen.add(i); }
    }

    if (!short && hits.length < 5) {
      const fz = new Map();
      for (const Q of [Q0, ...variants.map((x) => x.Q)]) {
        for (const [gi, d] of fuzzyGames(idx, Q)) {
          if (seen.has(gi)) continue;
          const old = fz.get(gi);
          if (old === undefined || d < old) fz.set(gi, d);
        }
      }
      for (const [gi, d] of fz) hits.push({ i: gi, game: idx.entries[gi].g, rank: 7, how: null, view: 'none', dist: d });
    }

    hits.sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank;
      if (a.dist !== b.dist) return a.dist - b.dist;
      const t = tb(a.game, b.game);
      if (t) return t;
      const na = idx.entries[a.i].v.n; const nb = idx.entries[b.i].v.n;
      if (na !== nb) return na < nb ? -1 : 1;
      return a.i - b.i;
    });

    return hits.map((h) => ({ game: h.game, rank: h.rank, ranges: rangesFor(idx.entries[h.i], h.view === 'v' && h.how ? h : null) }));
  }

  // ---------- Фильтры ----------

  function matchFilters(game, f) {
    if (!f) return true;
    if (f.status === 'installed' && !game.installed) return false;
    if (f.status === 'notinstalled' && game.installed) return false;
    if (Array.isArray(f.platforms) && f.platforms.length && !f.platforms.includes(game.platform)) return false;
    if (Array.isArray(f.genres) && f.genres.length) {
      const gg = Array.isArray(game.genres) ? game.genres : [];
      const ok = f.genres.some((x) => (x === 'none' ? gg.length === 0 : gg.includes(x)));
      if (!ok) return false;
    }
    if (Array.isArray(f.features) && f.features.length) {
      const ff = Array.isArray(game.features) ? game.features : [];
      if (!f.features.every((x) => ff.includes(x))) return false; // признаки комбинируются по И
    }
    return true;
  }

  return { normalize, indexFor, search, matchFilters, ALIASES };
});
