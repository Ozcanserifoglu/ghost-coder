'use strict';
const assert = require('assert');
const { match, ghostPreview, adjustRegion } = require('../src/matcher');

const target = 'function add(a, b) {\n  return a + b;\n}';
let r;

r = match('', target);
assert.deepStrictEqual([r.error, r.done, r.targetIndex], [false, false, 0]);

r = match('function ad', target);
assert.strictEqual(r.error, false);
assert.strictEqual(ghostPreview(target, r.targetIndex, false), 'd(a, b) {');

// different spacing / indentation accepted
r = match('function add(a,b){\n    return a+b;\n}', target);
assert.strictEqual(r.done, true, 'whitespace differences should be accepted');

// CRLF kabul
r = match('function add(a, b) {\r\n  return a + b;\r\n}', target);
assert.strictEqual(r.done, true);

// wrong character
r = match('function adx', target);
assert.strictEqual(r.error, true);
assert.strictEqual(r.errorAt, 11);
assert.strictEqual(target[r.targetIndex], 'd');

// required space missing
r = match('functionadd', target);
assert.strictEqual(r.error, true);
assert.strictEqual(r.reason, 'A space is needed here');

// space inside a word
r = match('func tion', target);
assert.strictEqual(r.error, true);
assert.strictEqual(r.reason, 'No space here');

// typed too much
r = match('function add(a, b) {\n  return a + b;\n}}', target);
assert.strictEqual(r.error, true);

// at line end the ghost should show the next line
r = match('function add(a, b) {', target);
assert.strictEqual(ghostPreview(target, r.targetIndex, false), '⏎ return a + b;');
r = match('function add(a, b) {\n  ', target);
assert.strictEqual(ghostPreview(target, r.targetIndex, true), 'return a + b;');
r = match('function add(a, b) {\n  return', target);
assert.strictEqual(ghostPreview(target, r.targetIndex, false), ' a + b;');
assert.strictEqual(ghostPreview(target, r.targetIndex, false, 'word'), ' a');
assert.strictEqual(r.done, false);

// done, with trailing whitespace
r = match('function add(a, b) {\n  return a + b;\n}\n', target);
assert.strictEqual(r.done, true);
assert.strictEqual(ghostPreview(target, r.targetIndex, true), '');

// region tracking
const R = { start: 10, end: 15 };
assert.deepStrictEqual(adjustRegion(R, 15, 15, 1), { start: 10, end: 16 }, 'typing at end');
assert.deepStrictEqual(adjustRegion(R, 10, 10, 1), { start: 10, end: 16 }, 'typing at start');
assert.deepStrictEqual(adjustRegion(R, 14, 15, 0), { start: 10, end: 14 }, 'backspace');
assert.deepStrictEqual(adjustRegion(R, 2, 3, 4), { start: 13, end: 18 }, 'change before');
assert.deepStrictEqual(adjustRegion(R, 20, 21, 5), { start: 10, end: 15 }, 'change after');
assert.deepStrictEqual(adjustRegion(R, 9, 11, 0), { start: 9, end: 13 }, 'deletion overlapping start');
assert.deepStrictEqual(adjustRegion({ start: 10, end: 10 }, 10, 10, 3), { start: 10, end: 13 });

// loose search
const { findLoose, shiftOffset } = require('../src/matcher');
const hay = 'a();\nconst  x = 1 ;\nb();\nconst x=1;\n';
let f = findLoose(hay, 'const x = 1;', 0);
assert.deepStrictEqual(f, { start: 5, end: 19 });
f = findLoose(hay, 'const x = 1;', hay.length);
assert.strictEqual(hay.slice(f.start, f.end), 'const x=1;');
assert.strictEqual(findLoose(hay, 'missing()', 0), null);
assert.strictEqual(shiftOffset(10, 2, 4, 5), 13);
assert.strictEqual(shiftOffset(1, 2, 4, 5), 1);
assert.strictEqual(shiftOffset(3, 2, 4, 0), 2);

console.log('All matcher tests passed ✓');

