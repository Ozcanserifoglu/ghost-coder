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

// farklı boşluk / girinti kabul
r = match('function add(a,b){\n    return a+b;\n}', target);
assert.strictEqual(r.done, true, 'boşluk farkları kabul edilmeli');

// CRLF kabul
r = match('function add(a, b) {\r\n  return a + b;\r\n}', target);
assert.strictEqual(r.done, true);

// yanlış karakter
r = match('function adx', target);
assert.strictEqual(r.error, true);
assert.strictEqual(r.errorAt, 11);
assert.strictEqual(target[r.targetIndex], 'd');

// zorunlu boşluk eksik
r = match('functionadd', target);
assert.strictEqual(r.error, true);
assert.strictEqual(r.reason, 'Burada boşluk olmalı');

// kelime ortasında boşluk
r = match('func tion', target);
assert.strictEqual(r.error, true);
assert.strictEqual(r.reason, 'Burada boşluk olmamalı');

// fazla yazım
r = match('function add(a, b) {\n  return a + b;\n}}', target);
assert.strictEqual(r.error, true);

// satır sonunda ghost bir sonraki satırı göstermeli
r = match('function add(a, b) {', target);
assert.strictEqual(ghostPreview(target, r.targetIndex, false), '⏎ return a + b;');
r = match('function add(a, b) {\n  ', target);
assert.strictEqual(ghostPreview(target, r.targetIndex, true), 'return a + b;');
r = match('function add(a, b) {\n  return', target);
assert.strictEqual(ghostPreview(target, r.targetIndex, false), ' a + b;');
assert.strictEqual(ghostPreview(target, r.targetIndex, false, 'word'), ' a');
assert.strictEqual(r.done, false);

// tamamlandı mı, sonda boşluk varken
r = match('function add(a, b) {\n  return a + b;\n}\n', target);
assert.strictEqual(r.done, true);
assert.strictEqual(ghostPreview(target, r.targetIndex, true), '');

// bölge takibi
const R = { start: 10, end: 15 };
assert.deepStrictEqual(adjustRegion(R, 15, 15, 1), { start: 10, end: 16 }, 'sonda yazma');
assert.deepStrictEqual(adjustRegion(R, 10, 10, 1), { start: 10, end: 16 }, 'başta yazma');
assert.deepStrictEqual(adjustRegion(R, 14, 15, 0), { start: 10, end: 14 }, 'backspace');
assert.deepStrictEqual(adjustRegion(R, 2, 3, 4), { start: 13, end: 18 }, 'önde değişiklik');
assert.deepStrictEqual(adjustRegion(R, 20, 21, 5), { start: 10, end: 15 }, 'arkada değişiklik');
assert.deepStrictEqual(adjustRegion(R, 9, 11, 0), { start: 9, end: 13 }, 'başı aşan silme');
assert.deepStrictEqual(adjustRegion({ start: 10, end: 10 }, 10, 10, 3), { start: 10, end: 13 });

// gevşek arama
const { findLoose, shiftOffset } = require('../src/matcher');
const hay = 'a();\nconst  x = 1 ;\nb();\nconst x=1;\n';
let f = findLoose(hay, 'const x = 1;', 0);
assert.deepStrictEqual(f, { start: 5, end: 19 });
f = findLoose(hay, 'const x = 1;', hay.length);
assert.strictEqual(hay.slice(f.start, f.end), 'const x=1;');
assert.strictEqual(findLoose(hay, 'yok()', 0), null);
assert.strictEqual(shiftOffset(10, 2, 4, 5), 13);
assert.strictEqual(shiftOffset(1, 2, 4, 5), 1);
assert.strictEqual(shiftOffset(3, 2, 4, 0), 2);

console.log('Tüm testler geçti ✓');

// ---------- Dıştan içe yazım ----------
const { bracketPairs } = require('../src/matcher');
const T = "await foo(bar(x), y) {\n  run();\n}";
const P = bracketPairs(T);
assert.strictEqual(P.size, 4);
assert.strictEqual(bracketPairs("f('(', \"[\") // )\n").size, 1, 'string/yorum içi sayılmaz');
const nest = { nested: true, pairs: P };
const g = (typed, mode = 'line') => {
  const r = match(typed, T, P);
  const before = typed.slice(0, r.holeAt);
  return ghostPreview(T, r.targetIndex, !before || /\s$/.test(before), mode, 120, { ...nest, limit: r.holeClose != null ? r.holeClose : undefined });
};
// başlangıçta en dıştaki yapı katlanmış görünür
assert.strictEqual(g(''), 'await foo() {}');
assert.strictEqual(g('', 'word'), 'await');
assert.strictEqual(g('await foo', 'word'), '()');
// "await foo()" yazdı: geçerli, sıradaki yer parantezin içi
r = match('await foo()', T, P);
assert.strictEqual(r.error, false);
assert.strictEqual(r.holeAt, 10, 'boşluk ( ile ) arası');
assert.strictEqual(g('await foo()'), 'bar(), y');
// içine girdi, "bar()" yazdı
r = match('await foo(bar())', T, P);
assert.strictEqual(r.error, false);
assert.strictEqual(r.holeAt, 14);
assert.strictEqual(g('await foo(bar())'), 'x');
// x yazdı -> sıradaki yer bar'ın )'ından sonra
r = match('await foo(bar(x))', T, P);
assert.strictEqual(r.holeAt, 16);
assert.strictEqual(g('await foo(bar(x))'), ', y');
// ", y" -> foo'nun içi bitti, sıradaki dışarıda: " {}"
r = match('await foo(bar(x), y)', T, P);
assert.strictEqual(r.holes.length, 0);
assert.strictEqual(g('await foo(bar(x), y)'), ' {}');
// "{}" + içeri gir + Enter (editör "{\n  \n}" yapar) -> boşluk ortadaki satırda
const typedBlock = 'await foo(bar(x), y) {\n  \n}';
r = match(typedBlock, T, P);
assert.strictEqual(r.error, false);
assert.strictEqual(r.holeAt, typedBlock.indexOf('\n  \n') + 3);
assert.strictEqual(g(typedBlock), 'run();');
r = match('await foo(bar(x), y) {\n  run();\n}', T, P);
assert.strictEqual(r.done, true);
// birden fazla boşluk: "await foo() {}" — önce foo'nun içi
r = match('await foo() {}', T, P);
assert.strictEqual(r.error, false);
assert.strictEqual(r.holes.length, 2);
assert.strictEqual(r.holeAt, 10);
// soldan sağa düz yazım hâlâ geçerli
assert.strictEqual(match('await foo(bar(x', T, P).error, false);
// parantezi kapatıp içine girmeden dışarı yazarsa: hata + açıklama
r = match('await foo()bar', T, P);
assert.strictEqual(r.error, true);
assert.strictEqual(r.errorAt, 11);
assert.ok(/içini doldur/.test(r.reason), r.reason);
// yanlış kapanış türü
r = match('await foo(]', T, P);
assert.strictEqual(r.error, true);
// boşluk varken bitmiş sayılmaz
assert.strictEqual(match('await foo(bar(x), y) {}', T, P).done, false);

console.log('Dıştan içe testleri geçti ✓');

