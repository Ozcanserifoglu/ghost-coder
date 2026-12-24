'use strict';

const fs = require('fs');
const path = require('path');
const vscode = require('vscode');
const { match, ghostPreview, acceptChunk, adjustRegion, stripWs, findLoose, shiftOffset, bracketPairs } = require('./matcher');
const { SYSTEM_PROMPT, EXPLAIN_PROMPT, buildUserMessage, buildRetryMessage, isSecretFile, callClaude, parsePlan, normalizePlan, EFFORTS, listModels } = require('./llm');
const agent = require('./agent');
const { StatsTracker, stepCredit, recordSession, loadStats, statsMessage, localDay } = require('./stats');
const skins = require('./skins');
const agents = require('./agents');
const usage = require('./usage');
const history = require('./history');
const mistakes = require('./mistakes');
const planfile = require('./planfile');
const git = require('./git');
const updates = require('./updates');
const overrides = require('./overrides');
const explain = require('./explain');

const SECRET_KEY = 'ghostCoder.anthropicApiKey';
const SAVED_SETTINGS_KEY = 'ghostCoder.savedSettings'; // up to 0.16; now a file shared by the windows (overrides.js)
const EXCLUDE = '{**/node_modules/**,**/.git/**,**/dist/**,**/build/**,**/out/**,**/.next/**,**/venv/**,**/.venv/**,**/__pycache__/**,**/target/**,**/*.vsix}';

// Editor features turned off during a session (they clash with the ghost text or reformat the file on save).
const OVERRIDES = [
  ['editor.autoClosingBrackets', 'never'],
  ['editor.autoClosingQuotes', 'never'],
  ['editor.autoClosingComments', 'never'],
  ['editor.autoSurround', 'never'],
  ['editor.inlineSuggest.enabled', false],
  ['editor.inlineSuggest.suppressSuggestions', true],
  // The editor's own suggestion widget (IntelliSense), snippets, tab completion, and Emmet — keep out of the ghost's way.
  ['editor.quickSuggestions', { other: 'off', comments: 'off', strings: 'off' }],
  ['editor.suggestOnTriggerCharacters', false],
  ['editor.wordBasedSuggestions', 'off'],
  ['editor.suggest.showWords', false],
  ['editor.snippetSuggestions', 'none'],
  ['editor.tabCompletion', 'off'],
  ['editor.parameterHints.enabled', false],
  ['editor.acceptSuggestionOnEnter', 'off'],
  ['emmet.showExpandedAbbreviation', 'never'],
  ['emmet.showAbbreviationSuggestions', false],
  // AI autocomplete extensions (Copilot, Windsurf, Codeium) — safely ignored if not installed.
  ['github.copilot.editor.enableAutoCompletions', false],
  ['github.copilot.enable', { '*': false }],
  ['codeium.enableConfig', { '*': false }],
  ['windsurf.enableTab', false],
  // Prevent Prettier / SCSS / ESLint format-on-save from rewriting the file when Ghost saves after a line.
  ['editor.formatOnSave', false],
  ['editor.formatOnType', false],
  ['editor.formatOnPaste', false],
  ['editor.codeActionsOnSave', {}],
];

// Setting that disables Cursor Tab per language (Cursor reads it on every suggestion, so changes apply instantly).
const CURSOR_TAB_LANGS = 'cursor.cpp.disabledLanguages';
const isCursorApp = () => !!vscode.cursor || /cursor/i.test(vscode.env.appName || '');
const isAntigravityApp = () => /antigravity/i.test(vscode.env.appName || '');

let lastDismissAt = 0;
/** Dismisses Antigravity Supercomplete / inline ghost popups while a Ghost Coder session is running. */
function dismissIdeCompletions() {
  if (!session || !vscode.commands || typeof vscode.commands.executeCommand !== 'function') return;
  if (!vscode.workspace.getConfiguration('ghostCoder').get('disableConflictingFeatures')) return;
  const now = Date.now();
  if (now - lastDismissAt < 80) return;
  lastDismissAt = now;
  if (isAntigravityApp()) {
    Promise.resolve(vscode.commands.executeCommand('antigravity.prioritized.supercompleteEscape')).catch(() => {});
  }
  Promise.resolve(vscode.commands.executeCommand('editor.action.inlineSuggest.hide')).catch(() => {});
}

let ctx;
let session = null;
let deco;
let statusItem;
let panel = null; // some panel is open (the side bar view and/or the floating one)
let sideView = null; // the side bar view (PanelViewProvider)
let floating = null; // the panel opened as an editor tab that can be moved to its own window (openFloating)
let lens = null; // fires when the CodeLens above the step has to be asked for again
let lensSig = '';
let checking = false;
let lastOutcome = null; // summary of the last finished/stopped session (for agent status)
let lastStruggles = []; // the lines the user mistyped in it, when an agent made the plan
let lastPanelState = null; // what the panel shows after a session ended (finished / stopped)
let lastStopped = null; // snapshot of the last stopped session so the user can resume right from where it stopped
let preparing = null; // { prompt, abort } while a plan is being requested
let lastEditor = null; // the last focused text editor (the panel takes the focus away from it)
let idleTimer = null; // resets the status bar after a finished session

const keyOf = (uri) => (process.platform === 'win32' && uri.scheme === 'file' ? uri.fsPath.toLowerCase() : uri.toString());
const relOf = (uri) => vscode.workspace.asRelativePath(uri, false);
const isEditStep = (kind) => kind === 'type' || kind === 'delete_code';
const OWN_PLANS = ['api', 'file', 'practice']; // plan sources that are not a connected agent

