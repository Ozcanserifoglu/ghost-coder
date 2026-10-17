'use strict';

const vscode = require('vscode');
const { match, ghostPreview, adjustRegion, stripWs, findLoose, shiftOffset, bracketPairs } = require('./matcher');
const { SYSTEM_PROMPT, buildUserMessage, callClaude, parsePlan } = require('./llm');
const agent = require('./agent');

const SECRET_KEY = 'ghostCoder.anthropicApiKey';
const SAVED_SETTINGS_KEY = 'ghostCoder.savedSettings';
const EXCLUDE = '{**/node_modules/**,**/.git/**,**/dist/**,**/build/**,**/out/**,**/.next/**,**/venv/**,**/.venv/**,**/__pycache__/**,**/target/**,**/*.vsix}';

// Editor features turned off during a session (they clash with the ghost text).
const OVERRIDES = [
  ['editor.autoClosingBrackets', 'never'],
  ['editor.autoClosingQuotes', 'never'],
  ['editor.autoClosingComments', 'never'],
  ['editor.autoSurround', 'never'],
  ['editor.inlineSuggest.enabled', false],
  // The editor's own suggestion widget (IntelliSense) — don't show it alongside the ghost.
  ['editor.quickSuggestions', { other: 'off', comments: 'off', strings: 'off' }],
  ['editor.suggestOnTriggerCharacters', false],
  ['editor.wordBasedSuggestions', 'off'],
  ['editor.parameterHints.enabled', false],
  ['editor.acceptSuggestionOnEnter', 'off'],
];

// Setting that disables Cursor Tab per language (Cursor reads it on every suggestion, so changes apply instantly).
const CURSOR_TAB_LANGS = 'cursor.cpp.disabledLanguages';
const isCursorApp = () => !!vscode.cursor || /cursor/i.test(vscode.env.appName || '');

let ctx;
let session = null;
let deco;
let statusItem;
let panel = null;
let checking = false;
let lastOutcome = null; // summary of the last finished/stopped session (for agent status)

const keyOf = (uri) => (process.platform === 'win32' && uri.scheme === 'file' ? uri.fsPath.toLowerCase() : uri.toString());
const relOf = (uri) => vscode.workspace.asRelativePath(uri, false);
const isEditStep = (kind) => kind === 'type' || kind === 'delete_code';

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

async function applyOverrides() {
  if (!vscode.workspace.getConfiguration('ghostCoder').get('disableConflictingFeatures')) return;
  if (ctx.globalState.get(SAVED_SETTINGS_KEY)) return;
  const saved = {};
  for (const [full, value] of OVERRIDES) {
    const [section, ...rest] = full.split('.');
    const key = rest.join('.');
    const cfg = vscode.workspace.getConfiguration(section);
    saved[full] = cfg.inspect(key)?.globalValue ?? null;
    try {
      await cfg.update(key, value, vscode.ConfigurationTarget.Global);
    } catch (_) { /* setting not available in this editor */ }
  }
  if (isCursorApp()) {
    saved[CURSOR_TAB_LANGS] = vscode.workspace.getConfiguration('cursor').inspect('cpp.disabledLanguages')?.globalValue ?? null;
  }
  await ctx.globalState.update(SAVED_SETTINGS_KEY, saved);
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

async function restoreOverrides() {
  const saved = ctx && ctx.globalState.get(SAVED_SETTINGS_KEY);
  if (!saved) return;
  for (const full of Object.keys(saved)) {
    const [section, ...rest] = full.split('.');
    const cfg = vscode.workspace.getConfiguration(section);
    try {
      await cfg.update(rest.join('.'), saved[full] === null ? undefined : saved[full], vscode.ConfigurationTarget.Global);
    } catch (_) { /* ignore */ }
  }
  await ctx.globalState.update(SAVED_SETTINGS_KEY, undefined);
}

/* ------------------------------------------------------------------ */
/* Activation                                                           */
/* ------------------------------------------------------------------ */

function activate(context) {
  ctx = context;
  restoreOverrides(); // in case a previous session crashed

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
  };

  statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusItem.command = 'ghostCoder.showPanel';

  context.subscriptions.push(
    ...Object.values(deco),
    statusItem,
    vscode.commands.registerCommand('ghostCoder.start', startCommand),
    vscode.commands.registerCommand('ghostCoder.skipStep', skipStep),
    vscode.commands.registerCommand('ghostCoder.checkStep', () => checkFileStep(true)),
    vscode.commands.registerCommand('ghostCoder.stop', () => stopSession('Stopped.')),
    vscode.commands.registerCommand('ghostCoder.cycleGhostMode', cycleGhostMode),
    vscode.commands.registerCommand('ghostCoder.showPanel', () => ensurePanel(true)),
    vscode.commands.registerCommand('ghostCoder.setApiKey', setApiKey),
    vscode.workspace.onDidChangeTextDocument(onDocChange),
    vscode.workspace.onDidCreateFiles(() => checkFileStep(false)),
    vscode.workspace.onDidDeleteFiles(() => checkFileStep(false)),
    vscode.window.onDidChangeVisibleTextEditors(() => render()),
    vscode.window.onDidChangeTextEditorSelection((e) => { if (session && session.cur && session.cur.kind === 'type') render(); }),
  );

  // Cursor Agent bridge (MCP tool + rule).
  agent.setup(context, { startSession, getStatus, keyOf, resolveIn, stopSession });
}

