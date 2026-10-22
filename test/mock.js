'use strict';
// (test/mock.js) Fake "vscode" module with an in-memory file system, shared by the end-to-end tests.
const Module = require('module');
const path = require('path').posix;

// Keep the real ~/.ghost-coder (stats.json, registry) untouched.
if (!process.env.GHOST_CODER_HOME) process.env.GHOST_CODER_HOME = require('fs').mkdtempSync(require('os').tmpdir() + '/gc-home-');

class Position { constructor(l, c) { this.line = l; this.character = c; } }
class Range { constructor(a, b) { this.start = a; this.end = b; } }
class Selection extends Range { constructor(a, b) { super(a, b); this.active = b; this.isEmpty = a.line === b.line && a.character === b.character; } }

const mkUri = (p) => ({ scheme: 'file', path: p, fsPath: p, toString: () => 'file://' + p });
const ROOT = '/proj';

const fsFiles = new Map(); // path -> contents (on disk)
const docs = new Map(); // path -> Doc (open)

class Doc {
  constructor(p) {
    this.uri = mkUri(p); this.text = fsFiles.get(p) || ''; this.languageId = 'javascript';
    this.isUntitled = false; this._dirty = false;
  }
  get isDirty() { return this._dirty; }
  async save() {
    if (this.isUntitled) return false;
    fsFiles.set(this.uri.path, this.text);
    this._dirty = false;
    return true;
  }
  get lines() { return this.text.split('\n'); }
  get lineCount() { return this.lines.length; }
  offsetAt(p) { const ls = this.lines; let o = 0; for (let i = 0; i < p.line; i++) o += ls[i].length + 1; return o + p.character; }
  positionAt(o) { const ls = this.lines; let l = 0; while (l < ls.length - 1 && o > ls[l].length) { o -= ls[l].length + 1; l++; } return new Position(l, Math.min(o, ls[l].length)); }
  lineAt(n) { const t = this.lines[n]; return { text: t, lineNumber: n, isEmptyOrWhitespace: !t.trim(), range: new Range(new Position(n, 0), new Position(n, t.length)) }; }
  getText(r) { return r ? this.text.slice(this.offsetAt(r.start), this.offsetAt(r.end)) : this.text; }
}

const listeners = { change: [], config: [], sel: [], win: [] };
const commands = {};
const decorations = new Map();
const messages = [];
let inputAnswers = [];
let infoAnswer = null;

function applyEdit(doc, a, b, text) {
  doc.text = doc.text.slice(0, a) + text + doc.text.slice(b);
  doc._dirty = true;
  listeners.change.forEach((f) => f({ document: doc, contentChanges: [{ rangeOffset: a, rangeLength: b - a, text }] }));
}

const editors = new Map();
let active = null;
function editorFor(doc) {
  if (editors.has(doc)) return editors.get(doc);
  const ed = {
    document: doc, viewColumn: 1,
    selection: new Selection(new Position(0, 0), new Position(0, 0)),
    setDecorations(type, items) { decorations.set(`${doc.uri.path}#${type.id}`, items); },
    revealRange() {},
    async edit(cb) {
      const ops = [];
      cb({
        insert: (p, t) => ops.push([p, p, t]),
        replace: (r, t) => ops.push([r.start, r.end, t]),
        delete: (r) => ops.push([r.start, r.end, '']),
      });
      for (const [s, e, t] of ops) applyEdit(doc, doc.offsetAt(s), doc.offsetAt(e), t);
      return true;
    },
  };
  editors.set(doc, ed);
  return ed;
}
function openDoc(p) {
  if (!docs.has(p)) docs.set(p, new Doc(p));
  return docs.get(p);
}

let decoId = 0;
const DECO = {}; // name -> id (creation order: region, ghost, error, hint, del, nav)
const config = { agentMode: true, model: 'm', maxTokens: 10, explanationLanguage: 'Turkish', ghostMode: 'line', disableConflictingFeatures: true, saveAfterEveryLine: true };
const globalSettings = {};
const cursorApi = { servers: [], paths: [] };
const executed = []; // built-in commands the extension ran
const viewProviders = {}; // side bar views: id -> provider
const views = {}; // id -> the resolved view (its webview's messages are recorded)
const floatingViews = []; // panels opened as editor tabs (createWebviewPanel)
const lensProviders = []; // CodeLens providers
const statusItems = []; // status bar items
function makeView() {
  const view = {
    visible: true, shown: 0, posted: [],
    webview: { cspSource: '', html: '', options: {}, postMessage(m) { view.posted.push(m); }, onDidReceiveMessage(f) { view.receive = f; } },
    show() { view.shown++; }, reveal() { view.shown++; }, onDidDispose() {}, onDidChangeVisibility() {}, onDidChangeViewState() {},
  };
  return view;
}
let lastRequest = null;

