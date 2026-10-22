'use strict';
// Ghost Coder panel. Runs unchanged in a VS Code webview and in a Visual Studio WebView2;
// talks to the editor with the messages in PROTOCOL.md. No dependencies.

/* All UI text in one place: a translation is one more table. */
const STRINGS = {
  title: 'GHOST CODER',
  settingsTitle: (v) => (v ? `SETTINGS · v${v}` : 'SETTINGS'),
  back: 'Back',
  tabs: { look: 'Look', agents: 'Agents', editor: 'Editor' },
  themeSection: 'THEME',
  themeNames: { oled: 'OLED black', cyberpunk: 'Cyberpunk', light: 'Light', voltage: 'Voltage', paper: 'Paper', aurora: 'Aurora', sakura: 'Sakura', lofi: 'Lofi desk', auto: 'Match editor' },
  settingsFoot: 'Your own skins go in ~/.ghost-coder/skins',
  close: 'Close',
  details: 'Details',
  stepOf: (i, n, kind) => `Step ${i} of ${n} · ${kind}`,
  hint: { line: 'Hint: rest of the line', word: 'Hint: next word', off: 'Hint: off (mistakes only)' },
  hintShort: { line: 'line', word: 'word', off: 'off' },
  hintPick: { line: 'Full line', word: 'Next word', off: 'Mistakes only' },
  skip: { type: 'Type this step for me', delete_code: 'Delete it for me', create_file: 'Create it for me', delete_file: 'Skip without deleting' },
  stop: 'Stop session',
  settings: 'Settings',
  kind: { type: 'Type', delete_code: 'Delete code', create_file: 'Create file', delete_file: 'Delete file' },
  phase: {
    idle: 'Ready, waiting for a plan',
    preparing: 'Preparing the solution…',
    finished: 'All steps finished. Nice work!',
    stopped: 'Session stopped',
  },
  doneTitle: 'Plan complete',
  doneTime: 'time',
  doneMistakes: 'mistakes',
  doneSteps: 'typed',
  typeHelp: 'Type the code shown below into the editor.',
  deleteHelp: 'Delete the code marked in red in the editor.',
  createHelp: 'Create this empty file (missing folders are created when you type the full path):',
  deleteFileHelp: 'Delete this file:',
  wrongPlace: 'Something outside the marked code changed. Undo it with Ctrl+Z.',
  backToEditor: 'Back to editor',
  hideCode: 'Hide code',
  showCode: 'Show code',
  copyPath: 'Copy path',
  reveal: 'Reveal in file tree',
  doneCreated: 'Done, created',
  doneDeleted: 'Done, deleted',
  allSteps: (n) => `ALL STEPS · ${n}`,
  ctrlEnter: 'Ctrl+Enter',
  taskPlaceholder: 'What do you want to do?',
  generate: 'Generate plan',
  cancel: 'Cancel',
  editorSection: 'EDITOR',
  conflicting: 'Turn off IntelliSense, inline suggestions and auto brackets while a session runs',
  openOnStartup: 'Open Ghost Coder when the editor starts',
  alwaysOnTop: 'Keep the widget above other apps',
  recallMode: 'Recall mode: hints fade each time you start a recent plan again',
  saveAfterEveryLine: 'Save the file after every correctly typed line',
  why: 'Why this step?',
  model: 'Model',
  modelNeedsKey: 'Add your API key to choose',
  modelsLoading: 'Loading…',
  modelsFailed: (m) => `Couldn't load: ${m}`,
  keyHelp: 'The key is for Generate plan and works with Claude. Using Codex, Gemini or Antigravity? Connect it under Agents and ask it from its terminal, no key needed.',
  modelHelp: 'Agents like Claude Code keep using their own model.',
  effortAuto: 'Automatic effort',
  effortNames: { low: 'Low effort', medium: 'Medium effort', high: 'High effort', xhigh: 'Extra high effort', max: 'Max effort' },
  whyMore: 'More',
  whyLess: 'Less',
  recallRun: (n) => `Recall · run ${n}`,
  apiKey: 'ANTHROPIC API KEY',
  keySet: 'set',
  keyNotSet: 'not set',
  save: 'Save',
  keyPlaceholder: 'sk-ant-…',
  mcpOff: 'MCP · not running',
  mcp: (e) => `MCP · ${e}`,
  dismiss: 'Dismiss',
  ghost: 'Ghost',
  ghostSection: 'GHOST\'S SKIN',
  yours: 'yours',
  yourOwn: 'Your own…',
  yourOwnHint: 'Open the skins folder: drop a .txt there (see README.md)',
  skinError: (e) => `This skin can't be used: ${e}`,
  today: 'TODAY',
  week: '7 DAYS',
  chars: 'chars',
  statsSub: (t) => (t.accuracy == null ? 'nothing typed yet' : `${t.accuracy}% accuracy · ${fmtDuration(t.activeSeconds)} active`),
  streak: (n) => (n ? `${n}-day streak` : 'No streak yet'),
  weekFoot: (w) => `${fmtNum(w.lines)} line${w.lines === 1 ? '' : 's'} · ${fmtNum(w.sessions)} session${w.sessions === 1 ? '' : 's'}`,
  agentsSection: 'AGENTS',
  agentsHelp: 'Lets the agent hand its plans to Ghost Coder. Restart the agent after a change.',
  historySection: 'RECENT PLANS',
  again: 'Again',
  againHelp: 'Start this plan again from the first step (undo its changes first, e.g. with git)',
  historyMeta: (p, agent, when) => `${[agent, p.project, `${p.done}/${p.steps} steps`, p.runs > 1 ? `${p.runs} runs` : '', when].filter(Boolean).join(' · ')}`,
  usageSection: 'PLAN LIMITS',
  usageWindow: { session: 'Session', week: 'Week' },
  usageResets: (when) => `resets ${when}`,
  usageUnavailable: 'no limits to show',
  usageWarning: (name, win, used, when) => `${name}: ${win === 'session' ? 'session' : 'weekly'} limit ${used}% used${when ? ` · resets ${when}` : ''}.`,
  usageIdle: (names) => `No use yet: ${names.join(', ')}`, // model groups at 0 % share one line
  agentState: { connected: 'Connected', off: 'Not connected', different: 'Has another ghost-coder server', missing: 'Not found' },
  connect: 'Connect',
  disconnect: 'Disconnect',
  replace: 'Replace',
  working: 'Working…',
  connectedTo: (a) => `Connected: ${a}`,
  planBy: (a) => `Plan by ${a}`,
  // MCP clientInfo names → display names ("mcp": an agent that did not name itself). Others are shown as sent.
  agentNames: {
    mcp: 'your agent',
    'claude-code': 'Claude Code',
    'codex-mcp-client': 'Codex',
    'gemini-cli-mcp-client': 'Gemini CLI',
  },
};

const ICONS = {
  skip: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M3 2.5l8 5.5-8 5.5z" stroke-linejoin="round"/><path d="M13.5 2.5v11"/></svg>',
  stop: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="3" y="3" width="10" height="10" rx="1.5"/></svg>',
  chevron: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6l4 4 4-4"/></svg>',
  close: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>',
  gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
};