// ---------- Outside-in typing ----------
const { bracketPairs } = require('../src/matcher');
const T = "await foo(bar(x), y) {\n  run();\n}";
const P = bracketPairs(T);
assert.strictEqual(P.size, 4);
assert.strictEqual(bracketPairs("f('(', \"[\") // )\n").size, 1, 'brackets in strings/comments are ignored');
const nest = { nested: true, pairs: P };
const g = (typed, mode = 'line') => {
  const r = match(typed, T, P);
  const before = typed.slice(0, r.holeAt);
  return ghostPreview(T, r.targetIndex, !before || /\s$/.test(before), mode, 120, { ...nest, limit: r.holeClose != null ? r.holeClose : undefined });
};
// initially the outermost structure is shown collapsed
assert.strictEqual(g(''), 'await foo() {}');
assert.strictEqual(g('', 'word'), 'await');
assert.strictEqual(g('await foo', 'word'), '()');
// typed "await foo()": valid, next position is inside the parens
r = match('await foo()', T, P);
assert.strictEqual(r.error, false);
assert.strictEqual(r.holeAt, 10, 'hole between ( and )');
assert.strictEqual(g('await foo()'), 'bar(), y');
// stepped inside, typed "bar()"
r = match('await foo(bar())', T, P);
assert.strictEqual(r.error, false);
assert.strictEqual(r.holeAt, 14);
assert.strictEqual(g('await foo(bar())'), 'x');
// typed x -> next position is after bar's )
r = match('await foo(bar(x))', T, P);
assert.strictEqual(r.holeAt, 16);
assert.strictEqual(g('await foo(bar(x))'), ', y');
// ", y" -> foo's contents done, next is outside: " {}"
r = match('await foo(bar(x), y)', T, P);
assert.strictEqual(r.holes.length, 0);
assert.strictEqual(g('await foo(bar(x), y)'), ' {}');
// "{}" + step inside + Enter (editor makes "{\n  \n}") -> hole on the middle line
const typedBlock = 'await foo(bar(x), y) {\n  \n}';
r = match(typedBlock, T, P);
assert.strictEqual(r.error, false);
assert.strictEqual(r.holeAt, typedBlock.indexOf('\n  \n') + 3);
assert.strictEqual(g(typedBlock), 'run();');
r = match('await foo(bar(x), y) {\n  run();\n}', T, P);
assert.strictEqual(r.done, true);
// several holes: "await foo() {}" — foo's contents first
r = match('await foo() {}', T, P);
assert.strictEqual(r.error, false);
assert.strictEqual(r.holes.length, 2);
assert.strictEqual(r.holeAt, 10);
// plain left-to-right typing still valid
assert.strictEqual(match('await foo(bar(x', T, P).error, false);
// closing the parens and typing outside without stepping in: error + explanation
r = match('await foo()bar', T, P);
assert.strictEqual(r.error, true);
assert.strictEqual(r.errorAt, 11);
assert.ok(/Fill in the brackets/.test(r.reason), r.reason);
// wrong closing type
r = match('await foo(]', T, P);
assert.strictEqual(r.error, true);
// not done while holes remain
assert.strictEqual(match('await foo(bar(x), y) {}', T, P).done, false);

console.log('Outside-in tests passed ✓');

// ---------- Indent-sensitive (YAML) ----------
const yamlOpts = { indentSensitive: true };
const yamlTarget = 'on:\n  push:\n  pull_request:\njobs:\n  test:\n    runs-on: ubuntu-latest\n';

r = match(yamlTarget, yamlTarget, null, yamlOpts);
assert.strictEqual(r.done, true, 'exact YAML should pass');

// Same relative nesting with wider indents is OK
r = match('on:\n    push:\n    pull_request:\njobs:\n    test:\n        runs-on: ubuntu-latest\n', yamlTarget, null, yamlOpts);
assert.strictEqual(r.done, true, 'proportional YAML indent should pass');

// Flat (no nesting) must fail — this is the CI workflow bug
r = match('on:\npush:\npull_request:\njobs:\ntest:\nruns-on: ubuntu-latest\n', yamlTarget, null, yamlOpts);
assert.strictEqual(r.error, true, 'flat YAML must not pass indent-sensitive match');
assert.ok(/indentation/i.test(r.reason || ''), r.reason);

// Missing newline before nested key
r = match('on: push:\n', 'on:\n  push:\n', null, yamlOpts);
assert.strictEqual(r.error, true);
assert.ok(/New line/i.test(r.reason || ''), r.reason);

// Ghost preview keeps leading indent in indent-sensitive mode
r = match('on:', yamlTarget, null, yamlOpts);
assert.strictEqual(
  ghostPreview(yamlTarget, r.targetIndex, false, 'line', 120, yamlOpts),
  '⏎  push:',
  'ghost should show indent spaces after newline'
);
assert.strictEqual(
  ghostPreview(yamlTarget, r.targetIndex, false, 'word', 120, yamlOpts),
  '⏎  ',
  'word mode should offer indent spaces first'
);

