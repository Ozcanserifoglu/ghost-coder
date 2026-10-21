'use strict';
// The panel's mascot (shared/panel/ghost.js): its art, its frames and how it reacts to the session.
const assert = require('assert');
const G = require('../shared/panel/ghost');

// Art: every row 16 wide, symmetric enough to have exactly two 2x2 eyes and a cursor mouth.
for (const row of [...G.BODY, ...G.HEMS.flat()]) assert.strictEqual(row.length, 16, row);
const eyeCells = G.BODY.join('').split('').filter((c) => c === 'o').length;
assert.strictEqual(eyeCells, 8, 'two 2x2 eyes');
assert.ok(G.BODY.some((r) => r.includes('cc')), 'cursor mouth');
assert.ok(G.HEMS.every((h) => h.length === 3), 'every hem frame has three rows');
// The middle leg moves between hem frames too.
const middle = (h) => h[2].slice(5, 11);
assert.ok(new Set(G.HEMS.map(middle)).size > 1, 'the middle leg sways');

// Frames: deterministic and always inside the scene.
for (const state of G.STATES) {
  for (let t = 0; t < 8000; t += 37) {
    const f = G.frame(state, t);
    assert.deepStrictEqual(G.frame(state, t), f, `${state} @${t} is pure`);
    assert.ok(f.hem >= 0 && f.hem < G.HEMS.length, `${state} hem`);
    assert.ok(['open', 'closed', 'wide', 'happy', 'x', 'none'].includes(f.eyes), `${state} eyes ${f.eyes}`);
    const top = G.GY + f.dy + f.squash - (f.eyes === 'wide' ? 1 : 0);
    assert.ok(top >= 0 && G.GY + f.dy + G.BODY.length + 3 <= G.H, `${state} @${t} ghost inside the scene`);
    // The highest an accessory may reach (top -5) stays inside too.
    assert.ok(G.GY + f.dy - 5 >= 0, `${state} @${t} room for a hat`);
    for (const [x, y] of f.px) assert.ok(x >= 0 && x < G.W && y >= 0 && y < G.H, `${state} @${t} pixel inside`);
    for (const [g, x, y] of f.glyphs) {
      const art = G.GLYPHS[g];
      assert.ok(art, `${state}: glyph ${g}`);
      assert.ok(x >= 0 && x + art[0].length <= G.W && y >= 0 && y + art.length <= G.H, `${state} @${t} glyph inside`);
    }
    for (const [, , c] of f.px) assert.ok(c === 'body' || c === 'shade' || /^(#[0-9a-f]{6}|rgba(.+))$/i.test(c), `${state}: pixel colour ${c}`);
  }
}
// Every one-shot has a length; the heart of a click floats up inside the scene and fades out.
for (const st of G.FIDGETS) assert.ok(G.SHOT_MS[st] > 0, st);
for (let t = 0; t <= 1200; t += 40) {
  const [g, x, y] = G.heart(t);
  assert.ok(x >= 0 && x + G.GLYPHS[g][0].length <= G.W && y >= 0 && y + G.GLYPHS[g].length <= G.H, `heart @${t}`);
}
assert.strictEqual(G.heart(1300), null, 'the heart is gone');

// Reduced motion: no floating, no particles.
for (const state of G.STATES) {
  const f = G.frame(state, 1234, true);
  assert.strictEqual(f.px.length, 0, state);
  assert.strictEqual(f.dx, 0, state);
}

// Wandering along the panel's sky: x stays in [0, span]; idle strolls, typing runs edge to edge, the rest stand.
const roll = (v) => () => v; // a "random" source that always returns v
let w = G.wander(null, 'idle', 100, roll(0.5));
assert.strictEqual(w.x, 50, 'starts in the middle');
assert.strictEqual(w.walking, false);
w = G.wander(w, 'idle', 100, roll(0)); // a roll of 0 always picks a stroll, to x = 0
assert.strictEqual(w.target, 0, 'picks a spot to stroll to');
assert.ok(w.walking && w.dir === -1 && w.x < 50, 'strolls left');
for (let i = 0; i < 500 && w.target != null; i++) w = G.wander(w, 'idle', 100, roll(0.99));
assert.strictEqual(w.x, 0, 'arrives');
assert.strictEqual(w.target, null);
w = G.wander(w, 'type', 100, roll(0.99));
assert.ok(w.walking && w.dir === 1, 'typing: runs to the far edge');
const typingStep = w.x;
assert.ok(typingStep > G.wander({ x: 0, target: 100, dir: 1 }, 'idle', 100, roll(0.99)).x, 'running is faster than strolling');
for (let i = 0; i < 500 && w.x < 100; i++) w = G.wander(w, 'type', 100, roll(0.99));
assert.strictEqual(w.x, 100);
w = G.wander(w, 'type', 100, roll(0.99));
assert.strictEqual(w.dir, -1, 'and turns back');
for (const st of ['sleep', 'think', 'done', 'mistake', 'skip']) {
  const n = G.wander({ x: 30, target: 80, dir: 1 }, st, 100, roll(0));
  assert.strictEqual(n.x, 30, `${st}: stands still`);
  assert.strictEqual(n.walking, false, st);
}
w = G.wander({ x: 90, target: 95, dir: 1 }, 'idle', 40, roll(0.99));
assert.ok(w.x <= 40 && (w.target == null || w.target <= 40), 'the sky got narrower: stays inside');
assert.strictEqual(G.wander({ x: 5, target: null, dir: 1 }, 'idle', -10, roll(0)).x, 0, 'no room: stays at 0');

// The sky behind the ghost: one scene per theme, pure and always inside the canvas.
assert.deepStrictEqual(G.THEMES, ['oled', 'cyberpunk', 'light', 'voltage', 'paper', 'aurora', 'sakura', 'lofi']);
for (const theme of [...G.THEMES, 'nope']) {
  for (const w of [1, 30, 95, 200]) {
    for (let t = 0; t < 30000; t += 1237) {
      const rects = G.sky(theme, w, t);
      assert.deepStrictEqual(G.sky(theme, w, t), rects, `${theme} ${w} @${t} is pure`);
      for (const [x, y, rw, rh, color, alpha] of rects) {
        assert.ok(Number.isInteger(x) && Number.isInteger(y) && rw > 0 && rh > 0, `${theme} ${w} @${t} whole pixels`);
        assert.ok(x >= 0 && y >= 0 && x + rw <= w && y + rh <= G.H, `${theme} ${w} @${t} inside: ${[x, y, rw, rh]}`);
        assert.match(color, /^#[0-9a-f]{6}$/i, theme);
        assert.ok(alpha > 0 && alpha <= 1, `${theme} alpha ${alpha}`);
      }
    }
  }
  assert.ok(G.sky(theme, 95, 5000).length > 10, `${theme}: a real scene`);
}
assert.deepStrictEqual(G.sky('nope', 95, 5000), G.sky('oled', 95, 5000), 'unknown theme: the default night');
assert.notDeepStrictEqual(G.sky('oled', 95, 5000), G.sky('oled', 95, 5600), 'the night sky moves');
assert.notDeepStrictEqual(G.sky('cyberpunk', 95, 5000), G.sky('light', 95, 5000), 'themes differ');

// Reactions to the panel's "state" messages.
const steps = (n, skipped = 0) => Array.from({ length: n }, (_, i) => ({ kind: 'type', skipped: i < skipped }));
const mem = { last: null, activeAt: 0, typedAt: null, doneAt: null };
let now = 0;
const see = (s) => G.observe(mem, s, now);

assert.deepStrictEqual(see({ phase: 'idle', steps: [] }), []);
assert.strictEqual(G.mood(mem, now), 'idle');
now += G.DOZE_AFTER_MS;
assert.strictEqual(G.mood(mem, now), 'doze', 'nods off first');
mem.limit = 92;
assert.strictEqual(G.mood(mem, now), 'tired', 'a plan limit nearly used up');
mem.limit = 100;
assert.strictEqual(G.mood(mem, now), 'spent', 'a plan limit used up');
mem.limit = 0;
now += G.SLEEP_AFTER_MS - G.DOZE_AFTER_MS;
assert.strictEqual(G.mood(mem, now), 'sleep', 'falls asleep when nothing happens');

see({ phase: 'preparing', steps: [] });
assert.strictEqual(G.mood(mem, now), 'think', 'wakes up and thinks while the plan is prepared');

see({ phase: 'in_progress', stepIdx: 0, progress: 0, error: false, steps: steps(3) });
assert.strictEqual(G.mood(mem, now), 'idle', 'nothing typed yet');
now += 100;
see({ phase: 'in_progress', stepIdx: 0, progress: 3, error: false, steps: steps(3) });
assert.strictEqual(G.mood(mem, now), 'type', 'typing along');
now += G.TYPING_MS;
assert.strictEqual(G.mood(mem, now), 'idle', 'watching again after a pause');
now += G.WAIT_AFTER_MS;
assert.strictEqual(G.mood(mem, now), 'wait', 'waits for the user after a quiet while');
now += G.SLEEP_AFTER_MS;
assert.strictEqual(G.mood(mem, now), 'wait', 'never sleeps during a session');
mem.limit = 100;
assert.strictEqual(G.mood(mem, now), 'wait', 'limits do not matter during a session');
mem.limit = 0;

assert.deepStrictEqual(see({ phase: 'in_progress', stepIdx: 0, progress: 3, error: true, steps: steps(3) }), ['mistake']);
assert.deepStrictEqual(see({ phase: 'in_progress', stepIdx: 0, progress: 3, error: true, steps: steps(3) }), [], 'the same mistake once');
assert.deepStrictEqual(see({ phase: 'in_progress', stepIdx: 1, progress: 0, error: true, steps: steps(3, 1) }), ['skip'],
  'a skipped step; the error flag of a new step is not a new mistake');

now += 1000;
see({ phase: 'finished', stepIdx: 2, steps: steps(3, 1) });
assert.strictEqual(G.mood(mem, now), 'done', 'celebrates');
now += G.DONE_MS;
assert.strictEqual(G.mood(mem, now), 'idle', 'then calms down');
now += G.SLEEP_AFTER_MS;
assert.strictEqual(G.mood(mem, now), 'sleep');

// Skins: every built-in one parses; the user's own files are checked strictly.
const fs = require('fs');
const path = require('path');
const dir = path.join(__dirname, '..', 'shared', 'skins');
const builtIn = fs.readdirSync(dir).filter((f) => f.endsWith('.txt'));
assert.ok(builtIn.includes('classic.txt'), 'the default skin exists');
for (const file of builtIn) {
  const skin = G.parseSkin(fs.readFileSync(path.join(dir, file), 'utf8'));
  assert.ok(skin.name, file);
  assert.match(path.basename(file, '.txt'), /^[a-z0-9_-]{1,40}$/, `${file}: id`);
}
const hat = G.parseSkin('---\r\nname: Hat\r\nbody: #ABCDEF\r\nk: #000000\r\n---\r\n..kk..\r\nkkkkkk\r\n\r\n');
assert.strictEqual(hat.name, 'Hat');
assert.strictEqual(hat.palette['#'], '#ABCDEF', 'body colour');
assert.deepStrictEqual(hat.accessory.rows, ['..kk..', 'kkkkkk'], 'CRLF and trailing blank lines');
assert.strictEqual(hat.accessory.top, -1, 'by default its last row sits on the top of the head');
assert.strictEqual(G.parseSkin('---\nname: Shades\ntop: 5\nk: #111111\n---\nkkkk').accessory.top, 5);
assert.strictEqual(G.parseSkin('---\nname: Plain\n---\n').accessory, null, 'colours only');
const bad = [
  ['name: x', 'must start with'],
  ['---\nname: x\n', 'no closing'],
  ['---\n---\n', 'needs a name'],
  ['---\nname: x\nbody: red\n---', 'must be a colour'],
  ['---\nname: x\nbody: #12345\n---', 'must be a colour'],
  ['---\nname: x\nk: url(x)\n---\nk', 'must be a colour'],
  ['---\nname: x\nsize: 3\n---', 'unknown key'],
  ['---\nname: x\n---\nzz', 'has no colour'],
  ['---\nname: x\nk: #000000\n---\nkkkkkkkkkkkkkkkkk', 'at most 16'],
  ['---\nname: x\nk: #000000\ntop: -6\n---\nk', 'too far above'],
  ['---\nname: x\nk: #000000\ntop: 15\n---\nk\nk\nk\nk\nk', 'below the ghost'],
  ['---\nname: x\nk: #000000\n---\n' + 'k\n'.repeat(11), 'at most 10 rows'],
  ['---\nname: x\n---\n' + '.'.repeat(9000), 'too long'],
];
for (const [text, msg] of bad) assert.throws(() => G.parseSkin(text), (e) => e.message.includes(msg), `${JSON.stringify(text.slice(0, 40))} -> ${msg}`);

console.log('Ghost mascot tests passed ✓');