/* ---------------------------------------------------------------- host ---- */

const host = (() => {
  const listenWindow = (fn) => window.addEventListener('message', (e) => fn(e.data));
  if (typeof acquireVsCodeApi === 'function') {
    const api = acquireVsCodeApi();
    return { post: (m) => api.postMessage(m), getState: () => api.getState() || {}, setState: (s) => api.setState(s), listen: listenWindow };
  }
  if (window.chrome && window.chrome.webview) {
    let saved = {};
    const wv = window.chrome.webview;
    return { post: (m) => wv.postMessage(m), getState: () => saved, setState: (s) => { saved = s; }, listen: (fn) => wv.addEventListener('message', (e) => fn(e.data)) };
  }
  // Opened directly in a browser (design preview): log what would be sent.
  let saved = {};
  return { post: (m) => console.log('[panel → editor]', m), getState: () => saved, setState: (s) => { saved = s; }, listen: listenWindow };
})();

/* --------------------------------------------------------------- state ---- */

let hostInfo = { name: '', mcp: null, hasApiKey: false, disableConflicting: true, features: {} };
let modelList = null; // the "models" message: [{ id, name, efforts }], null until it arrives
let modelsError = '';
let modelsAsked = false;
let modelSig = '';
let state = { phase: 'idle', steps: [], stepIdx: 0, ghostMode: 'line', progress: 0, error: false, wrongPlace: false };
// detailsOpen: null until the user toggles it (then open by default only in a docked view, where there is room).
const ui = Object.assign({ settingsOpen: false, hideCode: false, detailsOpen: null, task: '' }, host.getState());
ui.settingsOpen = false; // a (re)opened panel always starts on the main view
let errorMessage = null;
let usageNotice = null; // a plan limit nearly reached (yellow banner below an error)
const USAGE_WARN_AT = 90; // % of a window
let stats = null; // last "stats" message; the section stays hidden until one arrives
let agents = null; // last "agents" message; hosts that can't connect agents never send one, so it stays hidden
let usage = null; // last "usage" message (the connected agents' plan limits)
let historyMsg = null; // last "history" message (recent plans)

function saveUi() { host.setState(ui); }

