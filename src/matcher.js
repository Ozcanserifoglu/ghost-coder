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
const DIGIT = /[0-9]/;
// Two-character operators/punctuators that break compilation if split by whitespace.
const MULTI_CHAR_OPS = new Set([
  '==', '!=', '<=', '>=', '=>', '->', '::', '&&', '||', '??', '?.',
  '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=',
  '<<', '>>', '**', '..', '//', '/*', '*/', '</', '/>', ':=', '<>',
]);
// Language string prefixes that cannot be separated from their opening quote (C#, Python, C++).
const STRING_PREFIX = /^[$@frbuL]$/;
// CSS/SCSS semantic whitespace boundaries:
// - Missing space between these turns descendant selectors into compound ones (.a .b -> .a.b),
//   merges values (0 .5rem -> 0.5rem, solid #000 -> solid#000), or breaks @media/calc() syntax.
const CSS_REQ_PREV = /[A-Za-z0-9_$)%\]*&"'+\-]/;
const CSS_REQ_NEXT = /[A-Za-z0-9_$#.:[*&("'+\-]/;
// - Extra space where target has none breaks function calls (scale(1) -> scale (1)),
//   units (50% -> 50 %), compound/pseudo selectors (&.is-lit -> & .is-lit, ::after -> :: after),
//   numbers (0.5 -> 0 .5), at-rules (@media -> @ media), and hyphenated names (will-change -> will -change).
const CSS_NO_WS_PREV_JOIN = /[A-Za-z0-9_$)%\]*&]/;
const CSS_NO_WS_NEXT_JOIN = /[#.:[(%]/;
const CSS_NO_WS_PREV_PREFIX = /[.#@:\-]/;
const CSS_NO_WS_NEXT_PREFIX = /[A-Za-z0-9_$#.:[\-*&]/;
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

/** Position of a hole within typed: for blocks opened with Enter ("{\n  \n}" or "{\n  }") it's the new line. */
function holePosition(typed, from, to) {
  const seg = typed.slice(from, to);
  const m = seg.match(/^[^\n]*\n[ \t]*/);
  if (m) return from + m[0].length;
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
 * Marks positions (open < idx <= close) inside matched string literals in code.
 * Comments and template-literal ${...} expressions are excluded so prose apostrophes
 * and code expressions never trigger false positives.
 */
function stringMask(code, opts = {}) {
  const n = code.length;
  const mask = new Uint8Array(n + 1);
  const hashComments = !!(opts.indentSensitive || opts.shellSensitive);
  let i = 0;
  const tplBraceStack = []; // brace depths of active ${...} inside backtick templates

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
    if (hashComments && c === '#') {
      while (i < n && code[i] !== '\n') i++;
      continue;
    }
    if (tplBraceStack.length) {
      if (c === '{') {
        tplBraceStack[tplBraceStack.length - 1]++;
        i++;
        continue;
      }
      if (c === '}') {
        tplBraceStack[tplBraceStack.length - 1]--;
        if (tplBraceStack[tplBraceStack.length - 1] === 0) {
          tplBraceStack.pop();
          // Resume scanning the enclosing backtick string right after '}'
          i = scanBacktick(i + 1);
          continue;
        }
        i++;
        continue;
      }
    }
    if (c === '`') {
      i = scanBacktick(i + 1);
      continue;
    }
    if (c === '"' || c === "'") {
      // Ignore prose apostrophes inside words like don't / it's (unless a 1-char prefix like r'...' / f'...').
      if (c === "'" && i > 0 && WORD.test(code[i - 1])) {
        const isPrefix = STRING_PREFIX.test(code[i - 1]) && (i === 1 || !WORD.test(code[i - 2]));
        if (!isPrefix) { i++; continue; }
      }
      const triple = code.startsWith(c + c + c, i);
      const q = triple ? c + c + c : c;
      const start = i + q.length;
      let p = start;
      let closed = -1;
      while (p < n) {
        if (code[p] === '\\') { p += 2; continue; }
        if (code.startsWith(q, p)) { closed = p; break; }
        if (!triple && code[p] === '\n') break;
        p++;
      }
      if (closed !== -1) {
        for (let k = start; k <= closed; k++) mask[k] = 1;
        i = closed + q.length;
        continue;
      }
    }
    i++;
  }

  function scanBacktick(start) {
    let p = start;
    while (p < n) {
      if (code[p] === '\\') {
        mask[p] = 1;
        if (p + 1 < n) mask[p + 1] = 1;
        p += 2;
        continue;
      }
      if (code[p] === '$' && code[p + 1] === '{') {
        mask[p] = 1;
        tplBraceStack.push(1);
        return p + 2;
      }
      if (code[p] === '`') {
        mask[p] = 1;
        return p + 1;
      }
      mask[p] = 1;
      p++;
    }
    return n;
  }

  return mask;
}

/**
 * @param pairs bracketPairs(target) — when given, outside-in typing is accepted.
 * @param opts.indentSensitive when true, newlines and relative indent levels must match (YAML, Python).
 * @param opts.baseIndent leading indent width before the step's start on line 0 (for indentSensitive).
 * @param opts.cssSensitive when true, semantically meaningful CSS/SCSS spaces must match.
 * @param opts.markupSensitive when true, HTML/XML/XAML/JSX tag & attribute spaces must match.
 * @param opts.strictMarkup when true, also disallow spaces inside hyphenated/namespaced markup names (HTML/XML/XAML).
 * @param opts.shellSensitive when true, Bash/shell assignment & test-bracket spaces must match.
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
  const baseIndent = typeof opts.baseIndent === 'number' && opts.baseIndent > 0 ? opts.baseIndent : 0;
  const cssSensitive = !!opts.cssSensitive;
  const markupSensitive = !!opts.markupSensitive;
  const strictMarkup = !!opts.strictMarkup;
  const shellSensitive = !!opts.shellSensitive;
  const inString = stringMask(target, opts);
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
        return fail(ti, j, 'New line needed here (indentation matters in this file)');
      }
      if (j > 0 && typedHadNl && !targetHadNl) {
        return fail(i, tj, 'Unexpected new line');
      }
      if (targetHadNl || j === 0) {
        const tIndent = lineIndentAt(target, tj);
        let yIndent = lineIndentAt(typed, ti);
        // Line 0 of an indented step has its leading spaces inserted before cur.start; include baseIndent so sibling lines match.
        if (j === 0 && !typedHadNl && yIndent === 0 && baseIndent > 0) yIndent = baseIndent;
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

    // Exact whitespace inside quoted string literals (spaces inside strings are data, not formatting).
    if (j > 0 && inString[j]) {
      if (targetWs && !typedWs) return fail(ti, j, 'A space is needed here');
      if (typedWs && !targetWs) return fail(i, tj, 'No space here');
      if (targetWs && typedWs && !targetHadNl && !typedHadNl && typed.slice(i, ti) !== target.slice(j, tj)) {
        return fail(i, j, 'Exact spacing is needed inside strings');
      }
    }

    if (targetWs && !typedWs && j > 0) {
      if (WORD.test(prev) && WORD.test(next)) return fail(ti, j, 'A space is needed here');
      if (cssSensitive && CSS_REQ_PREV.test(prev) && CSS_REQ_NEXT.test(next)) {
        return fail(ti, j, 'A space is needed here');
      }
      if (markupSensitive && (prev === '"' || prev === "'" || prev === '}') && WORD.test(next)) {
        return fail(ti, j, 'A space is needed here');
      }
      if (shellSensitive && (prev === '[' || next === ']')) {
        return fail(ti, j, 'A space is needed here');
      }
    }
    if (typedWs && !targetWs && j > 0) {
      if (WORD.test(prev) && WORD.test(next)) return fail(i, tj, 'No space here');
      if (MULTI_CHAR_OPS.has(prev + next)) return fail(i, tj, 'No space here');
      if ((DIGIT.test(prev) && next === '.') || (prev === '.' && DIGIT.test(next))) return fail(i, tj, 'No space here');
      if (STRING_PREFIX.test(prev) && (next === '"' || next === "'") && (j === 1 || !WORD.test(target[j - 2]))) {
        return fail(i, tj, 'No space here');
      }
      if (cssSensitive && (
        (CSS_NO_WS_PREV_JOIN.test(prev) && CSS_NO_WS_NEXT_JOIN.test(next))
        || (CSS_NO_WS_PREV_PREFIX.test(prev) && CSS_NO_WS_NEXT_PREFIX.test(next))
        || (WORD.test(prev) && next === '-')
      )) {
        return fail(i, tj, 'No space here');
      }
      if (markupSensitive && (
        (prev === '<' && (WORD.test(next) || next === '/' || next === '!' || next === '?'))
        || (prev === '/' && j >= 2 && target[j - 2] === '<' && WORD.test(next))
      )) {
        return fail(i, tj, 'No space here');
      }
      if (strictMarkup && (
        (WORD.test(prev) && (next === '-' || next === ':'))
        || ((prev === '-' || prev === ':') && WORD.test(next))
      )) {
        return fail(i, tj, 'No space here');
      }
      if (shellSensitive && (
        (WORD.test(prev) && next === '=')
        || (prev === '=' && (WORD.test(next) || next === '"' || next === "'" || next === '$'))
        || (prev === '-' && WORD.test(next))
      )) {
        return fail(i, tj, 'No space here');
      }
    }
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

/**
 * Computes the exact text to insert when accepting the current ghost suggestion (e.g. pressing Tab).
 * - mode 'line' (or 'off'): inserts the rest of the current line; if at line end, inserts the newline(s),
 *   the next line's real indentation, and the next line's code.
 * - mode 'word': inserts the next word/token (including leading space or newline+indent when crossing lines).
 * - opts.isStepStart: true when nothing has been typed in this step yet (first-line indent is already in the editor).
 */
function acceptChunk(target, k, typedEndsWithWsOrEmpty, mode = 'line', opts = {}) {
  const limit = opts.limit != null ? opts.limit : target.length;
  const indentSensitive = !!opts.indentSensitive;
  const effectiveMode = mode === 'word' ? 'word' : 'line';
  if (k >= limit) return '';
  const rest = target.slice(k, limit);
  if (!rest.trim()) return '';
  const nl = rest.indexOf('\n');
  const lineRest = nl === -1 ? rest : rest.slice(0, nl);
  let start;
  let prefix = '';
  if (lineRest.trim()) {
    const lead = lineRest.match(/^\s*/)[0].length;
    if (indentSensitive && !opts.isStepStart) {
      start = k;
      if (lead && !typedEndsWithWsOrEmpty && !/^\s/.test(lineRest)) prefix = ' ';
    } else {
      start = k + lead;
      if (lead && !typedEndsWithWsOrEmpty) prefix = ' ';
    }
  } else {
    // At line end: preserve the real newline(s) and the next non-empty line's indentation.
    let p = k + nl + 1;
    let lineStart = p;
    while (p < limit && isWs(target[p])) {
      if (target[p] === '\n') lineStart = p + 1;
      p++;
    }
    if (p >= limit) return '';
    // Count blank lines between k and the next non-empty line so we emit clean \n + target indent.
    const nlCount = (target.slice(k, lineStart).match(/\n/g) || []).length;
    const indent = target.slice(lineStart, p).replace(/\r/g, '');
    prefix = '\n'.repeat(Math.max(1, nlCount)) + indent;
    start = p;
  }

  let text = '';
  let i = start;
  while (i < limit && target[i] !== '\n') {
    if (opts.nested && opts.pairs && opts.pairs.has(i) && opts.pairs.get(i) < limit) {
      const c = opts.pairs.get(i);
      text += target[i] + target[c];
      i = c + 1;
      if (effectiveMode === 'word') break;
      continue;
    }
    text += target[i];
    i++;
  }
  text = text.replace(/[ \t\r]+$/, '');
  if (effectiveMode === 'word') {
    const m = indentSensitive
      ? text.match(/^([ \t]+|[A-Za-z0-9_$]+|[([{][)\]}]|\S)/)
      : text.match(/^([A-Za-z0-9_$]+|[([{][)\]}]|\S)/);
    text = m ? m[0] : text;
  }
  return prefix + text;
}

module.exports = { match, ghostPreview, acceptChunk, adjustRegion, stripWs, findLoose, shiftOffset, bracketPairs };