const vscodeMock = {
  Position, Range, Selection,
  ThemeColor: class { constructor(id) { this.id = id; } }, MarkdownString: class { constructor(s) { this.value = s; } },
  CodeLens: class { constructor(range, command) { this.range = range; this.command = command; } },
  EventEmitter: class { constructor() { this.event = () => ({ dispose() {} }); } fire() { this.fired = (this.fired || 0) + 1; } dispose() {} },
  RelativePattern: class { constructor(b, p) { this.base = b; this.pattern = p; } },
  DecorationRangeBehavior: {}, OverviewRulerLane: {}, StatusBarAlignment: {}, ViewColumn: { Beside: 2 },
  ProgressLocation: {}, ConfigurationTarget: { Global: 1 }, TextEditorRevealType: {},
  Uri: {
    file: mkUri,
    joinPath: (base, ...parts) => mkUri(path.normalize(path.join(base.path, ...parts))),
  },
  env: { appName: process.env.MOCK_CURSOR ? 'Cursor' : 'Visual Studio Code', clipboard: { writeText: async () => {} } },
  cursor: process.env.MOCK_CURSOR ? {
    mcp: { registerServer: (c) => { cursorApi.servers.push(c); }, unregisterServer: (n) => { cursorApi.servers = cursorApi.servers.filter((c) => c.name !== n); } },
    plugins: { registerPath: (p) => cursorApi.paths.push(p), unregisterPath: (p) => { cursorApi.paths = cursorApi.paths.filter((x) => x !== p); } },
  } : undefined,
  window: {
    get activeTextEditor() { return active; },
    get visibleTextEditors() { return active ? [active] : []; },
    createTextEditorDecorationType: () => ({ id: ++decoId, dispose() {} }),
    createStatusBarItem: () => { const i = { shown: false, show() { this.shown = true; }, hide() { this.shown = false; }, dispose() {} }; statusItems.push(i); return i; },
    createOutputChannel: () => ({ appendLine: (l) => { if (process.env.MOCK_LOG) console.log('  log:', l); }, dispose() {} }),
    showInputBox: async () => inputAnswers.shift(),
    showInformationMessage: async (m, ...items) => { messages.push(m); return infoAnswer ? infoAnswer(m, items) : undefined; },
    showWarningMessage: async (m) => { messages.push('WARN ' + m); },
    showErrorMessage: async (m) => { messages.push('ERR ' + m); },
    setStatusBarMessage: () => {},
    withProgress: async (_o, fn) => fn({}, { onCancellationRequested() {} }),
    showTextDocument: async (doc) => { active = editorFor(doc); return active; },
    onDidChangeVisibleTextEditors: () => ({ dispose() {} }),
    onDidChangeActiveTextEditor: () => ({ dispose() {} }),
    onDidChangeWindowState: (f) => { listeners.win.push(f); return { dispose() {} }; },
    onDidChangeTextEditorSelection: (f) => { listeners.sel.push(f); return { dispose() {} }; },
    registerWebviewViewProvider: (id, p) => { viewProviders[id] = p; return { dispose() {} }; },
    createWebviewPanel: () => { const v = makeView(); floatingViews.push(v); return v; },
  },
  languages: {
    registerCodeLensProvider: (_sel, p) => { lensProviders.push(p); return { dispose() {} }; },
  },
  workspace: {
    fs: {
      stat: async (u) => { if (!fsFiles.has(u.path)) throw new Error('ENOENT'); return {}; },
      writeFile: async (u, data) => { fsFiles.set(u.path, Buffer.from(data).toString()); },
      readFile: async (u) => { if (!fsFiles.has(u.path)) throw new Error('ENOENT'); return Buffer.from(fsFiles.get(u.path)); },
    },
    get textDocuments() { return [...docs.values()]; },
    getWorkspaceFolder: () => ({ uri: mkUri(ROOT) }),
    workspaceFolders: [{ uri: { ...mkUri(ROOT), scheme: 'mock' } }],
    findFiles: async () => [...fsFiles.keys()].map(mkUri),
    asRelativePath: (u) => path.relative(ROOT, u.path),
    getConfiguration: (section) => ({
      get: (k) => (section === 'ghostCoder' ? config[k] : globalSettings[`${section}.${k}`]),
      inspect: (k) => ({ globalValue: globalSettings[`${section}.${k}`] }),
      update: async (k, v) => { globalSettings[`${section}.${k}`] = v; if (section === 'ghostCoder') { config[k] = v; listeners.config.forEach((f) => f({ affectsConfiguration: (n) => n === `ghostCoder.${k}` })); } },
    }),
    onDidChangeTextDocument: (f) => { listeners.change.push(f); return { dispose() {} }; },
    onDidCreateFiles: () => ({ dispose() {} }),
    onDidChangeWorkspaceFolders: () => ({ dispose() {} }),
    onDidChangeConfiguration: (f) => { listeners.config.push(f); return { dispose() {} }; },
    onDidDeleteFiles: () => ({ dispose() {} }),
    openTextDocument: async (u) => { if (!fsFiles.has(u.path)) throw new Error('not found: ' + u.path); return openDoc(u.path); },
  },
  commands: {
    registerCommand: (n, f) => { commands[n] = f; return { dispose() {} }; },
    executeCommand: async (n) => {
      executed.push(n);
      // <view id>.focus opens a view: the editor resolves it the first time.
      const id = n.replace(/\.focus$/, '');
      if (id !== n && viewProviders[id] && !views[id]) { views[id] = makeView(); viewProviders[id].resolveWebviewView(views[id]); }
    },
  },
};

const origLoad = Module._load;
Module._load = function (req, ...rest) { return req === 'vscode' ? vscodeMock : origLoad.call(this, req, ...rest); };


module.exports = {
  Position, Range, Selection, fsFiles, docs, decorations, messages, commands, listeners, globalSettings, cursorApi, executed, views, floatingViews, lensProviders, statusItems,
  applyEdit, editorFor, openDoc, DECO, config,
  setInputs: (a) => { inputAnswers = a; },
  setInfoAnswer: (f) => { infoAnswer = f; },
  setActive: (e) => { active = e; },
  getActive: () => active,
};
