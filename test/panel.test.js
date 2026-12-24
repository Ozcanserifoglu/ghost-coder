'use strict';

// Panel UI and protocol tests: runs shared/panel/ghost.js and shared/panel/panel.js inside a lightweight
// zero-dependency DOM harness so UI regressions (fitTask/details-closed, i18n, sparkline, recall deltas,
// step preview, model fallback, and XSS escaping) are caught automatically by `npm test`.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const PANEL_DIR = path.join(__dirname, '..', 'shared', 'panel');
const GHOST_SRC = fs.readFileSync(path.join(PANEL_DIR, 'ghost.js'), 'utf8');
const PANEL_SRC = fs.readFileSync(path.join(PANEL_DIR, 'panel.js'), 'utf8');

function createDomHarness() {
  const byId = new Map();
  const docListeners = new Map();
  const winListeners = new Map();
  const timers = [];

  function makeClassList(el) {
    const set = new Set();
    return {
      add(...cs) { cs.forEach((c) => c && set.add(c)); el._className = [...set].join(' '); },
      remove(...cs) { cs.forEach((c) => set.delete(c)); el._className = [...set].join(' '); },
      toggle(c, force) {
        const on = force === undefined ? !set.has(c) : !!force;
        if (on) set.add(c); else set.delete(c);
        el._className = [...set].join(' ');
        return on;
      },
      contains(c) { return set.has(c); },
      _syncFromString(str) {
        set.clear();
        String(str || '').trim().split(/\s+/).filter(Boolean).forEach((c) => set.add(c));
      },
    };
  }

  function makeElement(tag) {
    const listeners = new Map();
    const attrs = new Map();
    const dataset = {};
    const style = {
      _props: new Map(),
      setProperty(k, v) { this._props.set(k, v); },
      removeProperty(k) { this._props.delete(k); },
      getPropertyValue(k) { return this._props.get(k) || ''; },
    };
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      _id: '',
      _className: '',
      _innerHTML: '',
      _textContent: '',
      value: '',
      checked: false,
      disabled: false,
      hidden: false,
      title: '',
      placeholder: '',
      scrollHeight: 24,
      clientHeight: 24,
      scrollTop: 0,
      width: 0,
      height: 0,
      children: [],
      parentNode: null,
      dataset,
      style,
      get id() { return this._id; },
      set id(v) {
        if (this._id) byId.delete(this._id);
        this._id = String(v || '');
        if (this._id) byId.set(this._id, this);
      },
      get className() { return this._className; },
      set className(v) { this._className = String(v || ''); this.classList._syncFromString(this._className); },
      get textContent() { return this._textContent; },
      set textContent(v) { this._textContent = String(v == null ? '' : v); },
      get innerHTML() { return this._innerHTML; },
      set innerHTML(html) {
        this._innerHTML = String(html == null ? '' : html);
        this.children = [];
        // Index any elements with id="..." and register basic data-* button children so panel.js can query them.
        const tagRe = /<(button|div|span|section|select|input|textarea|canvas|ol|ul|li|label)\b([^>]*)>/gi;
        let m;
        while ((m = tagRe.exec(this._innerHTML)) !== null) {
          const t = m[1];
          const rawAttrs = m[2];
          const idMatch = /\bid="([^"]+)"/.exec(rawAttrs);
          const dataMode = /\bdata-mode="([^"]+)"/.exec(rawAttrs);
          const dataA = /\bdata-a="([^"]+)"/.exec(rawAttrs);
          const dataIdx = /\bdata-idx="([^"]+)"/.exec(rawAttrs);
          const dataId = /\bdata-id="([^"]+)"/.exec(rawAttrs);
          const dataTab = /\bdata-tab="([^"]+)"/.exec(rawAttrs);
          if (idMatch || dataMode || dataA) {
            const child = makeElement(t);
            if (idMatch) child.id = idMatch[1];
            if (dataMode) child.dataset.mode = dataMode[1];
            if (dataA) child.dataset.a = dataA[1];
            if (dataIdx) child.dataset.idx = dataIdx[1];
            if (dataId) child.dataset.id = dataId[1];
            if (dataTab) child.dataset.tab = dataTab[1];
            child.parentNode = this;
            if (dataMode && this.id === 'hintSeg') this.children.push(child);
            else if (t === 'button' || t === 'li') this.children.push(child);
          }
        }
      },
      append(...nodes) {
        for (const n of nodes) {
          if (n && typeof n === 'object') { n.parentNode = this; this.children.push(n); }
        }
      },
      addEventListener(ev, fn) {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      dispatchEvent(ev) {
        const list = listeners.get(ev.type) || [];
        for (const fn of list) fn(ev);
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      querySelector(sel) {
        if (sel === 'span') return makeElement('span');
        return null;
      },
      querySelectorAll() { return []; },
      closest(sel) {
        if (sel === '[data-a]' && this.dataset && this.dataset.a) return this;
        return null;
      },
      focus() {},
      select() {},
      remove() {},
      getBoundingClientRect() { return { top: 0, left: 0, width: 320, height: 400, bottom: 400, right: 320 }; },
      getContext() {
        return {
          clearRect() {}, fillRect() {}, beginPath() {}, arc() {}, fill() {}, stroke() {},
          moveTo() {}, lineTo() {}, closePath() {}, save() {}, restore() {}, translate() {},
          scale() {}, createLinearGradient() { return { addColorStop() {} }; },
          fillStyle: '', strokeStyle: '', globalAlpha: 1, imageSmoothingEnabled: false,
        };
      },
    };
    el.classList = makeClassList(el);
    return el;
  }

  const rootEl = makeElement('main');
  rootEl.id = 'root';
  const docEl = makeElement('html');
  const bodyEl = makeElement('body');
  bodyEl.classList.add('vscode-dark');

  const document = {
    documentElement: docEl,
    body: bodyEl,
    hidden: false,
    getElementById(id) { return byId.get(id) || null; },
    createElement(tag) { return makeElement(tag); },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    addEventListener(ev, fn) {
      if (!docListeners.has(ev)) docListeners.set(ev, []);
      docListeners.get(ev).push(fn);
    },
    dispatchClick(target) {
      for (const fn of docListeners.get('click') || []) fn({ target });
    },
  };

  const posted = [];
  let savedState = {};
  const windowObj = {
    innerWidth: 340,
    innerHeight: 720,
    addEventListener(ev, fn) {
      if (!winListeners.has(ev)) winListeners.set(ev, []);
      winListeners.get(ev).push(fn);
    },
    matchMedia() { return { matches: false, addEventListener() {} }; },
    getComputedStyle() {
      return {
        getPropertyValue(name) {
          if (name === '--vscode-sideBar-background') return '#191a1b';
          return '';
        },
      };
    },
    postMessage(data) {
      for (const fn of winListeners.get('message') || []) fn({ data });
    },
  };

  const ctx = vm.createContext({
    window: windowObj,
    document,
    console,
    setTimeout(fn) { timers.push(fn); return timers.length; },
    clearTimeout() {},
    setInterval() { return 1; },
    clearInterval() {},
    requestAnimationFrame() { return 1; },
    cancelAnimationFrame() {},
    acquireVsCodeApi() {
      return {
        postMessage(m) { posted.push(m); },
        getState() { return savedState; },
        setState(s) { savedState = s; },
      };
    },
    WeakMap,
    Map,
    Set,
    Date,
    Math,
    JSON,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    Intl,
  });

  vm.runInContext(GHOST_SRC, ctx, { filename: 'ghost.js' });
  vm.runInContext(PANEL_SRC, ctx, { filename: 'panel.js' });

  return { window: windowObj, document, posted, byId };
}