async function exists(uri) {
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch (_) {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Settings override / restore                                          */
/* ------------------------------------------------------------------ */

const overridesFile = () => path.join(ctx.globalStorageUri.fsPath, 'saved-settings.json');
let overridesWork = Promise.resolve();
/** One change of the shared settings after the other; a problem never stops a session. */
function queueOverrides(work) {
  overridesWork = overridesWork.then(work).catch((err) => console.error(`Ghost Coder: couldn't change the editor settings: ${err.message}`));
  return overridesWork;
}

function readOverridden() {
  const saved = {};
  const read = (full) => {
    const [section, ...rest] = full.split('.');
    saved[full] = vscode.workspace.getConfiguration(section).inspect(rest.join('.'))?.globalValue ?? null;
  };
  OVERRIDES.forEach(([full]) => read(full));
  if (isCursorApp()) read(CURSOR_TAB_LANGS);
  return saved;
}

async function applyOverrides() {
  if (!vscode.workspace.getConfiguration('ghostCoder').get('disableConflictingFeatures')) return;
  await queueOverrides(() => overrides.claim(overridesFile(), readOverridden, async () => {
    for (const [full, value] of OVERRIDES) {
      const [section, ...rest] = full.split('.');
      try {
        await vscode.workspace.getConfiguration(section).update(rest.join('.'), value, vscode.ConfigurationTarget.Global);
      } catch (_) { /* setting not available in this editor */ }
    }
  }));
}

/** Disables Cursor Tab for this language during the session (restoreOverrides puts the old list back). */
async function disableCursorTabFor(languageId) {
  if (!isCursorApp() || !languageId) return;
  if (!vscode.workspace.getConfiguration('ghostCoder').get('disableConflictingFeatures')) return;
  const cfg = vscode.workspace.getConfiguration('cursor');
  const current = cfg.get('cpp.disabledLanguages');
  const list = Array.isArray(current) ? current : [];
  if (list.includes(languageId)) return;
  try {
    await cfg.update('cpp.disabledLanguages', [...list, languageId], vscode.ConfigurationTarget.Global);
  } catch (_) { /* older Cursor: setting doesn't exist */ }
}

async function putBack(saved) {
  for (const full of Object.keys(saved)) {
    const [section, ...rest] = full.split('.');
    const cfg = vscode.workspace.getConfiguration(section);
    try {
      await cfg.update(rest.join('.'), saved[full] === null ? undefined : saved[full], vscode.ConfigurationTarget.Global);
    } catch (_) { /* ignore */ }
  }
}

/** This window runs no session: the user's settings come back, unless another window's session still needs them off. */
async function restoreOverrides() {
  if (!ctx) return;
  await queueOverrides(async () => {
    const old = ctx.globalState.get(SAVED_SETTINGS_KEY); // left by a crash of an older version
    if (old) {
      await putBack(old);
      await ctx.globalState.update(SAVED_SETTINGS_KEY, undefined);
    }
    await overrides.release(overridesFile(), putBack);
  });
}

/* ------------------------------------------------------------------ */
/* Activation                                                           */
/* ------------------------------------------------------------------ */

function activate(context) {
  ctx = context;
  restoreOverrides(); // in case a previous session crashed (another window's running session is left alone)

  deco = {
    region: vscode.window.createTextEditorDecorationType({
      backgroundColor: 'rgba(120, 160, 255, 0.07)',
      rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
    }),
    ghost: vscode.window.createTextEditorDecorationType({
      after: { color: new vscode.ThemeColor('editorGhostText.foreground'), fontStyle: 'italic' },
      rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
    }),
    error: vscode.window.createTextEditorDecorationType({
      backgroundColor: 'rgba(255, 60, 60, 0.22)',
      border: '1px solid rgba(255, 60, 60, 0.75)',
      borderRadius: '2px',
      overviewRulerColor: 'rgba(255, 60, 60, 0.9)',
      overviewRulerLane: vscode.OverviewRulerLane.Right,
      rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
    }),
    hint: vscode.window.createTextEditorDecorationType({
      after: { color: new vscode.ThemeColor('errorForeground'), margin: '0 0 0 1em' },
      rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
    }),
    del: vscode.window.createTextEditorDecorationType({
      backgroundColor: 'rgba(255, 60, 60, 0.14)',
      textDecoration: 'line-through rgba(255, 80, 80, 0.9)',
      overviewRulerColor: 'rgba(255, 60, 60, 0.9)',
      overviewRulerLane: vscode.OverviewRulerLane.Right,
      rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
    }),
    nav: vscode.window.createTextEditorDecorationType({
      after: { color: new vscode.ThemeColor('editorInfo.foreground'), margin: '0 0 0 0.6em', fontWeight: 'bold' },
      rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
    }),
    // The ghost in the gutter, next to the first line of the step (ghostCoder.editorGuide).
    guide: vscode.window.createTextEditorDecorationType({
      gutterIconSize: 'contain',
      ...(ctx.asAbsolutePath ? {
        light: { gutterIconPath: ctx.asAbsolutePath('media/ghost-dark.svg') },
        dark: { gutterIconPath: ctx.asAbsolutePath('media/ghost.svg') },
      } : {}),
    }),
  };

  lastEditor = vscode.window.activeTextEditor || null;
  statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusItem.command = 'ghostCoder.showPanel';
  lens = new vscode.EventEmitter();
  idleStatus();

  context.subscriptions.push(
    ...Object.values(deco),
    statusItem,
    lens,
    vscode.languages.registerCodeLensProvider({ scheme: 'file' }, { onDidChangeCodeLenses: lens.event, provideCodeLenses: provideStepLenses }),
    vscode.workspace.onDidChangeConfiguration(onConfigChange),
    vscode.commands.registerCommand('ghostCoder.explainStep', explainStep),
    vscode.commands.registerCommand('ghostCoder.explainLine', explainLine),
    vscode.commands.registerCommand('ghostCoder.openFloating', openFloating),
    vscode.commands.registerCommand('ghostCoder.start', startCommand),
    vscode.commands.registerCommand('ghostCoder.prevStep', prevStep),
    vscode.commands.registerCommand('ghostCoder.skipStep', skipStep),
    vscode.commands.registerCommand('ghostCoder.resume', resumeStopped),
    vscode.commands.registerCommand('ghostCoder.practiceMistakes', practiceMistakes),
    vscode.commands.registerCommand('ghostCoder.openPlanFile', openPlanFile),
    vscode.commands.registerCommand('ghostCoder.checkStep', () => checkFileStep(true)),
    vscode.commands.registerCommand('ghostCoder.stop', () => stopSession('Stopped.')),
    vscode.commands.registerCommand('ghostCoder.acceptGhost', acceptGhost),
    vscode.commands.registerCommand('ghostCoder.cycleGhostMode', cycleGhostMode),
    vscode.commands.registerCommand('ghostCoder.showPanel', () => ensurePanel(true)),
    vscode.window.registerWebviewViewProvider(VIEW_ID, new PanelViewProvider(), { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.commands.registerCommand('ghostCoder.setApiKey', setApiKey),
    vscode.workspace.onDidChangeTextDocument(onDocChange),
    vscode.workspace.onDidCreateFiles(() => checkFileStep(false)),
    vscode.workspace.onDidDeleteFiles(() => checkFileStep(false)),
    // VS Code 1.93+ with shell integration: a "run" step ends by itself when its command succeeds.
    ...(vscode.window.onDidEndTerminalShellExecution ? [vscode.window.onDidEndTerminalShellExecution(onCommandEnd)] : []),
    vscode.window.onDidChangeVisibleTextEditors(() => render()),
    vscode.window.onDidChangeActiveTextEditor((e) => { if (e) lastEditor = e; updateTypingContext(); }),
    vscode.window.onDidChangeTextEditorSelection((e) => { if (session && session.cur && session.cur.kind === 'type') render(); }),
  );

  // Cursor Agent bridge (MCP tool + rule).
  // A panel left open last time is restored without ensurePanel(): place it here too (once, see placePanelOnce).
  // Then open it if the user wants it at startup (the editor keeps the focus).
  placePanelOnce().then(() => {
    if (vscode.workspace.getConfiguration('ghostCoder').get('openOnStartup') !== false) ensurePanel(false);
  });

  agent.setup(context, { startSession, confirmReplace, getStatus, keyOf, resolveIn, stopSession, onAgentChange: () => { postHostInfo(); postAgents(); } });

  // Quiet auto-update from GitHub Releases (VSIX install). Delayed so activation stays snappy.
  setTimeout(() => { autoUpdateIfNeeded().catch((err) => console.error('Ghost Coder auto-update:', err)); }, 4000);
}

async function deactivate() {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  setTypingContext(false);
  await agent.teardown();
  await restoreOverrides();
}

function isInsideRoot(rootFsPath, targetFsPath) {
  const norm = (p) => {
    const resolved = path.resolve(p).replace(/[\\/]+$/, '');
    return process.platform === 'win32' || process.platform === 'darwin' ? resolved.toLowerCase() : resolved;
  };
  const base = norm(rootFsPath);
  const full = norm(targetFsPath);
  return full === base || full.startsWith(base + path.sep);
}

/** Resolves a file path against a root folder and enforces containment inside root (also used by agent validation). */
function resolveIn(root, file) {
  if (typeof file !== 'string' || !file.trim() || file.includes('\0')) return null;
  const isAbs = /^([a-zA-Z]:[\\/]|\/)/.test(file);
  if (root) {
    const rootFs = root.fsPath || root.path || '';
    if (!rootFs) return null;
    const candidateFs = isAbs ? path.resolve(file) : path.resolve(rootFs, file);
    if (!isInsideRoot(rootFs, candidateFs)) return null;
    if (isAbs) return vscode.Uri.file(file);
    const parts = file.replace(/\\/g, '/').replace(/^\.\//, '').split('/').filter(Boolean);
    return vscode.Uri.joinPath(root, ...parts);
  }
  return isAbs ? vscode.Uri.file(file) : null;
}

/* ------------------------------------------------------------------ */
/* Commands                                                               */
/* ------------------------------------------------------------------ */

async function setApiKey() {
  const key = await vscode.window.showInputBox({
    prompt: 'Anthropic API key (console.anthropic.com)',
    password: true,
    ignoreFocusOut: true,
  });
  if (key) {
    await ctx.secrets.store(SECRET_KEY, key.trim());
    vscode.window.showInformationMessage('Ghost Coder: API key saved.');
  }
}

/** The saved key (or ANTHROPIC_API_KEY), without asking. */
async function storedApiKey() {
  return (await ctx.secrets.get(SECRET_KEY)) || process.env.ANTHROPIC_API_KEY || null;
}

async function getApiKey() {
  let key = await ctx.secrets.get(SECRET_KEY);
  if (!key) key = process.env.ANTHROPIC_API_KEY;
  if (!key) {
    await setApiKey();
    key = await ctx.secrets.get(SECRET_KEY);
  }
  return key;
}

async function collectContext(doc) {
  const folder = vscode.workspace.getWorkspaceFolder(doc.uri);
  let projectFiles = [];
  if (folder) {
    try {
      const uris = await vscode.workspace.findFiles(new vscode.RelativePattern(folder, '**/*'), EXCLUDE, 400);
      projectFiles = uris.map(relOf).sort();
    } catch (_) { /* continue without the file list */ }
  }
  const otherFiles = [];
  let budget = 40000;
  for (const d of vscode.workspace.textDocuments) {
    if (d.uri.scheme !== 'file' || keyOf(d.uri) === keyOf(doc.uri) || isSecretFile(d.uri.path)) continue;
    const t = d.getText();
    if (t.length > budget) continue;
    budget -= t.length;
    otherFiles.push({ path: relOf(d.uri), text: t });
  }
  let root = null;
  if (folder) root = folder.uri;
  else if (doc.uri.scheme === 'file') root = vscode.Uri.joinPath(doc.uri, '..');
  return { projectFiles, otherFiles, root };
}

/** Asks before a new session takes the place of the running one. */
async function stopRunning() {
  const asked = session;
  if (!asked) return true;
  const ans = await vscode.window.showWarningMessage('A session is already running. Stop it and start a new one?', 'Yes', 'No');
  if (ans !== 'Yes') return false;
  // The question can stay open for long: only the session it was about is stopped, never one started since.
  if (session === asked) await stopSession(null);
  return !session;
}

/**
 * Ctrl+Alt+G asks for the task in an input box; the panel passes it in (taskFromPanel).
 * Problems are reported where the request came from: a notification, or the panel.
 */
async function startCommand(taskFromPanel) {
  const fromPanel = typeof taskFromPanel === 'string';
  const fail = (msg) => {
    if (fromPanel) postPanel({ type: 'error', message: msg });
    else vscode.window.showWarningMessage(`Ghost Coder: ${msg}`);
  };
  // Clicking in the panel takes the focus away from the editor, so fall back to the last one used.
  const editor = vscode.window.activeTextEditor || lastEditor;
  if (!editor || editor.document.isClosed) {
    fail('open a file first.');
    return;
  }
  if (!(await stopRunning())) return;
  const prompt = fromPanel ? taskFromPanel.trim() : await vscode.window.showInputBox({
    prompt: 'What do you want to do? (AI finds the solution, you type the code)',
    placeHolder: 'e.g. add a function that sorts this list by date',
    ignoreFocusOut: true,
  });
  if (!prompt) return;
  const apiKey = fromPanel ? await storedApiKey() : await getApiKey();
  if (!apiKey) {
    if (fromPanel) fail('set your Anthropic API key in the panel settings first.');
    return;
  }

  const cfg = vscode.workspace.getConfiguration('ghostCoder');
  const doc = editor.document;
  if (isSecretFile(doc.uri.path)) {
    const ans = await vscode.window.showWarningMessage(
      `${relOf(doc.uri)} looks like a file with passwords or keys. Its whole content would be sent to the Anthropic API with your task.`,
      { modal: true },
      'Send it anyway',
    );
    if (ans !== 'Send it anyway') return;
  }
  const cursor = editor.selection.active;
  const selection = editor.selection.isEmpty ? '' : doc.getText(editor.selection);

  let plan;
  let context;
  const ac = new AbortController();
  preparing = { prompt, abort: () => ac.abort() };
  lastPanelState = null;
  await ensurePanel(false);
  try {
    context = await collectContext(doc);
    plan = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'Ghost Coder: preparing the solution…', cancellable: true },
      async (_p, token) => {
        token.onCancellationRequested(() => ac.abort());
        const ask = async (user) => parsePlan(await callClaude({
          apiKey,
          model: cfg.get('model'),
          maxTokens: cfg.get('maxTokens'),
          effort: cfg.get('effort'),
          system: SYSTEM_PROMPT(cfg.get('explanationLanguage')),
          user,
          signal: ac.signal,
        }));
        const user = buildUserMessage({
          fileName: relOf(doc.uri),
          languageId: doc.languageId,
          text: doc.getText(),
          cursorLine: cursor.line,
          selection,
          prompt,
          projectFiles: context.projectFiles,
          otherFiles: context.otherFiles,
        });
        // Checked like an agent's plan; one that does not fit the files goes back to the model once.
        const check = (p) => agent.validatePlan(p, context.root, doc.uri, { addMissing: true });
        const first = await ask(user);
        const problems = await check(first);
        if (!problems.length) return first;
        const second = await ask(buildRetryMessage(user, problems));
        const left = await check(second);
        if (left.length) throw new Error(`The plan does not fit your files, so it was not started. ${left[0]}`);
        return second;
      },
    );
  } catch (err) {
    if (err && err.name === 'AbortError') return;
    if (fromPanel) postPanel({ type: 'error', message: String(err.message || err) });
    else vscode.window.showErrorMessage(`Ghost Coder: ${err.message || err}`);
    return;
  } finally {
    preparing = null;
    updatePanel();
  }

  await startSession({
    plan,
    prompt,
    root: context.root,
    originUri: doc.uri,
    viewColumn: editor.viewColumn,
    lastEnd: { [keyOf(doc.uri)]: doc.offsetAt(cursor) },
  });
}

/**
 * Starts a session with a plan. Used by both the Ctrl+Alt+G (API) path and the Cursor Agent (MCP) path.
 * lastEnd: file key -> offset where the first "type" step starts (end of file if absent).
 * practice: the user's own mistyped lines (mistakes.js); not a plan to resume, list or tell an agent about.
 */
async function startSession({ plan, prompt, root, originUri, viewColumn, lastEnd = {}, openAbove = {}, agentName = 'api', replayOf = null, startStepIdx = 0, existingStepSnapshots = null, practice = false }) {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  if (session) await stopSession(null);
  const config = vscode.workspace.getConfiguration('ghostCoder');
  const chosenMode = config.get('ghostMode') || 'line';
  const priorRuns = replayOf ? replayOf.runs : 0;
  const recallOn = config.get('recallMode') === true && priorRuns > 0;
  const clampedStart = Math.max(0, Math.min(startStepIdx || 0, Math.max(0, plan.steps.length - 1)));
  for (let i = 0; i < clampedStart; i++) plan.steps[i].done = true;
  session = {
    root,
    originUri,
    viewColumn: viewColumn || vscode.ViewColumn.One,
    prompt,
    plan,
    stepIdx: clampedStart,
    cur: null, // state of the active step: { kind, uri, key, start, end, ... }
    lastEnd: { ...lastEnd }, // per-file "where you left off"
    openAbove: { ...openAbove }, // after a deletion: open the new line above the line at this offset
    stepSnapshots: existingStepSnapshots ? { ...existingStepSnapshots } : {},
    result: null,
    doneTimer: null,
    poll: null,
    ghostMode: recallOn ? history.recallMode(chosenMode, priorRuns) : chosenMode,
    recall: recallOn ? priorRuns + 1 : 0, // the run number of a plan practised again in recall mode
    historyId: replayOf ? replayOf.id : null, // a plan started again keeps its history entry (and its run count)
    priorRuns,
    prevResult: replayOf && replayOf.lastResult ? replayOf.lastResult : null,
    finished: false,
    stats: { errors: 0, skipped: 0, startedAt: Date.now() },
    tracker: new StatsTracker(agentName, Date.now()), // daily stats (stats.js)
    lastErrorAt: null,
    practice,
    struggles: new Map(), // the mistyped lines: "step:line number" -> { file, line, count }
  };
  if (!practice) {
    lastOutcome = null;
    lastStruggles = [];
  }
  lastPanelState = null;
  lastStopped = null;
  await applyOverrides();
  await ensurePanel(false);
  await beginStep(clampedStart);
}

const REPLACE_WAIT_MS = 45 * 1000; // the bridge gives up on a call after 60 seconds
let askingReplace = false;
/** An agent sent a plan: with a session running the user decides (no answer: the running plan stays). */
async function confirmReplace(agentName) {
  if (!session) return true;
  if (askingReplace) return false;
  askingReplace = true;
  let timer;
  let late = false;
  try {
    const asked = vscode.window.showWarningMessage(
      `Ghost Coder: ${agentName === 'mcp' ? 'your agent' : agentName} sent a new plan. Replace the running one (step ${session.stepIdx + 1}/${session.plan.steps.length})?${session.practice ? '' : ' You can resume it later from the recent plans.'}`,
      'Replace',
      'Keep the running plan',
    );
    asked.then((pick) => {
      if (late && pick === 'Replace') vscode.window.showInformationMessage('Ghost Coder: that plan is not waiting any more. Ask the agent to send it again.');
    }, () => {});
    const pick = await Promise.race([asked, new Promise((r) => { timer = setTimeout(() => { late = true; r(null); }, REPLACE_WAIT_MS); })]);
    return pick === 'Replace' || !session;
  } finally {
    clearTimeout(timer);
    askingReplace = false;
  }
}

/** Status summary the agent can query. */
function getStatus() {
  if (session && !session.practice) {
    const step = currentStep();
    return {
      state: 'in_progress',
      step: session.stepIdx + 1,
      totalSteps: session.plan.steps.length,
      currentStep: { kind: step.kind, title: step.title, file: step.file },
      errorsSoFar: session.stats.errors,
      skippedSoFar: session.stats.skipped,
    };
  }
  if (!lastOutcome) return { state: 'idle' };
  const share = vscode.workspace.getConfiguration('ghostCoder').get('shareMistakes') !== false;
  return share && lastStruggles.length ? { ...lastOutcome, struggledLines: lastStruggles } : lastOutcome;
}

/** The mistyped lines of a session whose plan an agent made: they are lines of its own plan. */
const strugglesForAgent = (s) => (OWN_PLANS.includes(s.tracker.agent) ? [] : mistakes.struggledLines([...s.struggles.values()]));

async function prevStep() {
  if (!session) return;
  if (session.stepIdx <= 0) {
    vscode.window.setStatusBarMessage('Ghost Coder: already at the first step.', 2500);
    return;
  }
  clearStepTimers();
  clearDecorations();

  // If the current type step auto-inserted a blank newline/indent and nothing was typed yet, clean it up.
  const cur = session.cur;
  if (cur && cur.kind === 'type' && cur.start != null && cur.start === cur.end && cur.autoInsert) {
    try {
      const ed = await openEditor(cur.uri);
      const doc = ed.document;
      const { from, text } = cur.autoInsert;
      if (from >= 0 && from + text.length <= doc.getText().length) {
        const range = new vscode.Range(doc.positionAt(from), doc.positionAt(from + text.length));
        if (doc.getText(range) === text) {
          session.cur = null;
          await ed.edit((eb) => eb.delete(range), { undoStopBefore: true, undoStopAfter: true });
        }
      }
    } catch (_) { /* ignore cleanup errors */ }
  }
  if (!session) return;

  const targetIdx = session.stepIdx - 1;
  const prev = session.plan.steps[targetIdx];
  prev.done = false;
  prev.skipped = false;
  delete prev._credit;

  // If the previous type step's inserted text is still sitting at its exact range (e.g. accidental Skip),
  // remove it so the user can re-type cleanly. If they already pressed Ctrl+Z, it won't match and stays untouched.
  if (prev.kind === 'type' && prev._inserted && prev._inserted.text) {
    try {
      const uri = resolveUri(prev.file);
      if (uri) {
        const ed = await openEditor(uri);
        const doc = ed.document;
        const { start, end, text } = prev._inserted;
        if (start >= 0 && end <= doc.getText().length && end > start) {
          const range = new vscode.Range(doc.positionAt(start), doc.positionAt(end));
          if (doc.getText(range) === text) {
            session.cur = null;
            await ed.edit((eb) => eb.delete(range), { undoStopBefore: true, undoStopAfter: true });
          }
        }
      }
    } catch (_) { /* ignore */ }
  }
  delete prev._inserted;
  if (!session) return;

  const snap = session.stepSnapshots && session.stepSnapshots[targetIdx];
  if (snap) {
    session.lastEnd = { ...snap.lastEnd };
    session.openAbove = { ...snap.openAbove };
  }
  await beginStep(targetIdx);
}

async function skipStep() {
  if (!session || !session.cur) return;
  const cur = session.cur;
  const step = currentStep();

  if (cur.kind === 'type') {
    if (cur.start == null) return;
    const editor = await openEditor(cur.uri);
    const res = session.result || match('', step.code, step._pairs, matchOpts(step));
    const doc = editor.document;
    markSkipped(step);
    if (res.holes && res.holes.length) {
      // Some brackets are still empty: replace the whole region with the correct code (first-line indent is already there).
      const range = new vscode.Range(doc.positionAt(cur.start), doc.positionAt(cur.end));
      await editor.edit((eb) => eb.replace(range, step.code.replace(/^[ \t]*/, '')));
    } else {
      const from = res.error ? cur.start + res.errorAt : cur.end;
      const range = new vscode.Range(doc.positionAt(from), doc.positionAt(cur.end));
      await editor.edit((eb) => eb.replace(range, step.code.slice(res.targetIndex)));
    }
    // onDocChange evaluates and moves to the next step.
  } else if (cur.kind === 'delete_code') {
    if (cur.start == null) return;
    const editor = await openEditor(cur.uri);
    const doc = editor.document;
    markSkipped(step);
    await editor.edit((eb) => eb.delete(new vscode.Range(doc.positionAt(cur.start), doc.positionAt(cur.end))));
  } else if (cur.kind === 'create_file') {
    markSkipped(step);
    await vscode.workspace.fs.writeFile(cur.uri, new Uint8Array());
    await checkFileStep(false);
  } else if (cur.kind === 'delete_file') {
    // Deleting a file may be irreversible: never delete on the user's behalf.
    markSkipped(step);
    vscode.window.showInformationMessage(`Ghost Coder: skipped without deleting ${relOf(cur.uri)}. You can delete it by hand later.`);
    await completeStep();
  } else if (cur.kind === 'run') {
    // A command is never run on the user's behalf.
    markSkipped(step);
    vscode.window.showInformationMessage(`Ghost Coder: skipped without running "${step.code}".`);
    await completeStep();
  }
}

function markSkipped(step) {
  if (!step.skipped) session.stats.skipped++;
  step.skipped = true;
  // Credit what was typed before skipping (the skip then fills in the rest).
  const cur = session.cur;
  const res = cur && cur.kind === 'type' ? session.result : null;
  step._credit = stepCredit(step.kind, step.code, cur && cur.typed, res && res.error ? res.errorAt : null, true, (cur && cur.accepted) || 0);
}

function getTabAcceptMode() {
  const m = vscode.workspace.getConfiguration('ghostCoder').get('tabAccept');
  return ['line', 'word', 'off'].includes(m) ? m : 'line';
}

let typingContextValue = false;
function setTypingContext(active) {
  const next = !!active;
  if (next === typingContextValue) return;
  typingContextValue = next;
  if (vscode.commands && typeof vscode.commands.executeCommand === 'function') {
    Promise.resolve(vscode.commands.executeCommand('setContext', 'ghostCoder.typing', next)).catch(() => {});
  }
}

function updateTypingContext() {
  const cur = session && session.cur;
  const activeEd = vscode.window.activeTextEditor;
  const active = !!(getTabAcceptMode() !== 'off' && cur && cur.kind === 'type' && cur.start != null && activeEd && keyOf(activeEd.document.uri) === cur.key);
  setTypingContext(active);
}

async function acceptGhost() {
  const tabMode = getTabAcceptMode();
  const editor = vscode.window.activeTextEditor;
  const cur = session && session.cur;
  if (tabMode === 'off' || !session || !cur || cur.kind !== 'type' || cur.start == null || !editor || keyOf(editor.document.uri) !== cur.key) {
    if (vscode.commands && typeof vscode.commands.executeCommand === 'function') {
      await vscode.commands.executeCommand('tab');
    }
    return;
  }
  const doc = editor.document;
  const step = currentStep();
  if (!step) return;
  if (!step._pairs) step._pairs = bracketPairs(step.code);
  const typed = doc.getText(new vscode.Range(doc.positionAt(cur.start), doc.positionAt(cur.end)));
  const res = session.result || match(typed, step.code, step._pairs, matchOpts(step, doc, cur.start));
  if (res.done && !res.error) return;

  // If the user typed outside an unfilled bracket hole, clear the stray outside text and jump into the hole.
  if (res.error && res.holes && res.holes.length && res.errorAt > res.holes[0].typedAt) {
    const errRange = new vscode.Range(doc.positionAt(cur.start + res.errorAt), doc.positionAt(cur.end));
    await editor.edit((eb) => eb.delete(errRange), { undoStopBefore: true, undoStopAfter: true });
    if (session && session.cur && session.cur.key === cur.key && session.result) {
      const nextPos = doc.positionAt(session.cur.start + session.result.holeAt);
      editor.selection = new vscode.Selection(nextPos, nextPos);
    }
    return;
  }

  const replaceStart = res.error ? cur.start + res.errorAt : cur.start + res.holeAt;
  const replaceEnd = res.error ? cur.end : replaceStart;
  const beforeText = typed.slice(0, res.error ? res.errorAt : res.holeAt);
  const typedEndsWs = beforeText.length === 0 || /\s$/.test(beforeText);
  const opts = Object.assign(previewOpts(step, res), { isStepStart: beforeText.length === 0 });
  const rawChunk = acceptChunk(step.code, res.targetIndex, typedEndsWs, tabMode, opts);
  if (!rawChunk) {
    if (res.error && replaceEnd > replaceStart) {
      const errRange = new vscode.Range(doc.positionAt(replaceStart), doc.positionAt(replaceEnd));
      await editor.edit((eb) => eb.delete(errRange), { undoStopBefore: true, undoStopAfter: true });
    }
    return;
  }
  const eol = vscode.EndOfLine && doc.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
  const insertText = eol === '\r\n' ? rawChunk.replace(/\r?\n/g, '\r\n') : rawChunk;
  const range = new vscode.Range(doc.positionAt(replaceStart), doc.positionAt(replaceEnd));
  // Counted before the edit: the change event may already complete the step.
  const accepted = stripWs(insertText).length;
  cur.accepted = (cur.accepted || 0) + accepted;
  const applied = await editor.edit((eb) => eb.replace(range, insertText), { undoStopBefore: true, undoStopAfter: true });
  if (applied === false) cur.accepted -= accepted;
  if (session && session.cur && session.cur.key === cur.key && session.result) {
    const nextPos = doc.positionAt(session.cur.start + session.result.holeAt);
    editor.selection = new vscode.Selection(nextPos, nextPos);
    editor.revealRange(new vscode.Range(nextPos, nextPos), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  }
}

function cycleGhostMode() {
  if (!session) {
    vscode.window.showInformationMessage('Ghost Coder: no active session.');
    return;
  }
  const modes = ['line', 'word', 'off'];
  session.ghostMode = modes[(modes.indexOf(session.ghostMode) + 1) % modes.length];
  const label = { line: 'rest of the line', word: 'next word only', off: 'off (errors only)' };
  vscode.window.setStatusBarMessage(`Ghost Coder hint mode: ${label[session.ghostMode]}`, 2500);
  render();
  updatePanel();
}

/* ------------------------------------------------------------------ */
/* Step management                                                      */
/* ------------------------------------------------------------------ */

const currentStep = () => session.plan.steps[session.stepIdx];

function resolveUri(file) {
  if (!file) return session.originUri;
  return resolveIn(session.root, file);
}

async function openEditor(uri) {
  const k = keyOf(uri);
  const visible = vscode.window.visibleTextEditors.find((e) => keyOf(e.document.uri) === k);
  if (visible) return vscode.window.showTextDocument(visible.document, { viewColumn: visible.viewColumn });
  const doc = await vscode.workspace.openTextDocument(uri);
  return vscode.window.showTextDocument(doc, { viewColumn: session ? session.viewColumn : undefined });
}

function findAnchorLine(doc, anchor, nearLine) {
  const want = stripWs(anchor);
  if (!want) return -1;
  const exact = [];
  const partial = [];
  for (let i = 0; i < doc.lineCount; i++) {
    const s = stripWs(doc.lineAt(i).text);
    if (!s) continue;
    if (s === want) exact.push(i);
    else if (s.includes(want)) partial.push(i);
  }
  const pool = exact.length ? exact : partial;
  if (!pool.length) return -1;
  const score = (x) => Math.abs(x - nearLine) + (x < nearLine ? 0.5 : 0);
  return pool.reduce((best, l) => (score(l) < score(best) ? l : best));
}

function clearStepTimers() {
  if (!session) return;
  if (session.doneTimer) clearTimeout(session.doneTimer);
  if (session.poll) clearInterval(session.poll);
  session.doneTimer = null;
  session.poll = null;
}

async function beginStep(idx) {
  if (!session) return;
  clearStepTimers();
  clearDecorations();
  if (!session.stepSnapshots) session.stepSnapshots = {};
  if (!session.stepSnapshots[idx]) {
    session.stepSnapshots[idx] = { lastEnd: { ...session.lastEnd }, openAbove: { ...session.openAbove } };
  }
  session.stepIdx = idx;
  session.cur = null;
  session.result = null;
  session.lastErrorAt = null;
  session.savedNewlines = 0;
  const step = currentStep();
  if (step.kind === 'run') {
    session.cur = { kind: 'run', uri: null, key: '', start: null, end: null };
    updateTypingContext();
    render();
    updatePanel();
    promptRunStep(step, idx);
    return;
  }
  const uri = resolveUri(step.file);
  if (!uri) {
    vscode.window.showWarningMessage(`Ghost Coder: couldn't resolve "${step.file}" (no project folder open). Skipping the step.`);
    markSkipped(step);
    await completeStep();
    return;
  }
  session.cur = { kind: step.kind, uri, key: keyOf(uri), start: null, end: null };
  updateTypingContext();
  try {
    if (step.kind === 'type') await beginType(step, uri);
    else if (step.kind === 'delete_code') await beginDeleteCode(step, uri);
    else await beginFileStep(step, uri);
  } catch (err) {
    vscode.window.showErrorMessage(`Ghost Coder: ${err.message || err}`);
  }
  updateTypingContext();
  render();
  updatePanel();
}

async function beginType(step, uri) {
  if (uri.scheme === 'file' && !(await exists(uri))) {
    // The plan forgot to create the file: have the user create it first.
    session.plan.steps.splice(session.stepIdx, 0, {
      kind: 'create_file',
      file: step.file,
      title: 'Create the file',
      explanation: "The file for this step doesn't exist yet, so create it first.",
      anchor: null,
      code: '',
    });
    await beginStep(session.stepIdx);
    return;
  }
  const editor = await openEditor(uri);
  if (!session) return;
  const doc = editor.document;
  await disableCursorTabFor(doc.languageId);
  const k = session.cur.key;
  const last = session.lastEnd[k];
  let pos;
  let fromAnchor = false;
  if (step.anchor) {
    const near = last != null ? doc.positionAt(last).line : 0;
    const line = findAnchorLine(doc, step.anchor, near);
    if (line >= 0) {
      pos = doc.lineAt(line).range.end;
      fromAnchor = true;
    } else {
      vscode.window.showWarningMessage(`Ghost Coder: line "${step.anchor.trim()}" not found, continuing where you left off.`);
    }
  }
  if (!pos) {
    pos = last != null ? doc.positionAt(last) : doc.lineAt(doc.lineCount - 1).range.end;
  }

  const line = doc.lineAt(pos.line);
  // Plan code uses absolute indentation; open the new line with that indent.
  const indent = step.code.match(/^[ \t]*/)[0];
  const openAbove = !fromAnchor && session.openAbove[k];
  delete session.openAbove[k];
  let startPos;
  let autoInsert = null;
  if (line.isEmptyOrWhitespace) {
    startPos = line.range.end;
  } else if (openAbove) {
    const insFrom = doc.offsetAt(line.range.start);
    const insText = indent + '\n';
    await editor.edit((eb) => eb.insert(line.range.start, insText), { undoStopBefore: true, undoStopAfter: true });
    autoInsert = { from: insFrom, text: insText };
    startPos = new vscode.Position(line.lineNumber, indent.length);
  } else if (pos.character < line.range.end.character && !fromAnchor) {
    startPos = pos; // mid-line: continue right here
  } else {
    const insFrom = doc.offsetAt(line.range.end);
    const insText = '\n' + indent;
    await editor.edit((eb) => eb.insert(line.range.end, insText), { undoStopBefore: true, undoStopAfter: true });
    autoInsert = { from: insFrom, text: insText };
    startPos = new vscode.Position(line.lineNumber + 1, indent.length);
  }
  if (!session || !session.cur) return;
  const off = doc.offsetAt(startPos);
  session.cur.start = off;
  session.cur.end = off;
  session.cur.autoInsert = autoInsert;
  editor.selection = new vscode.Selection(startPos, startPos);
  editor.revealRange(new vscode.Range(startPos, startPos), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  dismissIdeCompletions();
  evaluateType(doc);
}

async function beginDeleteCode(step, uri) {
  if (uri.scheme === 'file' && !(await exists(uri))) {
    vscode.window.showWarningMessage(`Ghost Coder: ${relOf(uri)} not found, skipping this delete step.`);
    await completeStep();
    return;
  }
  const editor = await openEditor(uri);
  if (!session) return;
  const doc = editor.document;
  await disableCursorTabFor(doc.languageId);
  const k = session.cur.key;
  const near = session.lastEnd[k] != null ? session.lastEnd[k] : doc.offsetAt(editor.selection.active);
  const found = findLoose(doc.getText(), step.code, near);
  if (!found) {
    vscode.window.showWarningMessage('Ghost Coder: the code to delete was not found (maybe already deleted), skipping.');
    await completeStep();
    return;
  }
  // Expand to whole lines: if the rest of the line is blank, include the line (and its newline).
  let { start, end } = found;
  const sPos = doc.positionAt(start);
  const sLine = doc.lineAt(sPos.line);
  if (!sLine.text.slice(0, sPos.character).trim()) start = doc.offsetAt(sLine.range.start);
  const ePos = doc.positionAt(end);
  const eLine = doc.lineAt(ePos.line);
  if (!eLine.text.slice(ePos.character).trim()) {
    end = eLine.lineNumber + 1 < doc.lineCount
      ? doc.offsetAt(new vscode.Position(eLine.lineNumber + 1, 0))
      : doc.offsetAt(eLine.range.end);
  }
  Object.assign(session.cur, { start, end, snapshot: doc.getText(), wrongPlace: false, goodSnapshot: null });
  const p = doc.positionAt(start);
  editor.selection = new vscode.Selection(p, p);
  editor.revealRange(new vscode.Range(p, doc.positionAt(end)), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  evaluateDelete(doc);
}

async function beginFileStep(step, uri) {
  const wantExists = step.kind === 'create_file';
  if ((await exists(uri)) === wantExists) {
    vscode.window.setStatusBarMessage(`Ghost Coder: ${relOf(uri)} ${wantExists ? 'already exists' : 'is already gone'}, skipping.`, 3000);
    await completeStep();
    return;
  }
  if (!session) return;
  // Poll so changes made outside the Explorer (terminal etc.) are caught too.
  session.poll = setInterval(() => checkFileStep(false), 1000);
  promptFileStep(step, uri, session.stepIdx);
}

async function promptFileStep(step, uri, idx) {
  const rel = relOf(uri);
  const create = step.kind === 'create_file';
  const msg = create
    ? `📄 Create this file: ${rel}`
    : `🗑️ Delete this file: ${rel}`;
  const actions = create ? ['Copy path', 'Done, created'] : ['Reveal in Explorer', 'Copy path', 'Done, deleted'];
  const pick = await vscode.window.showInformationMessage(msg, ...actions);
  if (!session || session.stepIdx !== idx || !session.cur) return;
  if (pick === 'Copy path') {
    await vscode.env.clipboard.writeText(rel);
    vscode.window.setStatusBarMessage('Ghost Coder: path copied', 2000);
    promptFileStep(step, uri, idx);
  } else if (pick === 'Reveal in Explorer') {
    await vscode.commands.executeCommand('revealInExplorer', uri);
    promptFileStep(step, uri, idx);
  } else if (pick) {
    const ok = await checkFileStep(true);
    if (!ok && session && session.stepIdx === idx) promptFileStep(step, uri, idx);
  }
}

/** A command step: Ghost Coder only shows the command, the user runs it. */
async function promptRunStep(step, idx) {
  const pick = await vscode.window.showInformationMessage(`▶ Run this in the terminal: ${step.code}`, 'Copy command', 'Open terminal', 'Done, I ran it');
  if (!pick || !session || session.stepIdx !== idx || currentStep() !== step) return;
  if (pick === 'Done, I ran it') {
    await completeStep();
    return;
  }
  if (pick === 'Copy command') await copyStepText();
  else await openTerminal();
  promptRunStep(step, idx);
}

/** The path of a file step or the command of a run step, to the clipboard. */
async function copyStepText() {
  const run = session.cur.kind === 'run';
  let ok = true;
  try {
    await vscode.env.clipboard.writeText(run ? currentStep().code : relOf(session.cur.uri));
  } catch (err) {
    ok = false;
    console.error(`Ghost Coder: couldn't copy: ${err.message}`);
  }
  postPanel({ type: 'copied', ok });
  vscode.window.setStatusBarMessage(ok ? `Ghost Coder: ${run ? 'command' : 'path'} copied` : "Ghost Coder: couldn't copy to the clipboard", 2000);
}

const openTerminal = () => vscode.commands.executeCommand('workbench.action.terminal.focus');

/** The user ran something in the integrated terminal: the current run step's command, and it succeeded? */
function onCommandEnd(e) {
  const step = session && session.cur && session.cur.kind === 'run' ? currentStep() : null;
  if (!step || !e.execution || !e.execution.commandLine) return;
  const tidy = (s) => String(s || '').trim().replace(/\s+/g, ' ');
  if (tidy(e.execution.commandLine.value) !== tidy(step.code) || typeof e.exitCode !== 'number') return;
  if (e.exitCode === 0) completeStep();
  else vscode.window.setStatusBarMessage(`Ghost Coder: "${step.code}" ended with exit code ${e.exitCode}. Fix it and run it again, or skip the step.`, 8000);
}

async function checkFileStep(manual) {
  if (!session || !session.cur || isEditStep(session.cur.kind) || checking) return false;
  if (session.cur.kind === 'run') {
    if (manual) await completeStep(); // the user says so
    return manual;
  }
  checking = true;
  try {
    const { uri, kind } = session.cur;
    const idx = session.stepIdx;
    const ok = (await exists(uri)) === (kind === 'create_file');
    if (!session || session.stepIdx !== idx) return false;
    if (ok) {
      checking = false;
      await completeStep();
      return true;
    }
    if (manual) {
      vscode.window.showWarningMessage(
        kind === 'create_file'
          ? `Ghost Coder: ${relOf(uri)} doesn't seem to exist yet. Check the path and file name.`
          : `Ghost Coder: ${relOf(uri)} still exists.`,
      );
    }
    return false;
  } finally {
    checking = false;
  }
}

async function completeStep() {
  if (!session) return;
  clearStepTimers();
  const step = currentStep();
  step.done = true;
  const credit = step.skipped ? step._credit : stepCredit(step.kind, step.code, null, null, false, (session.cur && session.cur.accepted) || 0);
  session.tracker.step({ skipped: !!step.skipped, ...credit });
  const cur = session.cur;
  if (cur && cur.kind === 'type') step._byHand = !step.skipped && !cur.accepted;
  if (cur && (cur.kind === 'type' || cur.kind === 'delete_code')) {
    const doc = vscode.workspace.textDocuments.find((d) => keyOf(d.uri) === cur.key);
    saveSessionDoc(doc);
  }
  if (cur && cur.start != null) {
    const doc = vscode.workspace.textDocuments.find((d) => keyOf(d.uri) === cur.key);
    if (cur.kind === 'type') {
      step._inserted = { key: cur.key, start: cur.start, end: cur.end, text: cur.typed || '' };
      session.lastEnd[cur.key] = cur.end;
      delete session.openAbove[cur.key];
    } else if (cur.kind === 'delete_code' && doc) {
      // The next "type" step goes where the deleted code was.
      const p = doc.positionAt(cur.start);
      const line = doc.lineAt(p.line);
      if (line.isEmptyOrWhitespace) {
        session.lastEnd[cur.key] = doc.offsetAt(line.range.end);
      } else {
        // Open a new line ABOVE the line that moved up into the deleted code's place.
        session.lastEnd[cur.key] = doc.offsetAt(line.range.start);
        session.openAbove[cur.key] = true;
      }
      if (cur.wrongPlace) {
        vscode.window.showWarningMessage('Ghost Coder: you also changed something outside the red area, you may want to check it.');
      }
    }
  }
  session.cur = null;
  updateTypingContext();
  if (session.stepIdx + 1 < session.plan.steps.length) {
    await beginStep(session.stepIdx + 1);
    return;
  }
  session.finished = true;
  const secs = Math.round((Date.now() - session.stats.startedAt) / 1000);
  const { errors, skipped } = session.stats;
  const summary = session.tracker.end('finished', Date.now());
  const wpmSecs = summary.activeSeconds >= 2 ? summary.activeSeconds : secs;
  const wpm = summary.chars >= 10 && wpmSecs >= 2 ? Math.max(1, Math.min(300, Math.round((summary.chars / 5) / (wpmSecs / 60)))) : 0;
  const runResult = { secs, errors, wpm };
  clearDecorations();
  lastPanelState = Object.assign(panelState(), {
    phase: 'finished',
    result: Object.assign({ secs, errors, skipped, wpm }, session.prevResult ? { prev: session.prevResult } : {}),
  });
  lastPanelState.steps.forEach((s) => { s.done = true; });
  statusItem.text = '$(check) Ghost Coder: done';
  if (!session.practice) {
    lastOutcome = {
      state: 'finished',
      totalSteps: session.plan.steps.length,
      seconds: secs,
      typingErrors: errors,
      skippedSteps: session.plan.steps.filter((s) => s.skipped).map((s) => ({ kind: s.kind, title: s.title, file: s.file })),
    };
    lastStruggles = strugglesForAgent(session);
  }
  vscode.window.showInformationMessage(
    `Ghost Coder: all steps done 🎉 (${secs}s, ${errors} mistakes${skipped ? `, ${skipped} steps skipped` : ''})`,
  );
  saveStats(session, 'finished');
  saveMistakes(session);
  saveHistory(session, 'finished', runResult);
  session = null;
  updatePanel(); // before the settings go back: that can take a second, and the panel's buttons wait for this
  await restoreOverrides();
  statusItem.backgroundColor = undefined;
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { idleTimer = null; if (!session) idleStatus(); }, 8000);
}

let statsWrite = Promise.resolve();
/** Adds the ended session to the daily stats file (shared with Visual Studio) in the background. */
function saveStats(s, outcome) {
  const summary = s.tracker.end(outcome, Date.now());
  statsWrite = statsWrite.then(() => recordSession(summary)).then(({ movedAside }) => {
    if (movedAside) vscode.window.showWarningMessage(`Ghost Coder: the stats file couldn't be read, so it was moved to ${movedAside} and a new one was started.`);
  }, (err) => console.error(`Ghost Coder: couldn't save stats: ${err.message}`)).then(postStats);
}

let historyWrite = Promise.resolve();
/** Adds the ended session's plan to the recent plans (history.js, shared with Visual Studio) in the background. */
function saveHistory(s, outcome, lastResult = null) {
  if (s.practice) return;
  const entry = {
    id: s.historyId || history.newPlanId(),
    at: Date.now(),
    root: s.root ? s.root.fsPath : '',
    task: s.prompt || '',
    summary: s.plan.summary || '',
    agent: s.tracker ? s.tracker.agent : 'api',
    outcome,
    done: outcome === 'finished' ? s.plan.steps.length : s.stepIdx,
    runs: s.priorRuns + (outcome === 'finished' ? 1 : 0),
    steps: s.plan.steps,
  };
  if (lastResult) entry.lastResult = lastResult;
  else if (s.prevResult) entry.lastResult = s.prevResult;
  historyWrite = historyWrite.then(() => history.recordPlan(entry))
    .then(() => postHistory(), (err) => console.error(`Ghost Coder: couldn't save the plan to the history: ${err.message}`));
}

let mistakesWrite = Promise.resolve();
/** Adds the ended session's mistyped lines to the list (mistakes.js, shared with Visual Studio) in the background. */
function saveMistakes(s) {
  const found = [...s.struggles.values()];
  const at = Date.now();
  let change = found.length ? (data) => mistakes.addMistakes(data, found, at) : null;
  if (s.practice) {
    const results = s.plan.steps.map((step) => ({
      file: step.file,
      line: step.code,
      mistakes: found.filter((f) => f.line === step.code).reduce((n, f) => n + f.count, 0),
      byHand: !!(step.done && step._byHand),
    }));
    change = (data) => mistakes.settlePractice(data, results, at);
  }
  if (!change) return;
  mistakesWrite = mistakesWrite.then(() => mistakes.updateMistakes(change))
    .then(() => postMistakes(), (err) => console.error(`Ghost Coder: couldn't save the mistyped lines: ${err.message}`));
}

/** The panel's mistyped lines (see shared/panel/PROTOCOL.md, "mistakes"). Other editors write the file too. */
async function postMistakes() {
  if (!panel) return;
  try {
    postPanel(mistakes.mistakesMessage(await mistakes.loadMistakes()));
  } catch (err) {
    console.error(`Ghost Coder: couldn't read the mistyped lines: ${err.message}`);
  }
}

/** Problems of a command that also has a button in the panel. */
function tell(message) {
  if (panel) postPanel({ type: 'error', message });
  else vscode.window.showWarningMessage(`Ghost Coder: ${message}`);
}

/** "Practice" in the panel: the user's worst lines again, in a file of our own (~/.ghost-coder/practice). */
async function practiceMistakes() {
  let plan;
  try {
    plan = mistakes.practicePlan(await mistakes.loadMistakes());
  } catch (err) {
    tell(`Couldn't read the mistyped lines (${err.message}).`);
    return;
  }
  if (!plan) { tell('There is no mistyped line to practise.'); return; }
  if (!(await stopRunning())) return;
  const root = vscode.Uri.file(path.join(path.dirname(mistakes.mistakesFile()), 'practice'));
  const uri = vscode.Uri.joinPath(root, plan.steps[0].file);
  try {
    await emptyFile(uri);
  } catch (err) {
    tell(`Couldn't prepare the practice file (${err.message}).`);
    return;
  }
  await startSession({ plan, prompt: 'Practise the lines I mistyped', root, originUri: uri, agentName: 'practice', practice: true });
}

/** Our practice file, empty; also when the last practice is still open in an editor. */
async function emptyFile(uri) {
  const open = vscode.workspace.textDocuments.find((d) => keyOf(d.uri) === keyOf(uri) && !d.isClosed);
  if (open && open.getText()) {
    const editor = await openEditor(uri);
    const doc = editor.document;
    await editor.edit((eb) => eb.delete(new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length))));
    await doc.save();
  }
  await vscode.workspace.fs.writeFile(uri, new Uint8Array());
}

async function clearMistakes() {
  const pick = await vscode.window.showWarningMessage('Forget all the lines you mistyped? They leave the practice list for good.', { modal: true }, 'Forget them');
  if (pick !== 'Forget them') return;
  try {
    await mistakes.updateMistakes((data) => ({ ...data, lines: [] }));
  } catch (err) {
    tell(`Couldn't clear the list (${err.message}).`);
  }
  await postMistakes();
}

/** "Share" in the panel: a recent plan as a file (planfile.js), where the user wants it. */
async function sharePlan(id) {
  let entry;
  let text;
  try {
    entry = (await history.loadHistory()).plans.find((p) => p.id === id);
    if (!entry) { tell('That plan is not in the history any more.'); return; }
    text = `${JSON.stringify(planfile.exportPlan(entry), null, 2)}\n`;
  } catch (err) {
    tell(err.message);
    return;
  }
  const secret = planfile.secretFilesOf(entry.steps);
  if (secret.length) {
    const pick = await vscode.window.showWarningMessage(
      `This plan has code for ${secret.join(', ')}, which looks like a file with passwords or keys. It would be in the plan file as it is.`,
      { modal: true },
      'Share it anyway',
    );
    if (pick !== 'Share it anyway') return;
  }
  const folder = (vscode.workspace.workspaceFolders || [])[0];
  const target = await vscode.window.showSaveDialog({
    title: 'Save the plan',
    defaultUri: folder ? vscode.Uri.joinPath(folder.uri, planfile.planFileName(entry)) : undefined,
    filters: { 'Ghost Coder plan': ['ghostplan.json', 'json'] },
  });
  if (!target) return;
  try {
    await vscode.workspace.fs.writeFile(target, new TextEncoder().encode(text));
    vscode.window.showInformationMessage(`Ghost Coder: the plan is in ${target.fsPath}`);
  } catch (err) {
    tell(`Couldn't save the plan (${err.message}).`);
  }
}

/** A plan file someone shared: checked against this project, shown to the user, then started. */
async function openPlanFile() {
  const folders = vscode.workspace.workspaceFolders || [];
  if (!folders.length) { tell('Open the project the plan is for first.'); return; }
  const picked = await vscode.window.showOpenDialog({
    title: 'Open a Ghost Coder plan', canSelectMany: false, defaultUri: folders[0].uri, filters: { 'Ghost Coder plan': ['json'] },
  });
  if (!picked || !picked.length) return;
  const folder = folders.length === 1 ? folders[0] : await vscode.window.showWorkspaceFolderPick({ placeHolder: 'Which project is the plan for?' });
  if (!folder) return;
  let plan;
  try {
    if ((await vscode.workspace.fs.stat(picked[0])).size > planfile.MAX_BYTES) throw new Error('That file is too big for a plan.');
    plan = planfile.parsePlanFile(new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(picked[0])));
  } catch (err) {
    tell(err.message);
    return;
  }
  const errors = await agent.validatePlan(plan, folder.uri, null);
  if (errors.length) {
    postPanel({ type: 'error', message: `This plan doesn't fit the project (${errors[0]}).`, details: errors.slice(0, 4) });
    if (!panel) tell(`This plan doesn't fit the project (${errors[0]}).`);
    return;
  }
  const name = plan.task || plan.summary || path.basename(picked[0].fsPath);
  const go = await vscode.window.showInformationMessage(`Start this plan?\n\n${name.slice(0, 300)}`, { modal: true, detail: planfile.describePlan(plan) }, 'Start');
  if (go !== 'Start' || !(await stopRunning())) return;
  const first = plan.steps.find((s) => s.file);
  await startSession({
    plan, prompt: plan.task || plan.summary, root: folder.uri, originUri: first ? resolveIn(folder.uri, first.file) : null, agentName: 'file',
  });
}

/** The panel's recent plans (see shared/panel/PROTOCOL.md, "history"). Other editors write the file too. */
async function postHistory() {
  if (!panel) return;
  try {
    const folders = (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath);
    postPanel(history.historyMessage(await history.loadHistory(), folders));
  } catch (err) {
    console.error(`Ghost Coder: couldn't read the history: ${err.message}`);
  }
}

/** The first file the steps touch (a run step has none). */
const firstFile = (root, steps) => resolveIn(root, (steps.find((s) => s.file) || {}).file);

/** "Again" in the panel: a recent plan from the start, if it still fits the files (the user undid its changes). */
async function replayPlan(id) {
  const fail = (message) => postPanel({ type: 'error', message });
  let entry;
  try {
    entry = (await history.loadHistory()).plans.find((p) => p.id === id);
  } catch (err) {
    fail(`Couldn't read the history (${err.message}).`);
    return;
  }
  if (!entry || !entry.root) { fail('That plan is not in the history any more.'); return; }
  const folders = (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath);
  if (!history.historyMessage({ plans: [entry] }, folders).plans[0].here) { fail('Open the project of that plan in this window to start it again.'); return; }
  let plan;
  try {
    plan = normalizePlan({ summary: entry.summary, steps: entry.steps });
  } catch (err) {
    fail(`That plan can't be started: ${err.message}`);
    return;
  }
  const root = vscode.Uri.file(entry.root);
  const errors = await agent.validatePlan(plan, root, null);
  if (errors.length) {
    const gs = await git.inspectPlanGitStatus(entry.root, plan.steps);
    const resetFiles = [...gs.trackedChanged, ...gs.untrackedCreated];
    postPanel({
      type: 'error',
      message: `This plan doesn't fit the files any more (${errors[0]}).${gs.canReset ? '' : ' Undo its changes first (e.g. with git) to practise it again.'}`,
      details: errors.slice(0, 4),
      replayFix: gs.canReset ? { id: entry.id, files: resetFiles, canGitReset: true } : null,
    });
    return;
  }
  await startSession({ plan, prompt: entry.task || entry.summary, root, originUri: firstFile(root, plan.steps), lastEnd: {}, agentName: entry.agent, replayOf: { id: entry.id, runs: entry.runs, lastResult: entry.lastResult || null } });
}

/** Confirmed git reset for only the files touched by a recent plan, then immediately starts replayPlan(id). */
async function resetAndReplayPlan(id) {
  const fail = (message) => postPanel({ type: 'error', message });
  let entry;
  try {
    entry = (await history.loadHistory()).plans.find((p) => p.id === id);
  } catch (err) {
    fail(`Couldn't read the history (${err.message}).`);
    return;
  }
  if (!entry || !entry.root) { fail('That plan is not in the history any more.'); return; }
  const folders = (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath);
  if (!history.historyMessage({ plans: [entry] }, folders).plans[0].here) { fail('Open the project of that plan in this window to start it again.'); return; }
  let plan;
  try {
    plan = normalizePlan({ summary: entry.summary, steps: entry.steps });
  } catch (err) {
    fail(`That plan can't be started: ${err.message}`);
    return;
  }
  const gs = await git.inspectPlanGitStatus(entry.root, plan.steps);
  if (!gs.canReset) {
    fail('No uncommitted git changes found for this plan\'s files. Undo changes manually and click Again.');
    return;
  }
  const lines = [];
  if (gs.trackedChanged.length) lines.push(`Revert via git checkout:\n• ${gs.trackedChanged.join('\n• ')}`);
  if (gs.untrackedCreated.length) lines.push(`Delete untracked file(s) created by this plan:\n• ${gs.untrackedCreated.join('\n• ')}`);
  const choice = await vscode.window.showWarningMessage(
    `Reset these files and restart the plan?\n\n${lines.join('\n\n')}\n\nThis undoes every uncommitted change in these files, also the ones you made before the plan. A copy of each file is saved in ~/.ghost-coder/backups first.`,
    { modal: true },
    'Reset & Retry',
  );
  if (choice !== 'Reset & Retry') return;
  const res = await git.resetPlanFiles(entry.root, gs);
  if (!res.ok) {
    fail(`Couldn't reset files (${res.error}).`);
    return;
  }
  vscode.window.showInformationMessage(`Ghost Coder: the files were reset. Their previous content is in ${res.backupDir}`);
  await replayPlan(id);
}

/** Resumes the immediately stopped session right from the step where it stopped. */
async function resumeStopped() {
  if (!lastStopped) {
    postPanel({ type: 'error', message: 'No stopped session to resume.' });
    return;
  }
  const s = lastStopped;
  lastStopped = null;
  await startSession({
    plan: s.plan,
    prompt: s.prompt,
    root: s.root,
    originUri: s.originUri,
    viewColumn: s.viewColumn,
    lastEnd: s.lastEnd,
    openAbove: s.openAbove,
    agentName: s.agentName,
    replayOf: s.historyId ? { id: s.historyId, runs: s.priorRuns, lastResult: s.prevResult } : null,
    startStepIdx: s.stepIdx,
    existingStepSnapshots: s.stepSnapshots,
  });
}

/** Resumes a stopped plan from RECENT PLANS (history.json) starting at the next unfinished step (entry.done). */
async function resumePlan(id) {
  if (lastStopped && lastStopped.historyId === id) {
    await resumeStopped();
    return;
  }
  const fail = (message) => postPanel({ type: 'error', message });
  let entry;
  try {
    entry = (await history.loadHistory()).plans.find((p) => p.id === id);
  } catch (err) {
    fail(`Couldn't read the history (${err.message}).`);
    return;
  }
  if (!entry || !entry.root) { fail('That plan is not in the history any more.'); return; }
  const folders = (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath);
  if (!history.historyMessage({ plans: [entry] }, folders).plans[0].here) { fail('Open the project of that plan in this window to resume it.'); return; }
  let plan;
  try {
    plan = normalizePlan({ summary: entry.summary, steps: entry.steps });
  } catch (err) {
    fail(`That plan can't be resumed: ${err.message}`);
    return;
  }
  const startIdx = Math.max(0, Math.min(entry.done || 0, plan.steps.length - 1));
  const root = vscode.Uri.file(entry.root);
  const remaining = { summary: plan.summary, steps: plan.steps.slice(startIdx) };
  const errors = await agent.validatePlan(remaining, root, null);
  if (errors.length) {
    fail(`Remaining steps don't fit the files (${errors[0]}).`);
    return;
  }
  await startSession({
    plan,
    prompt: entry.task || entry.summary,
    root,
    originUri: firstFile(root, plan.steps.slice(startIdx)),
    lastEnd: {},
    agentName: entry.agent,
    replayOf: { id: entry.id, runs: entry.runs, lastResult: entry.lastResult || null },
    startStepIdx: startIdx,
  });
}

/** The panel's TODAY / 7 DAYS numbers (see shared/panel/PROTOCOL.md, "stats"). Other editors write the file too. */
async function postStats() {
  if (!panel) return;
  try {
    postPanel(statsMessage(await loadStats(), localDay()));
  } catch (err) {
    console.error(`Ghost Coder: couldn't read stats: ${err.message}`);
  }
}

async function stopSession(message) {
  if (!session) return;
  clearStepTimers();
  const canResume = !session.practice && session.stepIdx < session.plan.steps.length;
  lastStopped = canResume ? {
    plan: session.plan,
    stepIdx: session.stepIdx,
    prompt: session.prompt,
    root: session.root,
    originUri: session.originUri,
    viewColumn: session.viewColumn,
    lastEnd: { ...session.lastEnd },
    openAbove: { ...session.openAbove },
    agentName: session.tracker ? session.tracker.agent : 'api',
    historyId: session.historyId,
    priorRuns: session.priorRuns,
    prevResult: session.prevResult,
    stepSnapshots: { ...(session.stepSnapshots || {}) },
  } : null;
  saveStats(session, 'stopped');
  saveMistakes(session);
  saveHistory(session, 'stopped');
  if (!session.practice) {
    lastOutcome = { state: 'stopped_by_user', stoppedAtStep: session.stepIdx + 1, totalSteps: session.plan.steps.length };
    lastStruggles = strugglesForAgent(session);
  }
  lastPanelState = Object.assign(panelState(), { phase: 'stopped', canResume });
  session = null;
  updateTypingContext();
  clearDecorations();
  idleStatus();
  updatePanel();
  await restoreOverrides();
  if (message) vscode.window.setStatusBarMessage(`Ghost Coder: ${message}`, 3000);
}

/* ------------------------------------------------------------------ */
/* Change tracking                                                      */
/* ------------------------------------------------------------------ */

function onDocChange(e) {
  if (!session || !e.contentChanges.length) return;
  const k = keyOf(e.document.uri);
  if (session.lastEnd[k] != null) {
    let o = session.lastEnd[k];
    for (const ch of e.contentChanges) o = shiftOffset(o, ch.rangeOffset, ch.rangeOffset + ch.rangeLength, ch.text.length);
    session.lastEnd[k] = o;
  }
  const cur = session.cur;
  if (!cur || cur.start == null || cur.key !== k) return;

  // A bulk (multi-line) change outside the Ghost region: the user isn't typing, the file was changed
  // from outside (usually the agent). Stop the session so nothing gets mis-marked.
  const external = e.contentChanges.some((ch) => {
    const a = ch.rangeOffset;
    const b = a + ch.rangeLength;
    const outside = b < cur.start || a > cur.end;
    const removedLines = ch.range ? ch.range.end.line - ch.range.start.line : 0;
    const addedLines = (ch.text.match(/\n/g) || []).length;
    return outside && (removedLines >= 2 || addedLines >= 2);
  });
  if (external) {
    stopSession(null).then(() => vscode.window.showWarningMessage(
      'Ghost Coder: the file was changed outside Ghost (probably the agent), so the session was stopped. The remaining steps are still in the panel.',
    ));
    return;
  }

  let region = { start: cur.start, end: cur.end };
  if (cur.kind === 'delete_code') {
    for (const ch of e.contentChanges) {
      const a = ch.rangeOffset;
      const b = a + ch.rangeLength;
      const outside = b <= region.start || a >= region.end;
      const removed = cur.snapshot.slice(a, b);
      if (outside && (removed.trim() || ch.text.trim()) && !cur.wrongPlace) {
        cur.wrongPlace = true;
        cur.goodSnapshot = cur.snapshot;
        session.stats.errors++;
        session.tracker.mistake();
      }
      region = adjustRegion(region, a, b, ch.text.length);
    }
  } else {
    for (const ch of e.contentChanges) {
      region = adjustRegion(region, ch.rangeOffset, ch.rangeOffset + ch.rangeLength, ch.text.length);
    }
  }
  cur.start = region.start;
  cur.end = region.end;
  session.tracker.input(Date.now());
  dismissIdeCompletions();

  if (cur.kind === 'delete_code') {
    const text = e.document.getText();
    if (cur.wrongPlace && text === cur.goodSnapshot) cur.wrongPlace = false; // undone with Ctrl+Z
    cur.snapshot = text;
    evaluateDelete(e.document);
  } else {
    evaluateType(e.document);
  }
}

function scheduleDone(isDone) {
  if (session.doneTimer) {
    clearTimeout(session.doneTimer);
    session.doneTimer = null;
  }
  if (!isDone) return;
  const idx = session.stepIdx;
  session.doneTimer = setTimeout(() => {
    if (session && session.stepIdx === idx && session.cur && session.cur.done) completeStep();
  }, 450);
}

async function saveSessionDoc(doc) {
  if (!doc || doc.isUntitled || !doc.isDirty) return;
  if (vscode.workspace.getConfiguration('ghostCoder').get('saveAfterEveryLine') === false) return;
  // Prefer saveWithoutFormatting on the active editor so workspace-level formatOnSave / Prettier / ESLint
  // save participants never rewrite the file and abort the running session.
  const active = vscode.window.activeTextEditor;
  if (active && active.document === doc && vscode.commands && typeof vscode.commands.executeCommand === 'function') {
    try {
      await vscode.commands.executeCommand('workbench.action.files.saveWithoutFormatting');
      if (!doc.isDirty) return;
    } catch (_) { /* fall back to doc.save() */ }
  }
  Promise.resolve(doc.save()).catch(() => {});
}

function maybeSaveAfterLine(doc) {
  const cur = session && session.cur;
  const res = session && session.result;
  if (!cur || cur.kind !== 'type' || !res || res.error) return;
  const typed = cur.typed || '';
  const end = res.done ? typed.length : Math.min(Math.max(0, res.holeAt), typed.length);
  const lines = (typed.slice(0, end).match(/\n/g) || []).length;
  if (lines <= (session.savedNewlines || 0)) return;
  session.savedNewlines = lines;
  saveSessionDoc(doc);
}

/** Remembers which line of the plan was mistyped (saveMistakes, the agent's status). */
function noteMistake(step, line) {
  const key = `${session.stepIdx}:${line.number}`;
  const known = session.struggles.get(key);
  if (known) known.count++;
  else session.struggles.set(key, { file: step.file || relOf(session.cur.uri), line: line.text, count: 1 });
}

function evaluateType(doc) {
  const cur = session.cur;
  const step = currentStep();
  const typed = doc.getText(new vscode.Range(doc.positionAt(cur.start), doc.positionAt(cur.end)));
  if (!step._pairs) step._pairs = bracketPairs(step.code);
  const res = match(typed, step.code, step._pairs, matchOpts(step, doc, cur.start));
  cur.typed = typed;
  if (res.error && session.lastErrorAt !== cur.start + res.errorAt) {
    session.stats.errors++;
    session.tracker.mistake();
    noteMistake(step, explain.currentLine(step.code, res.targetIndex));
    session.lastErrorAt = cur.start + res.errorAt;
  } else if (!res.error) {
    session.lastErrorAt = null;
  }
  session.result = res;
  const beforeHole = typed.slice(0, res.holeAt);
  session.typedEndsWs = beforeHole.length === 0 || /\s$/.test(beforeHole);
  cur.done = res.done && !res.error;
  scheduleDone(cur.done);
  maybeSaveAfterLine(doc);
  render();
  updatePanel();
}

function evaluateDelete(doc) {
  const cur = session.cur;
  const remaining = doc.getText(new vscode.Range(doc.positionAt(cur.start), doc.positionAt(cur.end)));
  cur.done = !stripWs(remaining);
  scheduleDone(cur.done);
  render();
  updatePanel();
}

/* ------------------------------------------------------------------ */
/* Rendering                                                            */
/* ------------------------------------------------------------------ */

function indentSensitiveFile(file) {
  return /\.(ya?ml|py|pyw|pyi|sass|pug)$/i.test(file || '');
}

function cssSensitiveFile(file) {
  return /\.(css|scss|sass|less|pcss|styl)$/i.test(file || '');
}

function markupSensitiveFile(file) {
  return /\.(html?|xml|xaml|axaml|csproj|vbproj|fsproj|props|targets|svg|jsx|tsx|vue|svelte|cshtml|razor)$/i.test(file || '');
}

function strictMarkupFile(file) {
  return /\.(html?|xml|xaml|axaml|csproj|vbproj|fsproj|props|targets|svg)$/i.test(file || '');
}

function shellSensitiveFile(file) {
  return /\.(sh|bash|zsh)$/i.test(file || '');
}

function baseIndentAt(doc, offset) {
  if (!doc || offset == null) return 0;
  try {
    const pos = doc.positionAt(offset);
    const before = doc.lineAt(pos.line).text.slice(0, pos.character);
    return /^[ \t]*$/.test(before) ? before.length : 0;
  } catch (_) {
    return 0;
  }
}

function matchOpts(step, doc = null, startOffset = null) {
  return {
    indentSensitive: indentSensitiveFile(step.file),
    baseIndent: baseIndentAt(doc, startOffset),
    cssSensitive: cssSensitiveFile(step.file),
    markupSensitive: markupSensitiveFile(step.file),
    strictMarkup: strictMarkupFile(step.file),
    shellSensitive: shellSensitiveFile(step.file),
  };
}

function previewOpts(step, res) {
  const nested = vscode.workspace.getConfiguration('ghostCoder').get('bracketOrder') === 'outsideIn';
  return {
    nested,
    pairs: step._pairs,
    limit: res.holeClose != null ? res.holeClose : undefined,
    indentSensitive: indentSensitiveFile(step.file),
  };
}

function clearDecorations() {
  for (const ed of vscode.window.visibleTextEditors) {
    for (const d of Object.values(deco)) ed.setDecorations(d, []);
  }
  lensSig = '';
  if (lens) lens.fire();
}

/** The status bar entry when no session runs: the way into the panel (ghostCoder.statusBar turns it off). */
function idleStatus() {
  if (!statusItem) return;
  statusItem.backgroundColor = undefined;
  if (vscode.workspace.getConfiguration('ghostCoder').get('statusBar') === false) {
    statusItem.hide();
    return;
  }
  statusItem.text = '👻 Ghost Coder';
  statusItem.tooltip = 'Open the Ghost Coder panel';
  statusItem.show();
}

const mdEscape = (s) => String(s || '').replace(/[\\`*_{}[\]()#+\-.!|<>~]/g, '\\$&');

/** What the step is about, for the status bar tooltip and the hover over the step's code (not the explanation in recall mode). */
function stepText(step) {
  const n = `${session.stepIdx + 1}/${session.plan.steps.length}`;
  const why = session.recall > 0 || !step.explanation ? '' : `\n\n${step.explanation}`;
  return `**👻 Step ${n}: ${mdEscape(step.title)}**${why}`;
}

function setStatus() {
  const step = currentStep();
  const cur = session.cur;
  const total = session.plan.steps.length;
  const n = `${session.stepIdx + 1}/${total}`;
  if (!cur) return;
  // One block per step (not for a long plan): the finished ones are filled.
  const bar = total <= 12 ? ` ${'▰'.repeat(session.stepIdx)}${'▱'.repeat(total - session.stepIdx)}` : '';
  const res0 = session.result;
  statusItem.backgroundColor = cur.wrongPlace ? new vscode.ThemeColor('statusBarItem.warningBackground')
    : res0 && cur.kind === 'type' && res0.error ? new vscode.ThemeColor('statusBarItem.errorBackground') : undefined;
  if (cur.kind === 'type' && session.result) {
    const res = session.result;
    const good = stripWs((cur.typed || '').slice(0, res.error ? res.errorAt : undefined)).length;
    const pct = Math.min(100, Math.round((good / Math.max(1, stripWs(step.code).length)) * 100));
    statusItem.text = `${res.error ? '$(error)' : '$(edit)'} Ghost ${n}${bar} · ${pct}%`;
  } else if (cur.kind === 'delete_code') {
    statusItem.text = `${cur.wrongPlace ? '$(warning)' : '$(trash)'} Ghost ${n} · delete the red code`;
  } else if (cur.kind === 'create_file') {
    statusItem.text = `$(new-file) Ghost ${n} · create: ${relOf(cur.uri)}`;
  } else if (cur.kind === 'delete_file') {
    statusItem.text = `$(trash) Ghost ${n} · delete: ${relOf(cur.uri)}`;
  } else if (cur.kind === 'run') {
    statusItem.text = `$(terminal) Ghost ${n} · run: ${step.code.length > 40 ? `${step.code.slice(0, 37)}...` : step.code}`;
  }
  const tip = new vscode.MarkdownString(`${stepText(step)}\n\n[Skip](command:ghostCoder.skipStep) · [Hint: ${session.ghostMode}](command:ghostCoder.cycleGhostMode) · [Stop](command:ghostCoder.stop) · [Open the panel](command:ghostCoder.showPanel)`);
  tip.isTrusted = { enabledCommands: ['ghostCoder.skipStep', 'ghostCoder.cycleGhostMode', 'ghostCoder.stop', 'ghostCoder.showPanel'] }; // the links run our own commands
  statusItem.tooltip = tip;
  statusItem.show();
}

/** ghostCoder.editorGuide: a lens above the step, the ghost in the gutter, the step's story on hover. */
const editorGuide = () => vscode.workspace.getConfiguration('ghostCoder').get('editorGuide') !== false;

function provideStepLenses(doc) {
  const cur = session && session.cur;
  if (!cur || cur.start == null || !isEditStep(cur.kind) || !editorGuide() || keyOf(doc.uri) !== cur.key) return [];
  const step = currentStep();
  const at = doc.positionAt(cur.start);
  // Lift the CodeLens 1 line above the active line so it never touches or clips the top of the line you are typing.
  const lensLine = Math.max(0, at.line - 1);
  const range = new vscode.Range(lensLine, 0, lensLine, 0);
  const title = step.title.length > 60 ? `${step.title.slice(0, 57)}...` : step.title;
  const out = [
    new vscode.CodeLens(range, { title: `👻 Step ${session.stepIdx + 1}/${session.plan.steps.length}: ${title}`, command: 'ghostCoder.showPanel', tooltip: 'Open the Ghost Coder panel' }),
    new vscode.CodeLens(range, { title: 'Why?', command: 'ghostCoder.explainStep', tooltip: 'What this step does' }),
  ];
  if (session.stepIdx > 0) {
    out.push(new vscode.CodeLens(range, { title: 'Back', command: 'ghostCoder.prevStep', tooltip: 'Go back to the previous step (Ctrl+Alt+,)' }));
  }
  out.push(
    new vscode.CodeLens(range, { title: 'Skip', command: 'ghostCoder.skipStep', tooltip: 'Skip this step / do it for me' }),
    new vscode.CodeLens(range, { title: `Hint: ${session.ghostMode}`, command: 'ghostCoder.cycleGhostMode', tooltip: 'Cycle the hint mode' }),
  );
  return out;
}

/** The lens only changes with the step, the hint mode or where the step starts: ask for it again just then. */
function refreshLens() {
  const cur = session && session.cur;
  const sig = cur && cur.start != null ? `${session.stepIdx}|${session.ghostMode}|${cur.key}|${cur.start}` : '';
  if (sig === lensSig) return;
  lensSig = sig;
  lens.fire();
}

/** "Why?" on the lens: the step's explanation, in a notification (also in recall mode: the user asked). */
function explainStep() {
  const step = session && session.cur ? currentStep() : null;
  if (!step) {
    vscode.window.setStatusBarMessage('Ghost Coder: no step is running', 2500);
    return;
  }
  vscode.window.showInformationMessage(`Ghost Coder · step ${session.stepIdx + 1}/${session.plan.steps.length}: ${step.title}${step.explanation ? ` — ${step.explanation}` : ''}`);
}

/**
 * "Explain this line": the line to type next, explained by the model (the API key, else a connected agent).
 * The answer goes to the panel (shared/panel/PROTOCOL.md, "lineExplanation"); the same line is asked only once.
 */
async function explainLine() {
  const s = session;
  const cur = s && s.cur;
  if (!cur || cur.kind !== 'type' || !s.result) {
    vscode.window.setStatusBarMessage('Ghost Coder: no line to explain right now', 2500);
    return;
  }
  const step = currentStep();
  const stepIdx = s.stepIdx;
  const line = explain.currentLine(step.code, s.result.targetIndex);
  const typed = s.result.error ? explain.lineAt(cur.typed, s.result.errorAt).text : '';
  const key = JSON.stringify([step.code, line.number, typed]);
  if (s.explaining === key) return;
  await ensurePanel(false);
  const send = (m) => { if (session === s && s.stepIdx === stepIdx) postPanel({ type: 'lineExplanation', stepIdx, line: line.text, ...m }); };
  if (!s.explained) s.explained = new Map();
  if (s.explained.has(key)) {
    send({ status: 'ready', text: s.explained.get(key) });
    return;
  }
  s.explaining = key;
  send({ status: 'loading' });
  try {
    const cfg = vscode.workspace.getConfiguration('ghostCoder');
    const system = EXPLAIN_PROMPT(cfg.get('explanationLanguage') || 'English');
    const user = explain.buildExplainMessage({ file: step.file || relOf(cur.uri), title: step.title, explanation: step.explanation, code: step.code, line, typed });
    const text = (await askModel(system, user, cfg)).trim();
    if (!text) throw new Error('The model gave no answer.');
    s.explained.set(key, text);
    if (s.explaining === key) send({ status: 'ready', text });
  } catch (err) {
    if (s.explaining === key) send({ status: 'error', message: String(err.message || err).slice(0, 300) });
  } finally {
    if (s.explaining === key) s.explaining = null;
  }
}

async function askModel(system, user, cfg) {
  const apiKey = await storedApiKey();
  if (apiKey) {
    return callClaude({ apiKey, model: cfg.get('model'), effort: cfg.get('effort'), maxTokens: explain.MAX_TOKENS, system, user, cutOff: 'The answer was cut off (max_tokens reached).' });
  }
  const cli = agents.processCli(require('os').homedir());
  const connected = agentConnections().list().filter((a) => a.state === 'connected').map((a) => a.id);
  const asker = explain.pickAsker(connected, session && session.tracker ? session.tracker.agent : null, agentOrder(), (name) => !!cli.find(name));
  if (!asker) {
    throw new Error('Add your Anthropic API key (settings → Editor), or connect Claude Code, Codex, Gemini CLI or the Antigravity CLI (settings → Agents) to get explanations.');
  }
  return explain.askAgent(cli, asker, system, user);
}

function onConfigChange(e) {
  if (e.affectsConfiguration('ghostCoder.statusBar') && !session) idleStatus();
  if (e.affectsConfiguration('ghostCoder.tabAccept')) {
    updateTypingContext();
    postHostInfo();
  }
  if (e.affectsConfiguration('ghostCoder.editorGuide')) {
    lensSig = '';
    lens.fire();
    if (session) render();
  }
}

function render() {
  if (!session || !session.cur) return;
  setStatus();
  const cur = session.cur;
  if (cur.start == null) return;
  const step = currentStep();
  const guide = editorGuide();
  refreshLens();
  const editors = vscode.window.visibleTextEditors.filter((e) => keyOf(e.document.uri) === cur.key);
  for (const ed of editors) {
    const doc = ed.document;
    const p = (o) => doc.positionAt(o);
    const endPos = p(cur.end);

    if (cur.kind === 'delete_code') {
      const hasLeft = !cur.done;
      const lineEnd = doc.lineAt(p(cur.start).line).range.end;
      ed.setDecorations(deco.del, hasLeft ? [{
        range: new vscode.Range(p(cur.start), endPos),
        hoverMessage: new vscode.MarkdownString('**Delete this code.** Select the lines and delete them (e.g. `Ctrl+Shift+K`).'),
      }] : []);
      const text = cur.wrongPlace
        ? '⚠ Something outside the red area changed — undo with Ctrl+Z'
        : (hasLeft ? '🗑 Delete this' : '');
      ed.setDecorations(deco.hint, text ? [{ range: new vscode.Range(lineEnd, lineEnd), renderOptions: { after: { contentText: text } } }] : []);
      ed.setDecorations(deco.guide, guide ? [new vscode.Range(p(cur.start), p(cur.start))] : []);
      continue;
    }

    ed.setDecorations(deco.guide, guide ? [new vscode.Range(p(cur.start), p(cur.start))] : []);
    const res = session.result;
    if (!res) continue;
    ed.setDecorations(deco.region, [{ range: new vscode.Range(p(cur.start), endPos), hoverMessage: guide ? new vscode.MarkdownString(stepText(step)) : undefined }]);
    if (res.error) {
      const errRange = new vscode.Range(p(cur.start + res.errorAt), endPos);
      const expected = ghostPreview(step.code, res.targetIndex, true, 'word', 40, previewOpts(step, res)) || '(step is done, delete the extra)';
      const reason = res.reason ? `${res.reason} — ` : '';
      const hover = new vscode.MarkdownString(`**Wrong.** ${reason}expected: \`${expected.replace(/`/g, "'")}\``);
      ed.setDecorations(deco.error, [{ range: errRange, hoverMessage: hover }]);
      ed.setDecorations(deco.hint, [{
        range: new vscode.Range(endPos, endPos),
        renderOptions: { after: { contentText: `✗ ${reason}expected: ${expected}` } },
      }]);
      ed.setDecorations(deco.ghost, []);
      ed.setDecorations(deco.nav, []);
    } else {
      ed.setDecorations(deco.error, []);
      ed.setDecorations(deco.hint, []);
      const holePos = p(cur.start + res.holeAt);
      const text = session.ghostMode === 'off'
        ? ''
        : ghostPreview(step.code, res.targetIndex, session.typedEndsWs, session.ghostMode, 120, previewOpts(step, res));
      ed.setDecorations(deco.ghost, text
        ? [{ range: new vscode.Range(holePos, holePos), renderOptions: { after: { contentText: text } } }]
        : []);
      // If the cursor isn't where the next typing happens, point the way (step inside / move on).
      const co = doc.offsetAt(ed.selection.active);
      const ho = cur.start + res.holeAt;
      const between = doc.getText(new vscode.Range(p(Math.min(co, ho)), p(Math.max(co, ho))));
      const away = res.holes.length > 0 || co < ho;
      const nav = away && stripWs(between) && co >= cur.start && co <= cur.end
        ? (co > ho ? '◂ step inside (←)' : '▸ move on (→)')
        : '';
      const navPos = ed.selection.active;
      ed.setDecorations(deco.nav, nav ? [{ range: new vscode.Range(navPos, navPos), renderOptions: { after: { contentText: nav } } }] : []);
    }
  }
}