// Default mode still ignores indent differences
r = match('on:\npush:\n', 'on:\n  push:\n');
assert.strictEqual(r.done, true, 'non-YAML mode still ignores indent');

console.log('Indent-sensitive tests passed ✓');

// ---------- acceptChunk (Tab autocomplete) ----------
const { acceptChunk } = require('../src/matcher');
const scss = '    will-change: transform, opacity;\n    &.is-lit {\n        opacity: 1;\n        transform: scale(1.1);\n    }';
// Step start: first-line indent is already in editor, so acceptChunk inserts line without re-indenting
assert.strictEqual(acceptChunk(scss, 0, true, 'line', { isStepStart: true }), 'will-change: transform, opacity;');
// End of line 1: inserts newline + real indent + full line 2
let rTab = match('will-change: transform, opacity;', scss, bracketPairs(scss));
assert.strictEqual(acceptChunk(scss, rTab.targetIndex, false, 'line', {}), '\n    &.is-lit {');
// After Enter + auto-indent on line 2: inserts full line 2 without extra newline
rTab = match('will-change: transform, opacity;\n    ', scss, bracketPairs(scss));
assert.strictEqual(acceptChunk(scss, rTab.targetIndex, true, 'line', {}), '&.is-lit {');
// Word mode: inserts one token at a time, preserving required leading space
rTab = match('will-change: transform, opacity;\n    &.is-lit {\n        opacity:', scss, bracketPairs(scss));
assert.strictEqual(acceptChunk(scss, rTab.targetIndex, false, 'word', {}), ' 1');
// Linear mode never collapses parenthesized expressions on a new line
rTab = match('will-change: transform, opacity;\n    &.is-lit {\n        opacity: 1;\n        ', scss, bracketPairs(scss));
assert.strictEqual(ghostPreview(scss, rTab.targetIndex, true, 'line', 120, { nested: false, pairs: bracketPairs(scss) }), 'transform: scale(1.1);');
assert.strictEqual(acceptChunk(scss, rTab.targetIndex, true, 'line', { nested: false, pairs: bracketPairs(scss) }), 'transform: scale(1.1);');
// Single-newline block hole ("{\n  }") places hole on the new line
const singleNlHole = match('await foo(bar(x), y) {\n  }', T, P);
assert.strictEqual(singleNlHole.error, false);
assert.strictEqual(singleNlHole.holeAt, 'await foo(bar(x), y) {\n  '.length);

console.log('AcceptChunk & full-line tests passed ✓');

// ---------- CSS/SCSS semantic whitespace ----------
const cssOpts = { cssSensitive: true };
// Space before '(' breaks CSS function calls
r = match('transform: scale (1);', 'transform: scale(1);', null, cssOpts);
assert.strictEqual(r.error, true);
assert.strictEqual(r.reason, 'No space here');
assert.strictEqual(r.errorAt, 'transform: scale'.length);
// Missing space between descendant selectors changes CSS meaning
r = match('.section-1.circle-1.icon {', '.section-1 .circle-1 .icon {', null, cssOpts);
assert.strictEqual(r.error, true);
assert.strictEqual(r.reason, 'A space is needed here');
assert.strictEqual(r.errorAt, '.section-1'.length);
assert.strictEqual(acceptChunk('.section-1 .circle-1 .icon {', r.targetIndex, false, 'line', {}), ' .circle-1 .icon {');
// Extra space in compound/pseudo selector (&.is-lit vs & .is-lit, ::after vs :: after)
assert.strictEqual(match('& .is-lit {', '&.is-lit {', null, cssOpts).error, true);
assert.strictEqual(match('.gradient-animate ::after {', '.gradient-animate::after {', null, cssOpts).error, true);
assert.strictEqual(match('opacity: 50 %;', 'opacity: 50%;', null, cssOpts).error, true);
assert.strictEqual(match('will -change: opacity;', 'will-change: opacity;', null, cssOpts).error, true);
assert.strictEqual(match('width: calc(100%-10px);', 'width: calc(100% - 10px);', null, cssOpts).error, true);
assert.strictEqual(match('@media screen and(min-width: 768px) {}', '@media screen and (min-width: 768px) {}', null, cssOpts).error, true);
// Harmless formatting differences still pass
assert.strictEqual(match('opacity:1;', 'opacity: 1;', null, cssOpts).done, true);
assert.strictEqual(match('rgba(255,255,255,0.4)', 'rgba(255, 255, 255, 0.4)', null, cssOpts).done, true);
assert.strictEqual(match('&.is-lit{', '&.is-lit {', null, cssOpts).done, true);
assert.strictEqual(match('.section-1  .circle-1   .icon {', '.section-1 .circle-1 .icon {', null, cssOpts).done, true);