function send(env, msg) {
  env.window.postMessage(msg);
}

// 1. Handshake + fitTask / details-closed regression
{
  const env = createDomHarness();
  assert.ok(env.posted.some((m) => m.type === 'ready'), 'panel posts ready on load');

  send(env, { type: 'host', name: 'vscode', mcp: '127.0.0.1:41234', hasApiKey: false, ghostMode: 'line', features: { compact: true, reveal: true }, version: '0.13.0' });
  assert.ok(env.document.documentElement.classList.contains('docked'), 'enters docked mode');
  assert.ok(env.document.documentElement.classList.contains('details-closed'), 'details-closed before stats arrive');

  const task = env.document.getElementById('task');
  task.scrollHeight = 110; // simulate stretched height while details-closed
  // Now stats arrive -> details opens -> task inline height must stay cleared (not stuck at 110px!)
  send(env, {
    type: 'stats',
    today: { sessions: 1, finished: 1, stopped: 0, steps: 2, skippedSteps: 0, chars: 120, lines: 5, mistakes: 4, activeSeconds: 60, accuracy: 97 },
    week: { sessions: 3, finished: 3, stopped: 0, steps: 8, skippedSteps: 0, chars: 500, lines: 22, mistakes: 20, activeSeconds: 240, accuracy: 96 },
    daily: [
      { day: '2026-12-01', chars: 0, accuracy: null },
      { day: '2026-12-02', chars: 80, accuracy: 95 },
      { day: '2026-12-03', chars: 0, accuracy: null },
      { day: '2026-12-04', chars: 150, accuracy: 92 },
      { day: '2026-12-05', chars: 150, accuracy: 98 },
      { day: '2026-12-06', chars: 120, accuracy: 97 },
      { day: '2026-12-07', chars: 0, accuracy: null },
    ],
    streak: 3,
  });
  assert.strictEqual(env.document.documentElement.classList.contains('details-closed'), false, 'details opens when stats arrive');
  assert.strictEqual(task.style.height, '', 'empty task box inline height resets cleanly instead of staying stretched');

  // 2. 7-day sparkline rendered inside stats
  const statsHtml = env.document.getElementById('stats').innerHTML;
  const barCount = (statsHtml.match(/class="spark-bar/g) || []).length;
  assert.strictEqual(barCount, 7, '7-day sparkline renders 7 bars');
  assert.ok(statsHtml.includes('spark-bar zero today'), 'today zero-char bar gets .zero and .today classes');
}

// 3. i18n switching (EN <-> TR) via select and via skins message
{
  const env = createDomHarness();
  send(env, { type: 'host', name: 'vscode', mcp: null, hasApiKey: false, ghostMode: 'line', features: { compact: true } });

  const selLang = env.document.getElementById('selLang');
  selLang.value = 'tr';
  selLang.dispatchEvent({ type: 'change', target: selLang });

  assert.strictEqual(env.document.getElementById('tab-look').textContent, 'Görünüm', 'tab localized to Turkish');
  assert.strictEqual(env.document.getElementById('lblSky').textContent, 'ARKA PLAN SAHNESİ', 'sky section localized to Turkish');
  assert.ok(env.posted.some((m) => m.type === 'setLang' && m.id === 'tr'), 'emits setLang tr');

  // Switch back to English via skins message
  send(env, { type: 'skins', skins: [], selected: 'classic', theme: 'auto', sky: 'oled', lang: 'en' });
  assert.strictEqual(env.document.getElementById('tab-look').textContent, 'Look', 'skins.lang restores English');
  assert.strictEqual(env.document.documentElement.lang, 'en');
}

// 4. Recall run comparison deltas on completion card
{
  const env = createDomHarness();
  send(env, { type: 'host', name: 'vscode', mcp: '127.0.0.1:40000', hasApiKey: false, features: { compact: true } });
  send(env, {
    type: 'state',
    phase: 'finished',
    summary: 'Sort leaderboard',
    steps: [
      { kind: 'type', file: 'a.js', title: 'Step 1', explanation: '', code: 'a();', done: true, skipped: false },
      { kind: 'type', file: 'a.js', title: 'Step 2', explanation: '', code: 'b();', done: true, skipped: false },
    ],
    stepIdx: 1,
    result: {
      secs: 45,
      errors: 2,
      skipped: 0,
      wpm: 56,
      prev: { secs: 60, errors: 5, wpm: 44 },
    },
  });
  const html = env.document.getElementById('session').innerHTML;
  assert.ok(html.includes('done-deltas'), 'renders recall delta strip');
  assert.ok(html.includes('▲ +12 WPM'), 'shows WPM gain');
  assert.ok(html.includes('▼ -3 mistakes'), 'shows mistakes reduction');
  assert.ok(html.includes('▼ -15s'), 'shows time improvement');
}

// 5. ALL STEPS click-to-preview without disturbing active step + XSS escaping
{
  const env = createDomHarness();
  send(env, { type: 'host', name: 'vscode', mcp: '127.0.0.1:40000', hasApiKey: false, features: { compact: true } });
  send(env, {
    type: 'state',
    phase: 'in_progress',
    summary: 'XSS <script>alert(1)</script>',
    stepIdx: 0,
    progress: 0,
    steps: [
      { kind: 'type', file: 'a.js', title: 'First <b>step</b>', explanation: 'Safe?', code: 'const x = 1;', done: false, skipped: false },
      { kind: 'type', file: 'b.js', title: 'Second step', explanation: 'Preview <img src=x onerror=alert(1)>', code: 'return x + 2;', done: false, skipped: false },
    ],
  });

  const sessionHtml = env.document.getElementById('session').innerHTML;
  assert.ok(!sessionHtml.includes('<script>alert(1)</script>'), 'script tag is escaped in summary');
  assert.ok(!sessionHtml.includes('<b>step</b>'), 'HTML tags in step title are escaped');

  // Click step index 1 in ALL STEPS to preview it
  const btn = { dataset: { a: 'previewStep', idx: '1' }, disabled: false, closest(s) { return s === '[data-a]' ? this : null; } };
  env.document.dispatchClick(btn);
  const stepListHtml = env.document.getElementById('stepList').innerHTML;
  assert.ok(stepListHtml.includes('step-preview'), 'clicking step opens preview drawer');
  assert.ok(stepListHtml.includes('return x + 2;'), 'preview shows step code');
  assert.ok(!stepListHtml.includes('<img src=x'), 'XSS payload in preview explanation is escaped');

  // Clicking again closes the preview
  env.document.dispatchClick(btn);
  assert.ok(!env.document.getElementById('stepList').innerHTML.includes('step-preview'), 'second click closes preview');
}

// 6. Smart model fallback when default claude-sonnet-5-5 is absent from key's model list
{
  const env = createDomHarness();
  send(env, { type: 'host', name: 'vscode', mcp: null, hasApiKey: true, model: 'claude-sonnet-5-5', effort: '', features: { compact: true } });
  send(env, {
    type: 'models',
    models: [
      { id: 'claude-opus-4-6', name: 'Claude Opus 4.6', efforts: ['low', 'high'] },
      { id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6', efforts: ['low', 'medium', 'high'] },
    ],
  });
  assert.ok(env.posted.some((m) => m.type === 'setModel' && m.id === 'claude-sonnet-4-6'), 'auto-falls back to newest available Sonnet model');
}

// 7. Replay conflict banner details & confirmed git reset button
{
  const env = createDomHarness();
  send(env, { type: 'host', name: 'vscode', mcp: '127.0.0.1:40000', hasApiKey: false, features: { compact: true } });
  send(env, {
    type: 'error',
    message: 'This plan doesn\'t fit the files any more (anchor not found).',
    details: ['anchor not found in app.js', 'code to delete not found in utils.js'],
    replayFix: { id: 'plan-42', files: ['app.js', 'utils.js'], canGitReset: true },
  });
  const bannerHtml = env.document.getElementById('banner').innerHTML;
  assert.ok(bannerHtml.includes('banner-details'), 'renders conflict details list');
  assert.ok(bannerHtml.includes('data-a="replayReset"'), 'renders Reset files & retry button');
  assert.ok(bannerHtml.includes('app.js, utils.js'), 'lists affected files');

  const resetBtn = { dataset: { a: 'replayReset', id: 'plan-42' }, disabled: false, closest(s) { return s === '[data-a]' ? this : null; } };
  env.document.dispatchClick(resetBtn);
  assert.ok(env.posted.some((m) => m.type === 'replayReset' && m.id === 'plan-42'), 'clicking reset posts replayReset with plan id');
}

// 8. Check for updates: button posts checkUpdates, update message fills status, openUpdate posts url
{
  const env = createDomHarness();
  send(env, { type: 'host', name: 'vscode', mcp: null, hasApiKey: false, features: { compact: true }, version: '0.14.1' });
  const checkBtn = env.document.getElementById('btnCheckUpdates');
  assert.ok(checkBtn, 'settings foot has Check for updates');
  env.document.dispatchClick({ dataset: { a: 'checkUpdates' }, disabled: false, closest(s) { return s === '[data-a]' ? this : null; } });
  assert.ok(env.posted.some((m) => m.type === 'checkUpdates'), 'click posts checkUpdates');
  assert.strictEqual(env.document.getElementById('updateState').textContent, 'Checking…');

  send(env, {
    type: 'update',
    status: 'installing',
    current: '0.14.1',
    latest: '0.15.0',
    url: 'https://github.com/Ozcanserifoglu/ghost-coder/releases/tag/v0.15.0',
  });
  assert.ok(env.document.getElementById('updateState').textContent.includes('0.15.0'), 'shows installing version');
  assert.strictEqual(env.document.getElementById('btnOpenUpdate').hidden, true, 'Open release hidden while installing');

  send(env, {
    type: 'update',
    status: 'installed',
    current: '0.14.1',
    latest: '0.15.0',
    url: 'https://github.com/Ozcanserifoglu/ghost-coder/releases/tag/v0.15.0',
  });
  assert.ok(/reload/i.test(env.document.getElementById('updateState').textContent), 'shows reload hint after install');
  assert.strictEqual(env.document.getElementById('btnOpenUpdate').hidden, false, 'Open release visible after install');

  env.document.dispatchClick({ dataset: { a: 'openUpdate' }, disabled: false, closest(s) { return s === '[data-a]' ? this : null; } });
  assert.ok(env.posted.some((m) => m.type === 'openUpdate' && /releases\/tag\/v0\.15\.0/.test(m.url)), 'openUpdate posts release url');
}

// 9. Previous step button visibility and Resume stopped session / history plan buttons
{
  const env = createDomHarness();
  send(env, { type: 'host', name: 'vscode', mcp: '127.0.0.1:40000', hasApiKey: false, features: { compact: true } });
  send(env, {
    type: 'state',
    phase: 'in_progress',
    stepIdx: 0,
    steps: [
      { kind: 'type', file: 'a.js', title: 'S1', explanation: '', code: 'a();', done: false, skipped: false },
      { kind: 'type', file: 'a.js', title: 'S2', explanation: '', code: 'b();', done: false, skipped: false },
    ],
  });
  assert.strictEqual(env.document.getElementById('btnPrev').hidden, true, 'btnPrev hidden on step 0');

  send(env, {
    type: 'state',
    phase: 'in_progress',
    stepIdx: 1,
    steps: [
      { kind: 'type', file: 'a.js', title: 'S1', explanation: '', code: 'a();', done: true, skipped: false },
      { kind: 'type', file: 'a.js', title: 'S2', explanation: '', code: 'b();', done: false, skipped: false },
    ],
  });
  assert.strictEqual(env.document.getElementById('btnPrev').hidden, false, 'btnPrev visible on step 1');
  const prevBtn = { dataset: { a: 'prev' }, disabled: false, closest(s) { return s === '[data-a]' ? this : null; } };
  env.document.dispatchClick(prevBtn);
  assert.ok(env.posted.some((m) => m.type === 'prev'), 'clicking btnPrev posts prev');

  send(env, {
    type: 'state',
    phase: 'stopped',
    canResume: true,
    stepIdx: 1,
    steps: [
      { kind: 'type', file: 'a.js', title: 'S1', explanation: '', code: 'a();', done: true, skipped: false },
      { kind: 'type', file: 'a.js', title: 'S2', explanation: '', code: 'b();', done: false, skipped: false },
    ],
  });
  const sessHtml = env.document.getElementById('session').innerHTML;
  assert.ok(sessHtml.includes('data-a="resume"') && sessHtml.includes('Resume · Step 2/2'), 'shows Resume button on stopped session');

  send(env, {
    type: 'history',
    plans: [{ id: 'p9', at: Date.now(), task: 'Stopped plan', summary: 's', agent: 'claude-code', outcome: 'stopped', steps: 5, done: 3, runs: 0, project: 'app', here: true }],
  });
  const histHtml = env.document.getElementById('historyList').innerHTML;
  assert.ok(histHtml.includes('data-a="resumePlan"') && histHtml.includes('data-id="p9"'), 'shows Resume pill for stopped plan in history');
  const resumePlanBtn = { dataset: { a: 'resumePlan', id: 'p9' }, disabled: false, closest(s) { return s === '[data-a]' ? this : null; } };
  env.document.dispatchClick(resumePlanBtn);
  assert.ok(env.posted.some((m) => m.type === 'resumePlan' && m.id === 'p9'), 'clicking Resume pill posts resumePlan');

  // 10. Tab autocomplete setting in Editor settings tab
  send(env, { type: 'host', name: 'vscode', mcp: null, hasApiKey: false, ghostMode: 'line', tabAccept: 'word', features: { compact: true } });
  const tabSeg = env.document.getElementById('tabAcceptSeg');
  assert.ok(tabSeg, 'tabAcceptSeg exists in Editor settings');
  const tabWordBtn = { dataset: { a: 'tabAccept', mode: 'word' }, disabled: false, closest(s) { return s === '[data-a]' ? this : null; } };
  env.document.dispatchClick(tabWordBtn);
  assert.ok(env.posted.some((m) => m.type === 'setTabAccept' && m.mode === 'word'), 'clicking tabAccept posts setTabAccept');

  // 11. Explain this line: the answer survives a redraw of the step, is escaped, and goes with the step
  const click = (a) => env.document.dispatchClick({ dataset: { a }, disabled: false, closest(s) { return s === '[data-a]' ? this : null; } });
  const el = (id) => env.document.getElementById(id);
  const running = (stepIdx, progress) => send(env, {
    type: 'state', phase: 'in_progress', stepIdx, progress,
    steps: [
      { kind: 'type', file: 'a.js', title: 'S1', explanation: '', code: 'a();', done: stepIdx > 0, skipped: false },
      { kind: 'type', file: 'a.js', title: 'S2', explanation: '', code: 'b();', done: false, skipped: false },
    ],
  });
  running(0, 0);
  assert.ok(el('session').innerHTML.includes('data-a="explainLine"'));
  click('explainLine');
  assert.ok(env.posted.some((m) => m.type === 'explainLine'));
  send(env, { type: 'lineExplanation', stepIdx: 0, line: 'a();', status: 'ready', text: 'Calls <b>a</b>.' });
  running(0, 1);
  assert.ok(el('lineExplain').innerHTML.includes('Calls &lt;b&gt;a&lt;/b&gt;.'), el('lineExplain').innerHTML);
  running(1, 0);
  assert.strictEqual(el('lineExplain').innerHTML, '', 'the next step starts without it');
  send(env, { type: 'lineExplanation', stepIdx: 0, line: 'a();', status: 'ready', text: 'late' });
  assert.strictEqual(el('lineExplain').innerHTML, '', 'a late answer is dropped');

  // 12. A new version: a banner that installs only on a click
  send(env, { type: 'host', name: 'visualstudio', mcp: null, hasApiKey: false, autoUpdate: true, features: {} });
  assert.strictEqual(el('rowAutoUpdate').hidden, false);
  assert.strictEqual(el('chkAutoUpdate').checked, true);
  send(env, { type: 'update', status: 'available', current: '0.1.0', latest: '0.2.0', canInstall: true });
  assert.ok(el('banner').innerHTML.includes('data-a="installUpdate"'), el('banner').innerHTML);
  assert.ok(!env.posted.some((m) => m.type === 'installUpdate'), 'nothing installs by itself');
  click('installUpdate');
  assert.ok(env.posted.some((m) => m.type === 'installUpdate'));
  assert.ok(!el('banner').innerHTML.includes('installUpdate'), 'not twice');

  // 13. A command to run: shown for copying, never as something the panel runs
  const command = (features) => {
    send(env, { type: 'host', name: 'vscode', mcp: null, hasApiKey: false, shareMistakes: true, features });
    send(env, { type: 'state', phase: 'in_progress', stepIdx: 0, progress: 0,
      steps: [{ kind: 'run', file: null, title: 'Test it', explanation: '', code: 'npm test && echo "<ok>"', done: false, skipped: false }] });
    return el('session').innerHTML;
  };
  assert.ok(!command({}).includes('data-a="openTerminal"'), 'only when the host has one');
  const run = command({ terminal: true, planFiles: true });
  assert.ok(run.includes('npm test &amp;&amp; echo &quot;&lt;ok&gt;&quot;'), run);
  for (const a of ['copyPath', 'openTerminal', 'check']) assert.ok(run.includes(`data-a="${a}"`), a);
  send(env, { type: 'copied', ok: true });
  assert.strictEqual(el('copyTip').textContent.trim(), 'Copied');
  send(env, { type: 'copied', ok: false });
  assert.strictEqual(el('copyTip').textContent, "Couldn't copy");

  // 14. Mistyped lines: listed and escaped, practised only when nothing is running
  send(env, { type: 'mistakes', total: 12, lines: [{ line: 'if (a < b) go();', file: 'app.js', count: 4 }] });
  assert.ok(el('mistakeList').innerHTML.includes('if (a &lt; b) go();') && el('mistakeList').innerHTML.includes('12'), el('mistakeList').innerHTML);
  assert.ok(/data-a="practice"[^>]* disabled/.test(el('mistakeList').innerHTML), 'not during a session');
  send(env, { type: 'state', phase: 'idle' });
  assert.ok(!/data-a="practice"[^>]* disabled/.test(el('mistakeList').innerHTML));
  click('practice');
  click('clearMistakes');
  assert.ok(env.posted.some((m) => m.type === 'practice') && env.posted.some((m) => m.type === 'clearMistakes'));
  send(env, { type: 'mistakes', total: 0, lines: [] });
  assert.strictEqual(el('mistakeList').innerHTML, '');
  assert.strictEqual(el('rowShareMistakes').hidden, false);
  assert.strictEqual(el('chkShareMistakes').checked, true);
  assert.strictEqual(el('rowEditorGuide').hidden, true, 'only when the host sent it');

  // 15. Plan files: Share says which plan it is for, and both are only there when the host can do it
  const plans = [{ id: 'p1', task: 'Sort "it"', at: 1, agent: 'api', outcome: 'finished', done: 1, total: 1, here: true, runs: 1 }];
  send(env, { type: 'history', plans });
  assert.ok(el('historyList').innerHTML.includes('aria-label="Share: Sort &quot;it&quot;"'), el('historyList').innerHTML);
  env.document.dispatchClick({ dataset: { a: 'sharePlan', id: 'p1' }, disabled: false, closest(s) { return s === '[data-a]' ? this : null; } });
  assert.deepStrictEqual(env.posted.filter((m) => m.type === 'sharePlan').map((m) => m.id), ['p1']);
  click('openPlanFile');
  assert.ok(env.posted.some((m) => m.type === 'openPlanFile'));
  send(env, { type: 'host', name: 'vscode', mcp: null, hasApiKey: false, features: {} });
  assert.ok(!/sharePlan|openPlanFile/.test(el('historyList').innerHTML));
}

console.log('Panel UI & protocol tests passed ✓');