/* ------------------------------------------------------------------ */
/* Side panel                                                            */
/* ------------------------------------------------------------------ */

const VIEW_ID = 'ghostCoder.panel';

/**
 * The panel is a side bar view (Activity Bar → Ghost Coder; it can be dragged to the other side bar, and the editor
 * remembers where and how wide). It uses the panel's compact, widget-like look.
 */
class PanelViewProvider {
  resolveWebviewView(view) {
    sideView = view;
    attachPanel(view);
  }
}

/** Wires up a panel: the side bar view, or the one opened as an editor tab (openFloating). */
function attachPanel(view) {
  panel = view;
  view.webview.options = { enableScripts: true };
  view.webview.html = panelHtml(view.webview);
  let unwatch = () => {};
  skins.ensureUserFolder().then(() => { if (panel) unwatch = watchSkins(); }, (err) => console.error(`Ghost Coder: ${err.message}`));
  const usageTimer = setInterval(() => { if (view.visible) postUsage(false); }, USAGE_TICK_MS);
  usageTimer.unref(); // like the skin watchers: never keeps the process alive
  view.onDidDispose(() => {
    if (sideView === view) sideView = null;
    if (floating === view) floating = null;
    panel = sideView || floating;
    unwatch();
    clearInterval(usageTimer);
  });
  const shown = () => { if (view.visible) { postStats(); postSkins(); postAgents(); postUsage(false); postHistory(); postMistakes(); } };
  if (view.onDidChangeVisibility) view.onDidChangeVisibility(shown);
  else view.onDidChangeViewState(shown);
  view.webview.onDidReceiveMessage(onPanelMessage);
}