async function deactivate() {
  await agent.teardown();
  await restoreOverrides();
}

/** Resolves a file path against a root folder (also used by agent validation). */
function resolveIn(root, file) {
  if (/^([a-zA-Z]:[\\/]|\/)/.test(file)) return vscode.Uri.file(file);
  if (!root) return null;
  const parts = file.replace(/\\/g, '/').replace(/^\.\//, '').split('/').filter(Boolean);
  return vscode.Uri.joinPath(root, ...parts);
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
    if (d.uri.scheme !== 'file' || keyOf(d.uri) === keyOf(doc.uri)) continue;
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

async function startCommand() {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    vscode.window.showWarningMessage('Ghost Coder: open a file first.');
    return;
  }
  if (session) {
    const ans = await vscode.window.showWarningMessage('A session is already running. Stop it and start a new one?', 'Yes', 'No');
    if (ans !== 'Yes') return;
    await stopSession(null);
  }
  const prompt = await vscode.window.showInputBox({
    prompt: 'What do you want to do? (AI finds the solution, you type the code)',
    placeHolder: 'e.g. add a function that sorts this list by date',
    ignoreFocusOut: true,
  });
  if (!prompt) return;
  const apiKey = await getApiKey();
  if (!apiKey) return;

  const cfg = vscode.workspace.getConfiguration('ghostCoder');
  const doc = editor.document;
  const cursor = editor.selection.active;
  const selection = editor.selection.isEmpty ? '' : doc.getText(editor.selection);

  let plan;
  let context;
  try {
    context = await collectContext(doc);
    plan = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'Ghost Coder: preparing the solution…', cancellable: true },
      async (_p, token) => {
        const ac = new AbortController();
        token.onCancellationRequested(() => ac.abort());
        const raw = await callClaude({
          apiKey,
          model: cfg.get('model'),
          maxTokens: cfg.get('maxTokens'),
          system: SYSTEM_PROMPT(cfg.get('explanationLanguage')),
          user: buildUserMessage({
            fileName: relOf(doc.uri),
            languageId: doc.languageId,
            text: doc.getText(),
            cursorLine: cursor.line,
            selection,
            prompt,
            projectFiles: context.projectFiles,
            otherFiles: context.otherFiles,
          }),
          signal: ac.signal,
        });
        return parsePlan(raw);
      },
    );
  } catch (err) {
    if (err && err.name === 'AbortError') return;
    vscode.window.showErrorMessage(`Ghost Coder: ${err.message || err}`);
    return;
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
 */
async function startSession({ plan, prompt, root, originUri, viewColumn, lastEnd = {} }) {
  if (session) await stopSession(null);
  session = {
    root,
    originUri,
    viewColumn: viewColumn || vscode.ViewColumn.One,
    prompt,
    plan,
    stepIdx: 0,
    cur: null, // state of the active step: { kind, uri, key, start, end, ... }
    lastEnd: { ...lastEnd }, // per-file "where you left off"
    openAbove: {}, // after a deletion: open the new line above the line at this offset
    result: null,
    doneTimer: null,
    poll: null,
    ghostMode: vscode.workspace.getConfiguration('ghostCoder').get('ghostMode'),
    finished: false,
    stats: { errors: 0, skipped: 0, startedAt: Date.now() },
    lastErrorAt: null,
  };
  lastOutcome = null;
  await applyOverrides();
  ensurePanel(false);
  await beginStep(0);
}

/** Status summary the agent can query. */
function getStatus() {
  if (session) {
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
  return lastOutcome || { state: 'idle' };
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
  }
}

function markSkipped(step) {
  if (!step.skipped) session.stats.skipped++;
  step.skipped = true;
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
  session.stepIdx = idx;
  session.cur = null;
  session.result = null;
  session.lastErrorAt = null;
  const step = currentStep();
  const uri = resolveUri(step.file);
  if (!uri) {
    vscode.window.showWarningMessage(`Ghost Coder: couldn't resolve "${step.file}" (no project folder open). Skipping the step.`);
    markSkipped(step);
    await completeStep();
    return;
  }
  session.cur = { kind: step.kind, uri, key: keyOf(uri), start: null, end: null };
  try {
    if (step.kind === 'type') await beginType(step, uri);
    else if (step.kind === 'delete_code') await beginDeleteCode(step, uri);
    else await beginFileStep(step, uri);
  } catch (err) {
    vscode.window.showErrorMessage(`Ghost Coder: ${err.message || err}`);
  }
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
  if (line.isEmptyOrWhitespace) {
    startPos = line.range.end;
  } else if (openAbove) {
    await editor.edit((eb) => eb.insert(line.range.start, indent + '\n'), { undoStopBefore: true, undoStopAfter: true });
    startPos = new vscode.Position(line.lineNumber, indent.length);
  } else if (pos.character < line.range.end.character && !fromAnchor) {
    startPos = pos; // mid-line: continue right here
  } else {
    await editor.edit((eb) => eb.insert(line.range.end, '\n' + indent), { undoStopBefore: true, undoStopAfter: true });
    startPos = new vscode.Position(line.lineNumber + 1, indent.length);
  }
  if (!session || !session.cur) return;
  const off = doc.offsetAt(startPos);
  session.cur.start = off;
  session.cur.end = off;
  editor.selection = new vscode.Selection(startPos, startPos);
  editor.revealRange(new vscode.Range(startPos, startPos), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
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

async function checkFileStep(manual) {
  if (!session || !session.cur || isEditStep(session.cur.kind) || checking) return false;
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
  const cur = session.cur;
  if (cur && cur.start != null) {
    const doc = vscode.workspace.textDocuments.find((d) => keyOf(d.uri) === cur.key);
    if (cur.kind === 'type') {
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
  if (session.stepIdx + 1 < session.plan.steps.length) {
    await beginStep(session.stepIdx + 1);
    return;
  }
  session.finished = true;
  const secs = Math.round((Date.now() - session.stats.startedAt) / 1000);
  const { errors, skipped } = session.stats;
  clearDecorations();
  updatePanel();
  statusItem.text = '$(check) Ghost Coder: bitti';
  lastOutcome = {
    state: 'finished',
    totalSteps: session.plan.steps.length,
    seconds: secs,
    typingErrors: errors,
    skippedSteps: session.plan.steps.filter((s) => s.skipped).map((s) => ({ kind: s.kind, title: s.title, file: s.file })),
  };
  vscode.window.showInformationMessage(
    `Ghost Coder: all steps done 🎉 (${secs}s, ${errors} mistakes${skipped ? `, ${skipped} steps skipped` : ''})`,
  );
  session = null;
  await restoreOverrides();
  if (panel) panel.webview.postMessage({ type: 'finished', stats: { secs, errors, skipped } });
  setTimeout(() => { if (!session) statusItem.hide(); }, 8000);
}

async function stopSession(message) {
  if (!session) return;
  clearStepTimers();
  lastOutcome = { state: 'stopped_by_user', stoppedAtStep: session.stepIdx + 1, totalSteps: session.plan.steps.length };
  session = null;
  clearDecorations();
  statusItem.hide();
  if (panel) panel.webview.postMessage({ type: 'stopped' });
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

  if (cur.kind === 'delete_code') {
    for (const ch of e.contentChanges) {
      const a = ch.rangeOffset;
      const b = a + ch.rangeLength;
      const outside = b <= cur.start || a >= cur.end;
      const removed = cur.snapshot.slice(a, b);
      if (outside && (removed.trim() || ch.text.trim()) && !cur.wrongPlace) {
        cur.wrongPlace = true;
        cur.goodSnapshot = cur.snapshot;
        session.stats.errors++;
      }
    }
  }

  let region = { start: cur.start, end: cur.end };
  for (const ch of e.contentChanges) {
    region = adjustRegion(region, ch.rangeOffset, ch.rangeOffset + ch.rangeLength, ch.text.length);
  }
  cur.start = region.start;
  cur.end = region.end;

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

function evaluateType(doc) {
  const cur = session.cur;
  const step = currentStep();
  const typed = doc.getText(new vscode.Range(doc.positionAt(cur.start), doc.positionAt(cur.end)));
  if (!step._pairs) step._pairs = bracketPairs(step.code);
  const res = match(typed, step.code, step._pairs, matchOpts(step));
  cur.typed = typed;
  if (res.error && session.lastErrorAt !== cur.start + res.errorAt) {
    session.stats.errors++;
    session.lastErrorAt = cur.start + res.errorAt;
  } else if (!res.error) {
    session.lastErrorAt = null;
  }
  session.result = res;
  const beforeHole = typed.slice(0, res.holeAt);
  session.typedEndsWs = beforeHole.length === 0 || /\s$/.test(beforeHole);
  cur.done = res.done && !res.error;
  scheduleDone(cur.done);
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
  return /\.ya?ml$/i.test(file || '');
}

function matchOpts(step) {
  return { indentSensitive: indentSensitiveFile(step.file) };
}

function previewOpts(step, res) {
  const nested = vscode.workspace.getConfiguration('ghostCoder').get('bracketOrder') !== 'linear';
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
}

function setStatus() {
  const step = currentStep();
  const cur = session.cur;
  const n = `${session.stepIdx + 1}/${session.plan.steps.length}`;
  if (!cur) return;
  if (cur.kind === 'type' && session.result) {
    const res = session.result;
    const good = stripWs((cur.typed || '').slice(0, res.error ? res.errorAt : undefined)).length;
    const pct = Math.min(100, Math.round((good / Math.max(1, stripWs(step.code).length)) * 100));
    statusItem.text = `${res.error ? '$(error)' : '$(edit)'} Ghost ${n} · ${pct}%`;
  } else if (cur.kind === 'delete_code') {
    statusItem.text = `${cur.wrongPlace ? '$(warning)' : '$(trash)'} Ghost ${n} · delete the red code`;
  } else if (cur.kind === 'create_file') {
    statusItem.text = `$(new-file) Ghost ${n} · create: ${relOf(cur.uri)}`;
  } else if (cur.kind === 'delete_file') {
    statusItem.text = `$(trash) Ghost ${n} · delete: ${relOf(cur.uri)}`;
  }
  statusItem.tooltip = `${step.title}\n\nClick to open the panel`;
  statusItem.show();
}

function render() {
  if (!session || !session.cur) return;
  setStatus();
  const cur = session.cur;
  if (cur.start == null) return;
  const step = currentStep();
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
      continue;
    }

    const res = session.result;
    if (!res) continue;
    ed.setDecorations(deco.region, [new vscode.Range(p(cur.start), endPos)]);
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

function ensurePanel(reveal) {
  if (panel) {
    if (reveal) panel.reveal(vscode.ViewColumn.Beside, true);
    updatePanel();
    return;
  }
  panel = vscode.window.createWebviewPanel('ghostCoder', 'Ghost Coder', { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true }, {
    enableScripts: true,
    retainContextWhenHidden: true,
  });
  panel.webview.html = panelHtml(panel.webview);
  panel.onDidDispose(() => { panel = null; });
  panel.webview.onDidReceiveMessage(async (m) => {
    if (m.type === 'skip') skipStep();
    else if (m.type === 'stop') stopSession('Stopped.');
    else if (m.type === 'mode') cycleGhostMode();
    else if (m.type === 'ready') updatePanel();
    else if (m.type === 'check') checkFileStep(true);
    else if (m.type === 'copyPath' && session && session.cur) {
      await vscode.env.clipboard.writeText(relOf(session.cur.uri));
      vscode.window.setStatusBarMessage('Ghost Coder: path copied', 2000);
    } else if (m.type === 'reveal' && session && session.cur) {
      vscode.commands.executeCommand('revealInExplorer', session.cur.uri);
    } else if (m.type === 'focusEditor' && session && session.cur && isEditStep(session.cur.kind)) {
      openEditor(session.cur.uri);
    }
  });
}

function updatePanel() {
  if (!panel || !session) return;
  const res = session.result;
  const cur = session.cur;
  panel.webview.postMessage({
    type: 'state',
    prompt: session.prompt,
    summary: session.plan.summary,
    stepIdx: session.stepIdx,
    finished: session.finished,
    ghostMode: session.ghostMode,
    steps: session.plan.steps.map((s) => {
      const uri = resolveUri(s.file);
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
    wrongPlace: !!(cur && cur.wrongPlace),
  });
}

function panelHtml(webview) {
  const nonce = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style>
  body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); padding: 12px 14px; line-height: 1.5; }
  h1 { font-size: 1.05em; margin: 0 0 4px; }
  .prompt { opacity: .75; font-style: italic; margin-bottom: 10px; }
  .summary { background: var(--vscode-textBlockQuote-background); border-left: 3px solid var(--vscode-textLink-foreground); padding: 8px 10px; margin-bottom: 12px; white-space: pre-wrap; }
  .bar, .actions { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 12px; }
  .actions { margin: 8px 0 0; }
  button { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); border: none; padding: 4px 10px; border-radius: 3px; cursor: pointer; font-size: .92em; }
  button.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  button:hover { filter: brightness(1.15); }
  .step { border: 1px solid var(--vscode-panel-border); border-radius: 4px; padding: 8px 10px; margin-bottom: 8px; opacity: .55; }
  .step.current { opacity: 1; border-color: var(--vscode-focusBorder); }
  .step.done { opacity: .7; }
  .title { font-weight: 600; display: flex; gap: 6px; align-items: baseline; flex-wrap: wrap; }
  .num { font-variant-numeric: tabular-nums; opacity: .7; }
  .file { font-weight: normal; font-family: var(--vscode-editor-font-family); font-size: .85em; opacity: .7; }
  .badge { font-size: .8em; padding: 0 6px; border-radius: 8px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
  .expl { margin: 4px 0 6px; }
  .todo { margin: 4px 0; font-weight: 600; }
  .warn { color: var(--vscode-errorForeground); margin: 4px 0; }
  pre { font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size); background: var(--vscode-textCodeBlock-background); padding: 8px; border-radius: 3px; overflow-x: auto; margin: 0; }
  pre.del { text-decoration: line-through; color: var(--vscode-errorForeground); }
  .typed { color: var(--vscode-testing-iconPassed, #3fb950); }
  .next { background: var(--vscode-editor-selectionBackground); border-radius: 2px; }
  .next.err { background: rgba(255,60,60,.35); }
  .rest { opacity: .55; }
  .hidden pre { filter: blur(5px); }
  .hidden pre:hover { filter: none; }
  .done-msg { padding: 10px; border-radius: 4px; background: var(--vscode-textBlockQuote-background); margin-bottom: 12px; }
  .empty { opacity: .7; }
</style></head>
<body>
<div id="root"><p class="empty">Ask Cursor Agent for a change, or run <b>Ghost Coder: Start</b> from the Command Palette.</p></div>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  let hideCode = false;
  let last = null;
  const ICON = { type: '✍️', delete_code: '✂️', create_file: '📄', delete_file: '🗑️' };
  const SKIP = { type: 'Type this step for me', delete_code: 'Delete it for me', create_file: 'Create it for me', delete_file: 'Skip without deleting' };
  const esc = (s) => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  function codeHtml(code, k, err) {
    let n = k;
    while (n < code.length && /\\s/.test(code[n])) n++;
    const next = n < code.length ? '<span class="next' + (err ? ' err' : '') + '">' + esc(code[n]) + '</span>' : '';
    return '<span class="typed">' + esc(code.slice(0, k)) + '</span>' + esc(code.slice(k, n)) + next + '<span class="rest">' + esc(code.slice(n + 1)) + '</span>';
  }
  function body(st, s, cur) {
    if (st.kind === 'type') {
      if (cur) return '<pre>' + codeHtml(st.code, s.progress, s.error) + '</pre>';
      return st.done ? '<pre>' + esc(st.code) + '</pre>' : '';
    }
    if (st.kind === 'delete_code') {
      let h = '';
      if (cur) h += '<div class="todo">Delete the code marked in red in the editor.</div>';
      if (cur && s.wrongPlace) h += '<div class="warn">⚠ Something outside the marked area changed — undo with Ctrl+Z.</div>';
      return (cur || st.done) ? h + '<pre class="del">' + esc(st.code) + '</pre>' : '';
    }
    if (!cur) return '';
    const create = st.kind === 'create_file';
    return '<div class="todo">' + (create ? 'Create this file in the Explorer (missing folders are created when you type the full path):' : 'Delete this file in the Explorer:') + '</div>'
      + '<pre>' + esc(st.file) + '</pre>'
      + '<div class="actions"><button data-a="copyPath">Copy path</button>'
      + (create ? '' : '<button data-a="reveal">Reveal in Explorer</button>')
      + '<button class="primary" data-a="check">' + (create ? 'Done, created' : 'Done, deleted') + '</button></div>';
  }
  function draw(s, extra) {
    if (!s) return;
    const modeLabel = { line: 'Hint: line', word: 'Hint: word', off: 'Hint: off' }[s.ghostMode];
    const curStep = s.steps[s.stepIdx];
    let html = '<h1>Ghost Coder</h1><div class="prompt">“' + esc(s.prompt) + '”</div>';
    if (extra) html += extra;
    if (s.summary) html += '<div class="summary">' + esc(s.summary) + '</div>';
    if (!s.finished && !extra && curStep) {
      const edit = curStep.kind === 'type' || curStep.kind === 'delete_code';
      html += '<div class="bar">'
        + (edit ? '<button class="primary" data-a="focusEditor">Back to editor</button>' : '')
        + (curStep.kind === 'type' ? '<button data-a="mode">' + modeLabel + '</button>' : '')
        + (curStep.kind === 'type' ? '<button data-a="toggle">' + (hideCode ? 'Show code' : 'Hide code') + '</button>' : '')
        + '<button data-a="skip">' + SKIP[curStep.kind] + '</button>'
        + '<button data-a="stop">Durdur</button></div>';
    }
    s.steps.forEach((st, i) => {
      const cur = i === s.stepIdx && !s.finished && !extra;
      const cls = 'step' + (cur ? ' current' : '') + (st.done ? ' done' : '') + (cur && hideCode && st.kind === 'type' ? ' hidden' : '');
      const badge = st.skipped ? '<span class="badge">skipped</span>' : st.done ? '<span class="badge">✓</span>' : cur ? '<span class="badge">now</span>' : '';
      html += '<div class="' + cls + '"><div class="title"><span class="num">' + (i + 1) + '.</span>' + ICON[st.kind] + ' ' + esc(st.title)
        + ' <span class="file">' + esc(st.file || '') + '</span>' + badge + '</div>';
      if (st.explanation && (cur || st.done || i < s.stepIdx)) html += '<div class="expl">' + esc(st.explanation) + '</div>';
      html += body(st, s, cur);
      html += '</div>';
    });
    document.getElementById('root').innerHTML = html;
  }
  document.addEventListener('click', (e) => {
    const a = e.target && e.target.dataset && e.target.dataset.a;
    if (!a) return;
    if (a === 'toggle') { hideCode = !hideCode; draw(last); return; }
    vscode.postMessage({ type: a });
  });
  window.addEventListener('message', (ev) => {
    const m = ev.data;
    if (m.type === 'state') { last = m; draw(m); }
    else if (m.type === 'finished' && last) {
      last.finished = true;
      last.steps.forEach((s) => s.done = true);
      draw(last, '<div class="done-msg">🎉 Done — ' + m.stats.secs + 's, ' + m.stats.errors + ' mistakes' + (m.stats.skipped ? ', ' + m.stats.skipped + ' steps skipped' : '') + '</div>');
    } else if (m.type === 'stopped' && last) {
      draw(last, '<div class="done-msg">Session stopped.</div>');
    }
  });
  vscode.postMessage({ type: 'ready' });
</script>
</body></html>`;
}

module.exports = { activate, deactivate };
