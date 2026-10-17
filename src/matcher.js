'use strict';

// Compares what the user typed (typed) with the target code (target).
// Rules:
//  - Whitespace/indentation/line-ending differences don't matter by default (the editor may auto-indent).
//  - opts.indentSensitive: for YAML etc., newlines and relative indent levels must match.
//  - But a space between two word characters is required: "returnx" != "return x".
//  - A space inside a word is also an error: "ret urn" != "return".
//  - Every non-whitespace character must match exactly.
//  - "Outside-in" typing: a bracket's closing char may be typed before its contents
//    (first "foo()", then step inside and fill it). The unfilled interior is a "hole".
//    Plain left-to-right typing is accepted too.

const WORD = /[A-Za-z0-9_$]/;
const isWs = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r';
const OPEN = '([{';
const CLOSE = ')]}';

/**
 * Finds bracket pairs in code: Map(open index -> close index).
 * Brackets inside strings and comments are ignored.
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

/** Pairs enclosing position j (o < j <= c), innermost first. */
function enclosing(pairs, j) {
  const out = [];
  for (const [o, c] of pairs) if (o < j && j <= c) out.push([o, c]);
  return out.sort((a, b) => b[0] - a[0]);
}

/** Position of a hole within typed: for blocks opened with Enter ("{\n  \n}") it's the middle line. */
function holePosition(typed, from, to) {
  const seg = typed.slice(from, to);
  const m = seg.match(/^[^\n]*\n[ \t]*/);
  if (m && seg.slice(m[0].length).includes('\n')) return from + m[0].length;
  return from;
}

/** Leading indent width of the line that contains index (spaces=1, tabs=1 each). */
function lineIndentAt(s, index) {
  let i = index;
  while (i > 0 && s[i - 1] !== '\n' && s[i - 1] !== '\r') i--;
  let n = 0;
  while (i < index) {
    if (s[i] === ' ' || s[i] === '\t') n++;
    else break;
    i++;
  }
  return n;
}

function indentSign(prev, curr) {
  if (curr > prev) return 1;
  if (curr < prev) return -1;
  return 0;
}

/**
 * @param pairs bracketPairs(target) — when given, outside-in typing is accepted.
 * @param opts.indentSensitive when true, newlines and relative indent levels must match (YAML).
 * @returns {{
 *   error: boolean,         // was something wrong typed
 *   errorAt: number,        // index in typed where the error starts (typed.length if none)
 *   targetIndex: number,    // next position to type in target
 *   holeAt: number,         // where the next typing happens in typed (ghost goes here)
 *   holeClose: number|null, // target index of the bracket closing the next hole
 *   holes: Array,           // unfilled bracket interiors
 *   done: boolean,          // step fully and correctly typed
 *   reason: string|null     // short human-readable error reason
 * }}
 */