function showView(view, preserveFocus) {
  if (view.show) view.show(preserveFocus);
  else view.reveal(undefined, preserveFocus);
}

/**
 * "Open as a floating window": the panel as an editor tab, moved to a window of its own (VS Code 1.85+) that can sit
 * beside the editor like a widget. Closing it brings the side bar view back as the only panel.
 */
async function openFloating() {
  if (floating) {
    showView(floating, false);
    return;
  }
  floating = vscode.window.createWebviewPanel('ghostCoder.floating', 'Ghost Coder', { viewColumn: vscode.ViewColumn.Beside, preserveFocus: false },
    { enableScripts: true, retainContextWhenHidden: true });
  if (ctx.asAbsolutePath) floating.iconPath = vscode.Uri.file(ctx.asAbsolutePath('media/ghost.svg'));
  attachPanel(floating);
  try {
    await vscode.commands.executeCommand('workbench.action.moveEditorToNewWindow');
  } catch (err) {
    console.error(`Ghost Coder: couldn't move the panel to its own window: ${err.message || err}`);
    vscode.window.showInformationMessage('Ghost Coder: the panel is open as an editor tab; drag it out of the editor area to float it.');
  }
}

// The editor's AI chat column on the right (the secondary side bar): Antigravity's Agent, VS Code's Chat. Cursor and
// others: none we know, the panel stays in the Activity Bar.
const CHAT_CONTAINERS = [[/antigravity/i, 'antigravity.agentViewContainerId'], [/visual studio code/i, 'workbench.panel.chat']];
const PLACED_KEY = 'ghostCoder.panelPlaced';