/* ------------------------------------------------------------- helpers ---- */

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const fmtNum = (n) => String(Math.max(0, Math.floor(n || 0))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

function fmtDuration(secs) {
  const s = Math.max(0, Math.round(secs || 0));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

/* Plan code carries its absolute file indentation; drop the common part for the narrow panel.
   Returns the text and how many characters were removed before each original index. */
function dedent(code) {
  const lines = String(code || '').split('\n');
  let common = Infinity;
  for (const l of lines) {
    if (!l.trim()) continue;
    common = Math.min(common, l.match(/^[ \t]*/)[0].length);
  }
  if (!isFinite(common) || common === 0) return { text: lines.join('\n'), map: (i) => i };
  // Per line: where it starts in the original, and how many characters earlier lines lost
  // (a blank line shorter than the common indent loses only its own length).
  const starts = [];
  const removedBefore = [];
  let pos = 0;
  let removed = 0;
  const out = lines.map((l) => {
    starts.push(pos);
    removedBefore.push(removed);
    const cut = Math.min(common, l.length);
    pos += l.length + 1;
    removed += cut;
    return l.slice(cut);
  });
  // Original index -> index in the dedented text.
  const map = (i) => {
    let line = 0;
    while (line + 1 < starts.length && starts[line + 1] <= i) line++;
    const col = i - starts[line];
    return i - removedBefore[line] - Math.min(col, common, lines[line].length);
  };
  return { text: out.join('\n'), map };
}

/* Typed part in green, the next character highlighted (red on a mistake), the rest dimmed. */
function typedCodeHtml(code, progress, error) {
  const { text, map } = dedent(code);
  let k = map(Math.min(progress || 0, code.length));
  let n = k;
  while (n < text.length && /\s/.test(text[n])) n++;
  const next = n < text.length ? `<span class="next${error ? ' err' : ''}">${esc(text[n])}</span>` : '';
  return `<span class="typed">${esc(text.slice(0, k))}</span>${esc(text.slice(k, n))}${next}<span class="rest">${esc(text.slice(n + 1))}</span>`;
}

function percent() {
  const total = state.steps.length;
  if (state.phase === 'finished') return 100;
  if (state.phase !== 'in_progress' || !total) return null;
  return Math.floor((state.stepIdx / total) * 100);
}

/* ------------------------------------------------------------ skeleton ---- */

// The panel's colour themes (panel.css: html[data-theme]); each has its own sky scene (ghost.js, sky()).
const THEMES = [
  { id: 'oled', dot: '#a1a1aa' },
  { id: 'cyberpunk', dot: '#00e5ff' },
  { id: 'light', dot: '#fbbf24' },
  { id: 'voltage', dot: 'linear-gradient(135deg, #fcee0c 50%, #03d8f3 50%)' },
  { id: 'paper', dot: '#e8b98a' },
  { id: 'aurora', dot: '#34d399' },
  { id: 'sakura', dot: '#f9a8d4' },
  { id: 'lofi', dot: '#c4b5fd' },
  { id: 'auto', dot: 'linear-gradient(135deg, #18181b 50%, #f4f4f5 50%)' },
];
// A light theme gives every ghost a thin outline (its white body would disappear on the page).
const OUTLINES = { light: '#a1a1aa', paper: '#b9b2a2' };

const root = document.getElementById('root');
root.innerHTML = `
  <div id="banner"></div>
  <div class="header">
    <span class="title" id="title">${esc(STRINGS.title)}</span>
    <div class="icons">
      <button class="icon" data-a="skip" id="btnSkip" hidden>${ICONS.skip}</button>
      <button class="icon" data-a="stop" id="btnStop" title="${esc(STRINGS.stop)}" hidden>${ICONS.stop}</button>
      <button class="icon chevron" data-a="details" id="btnDetails" title="${esc(STRINGS.details)}">${ICONS.chevron}</button>
      <button class="icon" data-a="settings" id="btnSettings" title="${esc(STRINGS.settings)}">${ICONS.gear}</button>
      <button class="icon" data-a="settings" id="btnBack" title="${esc(STRINGS.back)}" hidden>${ICONS.close}</button>
      <button class="icon" data-a="closeWindow" id="btnClose" title="${esc(STRINGS.close)}" hidden>${ICONS.close}</button>
    </div>
  </div>
  <div id="mainView">
    <div class="hero">
      <canvas class="scene" id="scene"></canvas>
      <div class="pct empty" id="pct">0<small>%</small></div>
      <div class="sky" id="sky"></div>
    </div>
    <div class="bar"><div id="bar"></div></div>
    <div class="line" id="line"></div>
    <div class="seg" id="hintSeg">
      ${['line', 'word', 'off'].map((m) => `<button data-a="ghostMode" data-mode="${m}" title="${esc(STRINGS.hint[m])}">${esc(STRINGS.hintPick[m])}</button>`).join('')}
    </div>
    <section id="session"></section>
    <section id="taskBox">
      <textarea id="task" rows="1" placeholder="${esc(STRINGS.taskPlaceholder)}"></textarea>
      <button class="primary" id="btnGenerate" data-a="generate">${esc(STRINGS.generate)}</button>
    </section>
    <section id="details" hidden>
      <div id="stats"></div>
      <div id="stepList"></div>
      <div id="historyList"></div>
    </section>
  </div>
  <section id="usage" hidden></section>
  <div id="settingsView" hidden>
    <div class="header side-head" id="sideHead">
      <span class="title" id="sideTitle"></span>
      <div class="icons"><button class="icon" data-a="settings" title="${esc(STRINGS.close)}">${ICONS.close}</button></div>
    </div>
    <div class="tabs">
      ${['look', 'agents', 'editor'].map((t) => `<button class="tab" data-a="tab" data-tab="${t}" id="tab-${t}">${esc(STRINGS.tabs[t])}</button>`).join('')}
    </div>
    <div class="settings-body" id="settingsBody">
      <div class="pane" id="pane-look">
        <span class="label">${esc(STRINGS.themeSection)}</span>
        <div class="chips" id="themes"></div>
        <span class="label">${esc(STRINGS.ghostSection)}</span>
        <div class="skins" id="skins"></div>
      </div>
      <div class="pane" id="pane-agents">
        <span class="label">${esc(STRINGS.agentsSection)}</span>
        <div class="agents" id="agents"></div>
        <div class="agents-help">${esc(STRINGS.agentsHelp)}</div>
      </div>
      <div class="pane" id="pane-editor">
        <div class="row"><span class="label">${esc(STRINGS.apiKey)}</span><span class="dim" id="keyState" style="font-size:9px"></span></div>
        <div class="keyrow">
          <input type="password" id="apiKey" placeholder="${esc(STRINGS.keyPlaceholder)}" autocomplete="off" spellcheck="false">
          <button class="link" data-a="saveKey">${esc(STRINGS.save)}</button>
        </div>
        <div class="agents-help">${esc(STRINGS.keyHelp)}</div>
        <div id="modelBox" hidden>
          <div class="row"><span class="label">${esc(STRINGS.model)}</span><span class="dim" id="modelState" style="font-size:9px"></span></div>
          <div class="pickrow"><select id="selModel"></select><select id="selEffort"></select></div>
          <div class="agents-help">${esc(STRINGS.modelHelp)}</div>
        </div>
        <span class="label">${esc(STRINGS.editorSection)}</span>
        <label class="check"><input type="checkbox" id="chkConflicting"><span>${esc(STRINGS.conflicting)}</span></label>
        <label class="check"><input type="checkbox" id="chkSaveAfterLine"><span>${esc(STRINGS.saveAfterEveryLine)}</span></label>
        <label class="check" id="rowStartup" hidden><input type="checkbox" id="chkStartup"><span>${esc(STRINGS.openOnStartup)}</span></label>
        <label class="check" id="rowRecall" hidden><input type="checkbox" id="chkRecall"><span>${esc(STRINGS.recallMode)}</span></label>
        <label class="check" id="rowOnTop" hidden><input type="checkbox" id="chkOnTop"><span>${esc(STRINGS.alwaysOnTop)}</span></label>
      </div>
    </div>
    <div class="settings-foot">${esc(STRINGS.settingsFoot)}</div>
  </div>
  <div class="footer" id="footer"><span id="mcp" class="ellipsis"></span><span id="hintMode"></span></div>`;

const $ = (id) => document.getElementById(id);
$('task').value = ui.task || '';

/* --------------------------------------------------------------- ghost ---- */

// The theme's scene fills the whole hero row, behind the big number; the mascot (ghost.js) walks left and right
// across the sky next to the number, in front of the scene.
const ghostCanvas = document.createElement('canvas');
ghostCanvas.className = 'ghost';
ghostCanvas.title = STRINGS.ghost;
$('sky').append(ghostCanvas);
const ghost = typeof Ghost !== 'undefined' ? Ghost.mount(ghostCanvas, 2, null, { wander: true }) : null;
const scene = typeof Ghost !== 'undefined' ? Ghost.mountSky($('scene'), 2) : null;
ghostCanvas.addEventListener('click', () => { if (ghost) ghost.poke(); });

/* -------------------------------------------------------------- themes ---- */

// The chosen theme comes with the "skins" message (settings.json, shared by all editors). The last one is kept in
// the panel's own state too, so a reopened panel starts in it instead of flashing the default.
let theme = 'oled';

// "Match editor" follows the editor's light or dark colours (VS Code puts vscode-light / vscode-dark on the body, other
// hosts don't: the chip is hidden there). Any other theme stays as picked, whatever the editor does.
const editorColors = () => ['vscode-light', 'vscode-dark', 'vscode-high-contrast', 'vscode-high-contrast-light']
  .find((c) => document.body.classList.contains(c)) || null;
const resolveTheme = (id) => (id === 'auto' ? (/light/.test(editorColors() || '') ? 'light' : 'oled') : id);
if (typeof MutationObserver === 'function') {
  new MutationObserver(() => { if (theme === 'auto') applyTheme('auto'); }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
}

function applyTheme(id) {
  theme = THEMES.some((t) => t.id === id) ? id : 'oled';
  const shown = resolveTheme(theme);
  document.documentElement.dataset.theme = shown;
  if (scene) scene.setTheme(shown);
  if (typeof Ghost !== 'undefined') Ghost.setOutline(OUTLINES[shown] || null);
  if (ui.theme !== theme) { ui.theme = theme; saveUi(); }
  renderThemes();
}

function renderThemes() {
  $('themes').innerHTML = THEMES.filter((t) => t.id !== 'auto' || editorColors()).map((t) => `<button class="chip${t.id === theme ? ' on' : ''}" data-a="theme" data-id="${t.id}">
    <i style="background:${t.dot}"></i>${esc(STRINGS.themeNames[t.id])}</button>`).join('');
}

applyTheme(ui.theme);

/* --------------------------------------------------------------- skins ---- */

// From the "skins" message: [{ id, user, skin } | { id, user, error }]; files are parsed here (ghost.js).
let skinList = [];
let selectedSkin = 'classic';
let cardGhosts = []; // the ghosts running in the open settings' cards
let cardsShown = false;

function readSkins(m) {
  skinList = (Array.isArray(m.skins) ? m.skins : []).filter((s) => s && typeof s.id === 'string').map((s) => {
    if (typeof s.text !== 'string') return { id: s.id, user: !!s.user, error: String(s.error || 'unreadable') };
    try {
      return { id: s.id, user: !!s.user, skin: Ghost.parseSkin(s.text) };
    } catch (err) {
      return { id: s.id, user: !!s.user, error: err.message };
    }
  });
  if (typeof m.selected === 'string') selectedSkin = m.selected;
  applySkin();
  applyTheme(typeof m.theme === 'string' ? m.theme : 'oled');
}

function applySkin() {
  const s = skinList.find((x) => x.id === selectedSkin && x.skin);
  if (ghost) ghost.setSkin(s ? s.skin : null);
}

/* The cards run only while the settings are open. */
function renderSkins(force) {
  const open = ui.settingsOpen && typeof Ghost !== 'undefined';
  if (!force && open === cardsShown) {
    if (open) for (const el of $('skins').querySelectorAll('.skin-card')) el.classList.toggle('on', el.dataset.id === selectedSkin);
    return;
  }
  cardGhosts.forEach((g) => g.stop());
  cardGhosts = [];
  cardsShown = open;
  const box = $('skins');
  box.innerHTML = '';
  if (!open) return;
  for (const s of skinList) {
    const card = document.createElement('button');
    card.className = `skin-card${s.id === selectedSkin ? ' on' : ''}`;
    card.dataset.a = 'skin';
    card.dataset.id = s.id;
    // A broken file gets a placeholder of the same size, so the grid rows stay even.
    const art = document.createElement(s.skin ? 'canvas' : 'div');
    const label = document.createElement('span');
    label.textContent = s.skin ? s.skin.name : s.id;
    card.append(art, label);
    if (s.user) card.append(Object.assign(document.createElement('small'), { textContent: STRINGS.yours }));
    if (s.skin) {
      const g = Ghost.mount(art, 2, s.skin);
      cardGhosts.push(g);
      card.addEventListener('mouseenter', () => g.poke());
    } else {
      art.className = 'skin-ph';
      art.style.width = `${Ghost.W * 2}px`;
      art.style.height = `${Ghost.H * 2}px`;
      art.textContent = '⚠';
      card.disabled = true;
      card.classList.add('broken');
      card.title = STRINGS.skinError(s.error);
    }
    box.append(card);
  }
  const own = document.createElement('button');
  own.className = 'skin-card own';
  own.dataset.a = 'openSkinsFolder';
  own.title = STRINGS.yourOwnHint;
  own.innerHTML = `<b>+</b><span>${esc(STRINGS.yourOwn)}</span>`;
  box.append(own);
}

/* -------------------------------------------------------------- agents ---- */

// From the "agents" message: which coding agents have our server in their config (see PROTOCOL.md).
function renderAgents() {
  renderChrome(); // the Agents tab exists only while the host sends agents
  if (!agents) return;
  const list = Array.isArray(agents.agents) ? agents.agents : [];
  $('agents').innerHTML = list.filter((a) => a && typeof a.id === 'string').map((a) => {
    const st = STRINGS.agentState[a.state] ? a.state : 'off';
    const busy = agents.busy === a.id;
    const action = st === 'connected' ? 'disconnectAgent' : st === 'missing' ? null : 'connectAgent';
    const label = busy ? STRINGS.working : st === 'connected' ? STRINGS.disconnect : st === 'different' ? STRINGS.replace : STRINGS.connect;
    return `<div class="agent" title="${esc(a.file || '')}">
      <span class="dot agent-${st}"></span>
      <span class="grow"><span class="name">${esc(a.name || a.id)}</span>
        <small>${esc(STRINGS.agentState[st])}</small>
        ${a.error ? `<small class="agent-error">${esc(a.error)}</small>` : ''}</span>
      ${action ? `<button class="link${st === 'connected' ? '' : ' strong'}" data-a="${action}" data-id="${esc(a.id)}"${agents.busy ? ' disabled' : ''}>${esc(label)}</button>` : ''}
    </div>`;
  }).join('');
}

/**
 * Display name of the plan's source (state.agent): the agent's clientInfo title or name as the bridge passed it on.
 * Null for plans made inside the editor (Ctrl+Alt+G, "api").
 */
function agentName(agent) {
  if (typeof agent !== 'string' || !agent || agent === 'api') return null;
  return STRINGS.agentNames[agent] || agent;
}

/* -------------------------------------------------------------- render ---- */

/* The line under the bar: where the session is, in a few words. */
function lineText(cur) {
  const s = state;
  if (s.phase === 'in_progress' && cur) return STRINGS.stepOf(s.stepIdx + 1, s.steps.length, STRINGS.kind[cur.kind] || cur.kind);
  return STRINGS.phase[s.phase] || '';
}

// The step's explanation: a long one is folded to two lines behind "More"; in a recall run (the plan is practised
// from memory) it stays hidden until the user asks "Why this step?". The choice lasts for the current step only.
function explanationHtml(cur) {
  const text = cur.explanation || defaultHelp(cur.kind);
  const key = `${state.stepIdx}:${state.summary || ''}`;
  const open = ui.whyFor === key;
  const recall = state.recall > 0;
  if (recall && !open) return `<button class="link why" data-a="why">${esc(STRINGS.why)}</button>`;
  const long = text.length > 90;
  return `<div class="explanation${long && !open ? ' clamp' : ''}">${esc(text)}</div>`
    + (recall || long ? `<button class="link why" data-a="why">${esc(open ? STRINGS.whyLess : STRINGS.whyMore)}</button>` : '');
}

const CONFETTI = ['#fcee0c', '#03d8f3', '#ff3b5c', '#a78bfa', '#4ade80', '#fb923c'];
let celebrated = ''; // the finished plan whose confetti already fell

/** The card when a plan is done: the numbers, confetti once, and "Again" for the plan that was just finished. */
function doneCard(s) {
  const r = s.result;
  const total = s.steps.length;
  const first = historyMsg && Array.isArray(historyMsg.plans) ? historyMsg.plans[0] : null;
  const again = first && first.here && first.outcome === 'finished' && first.summary === (s.summary || '') && first.steps === total;
  const key = `${s.summary || ''}:${r.secs}:${r.errors}`;
  const burst = celebrated !== key;
  celebrated = key;
  const streak = stats ? Math.max(0, Math.floor(stats.streak || 0)) : 0;
  const tile = (value, label) => `<div class="tile"><b>${esc(value)}</b><small>${esc(label)}</small></div>`;
  return '<div class="done-card">'
    + (burst ? CONFETTI.concat(CONFETTI, CONFETTI).map((c, i) => `<i class="confetti" style="--x:${(i * 37) % 100}%;--d:${(i % 6) * 0.12}s;--c:${c};--r:${(i * 53) % 360}deg"></i>`).join('') : '')
    + `<div class="done-title">${esc(STRINGS.doneTitle)}</div>`
    + `<div class="tiles">${tile(fmtDuration(r.secs), STRINGS.doneTime)}${tile(r.errors, STRINGS.doneMistakes)}${tile(`${total - (r.skipped || 0)}/${total}`, STRINGS.doneSteps)}</div>`
    + (streak ? `<div class="done-streak">${esc(STRINGS.streak(streak))}</div>` : '')
    + (again ? `<button class="link strong" data-a="replay" data-id="${esc(first.id)}" title="${esc(STRINGS.againHelp)}">${esc(STRINGS.again)}</button>` : '')
    + '</div>';
}

function renderSession() {
  const s = state;
  const cur = s.steps[s.stepIdx];
  const active = s.phase === 'in_progress' && cur;
  const pct = percent();

  // Number and bar share the phase's colour: green while typing, blue when finished, dim when idle.
  $('pct').className = `pct ${pct == null ? 'empty' : esc(s.phase)}`;
  $('pct').innerHTML = `${pct == null ? 0 : pct}<small>%</small>`;
  $('bar').className = esc(s.phase);
  $('bar').style.width = `${pct || 0}%`;
  $('line').textContent = lineText(cur);

  let h = '';
  if (active) {
    h += `<div class="step-title">${esc(cur.title)}</div>`;
    if (cur.file) h += `<div class="file ellipsis">${esc(cur.file)}</div>`;
    h += explanationHtml(cur);
    h += stepBody(cur);
    if (cur.kind === 'delete_code' && s.wrongPlace) h += `<div class="warn">⚠ ${esc(STRINGS.wrongPlace)}</div>`;
  }

  if (s.phase === 'finished' && s.result) h += doneCard(s);

  // Status row (the dot is the phase): what is being prepared, the plan's summary, who sent the plan.
  const statusText = s.phase === 'preparing' ? (s.prompt ? `“${s.prompt}”` : '')
    : s.phase === 'in_progress' || s.phase === 'finished' ? (s.summary || '') : '';
  const agent = s.phase === 'in_progress' || s.phase === 'finished' || s.phase === 'stopped' ? agentName(s.agent) : null;
  if (statusText || agent || s.phase === 'preparing') {
    h += `<div class="status"><span class="dot ${esc(s.phase)}"></span><span class="grow">`;
    if (statusText) h += `<span>${esc(statusText)}</span>`;
    if (s.phase === 'in_progress' && s.recall > 0) h += `<span class="via">${esc(STRINGS.recallRun(s.recall))}</span>`;
    if (agent) h += `<span class="via">${esc(s.phase === 'in_progress' ? STRINGS.connectedTo(agent) : STRINGS.planBy(agent))}</span>`;
    h += '</span>';
    if (s.phase === 'preparing') h += `<button class="link strong" data-a="cancel">${esc(STRINGS.cancel)}</button>`;
    h += '</div>';
  }

  $('session').innerHTML = h;
  // "More" only when the two lines really cut the explanation off.
  const folded = document.querySelector('#session .explanation.clamp');
  const more = folded && folded.nextElementSibling;
  if (more && more.dataset.a === 'why' && folded.scrollHeight <= folded.clientHeight + 1 && !(state.recall > 0)) { folded.classList.remove('clamp'); more.remove(); }
  renderStepList();
  renderChrome();
}

/* Details: every step of the plan, ticked off. */
function renderStepList() {
  const s = state;
  if (!s.steps.length || s.phase === 'idle') { $('stepList').innerHTML = ''; return; }
  $('stepList').innerHTML = `<div class="row metric-head"><span class="label">${esc(STRINGS.allSteps(s.steps.length))}</span></div>`
    + '<ol class="steps">' + s.steps.map((st, i) => {
      const isCur = i === s.stepIdx && s.phase === 'in_progress';
      const cls = st.skipped ? 'done skipped' : st.done ? 'done' : isCur ? 'current' : '';
      const mark = st.skipped ? '↷' : st.done ? '✓' : isCur ? '›' : '';
      return `<li class="${cls}"><span class="n">${i + 1}.</span><span class="mark">${mark}</span>
        <span class="grow ellipsis">${esc(st.title)}</span></li>`;
    }).join('') + '</ol>';
}

/* Details: TODAY / 7 DAYS, what the user typed themselves (from the shared stats file). Thin bars = accuracy. */
function renderStats() {
  const el = $('stats');
  if (!stats || !stats.today || !stats.week) { el.innerHTML = ''; renderChrome(); return; }
  const metric = (label, t, color) => `<div class="metric">
      <div class="row metric-head"><span class="label">${esc(label)}</span>
        <span class="metric-val">${esc(fmtNum(t.chars))} ${esc(STRINGS.chars)}</span></div>
      <div class="thin"><div class="${color}" style="width:${Math.max(0, Math.min(100, Number(t.accuracy) || 0))}%"></div></div>
      <div class="sub">${esc(STRINGS.statsSub(t))}</div></div>`;
  const n = Math.max(0, Math.floor(stats.streak || 0));
  el.innerHTML = metric(STRINGS.today, stats.today, 'blue') + metric(STRINGS.week, stats.week, 'violet')
    + `<div class="row stats-foot"><span class="streak${n ? ' on' : ''}">${esc(STRINGS.streak(n))}</span>
      <span>${esc(STRINGS.weekFoot(stats.week))}</span></div>`;
  renderChrome();
}

/* Recent plans (the history message): the newest few; "Again" starts one from the beginning when it is idle here. */
function renderHistory() {
  const list = historyMsg && Array.isArray(historyMsg.plans) ? historyMsg.plans.filter((p) => p && typeof p.id === 'string').slice(0, 8) : [];
  const busy = state.phase === 'in_progress' || state.phase === 'preparing';
  $('historyList').innerHTML = !list.length ? '' : `<span class="label">${esc(STRINGS.historySection)}</span><ul class="history">${list.map((p) => {
    const title = p.task || p.summary || '';
    const when = typeof p.at === 'number' && p.at > 0 ? fmtReset(p.at) : '';
    return `<li><span class="mark ${p.outcome === 'finished' ? 'ok' : 'stop'}">${p.outcome === 'finished' ? '✓' : '■'}</span>
      <span class="grow"><span class="ellipsis h-title" title="${esc(title)}">${esc(title)}</span>
        <small>${esc(STRINGS.historyMeta(p, agentName(p.agent), when))}</small></span>
      ${p.here ? `<button class="link strong" data-a="replay" data-id="${esc(p.id)}" title="${esc(STRINGS.againHelp)}"${busy ? ' disabled' : ''}>${esc(STRINGS.again)}</button>` : ''}</li>`;
  }).join('')}</ul>`;
  renderChrome();
}

/*
 * Every window of an agent's usage entry: its own session and week, then those of its model groups (Antigravity).
 * key: session|week; group: the group's name or ''.
 */
function usageWindows(a) {
  const groups = a && Array.isArray(a.groups) ? a.groups.filter((g) => g && typeof g === 'object') : [];
  return [{ group: '', src: a || {} }, ...groups.map((g) => ({ group: String(g.name || ''), src: g }))]
    .flatMap(({ group, src }) => ['session', 'week'].map((key) => ({ key, group, w: src[key] })))
    .filter((x) => x.w && typeof x.w.used === 'number');
}

/* Plan limits (the usage message): one row per agent, a thin bar per window, red when nearly full. */
function renderUsage() {
  const list = usage && Array.isArray(usage.agents) ? usage.agents.filter((a) => a && typeof a.id === 'string') : [];
  const el = $('usage');
  if (!list.length) { el.innerHTML = ''; renderChrome(); return; }
  const scrolled = el.querySelector('.usage-body');
  const top = scrolled ? scrolled.scrollTop : 0;
  const when = (w) => (typeof w.resetsAt === 'number' ? fmtReset(w.resetsAt) : typeof w.resets === 'string' ? w.resets : '');
  const bar = ({ key, w }) => {
    const used = Math.max(0, Math.min(100, w.used));
    const level = used >= 90 ? 'red' : used >= 70 ? 'yellow' : 'good';
    const reset = when(w);
    const label = STRINGS.usageWindow[key];
    return `<div class="ubar"><div class="row metric-head"><span class="label ellipsis" title="${esc(label)}">${esc(label)}</span>
      <span class="metric-val">${esc(String(Math.round(used)))}%</span></div>
      <div class="thin"><div class="${level}" style="width:${used}%"></div></div>
      ${reset ? `<div class="sub">${esc(STRINGS.usageResets(reset))}</div>` : ''}</div>`;
  };
  const inUse = (g) => ['session', 'week'].some((key) => g[key] && typeof g[key].used === 'number' && g[key].used > 0);
  el.innerHTML = `<span class="label">${esc(STRINGS.usageSection)}</span><div class="usage-body">` + list.map((a) => {
    const all = usageWindows(a);
    const own = all.filter((x) => !x.group).map(bar).join('');
    const groups = (Array.isArray(a.groups) ? a.groups : []).filter((g) => g && typeof g === 'object');
    const blocks = groups.filter(inUse).map((g) => {
      const name = String(g.name || '');
      return `<div class="ugroup"><span class="label ellipsis" title="${esc(name)}">${esc(name)}</span>
        <div class="ubars">${all.filter((x) => x.group === name && x.w === g[x.key]).map(bar).join('')}</div></div>`;
    }).join('');
    const idle = groups.filter((g) => !inUse(g) && g.name && usageWindows({ groups: [g] }).length).map((g) => String(g.name));
    const note = a.error || (!all.length ? STRINGS.usageUnavailable : '');
    return `<div class="usage-agent"><div class="row"><span class="name">${esc(a.name || a.id)}</span>
      ${note ? `<small class="${a.error ? 'agent-error' : 'dim'}">${esc(note)}</small>` : ''}</div>
      ${own ? `<div class="ubars">${own}</div>` : ''}${blocks}
      ${idle.length ? `<div class="sub ugroup-idle">${esc(STRINGS.usageIdle(idle))}</div>` : ''}</div>`;
  }).join('') + '</div>';
  const body = el.querySelector('.usage-body');
  if (body) body.scrollTop = top;
  renderChrome();
}

/*
 * A window at USAGE_WARN_AT % or more: a yellow banner here, and usageWarning to the host (a notification while the
 * panel may be hidden). Once per window until it resets: the reset time is part of the remembered key.
 */
function warnUsage() {
  const list = usage && Array.isArray(usage.agents) ? usage.agents : [];
  const warned = ui.usageWarned && typeof ui.usageWarned === 'object' ? ui.usageWarned : {};
  let changed = false;
  for (const a of list) {
    for (const { key: win, group, w } of usageWindows(a)) {
      if (w.used < USAGE_WARN_AT) continue;
      const key = `${a.id}:${group ? `${group}:` : ''}${win}:${w.resetsAt || w.resets || ''}`;
      if (warned[key]) continue;
      warned[key] = Date.now();
      changed = true;
      const when = typeof w.resetsAt === 'number' ? fmtReset(w.resetsAt) : typeof w.resets === 'string' ? w.resets : '';
      const name = String(a.name || a.id);
      usageNotice = STRINGS.usageWarning(group ? `${name} (${group})` : name, win, Math.round(w.used), when);
      host.post({ type: 'usageWarning', message: usageNotice });
    }
  }
  if (!changed) return;
  // Keep the newest few keys: old windows have reset long ago.
  ui.usageWarned = Object.fromEntries(Object.entries(warned).sort((x, y) => y[1] - x[1]).slice(0, 20));
  saveUi();
  renderChrome();
}

/* A reset time from the epoch, written like Claude Code writes its own ("6:10pm", "Oct 27, 8pm"): the UI is English. */
function fmtReset(ms) {
  const d = new Date(ms);
  const h = d.getHours() % 12 || 12;
  const time = `${h}${d.getMinutes() ? `:${String(d.getMinutes()).padStart(2, '0')}` : ''}${d.getHours() < 12 ? 'am' : 'pm'}`;
  const day = `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]} ${d.getDate()}`;
  return d.toDateString() === new Date().toDateString() ? time : `${day}, ${time}`;
}

function defaultHelp(kind) {
  return { type: STRINGS.typeHelp, delete_code: STRINGS.deleteHelp, create_file: STRINGS.createHelp, delete_file: STRINGS.deleteFileHelp }[kind] || '';
}

function stepBody(cur) {
  if (cur.kind === 'type') {
    return `<pre class="code${ui.hideCode ? ' hidden' : ''}">${typedCodeHtml(cur.code || '', state.progress, state.error)}</pre>
      <div class="links"><button class="link strong" data-a="focusEditor">${esc(STRINGS.backToEditor)}</button>
      <button class="link" data-a="toggleCode">${esc(ui.hideCode ? STRINGS.showCode : STRINGS.hideCode)}</button></div>`;
  }
  if (cur.kind === 'delete_code') {
    return `<pre class="code del">${esc(dedent(cur.code || '').text)}</pre>
      <div class="links"><button class="link strong" data-a="focusEditor">${esc(STRINGS.backToEditor)}</button></div>`;
  }
  const create = cur.kind === 'create_file';
  return `<pre class="code">${esc(cur.file || '')}</pre>
    <div class="links"><button class="link" data-a="copyPath">${esc(STRINGS.copyPath)}</button>
    ${!create && hostInfo.features && hostInfo.features.reveal ? `<button class="link" data-a="reveal">${esc(STRINGS.reveal)}</button>` : ''}
    <button class="link strong" data-a="check">${esc(create ? STRINGS.doneCreated : STRINGS.doneDeleted)}</button></div>`;
}

/* Everything outside the session section: updated in place so typing in the task box is never disturbed. */
/** Settings → Editor: the model Generate plan asks, and its effort (hosts that call the API themselves send "model"). */
function renderModels() {
  const has = typeof hostInfo.model === 'string';
  $('modelBox').hidden = !has;
  if (!has) return;
  if (!hostInfo.hasApiKey) { modelsAsked = false; modelList = null; modelsError = ''; }
  else if (!modelsAsked) { modelsAsked = true; host.post({ type: 'listModels' }); }
  const cur = hostInfo.model;
  const eff = hostInfo.effort || '';
  const list = modelList || [];
  const models = list.some((x) => x.id === cur) ? list : [{ id: cur, name: cur, efforts: [] }].concat(list);
  const levels = (models.find((x) => x.id === cur) || {}).efforts || [];
  const sig = JSON.stringify([cur, eff, models, !!hostInfo.hasApiKey, modelsError, modelList === null]);
  if (sig === modelSig) return; // an open drop-down stays open while other messages arrive
  modelSig = sig;
  $('selModel').innerHTML = models.map((x) => `<option value="${esc(x.id)}"${x.id === cur ? ' selected' : ''}>${esc(x.name)}</option>`).join('');
  $('selModel').disabled = !modelList || !modelList.length;
  $('selEffort').innerHTML = ['', ...levels, ...(eff && !levels.includes(eff) ? [eff] : [])]
    .map((l) => `<option value="${esc(l)}"${l === eff ? ' selected' : ''}>${esc(l ? STRINGS.effortNames[l] || l : STRINGS.effortAuto)}</option>`).join('');
  $('selEffort').disabled = !levels.length;
  $('modelState').textContent = !hostInfo.hasApiKey ? STRINGS.modelNeedsKey
    : modelsError ? STRINGS.modelsFailed(modelsError) : modelList === null ? STRINGS.modelsLoading : '';
}

function renderChrome() {
  const s = state;
  const cur = s.steps[s.stepIdx];
  const active = s.phase === 'in_progress' && !!cur;
  const preparing = s.phase === 'preparing';
  const settings = !!ui.settingsOpen;
  // Where there is room (a window grows for it) the settings open as a column on the right of the main view,
  // otherwise as a page in its place.
  const side = settings && sideLayout();
  const page = settings && !side;
  document.documentElement.classList.toggle('side-open', side);

  // Main view or the settings page; session buttons only while there is something to act on.
  $('mainView').hidden = page;
  $('settingsView').hidden = !settings;
  $('sideHead').hidden = !side;
  $('sideTitle').textContent = STRINGS.settingsTitle(hostInfo.version);
  $('footer').hidden = page;
  $('usage').hidden = page || !$('usage').innerHTML;
  $('btnBack').hidden = !page;
  $('btnClose').hidden = page || !windowMode;
  $('title').textContent = page ? STRINGS.settingsTitle(hostInfo.version) : dockedMode ? '' : STRINGS.title;
  // Settings tabs; Agents only while the host sends agents.
  $('tab-agents').hidden = !agents;
  const tab = ui.tab === 'agents' && !agents ? 'look' : ui.tab || 'look';
  for (const t of ['look', 'agents', 'editor']) {
    $(`tab-${t}`).classList.toggle('on', t === tab);
    $(`pane-${t}`).hidden = t !== tab;
  }
  // Hint mode: the running session's, otherwise the one the next session starts in.
  const mode = active ? s.ghostMode : hostInfo.ghostMode || 'line';
  for (const b of $('hintSeg').children) b.classList.toggle('on', b.dataset.mode === mode);
  $('btnSkip').hidden = page || !active;
  $('btnSkip').title = active ? STRINGS.skip[cur.kind] || '' : '';
  $('btnStop').hidden = page || (!active && !preparing);
  const hasDetails = !!$('stats').innerHTML || !!$('stepList').innerHTML || !!$('historyList').innerHTML;
  $('btnDetails').hidden = page || !hasDetails;
  const detailsOpen = ui.detailsOpen == null ? dockedMode : ui.detailsOpen;
  $('btnDetails').classList.toggle('on', detailsOpen);
  $('details').hidden = !detailsOpen || !hasDetails;
  $('btnSettings').hidden = page;
  $('btnSettings').classList.toggle('on', side);
  renderSkins(false);

  // The task box is for starting something new: hidden while a plan is prepared or typed.
  const taskVisible = !active && !preparing;
  $('taskBox').hidden = !taskVisible;

  $('chkConflicting').checked = !!hostInfo.disableConflicting;
  $('chkSaveAfterLine').checked = hostInfo.saveAfterEveryLine !== false;
  // Host options: a switch only for the ones the host sends.
  $('rowStartup').hidden = typeof hostInfo.openOnStartup !== 'boolean';
  $('chkStartup').checked = !!hostInfo.openOnStartup;
  $('rowRecall').hidden = typeof hostInfo.recallMode !== 'boolean';
  $('chkRecall').checked = !!hostInfo.recallMode;
  $('rowOnTop').hidden = typeof hostInfo.alwaysOnTop !== 'boolean';
  $('chkOnTop').checked = !!hostInfo.alwaysOnTop;
  $('keyState').textContent = hostInfo.hasApiKey ? STRINGS.keySet : STRINGS.keyNotSet;
  renderModels();
  $('mcp').textContent = hostInfo.mcp ? STRINGS.mcp(hostInfo.mcp) : STRINGS.mcpOff;
  $('hintMode').textContent = active ? `hint · ${STRINGS.hintShort[s.ghostMode] || ''}` : taskVisible && !page ? STRINGS.ctrlEnter : '';

  const notice = errorMessage || usageNotice;
  $('banner').innerHTML = notice
    ? `<div class="banner${errorMessage ? '' : ' notice'}"><span class="grow">${esc(notice)}</span><button class="link" data-a="dismiss">${esc(STRINGS.dismiss)}</button></div>`
    : '';
  reportHeight();
}

/* -------------------------------------------------------------- window ---- */

// features.window: the host shows the panel in its own small borderless window. The panel draws the card,
// moves the window from its header and keeps the window exactly as tall as the content.
let windowMode = false;
let lastSize = '';
const WINDOW_WIDTH = { main: 330, gap: 8, side: 360 }; // the main view, the gap and the settings column (panel.css: html.window)
const SIDE_MIN_VIEW = 640; // a docked view at least this wide shows the settings beside the main view

/** Settings beside the main view: always in a window (it grows to the right), in a docked view when it is wide. */
function sideLayout() {
  return windowMode || (dockedMode && window.innerWidth >= SIDE_MIN_VIEW);
}

function reportHeight() {
  if (!windowMode) return;
  const side = !$('settingsView').hidden;
  // The settings column is out of the flow: the window is as tall as the taller column.
  const box = root.getBoundingClientRect();
  const bottom = side ? Math.max(box.bottom, $('settingsView').getBoundingClientRect().bottom) : box.bottom;
  const height = Math.ceil(bottom - box.top);
  const width = side ? WINDOW_WIDTH.main + WINDOW_WIDTH.gap + WINDOW_WIDTH.side : WINDOW_WIDTH.main;
  // With the settings open the window is two cards: the main view keeps its own height, the column has its own.
  const mainHeight = side ? Math.ceil(box.bottom - box.top) : 0;
  const sideHeight = side ? Math.ceil($('settingsView').getBoundingClientRect().bottom - box.top) : 0;
  const size = `${width}x${height}x${mainHeight}x${sideHeight}`;
  if (size !== lastSize) {
    lastSize = size;
    host.post(side ? { type: 'resizeWindow', height, width, mainHeight, sideHeight } : { type: 'resizeWindow', height, width });
  }
}

// features.compact (or a window): the widget's compact look. Docked = compact in an editor's side bar (not a
// window): the panel fills the whole view.
let compactMode = false;
let dockedMode = false;
function enterCompactMode(docked) {
  if (compactMode) return;
  compactMode = true;
  dockedMode = !!docked;
  document.documentElement.classList.add('compact');
  if (docked) document.documentElement.classList.add('docked');
  fitTask();
  renderChrome();
}

function enterWindowMode() {
  if (windowMode) return;
  windowMode = true;
  enterCompactMode();
  document.documentElement.classList.add('window');
  renderChrome();
  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(reportHeight);
    observer.observe(root);
    observer.observe($('settingsView'));
  }
  fitTask();
  reportHeight();
}

document.querySelectorAll('.header').forEach((h) => h.addEventListener('mousedown', (e) => {
  if (windowMode && e.button === 0 && !e.target.closest('button')) { e.preventDefault(); host.post({ type: 'dragWindow' }); }
}));

// A docked view that gets wider or narrower than SIDE_MIN_VIEW moves the open settings between column and page.
let wasSide = false;
window.addEventListener('resize', () => {
  if (!dockedMode || sideLayout() === wasSide) return;
  wasSide = sideLayout();
  if (ui.settingsOpen) renderChrome();
});

/* -------------------------------------------------------------- events ---- */

function generate() {
  const task = $('task').value.trim();
  if (!task || state.phase === 'preparing') { $('task').focus(); return; }
  errorMessage = null;
  host.post({ type: 'generate', task });
  renderChrome();
}

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-a]');
  if (!el || el.disabled) return;
  const a = el.dataset.a;
  switch (a) {
    case 'settings': ui.settingsOpen = !ui.settingsOpen; saveUi(); renderChrome(); return;
    case 'why': { const k = `${state.stepIdx}:${state.summary || ''}`; ui.whyFor = ui.whyFor === k ? null : k; renderSession(); return; }
    case 'toggleCode': ui.hideCode = !ui.hideCode; saveUi(); renderSession(); return;
    case 'details': ui.detailsOpen = $('details').hidden; saveUi(); renderChrome(); return;
    case 'dismiss': if (errorMessage) errorMessage = null; else usageNotice = null; renderChrome(); return;
    case 'generate': generate(); return;
    case 'ghostMode':
      host.post({ type: 'setGhostMode', mode: el.dataset.mode });
      hostInfo = Object.assign({}, hostInfo, { ghostMode: el.dataset.mode }); // until the host's answer
      if (state.phase === 'in_progress') state = Object.assign({}, state, { ghostMode: el.dataset.mode });
      renderChrome();
      return;
    case 'tab': ui.tab = el.dataset.tab; saveUi(); renderChrome(); $('settingsBody').scrollTop = 0; return;
    case 'theme':
      applyTheme(el.dataset.id);
      host.post({ type: 'setTheme', id: theme });
      return;
    case 'skin':
      selectedSkin = el.dataset.id;
      applySkin();
      renderSkins(false);
      host.post({ type: 'setSkin', id: selectedSkin });
      return;
    case 'replay':
      host.post({ type: 'replay', id: el.dataset.id });
      return;
    case 'connectAgent':
    case 'disconnectAgent':
      host.post({ type: a, id: el.dataset.id });
      agents = Object.assign({}, agents, { busy: el.dataset.id }); // until the host's answer
      renderAgents();
      return;
    case 'saveKey': {
      const input = $('apiKey');
      host.post({ type: 'saveApiKey', key: input.value.trim() });
      input.value = '';
      return;
    }
    default: host.post({ type: a });
  }
});