function match(typed, target, pairs = null, opts = {}) {
  const indentSensitive = !!opts.indentSensitive;
  let i = 0;
  let j = 0;
  const holes = [];
  let prevTIndent = null;
  let prevYIndent = null;
  const fail = (errorAt, tj, reason) => {
    const h = holes[0];
    let why = reason;
    // Typing outside while a bracket is still empty: tell the user to step inside.
    if (!why && h && errorAt > h.typedAt) why = 'Fill in the brackets first (move the cursor to the ghost text)';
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
    const typedHadNl = typed.slice(i, ti).includes('\n');
    const targetHadNl = target.slice(j, tj).includes('\n');

    if (indentSensitive && ti < typed.length && tj < target.length && (targetHadNl || typedHadNl || j === 0)) {
      if (j > 0 && targetHadNl && !typedHadNl) {
        return fail(ti, tj, 'New line needed here (indentation matters in this file)');
      }
      if (j > 0 && typedHadNl && !targetHadNl) {
        return fail(i, tj, 'Unexpected new line');
      }
      if (targetHadNl || j === 0) {
        const tIndent = lineIndentAt(target, tj);
        const yIndent = lineIndentAt(typed, ti);
        if (prevTIndent != null && indentSign(prevTIndent, tIndent) !== indentSign(prevYIndent, yIndent)) {
          return fail(ti, tj, 'Wrong indentation level');
        }
        prevTIndent = tIndent;
        prevYIndent = yIndent;
      }
    }

    if (ti >= typed.length) {
      if (holes.length) {
        const h = holes[0];
        return { error: false, errorAt: typed.length, targetIndex: h.targetAt, holeAt: h.typedAt, holeClose: h.close, holes, done: false, reason: null };
      }
      // Indent-sensitive: keep targetIndex on remaining whitespace so ghost can show indent.
      const nextIdx = indentSensitive ? j : (typedWs ? tj : j);
      return {
        error: false, errorAt: typed.length, targetIndex: nextIdx, holeAt: typed.length,
        holeClose: null, holes, done: tj >= target.length, reason: null,
      };
    }
    if (tj >= target.length) return fail(ti, tj, 'Nothing more to type in this step');
    const prev = j > 0 ? target[j - 1] : '';
    const next = target[tj];
    if (typed[ti] !== next && pairs) {
      // Outside-in: was the closing char of a bracket enclosing this position typed early?
      const hit = enclosing(pairs, tj).find(([, c]) => target[c] === typed[ti]);
      if (hit) {
        const hp = holePosition(typed, i, ti);
        // If the user pressed Enter into a new line, typing starts at line start (don't show ⏎).
        let ta = j;
        if (hp > i) while (ta < hit[1] && isWs(target[ta])) ta++;
        holes.push({ typedAt: hp, targetAt: ta, close: hit[1] });
        i = ti + 1;
        j = hit[1] + 1;
        continue;
      }
    }
    if (targetWs && !typedWs && WORD.test(prev) && WORD.test(next)) return fail(ti, tj, 'A space is needed here');
    if (typedWs && !targetWs && WORD.test(prev) && WORD.test(next) && j > 0) return fail(i, tj, 'No space here');
    if (typed[ti] !== next) return fail(ti, tj, null);
    i = ti + 1;
    j = tj + 1;
  }
}

/**
 * Short preview of what to type next (for the ghost text).
 * mode: 'line' -> rest of the line, 'word' -> just the next word/symbol
 * opts.nested + opts.pairs: collapse bracket contents ("foo(bar(x), y)" -> "foo()") — outside-in typing.
 * opts.limit: the preview stops at this target index (the closing bracket we're inside).
 */
function ghostPreview(target, k, typedEndsWithWsOrEmpty, mode = 'line', maxLen = 120, opts = {}) {
  const limit = opts.limit != null ? opts.limit : target.length;
  const indentSensitive = !!opts.indentSensitive;
  const rest = target.slice(k, limit);
  if (!rest.trim()) return '';
  const nl = rest.indexOf('\n');
  const lineRest = nl === -1 ? rest : rest.slice(0, nl);
  let start;
  let prefix = '';
  if (lineRest.trim()) {
    const lead = lineRest.match(/^\s*/)[0].length;
    if (indentSensitive) {
      // Keep leading indent so YAML nesting is visible and typed.
      start = k;
      if (lead && !typedEndsWithWsOrEmpty && !/^\s/.test(lineRest)) prefix = ' ';
    } else {
      start = k + lead;
      if (lead && !typedEndsWithWsOrEmpty) prefix = ' ';
    }
  } else {
    start = k + nl + 1;
    if (!indentSensitive) {
      while (start < limit && isWs(target[start])) start++;
    }
    prefix = indentSensitive ? '⏎' : '⏎ ';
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
    const m = indentSensitive
      ? text.match(/^([ \t]+|[A-Za-z0-9_$]+|[([{][)\]}]|\S)/)
      : text.match(/^([A-Za-z0-9_$]+|[([{][)\]}]|\S)/);
    text = m ? m[0] : text;
  }
  text = text.replace(/\t/g, '  ');
  if (text.length > maxLen) text = text.slice(0, maxLen) + '…';
  // After ⏎, keep a gap only when the next chars aren't already indent spaces.
  if (prefix === '⏎' && text && !/^[ \t]/.test(text)) prefix = '⏎ ';
  return prefix + text;
}

/**
 * Updates the tracked region [start, end) after a document change.
 * a..b: replaced old range, len: length of the inserted text.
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
 * Finds needle in hay ignoring whitespace. With several matches, returns the one
 * closest to near. { start, end } (offsets in hay) or null.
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

/** Shifts a single offset by an edit (range a..b replaced by text of length len). */
function shiftOffset(o, a, b, len) {
  if (o <= a) return o;
  if (o >= b) return o + len - (b - a);
  return a + len;
}

module.exports = { match, ghostPreview, adjustRegion, stripWs, findLoose, shiftOffset, bracketPairs };