/**
 * The first time the panel opens: put it on the right, under the editor's AI chat in the same column (both stay
 * visible, the user drags the split), instead of a separate tab that would hide the chat. Only once: wherever the
 * user moves it afterwards, the editor remembers and we leave it there.
 */
async function placePanelOnce() {
  if (ctx.globalState.get(PLACED_KEY)) return;
  await ctx.globalState.update(PLACED_KEY, true);
  const target = CHAT_CONTAINERS.find(([app]) => app.test(vscode.env.appName || ''));
  if (!target) return;
  try {
    // Does nothing when the container doesn't exist (e.g. chat turned off).
    await vscode.commands.executeCommand('vscode.moveViews', { viewIds: [VIEW_ID], destinationId: target[1] });
  } catch (err) {
    console.error(`Ghost Coder: couldn't move the panel next to the chat: ${err.message || err}`);
  }
}

/** Shows the panel: `reveal` = the user asked for it (it takes the focus); otherwise the editor keeps the focus. */
async function ensurePanel(reveal) {
  if (panel) {
    const view = floating || sideView;
    if (reveal || !view.visible) showView(view, !reveal);
    updatePanel();
    return;
  }
  // Never shown in this window yet: opening the view resolves it (see PanelViewProvider).
  try {
    await placePanelOnce();
    await vscode.commands.executeCommand(`${VIEW_ID}.focus`);
    if (!reveal) await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
  } catch (err) {
    console.error(`Ghost Coder: couldn't open the panel: ${err.message}`);
  }
}