console.log('CSS/SCSS semantic whitespace tests passed ✓');

// ---------- Cross-language semantic whitespace (strings, operators, markup, Python, shell) ----------
// 1. String literals: spaces inside quotes are data
assert.strictEqual(match('const s = "Hello,world!";', 'const s = "Hello, world!";').error, true);
assert.strictEqual(match('const s = " ";', 'const s = "";').error, true);
assert.strictEqual(match('const s = "http: //a.com";', 'const s = "http://a.com";').error, true);
assert.strictEqual(match('const s = "a  b";', 'const s = "a b";').error, true);
assert.strictEqual(match('el.querySelector(".a.b");', 'el.querySelector(".a .b");').error, true);
// Template literals: exact spacing in literal parts, flexible spacing inside ${ ... }
assert.strictEqual(match('const m = `Hi ${ name }`;', 'const m = `Hi ${name}`;').done, true);
assert.strictEqual(match('const m = `Hi${name}`;', 'const m = `Hi ${name}`;').error, true);
// Prose apostrophes inside comments don't poison string detection
assert.strictEqual(match("// don't break\nconst x=1;", "// don't break\nconst x = 1;").done, true);

// 2. Multi-character operators, decimals, and string prefixes
for (const [bad, good] of [
  ['if (a = = b) {}', 'if (a == b) {}'],
  ['const f = x = > x + 1;', 'const f = x => x + 1;'],
  ['ptr - > show();', 'ptr->show();'],
  ['std : : vector<int> v;', 'std::vector<int> v;'],
  ['const x = a ? ? b;', 'const x = a ?? b;'],
  ['const x = obj ? . name;', 'const x = obj?.name;'],
  ['const pi = 3 .14;', 'const pi = 3.14;'],
  ['const pi = 3. 14;', 'const pi = 3.14;'],
  ['var s = $ "hello";', 'var s = $"hello";'],
  ['var p = @ "C:\\x";', 'var p = @"C:\\x";'],
  ['s = f "hello"', 's = f"hello"'],
]) {
  assert.strictEqual(match(bad, good).error, true, 'Should fail: ' + bad);
}

// 3. HTML / XAML / JSX markup
const xamlOpts = { markupSensitive: true, strictMarkup: true };
assert.strictEqual(match('<Button Content="OK"Click="OnClick" />', '<Button Content="OK" Click="OnClick" />', null, xamlOpts).error, true);
assert.strictEqual(match('< Button Content="OK" />', '<Button Content="OK" />', null, xamlOpts).error, true);
assert.strictEqual(match('<Button x : Name="OkBtn" />', '<Button x:Name="OkBtn" />', null, xamlOpts).error, true);
assert.strictEqual(match('<div class="flex items-center" id="hero"></div>', '<div class="flex items-center" id="hero"></div>', null, xamlOpts).done, true);
assert.strictEqual(match('<div class="text-[#fff]bg-black"></div>', '<div class="text-[#fff] bg-black"></div>', null, xamlOpts).error, true);

// 4. Indented Python/YAML step with baseIndent (line 0 indent already in editor before cur.start)
const pyTarget = '    x = 1\n    y = 2\n    if x:\n        z = 3';
assert.strictEqual(match('x = 1\n    y = 2\n    if x:\n        z = 3', pyTarget, null, { indentSensitive: true, baseIndent: 4 }).done, true);
assert.strictEqual(match('x = 1\n    y = 2\n    if x:\n    z = 3', pyTarget, null, { indentSensitive: true, baseIndent: 4 }).error, true);

// 5. Shell assignments and test brackets
const shOpts = { shellSensitive: true };
assert.strictEqual(match('FOO = bar', 'FOO=bar', null, shOpts).error, true);
assert.strictEqual(match('if ["$a" = "$b"]; then', 'if [ "$a" = "$b" ]; then', null, shOpts).error, true);
assert.strictEqual(match('FOO=bar', 'FOO=bar', null, shOpts).done, true);

console.log('Cross-language semantic whitespace tests passed ✓');

