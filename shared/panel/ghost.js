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
  };
  const CONFETTI = ['#4ade80', '#60a5fa', '#fbbf24', '#d77757', '#f87171'];

  const W = 28;              // scene size in art pixels (room for hats, jumps, z's and confetti)
  const H = 31;
  const GX = 6;              // the ghost's resting position in the scene
  const GY = 10;
  // Moods (ongoing) and one-shots (wave, spin, vanish, yawn: on a click or now and then while idle).
  const STATES = ['idle', 'sleep', 'think', 'type', 'mistake', 'skip', 'done', 'doze', 'wait', 'tired', 'spent', 'wave', 'spin', 'vanish', 'yawn'];
  const FIDGETS = ['wave', 'spin', 'vanish', 'yawn'];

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
  const SHOT_MS = { mistake: 900, skip: 1800, done: 1100, wave: 1600, spin: 1200, vanish: 1500, yawn: 1400 };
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
  const THEMES = ['oled', 'cyberpunk', 'light'];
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
      // The night (the default): twinkling stars, the moon, clouds drifting by and now and then a shooting star.
      for (let i = 0, n = Math.max(3, Math.round(w / 6)); i < n; i++) {
        const x = Math.floor(hash(i, 1) * w);
        const y = 1 + Math.floor(hash(i, 2) * (FLOOR - 8));
        const glow = 0.5 + 0.5 * Math.sin(t / (700 + hash(i, 3) * 1600) + hash(i, 4) * 6.3);
        const color = hash(i, 5) < 0.2 ? '#93c5fd' : hash(i, 5) < 0.55 ? '#e4e4e7' : '#8b8b94';
        add(x, y, 1, 1, color, 0.2 + 0.7 * glow);
        if (hash(i, 6) < 0.15 && glow > 0.85) { // a bright one sparkles
          for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) add(x + dx, y + dy, 1, 1, color, 0.35);
        }
      }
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
   * art pixel. Honors prefers-reduced-motion (a still scene).
   */
  function mountSky(canvas, scale) {
    const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    const s = Math.max(1, Math.round(scale * dpr));
    const ctx = canvas.getContext('2d');
    const reduce = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let theme = THEMES[0];
    let width = 0;

    function tick() {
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
    const timer = setInterval(tick, 50);
    tick();
    return {
      setTheme(next) { theme = THEMES.includes(next) ? next : THEMES[0]; tick(); },
      stop() { clearInterval(timer); },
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
    const s = Math.max(1, Math.round(scale * dpr));
    canvas.width = W * s;
    canvas.height = H * s;
    canvas.style.width = `${(W * s) / dpr}px`;
    canvas.style.height = `${(H * s) / dpr}px`;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    const reduce = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const mem = { last: null, activeAt: Date.now(), typedAt: null, doneAt: null, limit: 0 };
    let shot = null; // { state, until }
    let heartAt = null; // when the ghost was last clicked (the heart floats up)
    let fidgetAt = Date.now() + FIDGET_MIN_MS + Math.random() * FIDGET_SPAN_MS;
    const play = (state, now) => { shot = { state, since: now, until: now + SHOT_MS[state] }; current = null; };
    let current = null;
    let since = 0;
    const roams = !!(opts && opts.wander) && !reduce;
    let walk = null;

    function tick() {
      const now = Date.now();
      if (shot && now >= shot.until) shot = null;
      // Now and then, while idle and awake, a little fidget (not with reduced motion).
      if (!shot && !reduce && now >= fidgetAt) {
        fidgetAt = now + FIDGET_MIN_MS + Math.random() * FIDGET_SPAN_MS;
        if (mood(mem, now) === 'idle') play(FIDGETS[Math.floor(Math.random() * FIDGETS.length)], now);
      }
      const state = shot ? shot.state : mood(mem, now);
      if (state !== current) { current = state; since = shot ? shot.since : now; }
      const f = frame(state, now - since, reduce);
      if (roams && canvas.parentElement) {
        walk = wander(walk, state, canvas.parentElement.clientWidth - canvas.offsetWidth, Math.random);
        // Whole device pixels only, or the pixel art blurs while it moves.
        canvas.style.transform = `translateX(${Math.round(walk.x * dpr) / dpr}px)`;
        if (walk.walking) {
          f.look = [walk.dir, 0];
          f.hem = SWAY[Math.floor(now / (state === 'type' ? 110 : 180)) % 4];
        }
      }
      const h = heartAt == null || reduce ? null : heart(now - heartAt);
      if (h) f.glyphs.push(h);
      draw(ctx, s, f, skin);
    }
    const timer = setInterval(tick, 50); // 20 fps is plenty for pixel art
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
      },
      poke() { // clicked: a heart and a random trick (a hop, a wave, a spin, a vanishing act or a yawn)
        const now = Date.now();
        mem.activeAt = now;
        heartAt = now;
        const tricks = ['done', ...FIDGETS];
        play(tricks[Math.floor(Math.random() * tricks.length)], now);
      },
      /** The fullest plan limit of the connected agents, in % (the panel's usage message): tired at 90, spent at 100. */
      setLimit(pct) { mem.limit = typeof pct === 'number' && Number.isFinite(pct) ? pct : 0; },
      setSkin(next) { skin = next || null; tick(); },
      stop() { clearInterval(timer); },
    };
  }

  return { mount, mountSky, sky, setOutline, THEMES, frame, observe, mood, wander, parseSkin, heart, STATES, FIDGETS, SHOT_MS, BODY, HEMS, GLYPHS, W, H, GX, GY,
    SLEEP_AFTER_MS, DOZE_AFTER_MS, WAIT_AFTER_MS, TYPING_MS, DONE_MS, TIRED_AT };
})();

if (typeof module !== 'undefined') module.exports = Ghost;