const postPanel = (m) => { for (const view of [sideView, floating]) if (view) view.webview.postMessage(m); };

async function onPanelMessage(m) {
  if (!m || typeof m.type !== 'string') return;
  if (m.type === 'skip') skipStep();
  else if (m.type === 'prev') prevStep();
  else if (m.type === 'resume') resumeStopped();
  else if (m.type === 'resumePlan' && typeof m.id === 'string') await resumePlan(m.id);
  else if (m.type === 'stop') {
    if (preparing) preparing.abort();
    else stopSession('Stopped.');
  } else if (m.type === 'cancel') { if (preparing) preparing.abort(); }
  else if (m.type === 'mode') cycleGhostMode();
  else if (m.type === 'ready') { await postHostInfo(); updatePanel(); await postStats(); await postSkins(); postAgents(); postUsage(false); postHistory(); postMistakes(); }
  else if (m.type === 'practice') await practiceMistakes();
  else if (m.type === 'clearMistakes') await clearMistakes();
  else if (m.type === 'sharePlan' && typeof m.id === 'string') await sharePlan(m.id);
  else if (m.type === 'openPlanFile') await openPlanFile();
  else if (m.type === 'openTerminal') await openTerminal();
  else if (m.type === 'replay' && typeof m.id === 'string') await replayPlan(m.id);
  else if (m.type === 'replayReset' && typeof m.id === 'string') await resetAndReplayPlan(m.id);
  else if ((m.type === 'connectAgent' || m.type === 'disconnectAgent') && typeof m.id === 'string') {
    await changeAgent(m.type === 'connectAgent', m.id);
  }
  else if (m.type === 'setSkin' && typeof m.id === 'string' && skins.ID.test(m.id)) {
    await skins.writeSetting('skin', m.id).catch((err) => vscode.window.showErrorMessage(`Ghost Coder: couldn't save the skin (${err.message}).`));
  } else if (m.type === 'setTheme' && typeof m.id === 'string' && skins.ID.test(m.id)) {
    await skins.writeSetting('theme', m.id).catch((err) => vscode.window.showErrorMessage(`Ghost Coder: couldn't save the theme (${err.message}).`));
  } else if (m.type === 'setSky' && typeof m.id === 'string' && skins.ID.test(m.id)) {
    await skins.writeSetting('sky', m.id).catch((err) => vscode.window.showErrorMessage(`Ghost Coder: couldn't save the background scene (${err.message}).`));
  } else if (m.type === 'setLang' && (m.id === 'en' || m.id === 'tr')) {
    await skins.writeSetting('lang', m.id).catch((err) => vscode.window.showErrorMessage(`Ghost Coder: couldn't save the language (${err.message}).`));
    const cfg = vscode.workspace.getConfiguration('ghostCoder');
    const curExp = cfg.get('explanationLanguage') || 'English';
    if (curExp === 'English' || curExp === 'Turkish') {
      await cfg.update('explanationLanguage', m.id === 'tr' ? 'Turkish' : 'English', vscode.ConfigurationTarget.Global);
    }
  } else if (m.type === 'openSkinsFolder') {
    vscode.env.openExternal(vscode.Uri.file(await skins.ensureUserFolder()));
  } else if (m.type === 'explainLine') {
    await explainLine();
  } else if (m.type === 'checkUpdates') {
    await checkAndMaybeInstallUpdate({ quiet: false });
  } else if (m.type === 'installUpdate') {
    await checkAndMaybeInstallUpdate({ quiet: false, install: true });
  } else if (m.type === 'setAutoUpdate' && typeof m.value === 'boolean') {
    await vscode.workspace.getConfiguration('ghostCoder').update('autoUpdate', m.value, vscode.ConfigurationTarget.Global);
    await postHostInfo();
  } else if (m.type === 'openUpdate' && typeof m.url === 'string' && updates.isReleaseUrl(m.url)) {
    vscode.env.openExternal(vscode.Uri.parse(m.url));
  }
  else if (m.type === 'check') checkFileStep(true);
  else if (m.type === 'generate' && typeof m.task === 'string') startCommand(m.task);
  else if (m.type === 'saveApiKey' && typeof m.key === 'string') {
    if (m.key.trim()) await ctx.secrets.store(SECRET_KEY, m.key.trim());
    else await ctx.secrets.delete(SECRET_KEY);
    await postHostInfo();
  } else if (m.type === 'setDisableConflicting' && typeof m.value === 'boolean') {
    await vscode.workspace.getConfiguration('ghostCoder').update('disableConflictingFeatures', m.value, vscode.ConfigurationTarget.Global);
    await postHostInfo();
  } else if (m.type === 'setGhostMode' && ['line', 'word', 'off'].includes(m.mode)) {
    // The running session and the next ones.
    if (session) { session.ghostMode = m.mode; render(); updatePanel(); }
    await vscode.workspace.getConfiguration('ghostCoder').update('ghostMode', m.mode, vscode.ConfigurationTarget.Global);
    await postHostInfo();
  } else if (m.type === 'setTabAccept' && ['line', 'word', 'off'].includes(m.mode)) {
    await vscode.workspace.getConfiguration('ghostCoder').update('tabAccept', m.mode, vscode.ConfigurationTarget.Global);
    updateTypingContext();
    await postHostInfo();
  } else if (m.type === 'setRecallMode' && typeof m.value === 'boolean') {
    await vscode.workspace.getConfiguration('ghostCoder').update('recallMode', m.value, vscode.ConfigurationTarget.Global);
    await postHostInfo();
  } else if (m.type === 'setSaveAfterEveryLine' && typeof m.value === 'boolean') {
    await vscode.workspace.getConfiguration('ghostCoder').update('saveAfterEveryLine', m.value, vscode.ConfigurationTarget.Global);
    await postHostInfo();
  } else if (m.type === 'setEditorGuide' && typeof m.value === 'boolean') {
    await vscode.workspace.getConfiguration('ghostCoder').update('editorGuide', m.value, vscode.ConfigurationTarget.Global);
    await postHostInfo();
  } else if (m.type === 'setShareMistakes' && typeof m.value === 'boolean') {
    await vscode.workspace.getConfiguration('ghostCoder').update('shareMistakes', m.value, vscode.ConfigurationTarget.Global);
    await postHostInfo();
  } else if (m.type === 'listModels') await postModels();
  else if (m.type === 'setModel' && typeof m.id === 'string' && /^[A-Za-z0-9._-]{1,80}$/.test(m.id)) {
    await vscode.workspace.getConfiguration('ghostCoder').update('model', m.id, vscode.ConfigurationTarget.Global);
    await postHostInfo();
  } else if (m.type === 'setEffort' && typeof m.value === 'string' && (m.value === '' || EFFORTS.includes(m.value))) {
    await vscode.workspace.getConfiguration('ghostCoder').update('effort', m.value, vscode.ConfigurationTarget.Global);
    await postHostInfo();
  } else if (m.type === 'setOpenOnStartup' && typeof m.value === 'boolean') {
    await vscode.workspace.getConfiguration('ghostCoder').update('openOnStartup', m.value, vscode.ConfigurationTarget.Global);
    await postHostInfo();
  } else if (m.type === 'copyPath' && session && session.cur) {
    await copyStepText();
  } else if (m.type === 'reveal' && session && session.cur && session.cur.uri) {
    vscode.commands.executeCommand('revealInExplorer', session.cur.uri);
  } else if (m.type === 'usageWarning' && typeof m.message === 'string') {
    // A plan limit nearly reached (the panel shows it too): also a notification, seen while the panel is hidden.
    vscode.window.showWarningMessage(`Ghost Coder: ${m.message.slice(0, 300)}`);
  } else if (m.type === 'focusEditor' && session && session.cur && isEditStep(session.cur.kind)) {
    openEditor(session.cur.uri);
  }
}