$('chkConflicting').addEventListener('change', (e) => host.post({ type: 'setDisableConflicting', value: e.target.checked }));
$('chkSaveAfterLine').addEventListener('change', (e) => host.post({ type: 'setSaveAfterEveryLine', value: e.target.checked }));
$('selModel').addEventListener('change', (e) => {
  const id = e.target.value;
  const picked = (modelList || []).find((x) => x.id === id);
  let effort = hostInfo.effort || '';
  host.post({ type: 'setModel', id });
  if (effort && !(picked && picked.efforts.includes(effort))) { effort = ''; host.post({ type: 'setEffort', value: '' }); } // the new model does not take it
  hostInfo = Object.assign({}, hostInfo, { model: id, effort });
  renderModels();
});
$('selEffort').addEventListener('change', (e) => {
  host.post({ type: 'setEffort', value: e.target.value });
  hostInfo = Object.assign({}, hostInfo, { effort: e.target.value });
  renderModels();
});
$('chkRecall').addEventListener('change', (e) => host.post({ type: 'setRecallMode', value: e.target.checked }));
$('chkStartup').addEventListener('change', (e) => host.post({ type: 'setOpenOnStartup', value: e.target.checked }));
$('chkOnTop').addEventListener('change', (e) => host.post({ type: 'setAlwaysOnTop', value: e.target.checked }));

