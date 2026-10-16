'use strict';

// Kullanıcının yazdığı metni (typed) hedef kodla (target) karşılaştırır.
// Kurallar:
//  - Boşluk/girinti/satır sonu farkları önemsiz (editör auto-indent yapabilir).
//  - Ama iki kelime karakteri arasındaki boşluk zorunludur: "returnx" != "return x".
//  - Kelimenin ortasına boşluk koymak da hatadır: "ret urn" != "return".
//  - Boşluk olmayan her karakter birebir eşleşmeli.
//  - "Dıştan içe" yazım: bir bracket'ın kapanışı içi doldurulmadan yazılabilir
//    (önce "foo()", sonra içine girip doldurmak). İçi boş kalan kısım bir "boşluk" (hole) sayılır.
//    Soldan sağa düz yazım da geçerlidir.

const WORD = /[A-Za-z0-9_$]/;
const isWs = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r';
const OPEN = '([{';
const CLOSE = ')]}';

/**
 * Koddaki bracket çiftlerini bulur: Map(açılış index -> kapanış index).
 * String ve yorum içindeki bracketlar sayılmaz.
 */
function bracketPairs(code) {
  const pairs = new Map();
  const stack = [];
  const n = code.length;
  let i = 0;
  while (i < n) {
    const c = code[i];
    if (c === '/' && code[i + 1] === '/') {
      while (i < n && code[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && code[i + 1] === '*') {
      const e = code.indexOf('*/', i + 2);
      i = e === -1 ? n : e + 2;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      const triple = code.startsWith(c + c + c, i);
      const q = triple ? c + c + c : c;
      i += q.length;
      while (i < n) {
        if (code[i] === '\\') { i += 2; continue; }
        if (code.startsWith(q, i)) { i += q.length; break; }
        if (!triple && c !== '`' && code[i] === '\n') break;
        i++;
      }
      continue;
    }
    const o = OPEN.indexOf(c);
    if (o !== -1) {
      stack.push(i);
    } else {
      const k = CLOSE.indexOf(c);
      if (k !== -1 && stack.length && code[stack[stack.length - 1]] === OPEN[k]) pairs.set(stack.pop(), i);
    }
    i++;
  }
  return pairs;
}

/** j konumunu içine alan çiftler (o < j <= c), en içteki önce. */
function enclosing(pairs, j) {
  const out = [];
  for (const [o, c] of pairs) if (o < j && j <= c) out.push([o, c]);
  return out.sort((a, b) => b[0] - a[0]);
}

/** Boşluğun typed içindeki yeri: "{\n  \n}" gibi Enter ile açılmış bloklarda ortadaki satır. */
function holePosition(typed, from, to) {
  const seg = typed.slice(from, to);
  const m = seg.match(/^[^\n]*\n[ \t]*/);
  if (m && seg.slice(m[0].length).includes('\n')) return from + m[0].length;
  return from;
}

/**
 * @param pairs bracketPairs(target) — verilirse dıştan içe yazım kabul edilir.
 * @returns {{
 *   error: boolean,         // yanlış bir şey yazıldı mı
 *   errorAt: number,        // typed içinde hatanın başladığı index (hata yoksa typed.length)
 *   targetIndex: number,    // target içinde sıradaki yazılacak konum
 *   holeAt: number,         // typed içinde sıradaki yazımın yapılacağı yer (ghost buraya)
 *   holeClose: number|null, // sıradaki boşluğu kapatan bracket'ın target index'i
 *   holes: Array,           // doldurulmamış bracket içleri
 *   done: boolean,          // adım tamamen ve doğru yazıldı mı
 *   reason: string|null     // hata nedeni (Türkçe kısa açıklama)
 * }}
 */
function match(typed, target, pairs = null) {
  let i = 0;
  let j = 0;
  const holes = [];
  const fail = (errorAt, tj, reason) => {
    const h = holes[0];
    let why = reason;
    // İçi boş bir bracket varken dışarıya yazıyorsa: içeri girmesi gerektiğini söyle.
    if (!why && h && errorAt > h.typedAt) why = 'Önce parantezin içini doldur (imleci ghost\'un olduğu yere götür)';
    return {
      error: true, errorAt, targetIndex: h ? h.targetAt : tj, holeAt: h ? h.typedAt : errorAt,
      holeClose: h ? h.close : null, holes, done: false, reason: why,
    };
  };
  while (true) {
    let ti = i;
    while (ti < typed.length && isWs(typed[ti])) ti++;
    let tj = j;
    while (tj < target.length && isWs(target[tj])) tj++;
    const typedWs = ti > i;
    const targetWs = tj > j;

    if (ti >= typed.length) {
      if (holes.length) {
        const h = holes[0];
        return { error: false, errorAt: typed.length, targetIndex: h.targetAt, holeAt: h.typedAt, holeClose: h.close, holes, done: false, reason: null };
      }
      return {
        error: false, errorAt: typed.length, targetIndex: typedWs ? tj : j, holeAt: typed.length,
        holeClose: null, holes, done: tj >= target.length, reason: null,
      };
    }
    if (tj >= target.length) return fail(ti, tj, 'Bu adımda yazılacak başka bir şey yok');
    const prev = j > 0 ? target[j - 1] : '';
    const next = target[tj];
    if (typed[ti] !== next && pairs) {
      // Dıştan içe: bu konumu içine alan bir bracket'ın kapanışı önceden yazılmış mı?
      const hit = enclosing(pairs, tj).find(([, c]) => target[c] === typed[ti]);
      if (hit) {
        const hp = holePosition(typed, i, ti);
        // Enter ile yeni satıra geçmişse sıradaki yazım satır başından başlar (⏎ gösterme).
        let ta = j;
        if (hp > i) while (ta < hit[1] && isWs(target[ta])) ta++;
        holes.push({ typedAt: hp, targetAt: ta, close: hit[1] });
        i = ti + 1;
        j = hit[1] + 1;
        continue;
      }
    }
    if (targetWs && !typedWs && WORD.test(prev) && WORD.test(next)) return fail(ti, tj, 'Burada boşluk olmalı');
    if (typedWs && !targetWs && WORD.test(prev) && WORD.test(next) && j > 0) return fail(i, tj, 'Burada boşluk olmamalı');
    if (typed[ti] !== next) return fail(ti, tj, null);
    i = ti + 1;
    j = tj + 1;
  }
}

/**
 * Sıradaki yazılacak kısmın kısa önizlemesi (ghost text için).
 * mode: 'line' -> satırın geri kalanı, 'word' -> sadece sıradaki kelime/sembol
 * opts.nested + opts.pairs: bracket içlerini katla ("foo(bar(x), y)" -> "foo()") — dıştan içe yazım.
 * opts.limit: önizleme bu target index'inde biter (içinde bulunulan bracket'ın kapanışı).
 */
function ghostPreview(target, k, typedEndsWithWsOrEmpty, mode = 'line', maxLen = 120, opts = {}) {
  const limit = opts.limit != null ? opts.limit : target.length;
  const rest = target.slice(k, limit);
  if (!rest.trim()) return '';
  const nl = rest.indexOf('\n');
  const lineRest = nl === -1 ? rest : rest.slice(0, nl);
  let start;
  let prefix = '';
  if (lineRest.trim()) {
    const lead = lineRest.match(/^\s*/)[0].length;
    start = k + lead;
    if (lead && !typedEndsWithWsOrEmpty) prefix = ' ';
  } else {
    start = k + nl + 1;
    while (start < limit && isWs(target[start])) start++;
    prefix = '⏎ ';
  }
  let text = '';
  let i = start;
  while (i < limit && target[i] !== '\n') {
    if (opts.nested && opts.pairs && opts.pairs.has(i) && opts.pairs.get(i) < limit) {
      const c = opts.pairs.get(i);
      text += target[i] + target[c];
      i = c + 1;
      if (mode === 'word') break;
      continue;
    }
    text += target[i];
    i++;
  }
  text = text.replace(/\s+$/, '');
  if (mode === 'word') {
    const m = text.match(/^([A-Za-z0-9_$]+|[([{][)\]}]|\S)/);
    text = m ? m[0] : text;
  }
  text = text.replace(/\t/g, '  ');
  if (text.length > maxLen) text = text.slice(0, maxLen) + '…';
  return prefix + text;
}

/**
 * Bir doküman değişikliğinden sonra takip edilen bölgeyi [start, end) günceller.
 * a..b: değişen eski aralık, len: eklenen metnin uzunluğu.
 */
function adjustRegion(region, a, b, len) {
  const { start, end } = region;
  const delta = len - (b - a);
  if (b <= start && a < start) {
    return { start: start + delta, end: end + delta };
  }
  if (a > end) return { start, end };
  const newStart = Math.min(start, a);
  const newEnd = end <= b ? a + len : end + delta;
  return { start: newStart, end: Math.max(newStart, newEnd) };
}

const stripWs = (s) => s.replace(/\s+/g, '');

/**
 * needle'ı hay içinde boşlukları yok sayarak arar. Birden fazla eşleşme varsa
 * near'a en yakın olanı döner. { start, end } (hay offsetleri) veya null.
 */
function findLoose(hay, needle, near = 0) {
  const n = stripWs(needle);
  if (!n) return null;
  const chars = [];
  const idx = [];
  for (let i = 0; i < hay.length; i++) {
    if (!isWs(hay[i])) { chars.push(hay[i]); idx.push(i); }
  }
  const s = chars.join('');
  let best = null;
  let from = 0;
  while (true) {
    const k = s.indexOf(n, from);
    if (k === -1) break;
    const cand = { start: idx[k], end: idx[k + n.length - 1] + 1 };
    if (!best || Math.abs(cand.start - near) < Math.abs(best.start - near)) best = cand;
    from = k + 1;
  }
  return best;
}

/** Tek bir offset'i bir düzenlemeye göre kaydırır (a..b aralığı len uzunlukta metinle değişti). */
function shiftOffset(o, a, b, len) {
  if (o <= a) return o;
  if (o >= b) return o + len - (b - a);
  return a + len;
}

module.exports = { match, ghostPreview, adjustRegion, stripWs, findLoose, shiftOffset, bracketPairs };