/** The models the API key can use, for the panel's model picker (see shared/panel/PROTOCOL.md, "models"). */
async function postModels() {
  if (!panel) return;
  const apiKey = await storedApiKey();
  if (!apiKey) {
    postPanel({ type: 'models', models: [] });
    return;
  }
  try {
    postPanel({ type: 'models', models: await listModels({ apiKey }) });
  } catch (err) {
    postPanel({ type: 'models', models: [], error: String(err.message || err).slice(0, 200) });
  }
}

/** Ghost's skins and the selected one (see shared/panel/PROTOCOL.md, "skins"); shared with every editor. */
async function postSkins() {
  if (!panel) return;
  try {
    const [list, settings] = await Promise.all([skins.listSkins(), skins.readSettings()]);
    postPanel({ type: 'skins', skins: list, selected: skins.selectedSkin(settings), theme: skins.selectedTheme(settings), sky: skins.selectedSky(settings), lang: skins.selectedLang(settings) });
  } catch (err) {
    console.error(`Ghost Coder: couldn't read skins: ${err.message}`);
  }
}

// "Connect agents" (see shared/panel/PROTOCOL.md, "agents"): which coding agents run our bridge.
let connections = null;
let agentBusy = null; // id of the agent being changed
const agentErrors = {}; // id -> the last problem, shown next to the agent
const agentConnections = () => connections
  || (connections = agents.createConnections({ command: agent.nodeBinary, entry: agent.bridgeCommand }));