/* In the compact look the task box starts one line tall and grows with the text (up to ~6 lines). */
function fitTask() {
  const t = $('task');
  if (!compactMode) return;
  t.style.height = 'auto';
  t.style.height = `${Math.min(t.scrollHeight + 2, 110)}px`;
  t.style.overflowY = t.scrollHeight + 2 > 110 ? 'auto' : 'hidden';
}

$('task').addEventListener('input', (e) => { ui.task = e.target.value; saveUi(); fitTask(); });
$('task').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); generate(); }
});

host.listen((m) => {
  if (!m || typeof m !== 'object') return;
  switch (m.type) {
    case 'host':
      hostInfo = Object.assign({}, hostInfo, m);
      if (hostInfo.features && hostInfo.features.window) enterWindowMode();
      else if (hostInfo.features && hostInfo.features.compact) enterCompactMode(true);
      renderChrome();
      break;
    case 'models':
      modelList = Array.isArray(m.models)
        ? m.models.filter((x) => x && typeof x.id === 'string').map((x) => ({
          id: x.id,
          name: typeof x.name === 'string' && x.name ? x.name : x.id,
          efforts: Array.isArray(x.efforts) ? x.efforts.filter((e) => typeof e === 'string') : [],
        }))
        : [];
      modelsError = typeof m.error === 'string' ? m.error : '';
      renderChrome();
      break;
    case 'state':
      state = Object.assign({ steps: [], stepIdx: 0, ghostMode: 'line', progress: 0, error: false, wrongPlace: false }, m);
      if (!Array.isArray(state.steps)) state.steps = [];
      if (state.phase === 'in_progress') errorMessage = null;
      if (ghost) ghost.observe(state);
      renderSession();
      if (historyMsg) renderHistory(); // Again is off during a session
      break;
    case 'stats':
      stats = m;
      renderStats();
      break;
    case 'skins':
      readSkins(m);
      renderSkins(true);
      break;
    case 'agents':
      agents = m;
      renderAgents();
      break;
    case 'history':
      historyMsg = m;
      renderHistory();
      break;
    case 'usage':
      usage = m;
      renderUsage();
      warnUsage();
      // The fullest limit sets the ghost's mood: tired near the end, spent when used up.
      if (ghost && ghost.setLimit) {
        const used = (Array.isArray(m.agents) ? m.agents : []).flatMap(usageWindows).map((x) => x.w.used);
        ghost.setLimit(used.length ? Math.max(...used) : 0);
      }
      break;
    case 'error':
      errorMessage = String(m.message || '');
      renderChrome();
      break;
    case 'focusTask':
      if (ui.settingsOpen) { ui.settingsOpen = false; saveUi(); renderChrome(); }
      $('task').focus();
      $('task').select();
      break;
  }
});

renderSession();
host.post({ type: 'ready' });
