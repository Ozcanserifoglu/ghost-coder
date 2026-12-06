'use strict';
// Ghost, the panel's pixel mascot. Drawn on a canvas in whole device pixels (never scaled by CSS, so it stays
// crisp at any zoom). No dependencies; also loads in Node for the tests (test/ghost.test.js).

const Ghost = (() => {
  /* Art: '#' body, 's' shade, 'o' eye (2x2 blocks), 'c' cursor mouth, '.' empty. 16 px wide. */
  const BODY = [
    '.....######.....',
    '...##########...',
    '..###########s..',
    '.#############s.',
    '.#############s.',
    '.###oo####oo##s.',
    '.###oo####oo##s.',
    '.#############s.',
    '.######cc#####s.',
    '.#############s.',
    '.#############s.',
    '.#############s.',
    '.#############s.',
  ];
  // Hem frames: straight, swayed right, swayed left; all three legs swing.
  const HEMS = [
    ['.####.####.###s.',
     '.###..####..##s.',
     '.##....##....#s.'],
    ['.####.####.###s.',
     '..###..####.##s.',
     '...##...##...#s.'],
    ['.####.####.###s.',
     '.##..####..###s.',
     '.#...##...##s...'],
  ];
  const SWAY = [0, 1, 0, 2];
  const PALETTE = { '#': '#ececf1', s: '#c8c8d2', o: '#141416', c: '#d77757' };
  const GLYPHS = {
    z: ['###', '.#.', '###'],
    Z: ['####', '..#.', '.#..', '####'],
    '?': ['##.', '..#', '.#.', '...', '.#.'],
    '!': ['#', '#', '#', '.', '#'],
    heart: ['.#.#.', '#####', '#####', '.###.', '..#..'],
    note: ['.##', '.#.', '.#.', '##.', '##.'],
  };
  const CONFETTI = ['#4ade80', '#60a5fa', '#fbbf24', '#d77757', '#f87171'];

  const W = 28;              // scene size in art pixels (room for hats, jumps, z's and confetti)
  const H = 31;
  const GX = 6;              // the ghost's resting position in the scene
  const GY = 10;
  // Moods (ongoing) and one-shots (wave, spin, vanish, yawn: on a click or now and then while idle).
  const STATES = ['idle', 'sleep', 'think', 'type', 'mistake', 'skip', 'done', 'doze', 'wait', 'tired', 'spent', 'wave', 'spin', 'vanish', 'yawn', 'dance', 'shiver', 'stargaze', 'sneeze', 'jump'];
  const FIDGETS = ['wave', 'spin', 'vanish', 'yawn', 'dance', 'shiver', 'stargaze', 'sneeze', 'jump'];

  const easeOut = (p) => 1 - (1 - p) * (1 - p);

  /**
   * One frame of a state, `t` ms after the state began. Pure: the same input always gives the same frame.
   * Returns offsets, eye expression, whether the cursor mouth is lit, the hem frame and extra pixels/glyphs.
   * A pixel's colour may be 'body' or 'shade': the skin's own colours (an arm, a mouth on the body).
   */
  function frame(state, t, still) {
    const f = { dx: 0, dy: 0, alpha: 1, eyes: 'open', look: [0, 0], cursor: Math.floor(t / 530) % 2 === 0,
      hem: SWAY[Math.floor(t / 260) % 4], squash: 0, px: [], glyphs: [] };
    const bob = Math.round(Math.sin(t / 650));
    const bt = t % 3600; // blink every 3.6 s, every third time twice
    const blink = bt < 110 || (Math.floor(t / 3600) % 3 === 1 && bt > 220 && bt < 330);

    switch (state) {
      case 'sleep': {
        f.dy = 3; f.hem = 0; f.eyes = 'closed'; f.cursor = false; f.alpha = 0.8;
        f.squash = Math.floor(t / 1600) % 2; // slow breathing
        for (let i = 0; i < 2; i++) {
          const p = ((t / 2600) + i * 0.5) % 1;
          const a = p < 0.75 ? 1 : 1 - (p - 0.75) / 0.25;
          f.glyphs.push([i ? 'Z' : 'z', GX + (i ? 15 : 12) + Math.round(p * 3), GY + 2 - Math.round(p * 7), `rgba(139,139,148,${a.toFixed(2)})`]);
        }
        break;
      }
      case 'think': {
        f.dy = bob; f.look = [1, -1]; f.cursor = false;
        const k = Math.floor(t / 380) % 5; // one, two, three dots, then a pause
        for (let i = 0; i < Math.min(k, 3); i++) f.px.push([GX + 16 + i * 2, GY - 2, '#8b8b94']);
        break;
      }
      case 'type': {
        f.dy = Math.round(Math.sin(t / 160)); f.look = [-1, 1]; f.cursor = true;
        f.hem = SWAY[Math.floor(t / 140) % 4];
        if (blink) f.eyes = 'closed';
        for (let i = 0; i < 3; i++) { // keystrokes popping out by the mouth
          const p = ((t / 700) + i / 3) % 1;
          if (p < 0.6) f.px.push([GX + 15 + Math.round(p * 6), GY + 9 - Math.round(p * 5) + f.dy, '#4ade80']);
        }
        break;
      }
      case 'mistake': { // spooked: jumps, flickers, "!", then settles (one shot of ~900 ms)
        if (t < 160) { f.dy = -Math.round(easeOut(t / 160) * 3); f.eyes = 'wide'; } else if (t < 900) {
          f.dy = -3 + Math.round(easeOut((t - 160) / 740) * 3); f.eyes = 'wide';
          f.alpha = Math.floor(t / 70) % 2 ? 0.4 : 1;
          f.glyphs.push(['!', GX + 16, GY - 3, '#f87171']);
        } else f.dy = bob;
        f.cursor = false;
        break;
      }
      case 'skip': { // looks around, puzzled
        f.dy = bob; f.cursor = false;
        f.look = [[-1, 0], [1, 0], [-1, 0], [0, 0]][Math.floor(t / 450) % 4];
        if (t < 1800) f.glyphs.push(['?', GX + 16, GY - 4, '#fbbf24']);
        break;
      }
      case 'done': { // hops with a squish on landing, happy eyes, confetti falling with gravity
        const p = (t % 1100) / 1100;
        f.dy = -Math.round(Math.sin(p * Math.PI) * 5);
        f.squash = p > 0.92 || p < 0.06 ? 1 : 0;
        f.eyes = 'happy'; f.cursor = false;
        for (let i = 0; i < 12; i++) {
          const q = ((t / 1900) + i / 12) % 1;
          f.px.push([2 + ((i * 7) % 24) + Math.round(Math.sin(q * 6 + i) * 1.5), Math.round(q * q * 24), CONFETTI[i % CONFETTI.length]]);
        }
        break;
      }
      case 'doze': { // nodding off on its feet before it sleeps: sinks, eyes shut, now and then jerks awake
        const p = (t % 4000) / 4000;
        f.dy = p < 0.85 ? Math.round(p * 2) : 0;
        f.eyes = p < 0.85 ? 'closed' : 'open';
        f.hem = 0; f.cursor = false;
        break;
      }
      case 'wait': { // a session is waiting for the user: a little hop with "?" every few seconds
        const p = (t % 3000) / 3000;
        f.dy = p < 0.2 ? -Math.round(Math.sin((p / 0.2) * Math.PI) * 2) : bob;
        f.look = [-1, 0]; // towards the code
        if (blink) f.eyes = 'closed';
        if (p < 0.5) f.glyphs.push(['?', GX + 16, GY - 4, '#fbbf24']);
        break;
      }
      case 'tired': { // a plan limit is nearly used up: droops, slow, a drop of sweat running down
        f.dy = 2 + (Math.floor(t / 1300) % 2); f.hem = 0; f.cursor = false;
        f.eyes = Math.floor(t / 2600) % 3 === 2 ? 'closed' : 'open';
        const q = (t % 1800) / 1800;
        if (q < 0.8) f.px.push([GX + 15, GY + f.dy + 2 + Math.round(q * 6), '#60a5fa']);
        break;
      }
      case 'spent': { // a plan limit is used up: slumped on the floor, eyes crossed out
        f.dy = 4; f.squash = 1; f.hem = 0; f.cursor = false; f.eyes = 'x'; f.alpha = 0.85;
        break;
      }
      case 'wave': { // waves with a little arm on its right
        f.dy = bob; f.eyes = 'happy'; f.cursor = false;
        const up = Math.floor(t / 180) % 2 === 0;
        const ay = GY + f.dy + 7;
        f.px.push([GX + 15, ay, 'body'], [GX + 16, ay - 1, 'body'], [GX + 16, up ? ay - 3 : ay - 1, 'body'], [GX + 17, up ? ay - 3 : ay - 1, 'body'], [GX + 16, ay - 2, 'body']);
        break;
      }
      case 'spin': { // turns around and back: the eyes slide off one side and come back from the other
        const k = Math.floor(t / 150) % 8;
        f.look = [[0, 0], [1, 0], [2, 0], [0, 0], [-2, 0], [-1, 0], [0, 0], [0, 0]][k];
        f.eyes = k === 3 ? 'none' : 'open';
        f.dx = k === 2 ? 1 : k === 4 ? -1 : 0;
        f.cursor = false;
        break;
      }
      case 'vanish': { // boo: fades away, then pops back startled
        if (t < 700) { f.alpha = Math.max(0.12, 1 - t / 700); f.eyes = 'closed'; f.dy = bob; } else if (t < 900) { f.alpha = 0.12; } else {
          f.alpha = 1; f.eyes = 'wide'; f.dy = -1;
          if (t < 1400) f.glyphs.push(['!', GX + 16, GY - 3, '#fbbf24']);
        }
        f.cursor = false;
        break;
      }
      case 'yawn': { // stretches up a little, eyes shut, mouth wide open
        const p = Math.min(1, t / 1400);
        f.dy = -Math.round(Math.sin(p * Math.PI) * 2);
        f.eyes = 'closed'; f.cursor = false;
        if (p > 0.15 && p < 0.85) for (const [x, y] of [[7, 8], [8, 8], [7, 9], [8, 9]]) f.px.push([GX + x, GY + f.dy + y, '#141416']);
        break;
      }
      case 'dance': { // sways to a tune, notes floating up
        const k = Math.floor(t / 170) % 4;
        f.dx = [-1, 0, 1, 0][k]; f.dy = k % 2 ? -1 : 0; f.hem = SWAY[k];
        f.eyes = 'happy'; f.cursor = false;
        for (let i = 0; i < 2; i++) {
          const p = ((t / 1100) + i * 0.5) % 1;
          f.glyphs.push(['note', GX + (i ? 18 : -5), GY + 1 - Math.round(p * 6), `rgba(167,139,250,${(1 - p).toFixed(2)})`]);
        }
        break;
      }
      case 'shiver': { // cold: shakes with its eyes squeezed shut, snowflakes drifting past
        const k = Math.floor(t / 55);
        f.dx = k % 2 ? 1 : -1; f.hem = SWAY[k % 4];
        f.eyes = 'closed'; f.cursor = false;
        for (let i = 0; i < 3; i++) {
          const p = ((t / 1300) + i / 3) % 1;
          f.px.push([4 + i * 9 + Math.round(Math.sin(p * 7 + i)), Math.round(p * 20), '#bae6fd']);
        }
        break;
      }
      case 'stargaze': { // looks up at the sky, a few stars twinkling over its head
        f.look = [0, -1]; f.dy = bob; f.cursor = false;
        for (let i = 0; i < 3; i++) {
          if (Math.floor(t / 300 + i * 2) % 3 !== 0) f.px.push([GX + 3 + i * 5, GY - 2 - (i % 2) * 2, i % 2 ? '#fde047' : '#e4e4e7']);
        }
        break;
      }
      case 'sneeze': { // winds up, then "achoo": a burst of drops and a stumble back
        f.cursor = false;
        if (t < 800) {
          f.dy = -Math.round((t / 800) * 2); f.eyes = 'closed';
          f.dx = t > 500 && Math.floor(t / 60) % 2 ? 1 : 0;
        } else if (t < 1100) {
          f.dx = -2; f.squash = 1; f.eyes = 'closed';
          for (let i = 0; i < 5; i++) f.px.push([GX + 16 + Math.min(5, i + Math.floor((t - 800) / 100)), GY + 7 + (i % 3), '#bae6fd']);
        } else f.eyes = Math.floor(t / 150) % 2 ? 'wide' : 'open';
        break;
      }
      case 'jump': { // two quick hops, eyes wide at the top
        const p = (t % 600) / 600;
        f.dy = -Math.round(Math.sin(p * Math.PI) * 4);
        f.squash = p > 0.9 || p < 0.1 ? 1 : 0;
        f.eyes = p > 0.3 && p < 0.7 ? 'wide' : 'open';
        f.hem = 1; f.cursor = false;
        break;
      }
      default: { // idle: floats, blinks, glances around
        f.dy = bob;
        if (blink) f.eyes = 'closed';
        f.look = [[0, 0], [1, 0], [0, 0], [-1, 0]][Math.floor(t / 2400) % 4];
      }
    }
    if (still) { f.dy = state === 'sleep' ? 3 : 0; f.dx = 0; f.hem = 0; f.squash = 0; f.alpha = state === 'sleep' ? 0.8 : 1; f.px = []; }
    return f;
  }

  /* ---------------- what the ghost does, from the panel's state messages ---------------- */

  const SLEEP_AFTER_MS = 2 * 60 * 1000; // idle this long: falls asleep
  const DOZE_AFTER_MS = 60 * 1000;      // ... and nods off on its feet a minute before
  const WAIT_AFTER_MS = 30 * 1000;      // a session with no typing this long: waits for the user
  const TYPING_MS = 2500;               // typed this recently: "typing along"
  const DONE_MS = 4000;                 // celebrates this long after the last step
  const SHOT_MS = { mistake: 900, skip: 1800, done: 1100, wave: 1600, spin: 1200, vanish: 1500, yawn: 1400,
    dance: 2000, shiver: 1400, stargaze: 2400, sneeze: 1500, jump: 1200 };
  const TIRED_AT = 90;                  // % of a plan limit: tired; 100: spent

  /**
   * Updates `mem` (the ghost's memory) with a new "state" message and returns one-shot reactions to play.
   * Pure apart from `mem`: `now` is passed in.
   */
  function observe(mem, s, now) {
    const shots = [];
    const prev = mem.last;
    mem.last = s;
    if (!prev || prev.phase !== s.phase || prev.stepIdx !== s.stepIdx || prev.progress !== s.progress) mem.activeAt = now;
    if (s.phase === 'in_progress' && prev && prev.phase === 'in_progress' && prev.progress !== s.progress) mem.typedAt = now;
    if (s.phase === 'finished' && (!prev || prev.phase !== 'finished')) mem.doneAt = now;
    if (prev && prev.phase === 'in_progress' && s.phase === 'in_progress') {
      if (s.error && !prev.error && s.stepIdx === prev.stepIdx) shots.push('mistake');
      const skipped = (st) => (st.steps || []).filter((x) => x && x.skipped).length;
      if (skipped(s) > skipped(prev)) shots.push('skip');
    }
    return shots;
  }

  /**
   * The ghost's ongoing state at `now`. `mem.limit` is the fullest plan limit of the agents (%, see setLimit):
   * nearly full makes it tired, full makes it spent, but only while no session is running.
   */
  function mood(mem, now) {
    const s = mem.last || { phase: 'idle' };
    if (s.phase === 'preparing') return 'think';
    if (s.phase === 'finished' && mem.doneAt != null && now - mem.doneAt < DONE_MS) return 'done';
    if (s.phase === 'in_progress') {
      if (mem.typedAt != null && now - mem.typedAt < TYPING_MS) return 'type';
      const quiet = now - Math.max(mem.typedAt || 0, mem.activeAt == null ? now : mem.activeAt);
      return quiet >= WAIT_AFTER_MS ? 'wait' : 'idle';
    }
    if (mem.limit >= 100) return 'spent';
    const idle = now - (mem.activeAt == null ? now : mem.activeAt);
    if (idle >= SLEEP_AFTER_MS) return 'sleep';
    if (mem.limit >= TIRED_AT) return 'tired';
    return idle >= DOZE_AFTER_MS ? 'doze' : 'idle';
  }

  /* ---------------- wandering along the panel's sky ---------------- */

  const STROLL = 0.6;          // CSS px per tick (20 ticks a second) while idle
  const RUN = 1.6;             // ... while the user is typing
  const STROLL_CHANCE = 1 / 60; // per idle tick: wander off somewhere

  /**
   * One tick of the ghost's position across a sky `span` CSS px wide (where its left edge may go). Pure apart
   * from `rnd` (a Math.random-like source). Idle: stands, now and then strolls to a random spot; typing: runs
   * from edge to edge; anything else (thinking, sleeping, reacting): stays where it is.
   * `w` is the previous result (null at first); returns { x, target, dir, run, walking }.
   */
  function wander(w, state, span, rnd) {
    const max = Math.max(0, span);
    const n = w ? { x: w.x, target: w.target, dir: w.dir || 1, run: !!w.run } : { x: max / 2, target: null, dir: 1, run: false };
    if (!w) return Object.assign(n, { walking: false });
    n.x = Math.min(Math.max(0, n.x), max);
    if (n.target != null) n.target = Math.min(Math.max(0, n.target), max);
    // A run belongs to typing and a stroll to idling: switching drops the other's goal.
    if (n.run !== (state === 'type')) { n.target = null; n.run = state === 'type'; }

    let speed = 0;
    if (state === 'type') {
      speed = RUN;
      if (n.target == null) n.target = n.x < max / 2 ? max : 0;
    } else if (state === 'idle') {
      speed = STROLL;
      if (n.target == null && rnd() < STROLL_CHANCE) n.target = rnd() * max;
    }
    if (!speed || n.target == null) return Object.assign(n, { walking: false });

    const d = n.target - n.x;
    if (Math.abs(d) <= speed) { n.x = n.target; n.target = null; return Object.assign(n, { walking: false }); }
    n.dir = Math.sign(d);
    n.x += speed * n.dir;
    return Object.assign(n, { walking: true });
  }

  /* ---------------- the sky behind the ghost ---------------- */

  // One scene per panel theme, drawn in art pixels on a canvas as tall as the ghost's scene (the floor is row H-3,
  // where the ghost's shadow lies). sky() is pure: [x, y, w, h, colour, alpha] rectangles for `t` ms.
  const THEMES = ['oled', 'cyberpunk', 'light', 'voltage', 'paper', 'aurora', 'sakura', 'lofi'];
  const FLOOR = H - 3;

  /** A fixed "random" number in [0, 1) for the k-th property of item i: the scene is the same on every frame. */
  function hash(i, k) {
    let x = Math.imul((i + 1) ^ Math.imul(k + 7, 0x9e3779b1), 0x85ebca6b);
    x ^= x >>> 13;
    x = Math.imul(x, 0xc2b2ae35);
    x ^= x >>> 16;
    return (x >>> 0) / 4294967296;
  }

  const NIGHT_CLOUD = ['...####...', '.########.', '##########'];
  const DAY_CLOUD = ['....###.....', '..#######...', '.##########.', '############'];
  // A crescent: a disc minus a smaller one shifted up and right.
  const MOON = Array.from({ length: 7 }, (_, y) => Array.from({ length: 7 }, (_, x) =>
    ((x - 3) ** 2 + (y - 3) ** 2 <= 10 && (x - 4.6) ** 2 + (y - 2) ** 2 > 7 ? '#' : '.')).join(''));

  /* ---------------- more scenes ---------------- */

  // Each takes the helpers of sky() ({ add, art, drift, w, t }) and draws one theme. Everything is a pure function of
  // (w, t), like sky(), and add() clips to the canvas, so a narrow sky just shows less.

  // The default night, behind the stars: two faint nebulae and a ridge of mountains on the horizon.
  function nightBack({ add, w, t }) {
    [[0.3, 13, 22, 6, '#6d28d9', 0.14], [0.78, 18, 20, 5, '#1d4ed8', 0.12]].forEach(([fx, cy, rx, ry, color, a], k) => {
      const cx = Math.floor(w * fx);
      for (let y = cy - ry; y <= cy + ry; y++) {
        for (let x = cx - rx; x <= cx + rx; x++) {
          const d = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2;
          if (d < 1 && hash(x * 53 + y, 80 + k) < (1 - d) * 0.8) add(x, y, 1, 1, color, a * (0.6 + 0.4 * Math.sin(t / 3000 + x * 0.2 + k)));
        }
      }
    });
    for (let x = 0; x < w; x++) {
      const h = Math.max(1, 2 + Math.round(2.2 * Math.sin(x * 0.11 + 1) + 1.6 * Math.sin(x * 0.29) + hash(x, 85)));
      add(x, FLOOR - h, 1, h + 1, '#1b1b25', 0.9);
    }
  }

  // ... and in front of them: a ringed planet, a constellation, a satellite blinking across.
  function nightFront({ add, w, t }) {
    const px = Math.max(8, Math.floor(w * 0.2));
    const py = 14;
    for (let y = -3; y <= 3; y++) {
      for (let x = -3; x <= 3; x++) if (x * x + y * y <= 9) add(px + x, py + y, 1, 1, y < 0 ? '#c4b5fd' : y < 2 ? '#a78bfa' : '#7c3aed', 0.9);
    }
    for (let dx = -6; dx <= 6; dx++) add(px + dx, py + 1 - Math.round(dx * 0.25), 1, 1, '#e4e4e7', 0.5);
    const ox = Math.floor(w * 0.5) - 8;
    const pts = [[0, 14], [5, 11], [10, 13], [15, 9], [19, 12]];
    pts.forEach(([x, y], i) => {
      if (!i) return;
      const [qx, qy] = pts[i - 1];
      const n = Math.max(Math.abs(x - qx), Math.abs(y - qy));
      for (let s = 1; s < n; s++) add(ox + qx + Math.round(((x - qx) * s) / n), qy + Math.round(((y - qy) * s) / n), 1, 1, '#93c5fd', 0.2);
    });
    pts.forEach(([x, y], i) => {
      const g = 0.7 + 0.3 * Math.sin(t / 900 + i * 1.7);
      add(ox + x, y, 1, 1, '#f4f4f5', g);
      add(ox + x + 1, y, 1, 1, '#93c5fd', g * 0.35);
    });
    const s = t % 15000;
    if (s < 7000) add(Math.round((s / 7000) * (w + 6)) - 3, 10, 1, 1, Math.floor(t / 400) % 2 ? '#93c5fd' : '#f4f4f5', 0.8);
  }

  // Voltage: Night City, after the game's look (yellow #fcee0c, cyan #03d8f3, light blue #54c1e6): a smoggy orange horizon
  // with a low sun, megabuildings and a twin corporate tower with a skybridge, power cables, vertical neon signs, a
  // hologram dancer, flying cars and a drone, steam, rain, now and then a glitch, and a wet street.
  const HOLO = [
    ['..##.', '..##.', '#.##.', '.###.', '..##.', '.####', '.#..#', '.#..#', '.#..#', '##.##'],
    ['.##..', '.##..', '.##.#', '.###.', '.##..', '####.', '#..#.', '#..#.', '#..#.', '##.##'],
  ];
  function voltageSky({ add, art, drift, w, t }) {
    const Y = '#fcee0c', C = '#03d8f3', B = '#54c1e6', NAVY = '#091533', RED = '#ff3b5c', MAG = '#ff2a6d', AMBER = '#ff9d00';
    // The sky: dark and cyan above, a smoggy yellow-orange haze over the rooftops, bands of smog drifting by.
    for (let j = 0; j < FLOOR; j++) {
      add(0, j, w, 1, C, 0.02 + 0.07 * (j / FLOOR) ** 2);
      if (j > 8) add(0, j, w, 1, AMBER, 0.022 * (j - 8));
    }
    for (let k = 0; k < 3; k++) add(drift(180 + k * 60, 44, k / 3), 12 + k * 3, 44, 1, AMBER, 0.08);
    // The low sun in the smog, with a halo.
    const sx = Math.floor(w * 0.66);
    for (const [r, a] of [[14, 0.07], [10, 0.09]]) {
      for (let y = -r; y <= r; y++) {
        const half = Math.floor(Math.sqrt(r * r - y * y));
        add(sx - half, 16 + y, half * 2 + 1, 1, AMBER, a);
      }
    }
    for (let y = -7; y <= 7; y++) {
      const half = Math.floor(Math.sqrt(49 - y * y));
      add(sx - half, 16 + y, half * 2 + 1, 1, y < -2 ? Y : y < 3 ? '#f7c600' : AMBER, 0.95);
    }
    // The far skyline: pale blue towers, a few of them megabuildings, with dim windows and antennas.
    for (let x = -2, i = 0; x < w; i++) {
      const bw = 4 + Math.floor(hash(i, 101) * 5);
      const bh = 8 + Math.floor(hash(i, 102) * (hash(i, 109) < 0.25 ? 18 : 9));
      add(x, FLOOR - bh, bw, bh, '#0b2352', 0.95);
      add(x, FLOOR - bh, bw, 1, B, 0.25);
      if (hash(i, 103) < 0.3) add(x + Math.floor(bw / 2), FLOOR - bh - 3, 1, 3, '#0b2352', 0.95);
      for (let y = FLOOR - bh + 2; y < FLOOR - 2; y += 3) {
        for (let wx = x + 1; wx < x + bw - 1; wx += 2) if (hash(i * 50 + wx, y + 200) < 0.22) add(wx, y, 1, 1, C, 0.35);
      }
      x += bw - 1;
    }
    // The near towers: lit windows, neon edges, horizontal and vertical signs, roofs with tanks and antennas.
    const glow = []; // [x, colour] of the neon the wet street gives back
    for (let x = 1, i = 0; x < w; i++) {
      const bw = 6 + Math.floor(hash(i, 111) * 6);
      const bh = 5 + Math.floor(hash(i, 112) * 10);
      const top = FLOOR - bh;
      const kind = Math.floor(hash(i, 113) * 4);
      add(x, top, bw, bh, NAVY, 1);
      add(x, top, 1, bh, '#14306a', 1);
      if (kind === 1) add(x + 1, top - 2, bw - 3, 2, NAVY, 1);
      if (kind === 2) {
        add(x + bw - 2, top - 5, 1, 5, NAVY, 1);
        if (Math.floor(t / 600 + i) % 2) add(x + bw - 2, top - 6, 1, 1, RED, 1);
      }
      if (kind === 3) { // a water tank on legs
        add(x + 1, top - 3, 3, 2, '#0e2250', 1);
        add(x + 1, top - 1, 1, 1, '#0e2250', 1);
        add(x + 3, top - 1, 1, 1, '#0e2250', 1);
      }
      for (let y = top + 2; y < FLOOR - 1; y += 2) {
        for (let wx = x + 2; wx < x + bw - 1; wx += 2) {
          const h = hash(i * 70 + wx, y + 300);
          if (h >= 0.4 || (h < 0.05 && Math.floor(t / (300 + h * 9000)) % 3 === 0)) continue;
          add(wx, y, 1, 1, h < 0.14 ? Y : h < 0.28 ? C : B, 0.85);
        }
      }
      const neon = hash(i, 115) < 0.5 ? Y : C;
      if (hash(i, 114) < 0.4) {
        add(x + bw - 1, top + 1, 1, bh - 2, neon, 0.9);
        glow.push([x + bw - 1, neon]);
      }
      if (bw >= 8 && bh >= 8 && hash(i, 116) < 0.35) { // a sign on the front, flickering now and then
        const sc = hash(i, 117) < 0.5 ? Y : C;
        const on = Math.floor(t / (350 + hash(i, 118) * 500)) % 7 !== 0;
        add(x + 2, top + 2, bw - 4, 3, sc, on ? 0.95 : 0.3);
        for (let px = x + 2; px < x + bw - 2; px++) if (hash(i * 30 + px, 119) < 0.5) add(px, top + 3, 1, 1, NAVY, 1);
      }
      const tall = bh >= 8 && hash(i, 121) < 0.3;
      if (tall) { // a vertical neon sign of glyphs on the building's edge
        const sc = [Y, C, MAG][Math.floor(hash(i, 122) * 3)];
        const on = Math.floor(t / (500 + hash(i, 123) * 700)) % 9 !== 0;
        const len = Math.min(bh - 2, 6 + Math.floor(hash(i, 124) * 5));
        add(x + bw, top + 1, 2, len, NAVY, 1);
        for (let k = 0; k < len; k++) {
          for (let c = 0; c < 2; c++) if (hash(i * 90 + k * 2 + c, 125) < 0.65) add(x + bw + c, top + 1 + k, 1, 1, sc, on ? 0.95 : 0.3);
        }
        glow.push([x + bw, sc]);
      }
      add(x, FLOOR - 1, bw, 1, neon, 0.3); // the shop fronts
      x += bw + (tall ? 2 : hash(i, 120) < 0.3 ? 1 : 0);
    }
    // The twin corporate tower with its skybridge, emblems and blinking aircraft lights.
    const tx = Math.floor(w * 0.1);
    for (const [bx, top] of [[tx, 1], [tx + 12, 4]]) {
      add(bx, top, 8, FLOOR - top, '#0a1c44', 1);
      add(bx + 1, top - 2, 6, 2, '#0a1c44', 1);
      add(bx + 3, top - 5, 2, 3, '#0a1c44', 1);
      add(bx, top, 1, FLOOR - top, B, 0.55);
      add(bx + 7, top, 1, FLOOR - top, C, 0.55);
      for (let y = top + 3; y < FLOOR - 1; y += 2) add(bx + 1, y, 6, 1, hash(bx + y, 126) < 0.5 ? C : B, 0.2 + 0.1 * Math.sin(t / 700 + y));
      if (Math.floor(t / 700 + bx) % 2) add(bx + 3, top - 5, 1, 1, RED, 1);
    }
    add(tx + 8, 15, 4, 2, '#0a1c44', 1);
    add(tx + 8, 15, 4, 1, Y, 0.7);
    add(tx + 2, 8, 4, 4, Y, 0.95);
    add(tx + 3, 9, 2, 2, '#0a1c44', 1);
    glow.push([tx + 7, C], [tx + 19, C]);
    // Power cables sagging between the towers, with a lamp in the middle.
    for (const [c0, c1, cy, sag] of [[0.22, 0.5, 10, 3], [0.55, 0.96, 8, 4]]) {
      const x0 = Math.floor(w * c0);
      const x1 = Math.floor(w * c1);
      for (let x = x0; x < x1; x++) {
        const u = (x - x0) / (x1 - x0);
        add(x, cy + Math.round(sag * 4 * u * (1 - u)), 1, 1, '#06102b', 0.95);
      }
      add(Math.floor((x0 + x1) / 2), cy + sag + 1, 1, 1, Math.floor(t / 900 + c0 * 9) % 2 ? Y : C, 0.9);
    }
    // The hologram dancer, flickering with scanlines.
    const hx = Math.floor(w * 0.34);
    const frame = HOLO[Math.floor(t / 650) % 2];
    add(hx - 2, 11, 9, 12, C, 0.06);
    frame.forEach((row, j) => {
      if ((j + Math.floor(t / 110)) % 5 !== 0) art([row], hx, 12 + j, C, 0.7 + 0.15 * Math.sin(t / 90));
    });
    // Flying cars in two lanes and a drone with a red eye and a beam.
    const car = (x, y, dir, body) => {
      add(x, y, 7, 1, body, 1);
      add(x + 1, y - 1, 4, 1, body, 1);
      add(dir > 0 ? x + 6 : x, y, 1, 1, Y, 1);
      add(x + 1, y + 1, 5, 1, C, 0.5);
      for (let k = 1; k <= 8; k++) add(dir > 0 ? x - k : x + 6 + k, y, 1, 1, dir > 0 ? C : AMBER, 0.6 * (1 - k / 9));
    };
    car(drift(45, 14, 0.15), 8, 1, '#c9e8f5');
    car(w - 7 - drift(70, 14, 0.6), 13, -1, '#e8f6ff');
    const dx = drift(95, 8, 0.4);
    const dy = 5 + Math.round(Math.sin(t / 700));
    add(dx, dy, 3, 1, '#c9e8f5', 1);
    add(dx + 1, dy - 1, 1, 1, '#c9e8f5', 1);
    add(dx, dy - 1, 1, 1, B, 0.8);
    add(dx + 2, dy - 1, 1, 1, B, 0.8);
    add(dx + 1, dy + 1, 1, 1, Math.floor(t / 300) % 2 ? RED : MAG, 1);
    add(dx + 1, dy + 2, 1, 6, C, 0.12);
    // Rain.
    for (let k = 0; k < 14; k++) {
      const p = (t / (600 + hash(k, 130) * 300) + hash(k, 131)) % 1;
      add(Math.floor(hash(k, 132) * w) - Math.floor(p * 3), Math.floor(p * (FLOOR + 2)) - 2, 1, 2, B, 0.4);
    }
    // A glitch every few seconds: bands of cyan, yellow and magenta slide over the picture.
    if (t % 6400 < 220) {
      const g = Math.floor(t / 6400);
      const gy = 8 + Math.floor(hash(g, 170) * 16);
      const gx = Math.floor(hash(g, 171) * w * 0.6);
      add(0, gy, w, 2, C, 0.14);
      add(gx, gy, 30, 1, Y, 0.6);
      add(gx + 3, gy + 1, 22, 1, MAG, 0.5);
      add(gx - 4, gy + 2, 14, 1, C, 0.5);
    }
    // The street: wet, with a vending machine, a street lamp, steam from the vents and neon looking back up.
    add(0, FLOOR, w, 3, '#050a1c', 1);
    add(0, FLOOR, w, 1, C, 0.4);
    for (const [gx, gc] of glow) add(gx, FLOOR + 1, 1, 2, gc, 0.45);
    for (let k = 0; k < 6; k++) add(Math.floor(hash(k, 140) * w), FLOOR + 1 + (k % 2), 4, 1, k % 2 ? Y : C, 0.12 + 0.12 * Math.sin(t / 500 + k));
    for (let x = 2; x < w; x += 9) add(x, FLOOR + 2, 3, 1, Y, 0.3);
    const vx = Math.floor(w * 0.3);
    add(vx, 23, 5, 5, '#0d1b3d', 1);
    add(vx + 1, 24, 3, 2, C, 0.9);
    add(vx + 1, 27, 3, 1, Y, 0.8);
    const lx = Math.floor(w * 0.9);
    add(lx, 20, 1, 8, '#16306a', 1);
    add(lx - 2, 19, 3, 1, '#16306a', 1);
    add(lx - 2, 20, 2, 1, Y, 0.95);
    for (let r = 0; r < 6; r++) add(lx - 2 - r, 21 + r, 2 + r * 2, 1, Y, 0.07);
    for (let k = 0; k < 3; k++) {
      const p = (t / 2200 + k / 3) % 1;
      add(Math.floor(w * 0.55) + Math.round(Math.sin(p * 5 + k)), FLOOR - 1 - Math.floor(p * 8), 2, 1, '#9fb7d4', (1 - p) * 0.25);
    }
  }

  // Paper: warm and calm for the eyes. A peach morning, a low sun, soft hills, clouds, seeds and leaves drifting by.
  function paperSky({ add, art, drift, w, t }) {
    for (let j = 0; j < FLOOR; j++) add(0, j, w, 1, '#f7b27a', 0.3 * (1 - j / FLOOR));
    const sx = w - 12;
    for (let y = -6; y <= 6; y++) {
      for (let x = -6; x <= 6; x++) {
        const d = x * x + y * y;
        if (d <= 16) add(sx + x, 14 + y, 1, 1, '#f59e6b', 0.9);
        else if (d <= 36) add(sx + x, 14 + y, 1, 1, '#f7b27a', 0.16);
      }
    }
    for (let i = 0; i < 2; i++) {
      const cx = drift(300 + i * 160, DAY_CLOUD[0].length, hash(i, 100));
      const cy = 3 + i * 6;
      art(DAY_CLOUD, cx, cy, '#ffffff', 0.95);
      add(cx + 1, cy + DAY_CLOUD.length, DAY_CLOUD[0].length - 2, 1, '#e5dccb', 0.8);
    }
    for (let x = 0; x < w; x++) {
      const far = 6 + Math.round(2.5 * Math.sin(x * 0.07 + 0.5) + 1.5 * Math.sin(x * 0.19));
      const near = 2 + Math.round(1.6 * Math.sin(x * 0.13 + 2) + hash(x, 101));
      add(x, FLOOR - far, 1, far + 3, '#cbd8b6', 0.85);
      add(x, FLOOR - near, 1, near + 3, '#aec59a', 0.95);
    }
    for (let k = 0; k < 5; k++) {
      const p = (t / (5000 + k * 900) + hash(k, 102)) % 1;
      const x = Math.round(p * (w + 10)) - 5 + Math.round(Math.sin(t / 700 + k) * 2);
      const y = 6 + Math.floor(hash(k, 103) * 14) + Math.round(Math.sin(t / 900 + k * 2) * 2);
      add(x, y, 1, 1, k % 2 ? '#d97706' : '#84a98c', 0.75);
    }
  }

  // Aurora: curtains of green, teal and violet light over pine trees.
  function auroraSky({ add, w, t }) {
    for (let i = 0, n = Math.max(3, Math.round(w / 9)); i < n; i++) {
      const glow = 0.5 + 0.5 * Math.sin(t / (900 + hash(i, 111) * 1500) + hash(i, 112) * 6.3);
      add(Math.floor(hash(i, 113) * w), 1 + Math.floor(hash(i, 114) * 16), 1, 1, '#e4e4e7', 0.2 + 0.6 * glow);
    }
    for (let x = 0; x < w; x++) {
      for (let b = 0; b < 2; b++) {
        const top = 6 + b * 3 + Math.round(3 * Math.sin(x * 0.09 + t / 2400 + b * 2) + 2 * Math.sin(x * 0.23 - t / 1700));
        const len = 8 + Math.round(3 * Math.sin(x * 0.06 + t / 3100 + b));
        const color = b ? (x % 24 < 12 ? '#a78bfa' : '#2dd4bf') : '#34d399';
        add(x, top, 1, len, color, 0.08);
        add(x, top + Math.floor(len / 2), 1, Math.ceil(len / 2), color, 0.14);
        add(x, top + len - 2, 1, 2, color, 0.32);
      }
    }
    add(0, FLOOR + 1, w, 2, '#0f3d38', 0.85);
    for (let x = 2, i = 0; x < w + 6; i++) {
      const hgt = 6 + Math.floor(hash(i, 115) * 5);
      for (let r = 0; r < hgt; r++) {
        const half = Math.floor(r / 2);
        add(x - half, FLOOR - hgt + 1 + r, half * 2 + 1, 1, '#0c3b36', 0.95);
      }
      add(x, FLOOR + 1, 1, 1, '#0c3b36', 0.95);
      x += 5 + Math.floor(hash(i, 116) * 8);
    }
  }

  // Sakura: a plum night with a big pale moon, a blossoming branch, a torii gate and petals falling.
  function sakuraSky({ add, w, t }) {
    const mx = w - 14;
    for (let y = -7; y <= 7; y++) {
      for (let x = -7; x <= 7; x++) {
        const d = x * x + y * y;
        if (d <= 25) add(mx + x, 15 + y, 1, 1, '#fde4f1', 0.92);
        else if (d <= 49) add(mx + x, 15 + y, 1, 1, '#f9a8d4', 0.1);
      }
    }
    const x0 = Math.floor(w * 0.4);
    add(x0, 17, 1, 11, '#be123c', 0.85);
    add(x0 + 10, 17, 1, 11, '#be123c', 0.85);
    add(x0 - 2, 15, 15, 1, '#be123c', 0.9);
    add(x0 - 1, 14, 13, 1, '#be123c', 0.9);
    add(x0, 19, 11, 1, '#be123c', 0.85);
    add(x0 + 5, 14, 1, 6, '#be123c', 0.85);
    add(x0 + 2, 20, 1, 2, '#fbbf24', 0.5 + 0.3 * Math.sin(t / 500));
    add(x0 + 8, 20, 1, 2, '#fbbf24', 0.5 + 0.3 * Math.sin(t / 560 + 1));
    for (let x = 0; x < 24; x++) add(x, 3 + Math.floor(x * 0.18) + (x % 5 === 0 ? 1 : 0), 1, 2, '#4a2433', 1);
    [6, 13, 20].forEach((bx, i) => {
      const by = 3 + Math.floor(bx * 0.18);
      add(bx - 1, by + 2, 3, 3, '#f9a8d4', 0.95);
      add(bx, by + 5, 1, 1, '#fbcfe8', 0.9);
      add(bx - 2, by + 3, 1, 1, '#fbcfe8', 0.9);
      add(bx + 2, by + 3 + (i % 2), 1, 1, '#fbcfe8', 0.9);
    });
    for (let k = 0, n = Math.max(3, Math.round(w / 8)); k < n; k++) {
      const p = (t / (4200 + hash(k, 121) * 2600) + hash(k, 122)) % 1;
      const x = Math.floor(hash(k, 123) * w + Math.sin(p * 9 + k) * 4 + p * 6);
      const y = Math.floor(p * (H + 2)) - 2;
      add(x, y, 1, 1, '#f9a8d4', 0.85);
      if (hash(k, 124) < 0.4) add(x + 1, y, 1, 1, '#fbcfe8', 0.6);
    }
    for (let i = 0, n = Math.round(w / 5); i < n; i++) add(Math.floor(hash(i, 125) * w), FLOOR + (i % 2), 1, 1, '#f9a8d4', 0.35);
  }

  // Lofi: a night desk of a developer who games. A rainy window behind the setup (a city, the moon), an ultrawide with an
  // editor, a vertical terminal, an RGB keyboard, a PC with spinning RGB fans, a headset, a lamp, a mug, a plant.
  const CODE_COLORS = ['#7dd3fc', '#fda4af', '#fde68a', '#a7f3d0', '#c4b5fd'];
  const RGB = ['#ff3b5c', '#ffb000', '#fcee0c', '#22e58a', '#03d8f3', '#a855f7'];
  const NOTE = ['.##', '.#.', '##.'];
  function lofiSky({ add, art, w, t }) {
    const rgb = (i, speed) => RGB[(((Math.floor(t / (speed || 260)) + i) % 6) + 6) % 6];
    // The wall, with a framed poster, and the desk.
    const ww = Math.min(w - 6, 116);
    const wx = w - 4 - ww;
    add(wx - 14, 8, 10, 12, '#27272a', 1);
    add(wx - 13, 9, 8, 10, '#1e1b4b', 1);
    art(['#.#.#', '.###.', '##.##', '#####', '#.#.#'], wx - 12, 11, '#a855f7', 1);
    // The window: night, a moon, stars, a skyline with lit windows, rain.
    add(wx, 3, ww, 22, '#3b3552', 1);
    add(wx + 1, 4, ww - 2, 20, '#0f0c2b', 1);
    for (let j = 0; j < 20; j++) add(wx + 1, 4 + j, ww - 2, 1, '#6d28d9', 0.22 * (j / 20));
    art(MOON, wx + 14, 6, '#fde68a', 0.9);
    for (let k = 0; k < 16; k++) {
      add(wx + 2 + Math.floor(hash(k, 150) * (ww - 4)), 5 + Math.floor(hash(k, 151) * 9), 1, 1, '#e4e4e7', 0.35 + 0.4 * Math.abs(Math.sin(t / 900 + k)));
    }
    for (let x = wx + 1, i = 0; x < wx + ww - 1; i++) {
      const bw = Math.min(4 + Math.floor(hash(i, 152) * 5), wx + ww - 1 - x);
      const bh = 4 + Math.floor(hash(i, 153) * 9);
      add(x, 24 - bh, bw, bh, '#1a1646', 1);
      if (hash(i, 154) < 0.25) {
        add(x + 1, 24 - bh - 2, 1, 2, '#1a1646', 1);
        if (Math.floor(t / 700 + i) % 2) add(x + 1, 24 - bh - 3, 1, 1, '#ff3b5c', 1);
      }
      for (let y = 24 - bh + 1; y < 23; y += 2) {
        for (let px = x + 1; px < x + bw - 1; px += 2) {
          const h = hash(i * 40 + px, y + 400);
          if (h < 0.35) add(px, y, 1, 1, h < 0.2 ? '#fbbf24' : '#7dd3fc', 0.7);
        }
      }
      x += bw;
    }
    for (let k = 0; k < 14; k++) {
      const p = (t / (500 + hash(k, 155) * 300) + hash(k, 156)) % 1;
      add(wx + 2 + Math.floor(hash(k, 157) * (ww - 4)), 4 + Math.floor(p * 18), 1, 2, '#93c5fd', 0.5);
    }
    add(wx + Math.floor(ww / 2), 4, 1, 20, '#3b3552', 1);
    add(wx + 1, 13, ww - 2, 1, '#3b3552', 1);
    add(wx - 2, 25, ww + 4, 1, '#4b4468', 1);
    add(0, FLOOR - 2, w, 1, '#a0673a', 1);
    add(0, FLOOR - 1, w, 1, '#7c4a2a', 1);
    add(0, FLOOR, w, 3, '#2a1810', 0.95);
    // The ultrawide monitor: an editor with a side bar, tabs, line numbers, scrolling code, a minimap and a status bar.
    const mx = w - 66;
    add(mx - 2, 6, 48, 19, '#a855f7', 0.07);
    add(mx, 8, 44, 15, '#27272a', 1);
    add(mx + 1, 9, 42, 13, '#0b1220', 1);
    add(mx + 20, 23, 4, 2, '#3f3f46', 1);
    add(mx + 15, 25, 14, 1, '#3f3f46', 1);
    add(mx + 1, 9, 5, 12, '#111827', 1);
    for (let r = 0; r < 5; r++) add(mx + 2, 11 + r * 2, 3, 1, r === 1 ? '#a78bfa' : '#374151', 1);
    add(mx + 7, 9, 12, 1, '#1f2937', 1);
    add(mx + 7, 9, 5, 1, '#312e81', 1);
    add(mx + 38, 10, 4, 10, '#0f172a', 1);
    add(mx + 1, 21, 42, 1, '#7c3aed', 1);
    const base = Math.floor(t / 1500);
    const prog = (t % 1500) / 1500;
    for (let r = 0; r < 5; r++) {
      const line = base + r;
      const indent = Math.floor(hash(line, 130) * 3) * 2;
      let len = 4 + Math.floor(hash(line, 131) * 14);
      if (r === 4) len = Math.max(1, Math.floor(len * prog)); // the last line is being typed
      add(mx + 7, 11 + r * 2, 1, 1, '#4b5563', 1);
      for (let seg = 0, x = indent; x < indent + len; seg++) {
        const sl = Math.min(indent + len - x, 2 + Math.floor(hash(line * 8 + seg, 132) * 4));
        add(mx + 9 + x, 11 + r * 2, sl, 1, CODE_COLORS[Math.floor(hash(line * 8 + seg, 133) * CODE_COLORS.length)], 0.9);
        x += sl + 1;
      }
      if (r === 4 && Math.floor(t / 500) % 2) add(mx + 9 + indent + len, 19, 1, 1, '#f4f4f5', 0.9);
      add(mx + 39, 11 + r * 2, 1 + (line % 3), 1, CODE_COLORS[line % CODE_COLORS.length], 0.5);
    }
    // The second monitor, upright, with a terminal.
    const vx = mx - 15;
    add(vx - 1, 9, 14, 16, '#06b6d4', 0.05);
    add(vx, 10, 12, 14, '#27272a', 1);
    add(vx + 1, 11, 10, 12, '#05100d', 1);
    add(vx + 5, 24, 2, 1, '#3f3f46', 1);
    add(vx + 3, 25, 6, 1, '#3f3f46', 1);
    const tb = Math.floor(t / 900);
    for (let r = 0; r < 5; r++) {
      const line = tb + r;
      const h = hash(line, 160);
      add(vx + 2, 12 + r * 2, 2 + Math.floor(hash(line, 161) * 6), 1, h < 0.12 ? '#fb7185' : h < 0.3 ? '#fde047' : '#4ade80', 0.85);
    }
    add(vx + 2, 22, 1, 1, '#4ade80', 1);
    if (Math.floor(t / 500) % 2) add(vx + 4, 22, 2, 1, '#e4e4e7', 0.9);
    // The mechanical keyboard with RGB keys, a mouse on its RGB pad.
    const kx = mx + 6;
    add(kx, 24, 30, 2, '#18181b', 1);
    for (let k = 0; k < 14; k++) add(kx + 1 + k * 2, 24, 1, 1, rgb(k), 0.95);
    for (let k = 0; k < 14; k++) add(kx + 1 + k * 2, 25, 1, 1, rgb(k + 3), 0.8);
    add(kx + 32, 24, 8, 2, '#18181b', 1);
    add(kx + 32, 25, 8, 1, rgb(0, 400), 0.8);
    add(kx + 35, 24, 2, 1, '#e4e4e7', 1);
    // The PC: a glass side panel, two RGB fans that spin.
    const px = w - 12;
    add(px - 1, 11, 10, 15, '#a855f7', 0.06);
    add(px, 12, 8, 14, '#18181b', 1);
    add(px + 1, 13, 6, 12, '#0b0f1a', 1);
    for (let f = 0; f < 2; f++) {
      const fy = 14 + f * 5;
      add(px + 2, fy, 4, 4, rgb(f * 2, 200), 0.4);
      add(px + 3, fy + 1, 2, 2, '#0b0f1a', 1);
      const spin = Math.floor(t / 120) % 4;
      add(px + 2 + (spin === 1 || spin === 2 ? 3 : 0), fy + (spin >= 2 ? 3 : 0), 1, 1, rgb(f * 2 + spin, 200), 1);
    }
    add(px + 6, 12, 1, 1, '#4ade80', 1);
    // The headset on its stand, at the far left of the desk.
    const hx = vx - 27;
    add(hx, 25, 5, 1, '#52525b', 1);
    add(hx + 2, 20, 1, 5, '#52525b', 1);
    add(hx, 16, 5, 1, '#3f3f46', 1);
    add(hx - 1, 17, 1, 4, '#3f3f46', 1);
    add(hx + 5, 17, 1, 4, '#3f3f46', 1);
    add(hx - 2, 18, 2, 3, '#27272a', 1);
    add(hx + 5, 18, 2, 3, '#27272a', 1);
    add(hx - 2, 19, 1, 1, rgb(1), 1);
    add(hx + 6, 19, 1, 1, rgb(1), 1);
    // The mug and its steam.
    const ux = w - 19;
    add(ux, 22, 4, 4, '#e4e4e7', 1);
    add(ux, 22, 4, 1, '#7c2d12', 1);
    add(ux + 4, 23, 1, 2, '#e4e4e7', 1);
    for (let k = 0; k < 3; k++) {
      const p = (t / 1800 + k / 3) % 1;
      add(ux + 1 + (k % 2) * 2 + Math.round(Math.sin(p * 6 + k)), 21 - Math.floor(p * 9), 1, 1, '#e4e4e7', (1 - p) * 0.5);
    }
    // The lamp with a warm cone of light, and a plant.
    const lx = vx - 8;
    add(lx, 25, 5, 1, '#52525b', 1);
    add(lx + 2, 16, 1, 9, '#71717a', 1);
    add(lx - 1, 14, 7, 2, '#f59e0b', 1);
    for (let r = 0; r < 10; r++) add(lx + 3 - (r + 2), 16 + r, 2 * (r + 2) + 1, 1, '#fbbf24', 0.07 - r * 0.005);
    const pl = lx - 9;
    const sw = Math.round(Math.sin(t / 1400));
    add(pl, 23, 5, 3, '#9a3412', 1);
    add(pl + 2, 18, 1, 5, '#16a34a', 1);
    add(pl + sw, 17, 2, 2, '#4ade80', 1);
    add(pl - 1, 19, 2, 1, '#22c55e', 1);
    add(pl + 3, 20, 2, 1, '#22c55e', 1);
    // Notes floating up from the monitor.
    for (let k = 0; k < 2; k++) {
      const p = (t / 3200 + k * 0.5) % 1;
      art(NOTE, mx + 14 + k * 12 + Math.round(Math.sin(p * 7 + k) * 2), 8 - Math.floor(p * 8), '#c4b5fd', (1 - p) * 0.8);
    }
  }

  const SCENES = { voltage: voltageSky, paper: paperSky, aurora: auroraSky, sakura: sakuraSky, lofi: lofiSky };

  function sky(theme, w, t) {
    const out = [];
    const add = (x, y, rw, rh, color, alpha) => {
      const x0 = Math.max(0, Math.floor(x));
      const y0 = Math.max(0, Math.floor(y));
      const x1 = Math.min(w, Math.floor(x) + rw);
      const y1 = Math.min(H, Math.floor(y) + rh);
      const a = Math.round(Math.min(1, alpha) * 100) / 100;
      if (x1 > x0 && y1 > y0 && a > 0) out.push([x0, y0, x1 - x0, y1 - y0, color, a]);
    };
    const art = (rows, x, y, color, alpha) => rows.forEach((row, j) => {
      for (let i = 0; i < row.length; i++) if (row[i] === '#') add(x + i, y + j, 1, 1, color, alpha);
    });
    // Something drifting right across the whole width and around again.
    const drift = (msPerPx, width, offset) => {
      const span = w + width;
      return Math.floor((t / msPerPx + offset * span) % span) - width;
    };

    const scene = SCENES[theme];
    if (scene) { scene({ add, art, drift, w, t }); return out; }

    if (theme === 'cyberpunk') {
      // A night in a neon city: horizon glow, towers with flickering windows, a beacon, rain, a flying car, glitches.
      for (let j = 0; j < 5; j++) add(0, FLOOR - j, w, 1, j % 2 ? '#ff2a6d' : '#00e5ff', 0.07 - j * 0.012);
      const beaconAt = Math.floor(w * 0.62);
      for (let x = 0, i = 0; x < w; i++) {
        const bw = 4 + Math.floor(hash(i, 21) * 5);
        const tall = x <= beaconAt && beaconAt < x + bw;
        const bh = tall ? 19 : 5 + Math.floor(hash(i, 22) * 11);
        const top = FLOOR - bh;
        add(x, top, bw, bh + 3, '#1c1934', 1);
        for (let y = top + 2; y < FLOOR - 1; y += 2) {
          for (let wx = x + 1; wx < x + bw - 1; wx += 2) {
            const h = hash(i * 64 + wx, y);
            if (h >= 0.38) continue;
            if (h < 0.06 && Math.floor(t / (250 + h * 9000)) % 3 === 0) continue; // a few flicker
            add(wx, y, 1, 1, h < 0.13 ? '#ff2a6d' : h < 0.26 ? '#00e5ff' : '#fcee0a', 0.8);
          }
        }
        if (tall) {
          const ax = x + Math.floor(bw / 2);
          add(ax, top - 4, 1, 4, '#2d2a4f', 1);
          add(ax, top - 5, 1, 1, '#ff2a6d', Math.floor(t / 700) % 2 ? 1 : 0.25);
        }
        x += bw + 1 + Math.floor(hash(i, 23) * 2);
      }
      for (let k = 0, n = Math.max(2, Math.round(w / 6)); k < n; k++) {
        const y = Math.floor((t / (24 + hash(k, 32) * 22) + hash(k, 33) * (H + 4)) % (H + 4)) - 4;
        add(Math.floor(hash(k, 31) * w), y, 1, 3, hash(k, 34) < 0.5 ? '#00e5ff' : '#ff2a6d', 0.25);
      }
      const c = t % 6500;
      if (c < 3200) { // a flying car crossing right to left: headlight in front, tail light behind
        const cx = Math.round(w - (c / 3200) * (w + 6));
        add(cx, 7, 4, 1, '#a1a1aa', 1);
        add(cx - 1, 7, 1, 1, '#fcee0a', 1);
        add(cx + 4, 7, 1, 1, '#ff2a6d', 1);
      }
      if (t % 5300 < 140) { // a glitch tears across for a moment
        const gy = 3 + Math.floor(hash(Math.floor(t / 5300), 41) * 18);
        add(0, gy, w, 1, '#ff2a6d', 0.4);
        add(Math.floor(w * 0.2), gy + 2, Math.ceil(w * 0.5), 1, '#00e5ff', 0.4);
      }
    } else if (theme === 'light') {
      // A sunny day: blue fading down to the grass, the sun, white clouds, now and then two birds.
      for (let j = 0; j < FLOOR; j++) add(0, j, w, 1, '#60a5fa', 0.34 * (1 - j / FLOOR));
      const sx = w - 9;
      for (let y = -3; y <= 3; y++) for (let x = -3; x <= 3; x++) if (x * x + y * y <= 10) add(sx + x, 12 + y, 1, 1, '#fbbf24', 1);
      const ray = Math.floor(t / 900) % 2;
      for (const [dx, dy] of [[0, -5], [0, 5], [-5, 0], [5, 0], [-4, -4], [4, -4], [-4, 4], [4, 4]]) {
        add(sx + dx + (ray && dx ? Math.sign(dx) : 0), 12 + dy + (ray && dy ? Math.sign(dy) : 0), 1, 1, '#fbbf24', 0.75);
      }
      for (let i = 0; i < 3; i++) {
        const cx = drift(260 + i * 140, DAY_CLOUD[0].length, hash(i, 51));
        const cy = 2 + i * 5;
        art(DAY_CLOUD, cx, cy, '#ffffff', 0.95);
        add(cx + 1, cy + DAY_CLOUD.length, DAY_CLOUD[0].length - 2, 1, '#cbd5e1', 0.7);
      }
      const b = t % 9000;
      if (b < 4500) { // two birds flapping their way across
        const bx = Math.round((b / 4500) * (w + 12)) - 8;
        const flap = Math.floor(t / 220) % 2;
        for (const [ox, oy] of [[0, 4], [5, 7]]) {
          add(bx + ox, oy + flap, 1, 1, '#3f3f46', 1);
          add(bx + ox + 1, oy + 1 - flap, 1, 1, '#3f3f46', 1);
          add(bx + ox + 2, oy + flap, 1, 1, '#3f3f46', 1);
        }
      }
      add(0, FLOOR + 1, w, 2, '#4ade80', 0.45);
      for (let x = 1; x < w; x += 4 + Math.floor(hash(x, 61) * 4)) add(x, FLOOR, 1, 1, '#22c55e', 0.6);
    } else {
      // The night (the default): nebulae and mountains, twinkling stars, a planet, a constellation, the moon, clouds,
      // a satellite and now and then a shooting star.
      nightBack({ add, w, t });
      for (let i = 0, n = Math.max(3, Math.round(w / 3.5)); i < n; i++) {
        const x = Math.floor(hash(i, 1) * w);
        const y = 4 + Math.floor(hash(i, 2) * (FLOOR - 11));
        const glow = 0.5 + 0.5 * Math.sin(t / (700 + hash(i, 3) * 1600) + hash(i, 4) * 6.3);
        const color = hash(i, 5) < 0.2 ? '#93c5fd' : hash(i, 5) < 0.55 ? '#e4e4e7' : '#8b8b94';
        add(x, y, 1, 1, color, 0.2 + 0.7 * glow);
        if (hash(i, 6) < 0.15 && glow > 0.85) { // a bright one sparkles
          for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) add(x + dx, y + dy, 1, 1, color, 0.35);
        }
      }
      nightFront({ add, w, t });
      const mx = w - 11; // below the header's buttons (the top rows lie behind the header)
      add(mx - 1, 7, MOON.length + 2, MOON.length + 2, '#e4e4e7', 0.05);
      art(MOON, mx, 8, '#f4f4f5', 0.9);
      for (let i = 0; i < 2; i++) art(NIGHT_CLOUD, drift(600 + i * 450, NIGHT_CLOUD[0].length, hash(i, 9)), 6 + i * 7, '#3f3f46', 0.6);
      const p = (t % 9000) / 700;
      if (p < 1) { // a shooting star: head down to the left, tail fading behind it
        const k = Math.floor(t / 9000);
        const hx = Math.floor(w * (0.3 + 0.6 * hash(k, 11))) - Math.round(p * 14);
        const hy = 1 + Math.floor(hash(k, 12) * 5) + Math.round(p * 7);
        for (let j = 0; j < 6; j++) add(hx + j * 2, hy - j, 2, 1, '#f4f4f5', (1 - j / 6) * (1 - p * 0.5));
      }
    }
    return out;
  }

  /**
   * Draws sky(theme) on a canvas as wide as its parent element, crisp like the ghost. `scale` is CSS pixels per
   * art pixel. Honors prefers-reduced-motion (a still scene), pauses while hidden, and can be deactivated in
   * IDE-native mode so idle panels burn zero CPU.
   */
  function mountSky(canvas, scale) {
    const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    const s = Math.max(1, Math.round(scale * dpr));
    const ctx = canvas.getContext('2d');
    const reduce = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let theme = THEMES[0];
    let width = 0;
    let active = true;
    let timer = null;

    function tick() {
      if (!active) return;
      const w = Math.max(1, Math.floor((canvas.parentElement ? canvas.parentElement.clientWidth : 0) / scale));
      if (w !== width) {
        width = w;
        canvas.width = w * s;
        canvas.height = H * s;
        canvas.style.width = `${(w * s) / dpr}px`;
        canvas.style.height = `${(H * s) / dpr}px`;
      }
      ctx.imageSmoothingEnabled = false;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      for (const [x, y, rw, rh, color, alpha] of sky(theme, width, reduce ? 4000 : Date.now())) {
        ctx.globalAlpha = alpha;
        ctx.fillStyle = color;
        ctx.fillRect(x * s, y * s, rw * s, rh * s);
      }
      ctx.globalAlpha = 1;
    }
    const isHidden = () => typeof document !== 'undefined' && document.hidden;
    function syncTimer() {
      const want = active && !reduce && !isHidden();
      if (want && !timer) {
        timer = setInterval(tick, 50);
        tick();
      } else if (!want && timer) {
        clearInterval(timer);
        timer = null;
      }
    }
    const onVis = () => syncTimer();
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVis);
    syncTimer();
    if (active && reduce) tick();
    return {
      setTheme(next) { theme = THEMES.includes(next) ? next : THEMES[0]; if (active) tick(); },
      setActive(next) {
        active = !!next;
        if (!active) ctx.clearRect(0, 0, canvas.width, canvas.height);
        syncTimer();
        if (active && reduce) tick();
      },
      stop() {
        if (timer) { clearInterval(timer); timer = null; }
        if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVis);
      },
    };
  }

  /* ---------------- skins ---------------- */

  const COLOR = /^#[0-9a-fA-F]{6}$/;
  const PALETTE_KEYS = { body: '#', shade: 's', eyes: 'o', mouth: 'c' };
  const MAX_SKIN_CHARS = 8192;

  /**
   * Reads a skin file (shared/skins/*.txt or the user's own). Untrusted text: anything unexpected throws an
   * Error with a message for the user. Front matter between '---' lines: `name`, optional colours `body`,
   * `shade`, `eyes`, `mouth`, `top` (the ghost row the accessory's first row goes on; default: its last row on
   * the top of the head) and one-letter keys = the colour of that letter in the accessory art below.
   * The art is up to 16 wide (the ghost's width); '.' is empty.
   */
  function parseSkin(text) {
    if (typeof text !== 'string') throw new Error('not a text file');
    if (text.length > MAX_SKIN_CHARS) throw new Error(`too long (over ${MAX_SKIN_CHARS} characters)`);
    const lines = text.replace(/^﻿/, '').split(/\r?\n/);
    if (lines[0].trim() !== '---') throw new Error('must start with a "---" line');
    const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---');
    if (end < 0) throw new Error('the front matter has no closing "---" line');
    const skin = { name: '', palette: { ...PALETTE }, accessory: null };
    const colors = {};
    let top = null;
    for (let i = 1; i < end; i++) {
      const line = lines[i].trim();
      if (!line || line.startsWith('//')) continue;
      const m = line.match(/^([A-Za-z]+)\s*:\s*(.*)$/);
      if (!m) throw new Error(`line ${i + 1}: expected "key: value"`);
      const [, key, value] = m;
      if (key === 'name') skin.name = value.slice(0, 40);
      else if (key === 'top') {
        if (!/^-?\d+$/.test(value)) throw new Error(`line ${i + 1}: top must be a whole number`);
        top = Number(value);
      } else if (PALETTE_KEYS[key]) {
        if (!COLOR.test(value)) throw new Error(`line ${i + 1}: ${key} must be a colour like #d77757`);
        skin.palette[PALETTE_KEYS[key]] = value;
      } else if (key.length === 1) {
        if (!COLOR.test(value)) throw new Error(`line ${i + 1}: ${key} must be a colour like #d77757`);
        colors[key] = value;
      } else throw new Error(`line ${i + 1}: unknown key "${key}"`);
    }
    if (!skin.name) throw new Error('the front matter needs a name');
    const art = lines.slice(end + 1).map((l) => l.replace(/\s+$/, ''));
    while (art.length && !art[art.length - 1]) art.pop();
    while (art.length && !art[0]) art.shift();
    if (art.length) {
      if (art.length > 10) throw new Error('the accessory is at most 10 rows');
      art.forEach((row, j) => {
        if (row.length > 16) throw new Error(`art row ${j + 1} is ${row.length} wide (at most 16)`);
        for (const ch of row) if (ch !== '.' && !colors[ch]) throw new Error(`art row ${j + 1}: "${ch}" has no colour in the front matter`);
      });
      const t = top == null ? 1 - art.length : top;
      if (t < -5) throw new Error('the accessory reaches too far above the head (top is at least -5)');
      if (t + art.length > BODY.length + 3) throw new Error('the accessory reaches below the ghost');
      skin.accessory = { rows: art, top: t, colors };
    }
    return skin;
  }

  /* ---------------- drawing ---------------- */

  // A light panel theme gives every ghost a thin outline, or the white body disappears on a white background.
  let outline = null;
  function setOutline(color) { outline = color || null; }

  function draw(ctx, s, f, skin) {
    const pal = skin ? skin.palette : PALETTE;
    ctx.clearRect(0, 0, W * s, H * s);
    const dot = (x, y, color) => {
      ctx.fillStyle = color === 'body' ? pal['#'] : color === 'shade' ? pal.s : color;
      ctx.fillRect(x * s, y * s, s, s);
    };

    // Shadow on the floor, narrower the higher the ghost floats.
    const lift = Math.max(0, Math.min(6, -f.dy));
    const sw = 12 - lift;
    ctx.globalAlpha = 0.45 - lift * 0.05;
    for (let x = 0; x < sw; x++) dot(GX + 8 - Math.floor(sw / 2) + x, H - 3, '#000');
    ctx.globalAlpha = f.alpha;

    const ox = GX + f.dx;
    const oy = GY + f.dy + f.squash;
    const rows = BODY.slice(f.squash).concat(HEMS[f.hem]); // squash: one body row shorter
    if (outline) {
      const solid = (x, y) => y >= 0 && y < rows.length && x >= 0 && x < rows[y].length && rows[y][x] !== '.';
      rows.forEach((row, y) => {
        for (let x = -1; x <= row.length; x++) {
          if (!solid(x, y) && (solid(x - 1, y) || solid(x + 1, y) || solid(x, y - 1) || solid(x, y + 1))) dot(ox + x, oy + y, outline);
        }
      });
      for (let x = 0; x < rows[0].length; x++) if (solid(x, 0)) dot(ox + x, oy - 1, outline);
    }
    const eyes = [];
    rows.forEach((row, y) => {
      for (let x = 0; x < row.length; x++) {
        let ch = row[x];
        if (ch === '.') continue;
        if (ch === 'o') { eyes.push([x, y]); ch = '#'; }
        if (ch === 'c' && !f.cursor) ch = '#';
        dot(ox + x, oy + y, pal[ch] || pal['#']);
      }
    });
    // Each eye is a 2x2 block; draw the expression from its top-left corner.
    const corners = eyes.filter(([x, y]) => !eyes.some(([a, b]) => (a === x - 1 && b === y) || (a === x && b === y - 1)));
    for (const [ex, ey] of corners) {
      const x = ox + ex + f.look[0];
      const y = oy + ey + f.look[1];
      const E = pal.o;
      if (f.eyes === 'none') continue; // seen from behind
      if (f.eyes === 'x') { // crossed out: a 3x3 cross over the eye
        for (const [a, b] of [[0, 0], [2, 0], [1, 1], [0, 2], [2, 2]]) dot(x - 1 + a, y - 1 + b + 1, E);
        continue;
      }
      if (f.eyes === 'closed') { dot(x, y + 1, E); dot(x + 1, y + 1, E); } else if (f.eyes === 'happy') {
        dot(x, y + 1, E); dot(x + 1, y, E); dot(x + 2, y + 1, E);
      } else if (f.eyes === 'wide') {
        for (let j = -1; j < 2; j++) { dot(x, y + j, E); dot(x + 1, y + j, E); }
      } else { dot(x, y, E); dot(x + 1, y, E); dot(x, y + 1, E); dot(x + 1, y + 1, E); }
    }
    // The accessory moves with the ghost (and its squash), drawn over the body and the eyes.
    if (skin && skin.accessory) {
      skin.accessory.rows.forEach((row, j) => {
        for (let i = 0; i < row.length; i++) {
          const c = skin.accessory.colors[row[i]];
          if (c) dot(ox + i, GY + f.dy + skin.accessory.top + j, c);
        }
      });
    }
    ctx.globalAlpha = 1;
    for (const [x, y, c] of f.px) dot(x, y, c);
    for (const [g, gx, gy, c] of f.glyphs) {
      GLYPHS[g].forEach((row, j) => { for (let i = 0; i < row.length; i++) if (row[i] === '#') dot(gx + i, gy + j, c); });
    }
  }

  /**
   * Puts the ghost on a canvas. `scale` is CSS pixels per art pixel. Call observe(stateMessage) on every
   * "state" message and poke() on a click. Honors prefers-reduced-motion (a still ghost that only changes face).
   * `opts.wander`: the ghost walks left and right across the canvas's parent element (see wander()).
   */
  /** The heart that floats up from a clicked ghost (`t` ms after the click), or null when it is gone. */
  function heart(t) {
    if (t < 0 || t > 1200) return null;
    const p = t / 1200;
    return ['heart', GX + 15 + Math.round(Math.sin(p * 6) * 1), Math.max(0, GY - 2 - Math.round(p * 8)), `rgba(248,113,113,${(1 - p * p).toFixed(2)})`];
  }

  const FIDGET_MIN_MS = 25 * 1000; // idle: a random fidget every 25-45 s
  const FIDGET_SPAN_MS = 20 * 1000;

  function mount(canvas, scale, skin, opts) {
    const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    let curScale = scale;
    let s = Math.max(1, Math.round(curScale * dpr));
    const ctx = canvas.getContext('2d');
    function applyCanvasSize() {
      s = Math.max(1, Math.round(curScale * dpr));
      canvas.width = W * s;
      canvas.height = H * s;
      canvas.style.width = `${(W * s) / dpr}px`;
      canvas.style.height = `${(H * s) / dpr}px`;
      ctx.imageSmoothingEnabled = false;
    }
    applyCanvasSize();
    const reduce = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const mem = { last: null, activeAt: Date.now(), typedAt: null, doneAt: null, limit: 0 };
    let shot = null; // { state, until }
    let heartAt = null; // when the ghost was last clicked (the heart floats up)
    let fidgetAt = Date.now() + FIDGET_MIN_MS + Math.random() * FIDGET_SPAN_MS;
    const play = (state, now) => { shot = { state, since: now, until: now + SHOT_MS[state] }; current = null; };
    let current = null;
    let since = 0;
    let roams = !!(opts && opts.wander) && !reduce;
    let animated = !(opts && opts.static);
    let walk = null;
    let timer = null;

    function tick() {
      const now = Date.now();
      if (shot && now >= shot.until) shot = null;
      // Now and then, while idle and awake, a little fidget (not with reduced motion).
      if (!shot && !reduce && animated && now >= fidgetAt) {
        fidgetAt = now + FIDGET_MIN_MS + Math.random() * FIDGET_SPAN_MS;
        if (mood(mem, now) === 'idle') play(FIDGETS[Math.floor(Math.random() * FIDGETS.length)], now);
      }
      const state = shot ? shot.state : mood(mem, now);
      if (state !== current) { current = state; since = shot ? shot.since : now; }
      const f = frame(state, now - since, reduce || !animated);
      if (roams && canvas.parentElement) {
        walk = wander(walk, state, canvas.parentElement.clientWidth - canvas.offsetWidth, Math.random);
        // Whole device pixels only, or the pixel art blurs while it moves.
        canvas.style.transform = `translateX(${Math.round(walk.x * dpr) / dpr}px)`;
        if (walk.walking) {
          f.look = [walk.dir, 0];
          f.hem = SWAY[Math.floor(now / (state === 'type' ? 110 : 180)) % 4];
        }
      } else {
        canvas.style.transform = '';
      }
      const h = heartAt == null || reduce ? null : heart(now - heartAt);
      if (h) f.glyphs.push(h);
      draw(ctx, s, f, skin);
    }
    const isHidden = () => typeof document !== 'undefined' && document.hidden;
    function syncTimer() {
      const want = animated && !reduce && !isHidden();
      if (want && !timer) {
        timer = setInterval(tick, 50); // 20 fps is plenty for pixel art
        tick();
      } else if (!want && timer) {
        clearInterval(timer);
        timer = null;
      }
    }
    const onVis = () => syncTimer();
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVis);
    syncTimer();
    tick();

    return {
      observe(message) {
        const shots = observe(mem, message, Date.now());
        if (shots.length) {
          const st = shots[shots.length - 1];
          const now = Date.now();
          shot = { state: st, since: now, until: now + SHOT_MS[st] };
          current = null;
        }
        if (reduce || !timer) tick();
      },
      poke() { // clicked: a heart and a random trick (a hop, a wave, a spin, a vanishing act or a yawn)
        const now = Date.now();
        mem.activeAt = now;
        heartAt = now;
        const tricks = ['done', ...FIDGETS];
        play(tricks[Math.floor(Math.random() * tricks.length)], now);
        tick();
      },
      /** The fullest plan limit of the connected agents, in % (the panel's usage message): tired at 90, spent at 100. */
      setLimit(pct) { mem.limit = typeof pct === 'number' && Number.isFinite(pct) ? pct : 0; if (reduce || !timer) tick(); },
      setSkin(next) { skin = next || null; tick(); },
      setScale(next) { if (next > 0 && next !== curScale) { curScale = next; applyCanvasSize(); tick(); } },
      setWander(next) { roams = !!next && !reduce; if (!roams) { walk = null; canvas.style.transform = ''; } tick(); },
      setAnimated(next) { animated = !!next; syncTimer(); tick(); },
      redraw() { tick(); },
      stop() {
        if (timer) { clearInterval(timer); timer = null; }
        if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVis);
      },
    };
  }

  return { mount, mountSky, sky, setOutline, THEMES, frame, observe, mood, wander, parseSkin, heart, STATES, FIDGETS, SHOT_MS, BODY, HEMS, GLYPHS, W, H, GX, GY,
    SLEEP_AFTER_MS, DOZE_AFTER_MS, WAIT_AFTER_MS, TYPING_MS, DONE_MS, TIRED_AT };
})();

if (typeof module !== 'undefined') module.exports = Ghost;