function postAgents() {
  if (!panel) return;
  let list;
  try {
    list = agentConnections().list();
  } catch (err) {
    console.error(`Ghost Coder: couldn't read the agents' configs: ${err.message}`);
    return;
  }
  list = list.map((a) => (agentErrors[a.id] && !a.error ? { ...a, error: agentErrors[a.id] } : a));
  postPanel({ type: 'agents', agents: list, busy: agentBusy });
}

// Plan limits of the agents with a ghost-coder server (see shared/panel/PROTOCOL.md, "usage"; usage.js). Claude
// Code's come from its CLI (a few seconds, no model call), so they are asked at most every minute, and only
// while the panel is visible; in between the last answer is shown again. The timer ticks more often than that:
// a tick exactly one interval after the last one would find the answer still too young and wait for the next.
const USAGE_EVERY_MS = 60 * 1000;
const AGENT_ORDER_KEY = 'agentOrder'; // ids of the connected agents, in the order the user connected them

function agentOrder() {
  const v = ctx && ctx.globalState.get(AGENT_ORDER_KEY);
  return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
}
const USAGE_TICK_MS = 10 * 1000;
let lastUsage = null; // { at, msg }
let usageRunning = null;

function postUsage(force) {
  if (!panel) return;
  if (lastUsage) postPanel(lastUsage.msg);
  if (usageRunning || (!force && lastUsage && Date.now() - lastUsage.at < USAGE_EVERY_MS)) return;
  let list;
  try {
    list = agentConnections().list().filter((a) => a.state === 'connected' || a.state === 'different');
  } catch (err) {
    console.error(`Ghost Coder: couldn't read the agents' configs: ${err.message}`);
    return;
  }
  const first = session && session.tracker ? session.tracker.agent : null;
  usageRunning = usage.usageMessage(list, { cli: agents.processCli(require('os').homedir()), first, order: agentOrder() })
    .then((msg) => { lastUsage = { at: Date.now(), msg }; postPanel(msg); })
    .catch((err) => console.error(`Ghost Coder: couldn't read the agents' limits: ${err.message}`))
    .finally(() => { usageRunning = null; });
}

/** The panel's Connect / Disconnect: only after the user's click, and only our "ghost-coder" entry. */
async function changeAgent(connect, id) {
  if (agentBusy) return;
  agentBusy = id;
  postAgents();
  try {
    if (connect) await agent.enableExternal(); // outside Cursor the agent server is opt-in: connecting turns it on
    await (connect ? agentConnections().connect(id) : agentConnections().disconnect(id));
    delete agentErrors[id];
    const order = agentOrder().filter((x) => x !== id);
    await ctx.globalState.update(AGENT_ORDER_KEY, connect ? [...order, id] : order);
  } catch (err) {
    if (!(err instanceof agents.AgentConfigError) && !(err && err.code)) console.error(err);
    agentErrors[id] = err.message || String(err);
  } finally {
    agentBusy = null;
  }
  postAgents();
  postUsage(true);
  await postHostInfo();
}

/** Refreshes the panel when another editor picks a skin or the user edits a skin file. */
function watchSkins() {
  let timer = null;
  const changed = () => { clearTimeout(timer); timer = setTimeout(postSkins, 300); };
  const watchers = [];
  for (const dir of [skins.home(), skins.userSkinsDir()]) {
    try {
      const w = fs.watch(dir, changed);
      w.on('error', () => {});
      w.unref();
      watchers.push(w);
    } catch (err) {
      console.error(`Ghost Coder: can't watch ${dir}: ${err.message}`);
    }
  }
  return () => { clearTimeout(timer); watchers.forEach((w) => w.close()); };
}

const PENDING_UPDATE_KEY = 'ghostCoder.pendingUpdateVersion';

function currentExtensionVersion() {
  return ctx && ctx.extension ? ctx.extension.packageJSON.version : null;
}

function autoUpdateEnabled() {
  return vscode.workspace.getConfiguration('ghostCoder').get('autoUpdate') !== false;
}

async function promptReloadAfterUpdate(latest) {
  const reload = 'Reload';
  const pick = await vscode.window.showInformationMessage(
    `Ghost Coder v${latest} is installed. Reload the window to finish the update.`,
    reload,
  );
  if (pick === reload) await vscode.commands.executeCommand('workbench.action.reloadWindow');
}

async function installExtensionVsix(vsixUrl, sha256) {
  await updates.installUpdate(vsixUrl, sha256, {
    install: async (file) => {
      await vscode.commands.executeCommand('workbench.extensions.installExtension', vscode.Uri.file(file));
    },
  });
}

/** Check GitHub Releases; when a newer VSIX exists and auto-update is on (or the user clicked Install), install it. */
async function checkAndMaybeInstallUpdate({ quiet, install = false } = {}) {
  const current = currentExtensionVersion();
  const { vsixUrl, sha256, ...result } = await updates.checkForUpdates(current, { flavor: 'vscode' });
  if (result.status === 'available') result.canInstall = !!(vsixUrl && sha256);
  if (result.status !== 'available') {
    if (!quiet) postPanel({ type: 'update', ...result });
    return result;
  }

  const pending = ctx.globalState.get(PENDING_UPDATE_KEY);
  if (pending === result.latest) {
    if (!quiet) postPanel({ type: 'update', status: 'installed', current: result.current, latest: result.latest, url: result.url });
    if (!quiet) await promptReloadAfterUpdate(result.latest);
    return { ...result, status: 'installed' };
  }

  if (!result.canInstall || !(install || autoUpdateEnabled())) {
    if (!quiet) postPanel({ type: 'update', ...result });
    return result;
  }

  postPanel({ type: 'update', status: 'installing', current: result.current, latest: result.latest, url: result.url });
  try {
    await installExtensionVsix(vsixUrl, sha256);
    await ctx.globalState.update(PENDING_UPDATE_KEY, result.latest);
    postPanel({ type: 'update', status: 'installed', current: result.current, latest: result.latest, url: result.url });
    await promptReloadAfterUpdate(result.latest);
    return { ...result, status: 'installed' };
  } catch (err) {
    const message = (err && err.message) || String(err);
    postPanel({ type: 'update', status: 'error', current: result.current, latest: result.latest, url: result.url, message });
    if (!quiet) {
      vscode.window.showWarningMessage(`Ghost Coder could not auto-update: ${message}`);
    }
    return { status: 'error', current: result.current, latest: result.latest, url: result.url, message };
  }
}

async function autoUpdateIfNeeded() {
  if (!autoUpdateEnabled()) return;
  const current = updates.normalizeVersion(currentExtensionVersion());
  const pending = ctx.globalState.get(PENDING_UPDATE_KEY);
  if (current && pending && current === pending) {
    await ctx.globalState.update(PENDING_UPDATE_KEY, undefined);
    return;
  }
  await checkAndMaybeInstallUpdate({ quiet: true });
}

/** Editor facts the panel shows (see shared/panel/PROTOCOL.md, "host"). */
async function postHostInfo() {
  if (!panel) return;
  postPanel({
    type: 'host',
    name: 'vscode',
    mcp: agent.endpoint(),
    hasApiKey: !!(await storedApiKey()),
    disableConflicting: vscode.workspace.getConfiguration('ghostCoder').get('disableConflictingFeatures') !== false,
    saveAfterEveryLine: vscode.workspace.getConfiguration('ghostCoder').get('saveAfterEveryLine') !== false,
    openOnStartup: vscode.workspace.getConfiguration('ghostCoder').get('openOnStartup') !== false,
    autoUpdate: autoUpdateEnabled(),
    recallMode: vscode.workspace.getConfiguration('ghostCoder').get('recallMode') === true,
    editorGuide: editorGuide(),
    shareMistakes: vscode.workspace.getConfiguration('ghostCoder').get('shareMistakes') !== false,
    ghostMode: vscode.workspace.getConfiguration('ghostCoder').get('ghostMode') || 'line',
    tabAccept: getTabAcceptMode(),
    model: vscode.workspace.getConfiguration('ghostCoder').get('model') || '',
    effort: vscode.workspace.getConfiguration('ghostCoder').get('effort') || '',
    features: { reveal: true, compact: true, terminal: true, planFiles: true },
    version: ctx.extension ? ctx.extension.packageJSON.version : null,
  });
}

/** The panel's "state" message (see shared/panel/PROTOCOL.md). */
function panelState() {
  if (preparing) return { type: 'state', phase: 'preparing', prompt: preparing.prompt, steps: [] };
  if (!session) return lastPanelState || { type: 'state', phase: 'idle', steps: [] };
  const res = session.result;
  const cur = session.cur;
  return {
    type: 'state',
    phase: 'in_progress',
    prompt: session.prompt,
    summary: session.plan.summary,
    agent: session.tracker ? session.tracker.agent : 'api', // who made the plan (panel label)
    stepIdx: session.stepIdx,
    ghostMode: session.ghostMode,
    recall: session.recall,
    steps: session.plan.steps.map((s) => {
      const uri = s.kind === 'run' || session.practice ? null : resolveUri(s.file);
      return {
        kind: s.kind,
        file: uri ? relOf(uri) : s.file,
        title: s.title,
        explanation: s.explanation,
        code: s.code,
        done: !!s.done,
        skipped: !!s.skipped,
      };
    }),
    progress: res && cur && cur.kind === 'type' ? res.targetIndex : 0,
    error: res && cur && cur.kind === 'type' ? res.error : false,
    accepted: (cur && cur.accepted) || 0,
    wrongPlace: !!(cur && cur.wrongPlace),
  };
}

function updatePanel() {
  postPanel(panelState());
}

/** The shared panel (shared/panel), inlined so the webview needs no local resource roots. */
function panelHtml(webview) {
  const dir = path.join(__dirname, '..', 'shared', 'panel');
  const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
  const nonce = require('crypto').randomBytes(16).toString('hex');
  // Function replacers: the CSS/JS may contain "$" sequences that a string replacement would interpret.
  return read('panel.html')
    .replace(/\{\{CSP_SOURCE\}\}/g, () => webview.cspSource)
    .replace(/\{\{NONCE\}\}/g, () => nonce)
    .replace('{{STYLE}}', () => read('panel.css'))
    .replace('{{GHOST}}', () => read('ghost.js'))
    .replace('{{SCRIPT}}', () => read('panel.js'));
}

module.exports = { activate, deactivate, _whenStatsSaved: () => statsWrite, _whenMistakesSaved: () => mistakesWrite };
