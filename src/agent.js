'use strict';

// Agent integration:
//  - Starts a small local MCP server and connects it to Cursor (via the mcp.json bridge, see bridge.js).
//  - Adds a rule telling the agent "don't edit files yourself, send the plan to the ghost_coder_start tool".
//  - Validates incoming plans against the real files; on problems it returns them to the agent to fix.
//  - Outside Cursor (opt-in, ghostCoder.externalAgents): only the server, the window registry and the bridge
//    files; other agents (Claude Code, Codex, ...) reach it through the bridge (see agents.js). No rules, no mcp.json.

const vscode = require('vscode');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { startMcpServer } = require('./mcp');
const { planRules, normalizePlan, isRunnable } = require('./llm');
const { findLoose, stripWs } = require('./matcher');

// New name so Cursor doesn't reuse a stuck 'needs authentication' state from the old 'ghost-coder' entry.
const SERVER_BASE = 'ghostcoder';
const OLD_SERVER_NAMES = ['ghost-coder', 'ghostcoder'];
let SERVER_NAME = SERVER_BASE; // per-workspace name, set in setup()
const REREGISTER_MS = 5 * 60 * 1000;
const TOKEN_KEY = 'ghostCoder.mcpToken';
const RULE_MARKER = 'ghost-coder-managed';
const RULE_FILE = 'ghost-coder.mdc';

let ctx;
let api;
let token;
let server = null;
let registered = false;
let pluginDir = null;
let statusItem;
let out; // Output panel: 'Ghost Coder'
const log = (msg) => { if (out) out.appendLine(`[${new Date().toLocaleTimeString()}] ${msg}`); };
let enabled = false;
let busy = Promise.resolve();
let lastRequestAt = null; // last time Cursor talked to our server
let healTimer = null;

// Stable per-workspace identity: same server name and port every time this project opens,
// so a Cursor that cached the old address can still reach us, and windows don't clash.
const norm = (p) => (process.platform === 'darwin' || process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
function workspaceKey() {
  const f = (vscode.workspace.workspaceFolders || []).filter((w) => w.uri.scheme === 'file' || w.uri.fsPath);
  return f.length ? f.map((w) => norm(w.uri.fsPath)).sort().join('|') : 'no-folder';
}
const workspaceHash = () => crypto.createHash('sha1').update(workspaceKey()).digest('hex');
const preferredPort = () => 40000 + (parseInt(workspaceHash().slice(0, 6), 16) % 2000);

const isCursor = () => !!vscode.cursor || /cursor/i.test(vscode.env.appName || '');
const cfg = () => vscode.workspace.getConfiguration('ghostCoder');
// Cursor keeps its own switch (on by default); everywhere else the agent server is opt-in.
const MODE_SETTING = () => (isCursor() ? 'agentMode' : 'externalAgents');

/* ------------------------------------------------------------------ */
/* Tools                                                                */
/* ------------------------------------------------------------------ */

// Tool definitions (including the plan step schema) are shared with the Visual Studio extension.
const TOOLS = require('../shared/tools.json');

async function readVirtual(uri) {
  const key = api.keyOf(uri);
  const open = vscode.workspace.textDocuments.find((d) => api.keyOf(d.uri) === key);
  if (open) return open.getText();
  try {
    const bytes = await vscode.workspace.fs.readFile(uri);
    return new TextDecoder('utf-8').decode(bytes);
  } catch (_) {
    return null;
  }
}

function hasAnchor(text, anchor) {
  const want = stripWs(anchor);
  if (!want) return true;
  return text.split('\n').some((l) => {
    const s = stripWs(l);
    return s && s.includes(want);
  });
}

/**
 * Runs the plan step by step on "virtual" files to find problems. `addMissing`: a "type" step for a file that does not
 * exist is fine (the session asks the user to create it first).
 */
async function validatePlan(plan, root, originUri, { addMissing = false } = {}) {
  const errors = [];
  const virtual = new Map(); // key -> text | null (missing)
  const get = async (uri) => {
    const k = api.keyOf(uri);
    if (!virtual.has(k)) virtual.set(k, await readVirtual(uri));
    return virtual.get(k);
  };
  for (let i = 0; i < plan.steps.length; i++) {
    const s = plan.steps[i];
    const label = `Step ${i + 1} (${s.kind}${s.file ? ` ${s.file}` : ''})`;
    if (s.kind === 'run') {
      if (!isRunnable(s.code)) errors.push(`${label}: "code" must be one single-line command (at most 500 characters, no control characters).`);
      continue;
    }
    let uri = null;
    if (!s.file) uri = originUri;
    else uri = api.resolveIn(root, s.file);
    if (!uri) {
      errors.push(s.file && root
        ? `${label}: file path is outside the project root or invalid: ${s.file}`
        : `${label}: "file" is required (and project_root must be an absolute path).`);
      continue;
    }
    const k = api.keyOf(uri);
    const text = await get(uri);
    if (s.kind === 'create_file') {
      if (text !== null) errors.push(`${label}: file already exists. Use "type" steps to add to it instead of create_file.`);
      virtual.set(k, '');
    } else if (s.kind === 'delete_file') {
      if (text === null) errors.push(`${label}: file does not exist.`);
      virtual.set(k, null);
    } else if (text === null && s.kind === 'type' && addMissing) {
      virtual.set(k, s.code);
    } else if (text === null) {
      errors.push(`${label}: file does not exist. Add a create_file step before it.`);
    } else if (s.kind === 'delete_code') {
      const f = findLoose(text, s.code, 0);
      if (!f) {
        const firstLine = s.code.split('\n').find((l) => l.trim()) || '';
        errors.push(`${label}: code to delete was not found in the file (copy it verbatim from the current content). First line: ${JSON.stringify(firstLine.trim())}`);
      } else {
        virtual.set(k, text.slice(0, f.start) + text.slice(f.end));
      }
    } else if (s.kind === 'type') {
      if (s.anchor && !hasAnchor(text, s.anchor)) {
        errors.push(`${label}: anchor line not found: ${JSON.stringify(s.anchor.trim())}. Copy one complete existing line exactly, or use null.`);
      }
      virtual.set(k, `${text}\n${s.code}`);
    }
  }
  return errors;
}

async function onStart(args, call) {
  log(`ghost_coder_start: ${Array.isArray(args.steps) ? args.steps.length : 0} steps`);
  let plan;
  try {
    plan = normalizePlan({ summary: args.summary, steps: args.steps });
  } catch (err) {
    return { text: `Invalid plan: ${err.message}`, isError: true };
  }
  const folders = vscode.workspace.workspaceFolders || [];
  if (args.project_root && folders.length) {
    const want = norm(args.project_root);
    const mine = folders.some((f) => want === norm(f.uri.fsPath) || want.startsWith(norm(f.uri.fsPath) + path.sep));
    if (!mine) {
      return {
        text: `This Ghost Coder server ("${SERVER_NAME}") belongs to another editor window (${folders.map((f) => f.uri.fsPath).join(', ')}). `
          + `Call ghost_coder_start on the Ghost Coder server of the window that has ${args.project_root} open.`,
        isError: true,
      };
    }
  }
  const root = args.project_root
    ? vscode.Uri.file(args.project_root)
    : (folders[0] ? folders[0].uri : null);
  const active = vscode.window.activeTextEditor;
  const originUri = active ? active.document.uri : null;

  const errors = await validatePlan(plan, root, originUri);
  if (errors.length) {
    log(`Plan rejected:\n  - ${errors.join('\n  - ')}`);
    return {
      text: `The plan was NOT started. Fix these problems and call ghost_coder_start again:\n- ${errors.join('\n- ')}`,
      isError: true,
    };
  }

  // A plan the user is still typing is never replaced without asking.
  if (!(await api.confirmReplace((call && call.client) || 'mcp'))) {
    log('Plan not started: the user is still working on another plan.');
    return {
      text: 'The plan was NOT started: the user is still carrying out another Ghost Coder plan and did not replace it. '
        + 'Do NOT edit any files. Tell the user to finish or stop the running plan, and send this plan again when they say so.',
      isError: true,
    };
  }

  const firstFile = (plan.steps.find((s) => s.file) || {}).file;
  api.startSession({
    plan,
    prompt: args.task || plan.summary || 'Cursor Agent plan',
    root,
    originUri: originUri || (firstFile ? api.resolveIn(root, firstFile) : null),
    viewColumn: active ? active.viewColumn : undefined,
    lastEnd: {},
    agentName: (call && call.client) || 'mcp', // the agent's own name when it came through the bridge
  }).catch((err) => vscode.window.showErrorMessage(`Ghost Coder: ${err.message || err}`));

  return {
    text: `OK: the plan (${plan.steps.length} steps) was handed to the user, who is now carrying it out in the editor. `
      + 'Do NOT edit, create or delete any files yourself and do not run commands that change files. '
      + 'Reply with a short (1-3 sentence) summary of the approach and stop. '
      + 'When the user says they are done, call ghost_coder_status, then verify the result (e.g. run the tests/build) and, if something needs fixing, send a new plan.',
  };
}

async function onStatus() {
  return { text: JSON.stringify(api.getStatus(), null, 2) };
}

/* ------------------------------------------------------------------ */
/* Cursor rule                                                          */
/* ------------------------------------------------------------------ */

function ruleContent() {
  const lang = cfg().get('explanationLanguage') || 'English';
  return `---
description: Ghost Coder mode - the user types the code themselves (${RULE_MARKER})
alwaysApply: true
---
# Ghost Coder mode is ON

The user wants to learn by carrying out code changes by hand. For ANY request that needs code or file changes:

1. Investigate and work out the solution as you normally would (read files, search, reason; read-only commands are fine).
2. Do NOT edit, create or delete files yourself, and do not run commands that modify files.
3. Instead call the \`ghost_coder_start\` tool (Ghost Coder MCP server) ONCE with the complete solution as ordered steps. The editor shows the code to the user as ghost text and they type it; they also delete code and create/delete files themselves.
4. If the tool returns validation errors, fix the plan and call it again.
5. After a successful call, reply with a short summary and stop. When the user says they finished, call \`ghost_coder_status\`, verify the result (tests/build/lint) and, if needed, send a follow-up plan with ghost_coder_start.

Questions that need no code change are answered normally. If the user explicitly asks you to edit the files yourself, you may do so.

If the ghost_coder tools are missing or fail (e.g. "server not found"), do NOT fall back to editing files. Tell the user to run "Ghost Coder: Reconnect agent" from the Command Palette (or reload the window), and wait for them to say "continue".

## Plan format

Set "project_root" to the absolute path of the workspace root.
Write "summary", "title" and "explanation" in ${lang}.

${planRules(lang, true)}
`;
}

async function writeFileAsync(file, content, mode) {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  await fs.promises.writeFile(file, content, mode ? { encoding: 'utf8', mode } : 'utf8');
}

const projectRulePaths = () => (vscode.workspace.workspaceFolders || [])
  .filter((f) => f.uri.scheme === 'file')
  .map((f) => path.join(f.uri.fsPath, '.cursor', 'rules', RULE_FILE));

async function installRule() {
  const content = ruleContent();
  const plugins = vscode.cursor && vscode.cursor.plugins;
  if (plugins && typeof plugins.registerPath === 'function') {
    const dir = path.join(ctx.globalStorageUri.fsPath, 'cursor-plugin');
    await writeFileAsync(path.join(dir, 'rules', RULE_FILE), content);
    try {
      plugins.registerPath(dir);
      pluginDir = dir;
      return;
    } catch (_) { /* fall back to a project rule */ }
  }
  await writeProjectRules();
}

async function writeProjectRules() {
  const content = ruleContent();
  for (const p of projectRulePaths()) await writeFileAsync(p, content);
}

async function removeRules() {
  if (pluginDir) {
    try { vscode.cursor.plugins.unregisterPath(pluginDir); } catch (_) { /* ignore */ }
    pluginDir = null;
  }
  for (const p of projectRulePaths()) {
    try {
      const t = await fs.promises.readFile(p, 'utf8');
      if (t.includes(RULE_MARKER)) await fs.promises.unlink(p);
    } catch (_) { /* fine if missing */ }
  }
}

/* ------------------------------------------------------------------ */
/* Connection to Cursor                                                 */
/* ------------------------------------------------------------------ */
//
// Primary path: a stdio "bridge" listed in ~/.cursor/mcp.json (like any user MCP server).
// Cursor runs it; it finds this window through ~/.ghost-coder/windows/*.json and forwards calls
// to our local HTTP server. This avoids a Cursor bug where extension-registered MCP servers are
// discovered but tool calls fail with "server not found".
// Fallback (user declined the mcp.json entry): vscode.cursor.mcp.registerServer.

const GC_HOME = () => process.env.GHOST_CODER_HOME || path.join(os.homedir(), '.ghost-coder');
const MCP_JSON = () => process.env.GHOST_CODER_MCP_JSON || path.join(os.homedir(), '.cursor', 'mcp.json');
const BRIDGE_NAME = 'ghost-coder';
const BRIDGE_ASKED = 'ghostCoder.bridgeAsked';
let registryFile = null;
let bridged = false;

const hasMcpApi = () => !!(vscode.cursor && vscode.cursor.mcp && typeof vscode.cursor.mcp.registerServer === 'function');
const serverUrl = () => `http://127.0.0.1:${server.port}/mcp/${token}`;
const workspaceFolderPaths = () => (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath).filter(Boolean);

/** Tells the bridge where this window's server is. Rewritten on focus and folder changes. */
let registryWrites = Promise.resolve();
function writeRegistry() {
  // One at a time: overlapping renames onto the same file can fail with EPERM on Windows.
  const next = registryWrites.then(writeRegistryNow, writeRegistryNow);
  registryWrites = next.catch(() => {});
  return next;
}

async function writeRegistryNow() {
  if (!server) return;
  registryFile = path.join(GC_HOME(), 'windows', `${workspaceHash().slice(0, 12)}-${process.pid}.json`);
  const data = { pid: process.pid, port: server.port, token, folders: workspaceFolderPaths(), name: SERVER_NAME, updatedAt: Date.now() };
  const tmp = `${registryFile}.${crypto.randomBytes(4).toString('hex')}.tmp`; // unique: writes can overlap
  await writeFileAsync(tmp, JSON.stringify(data), 0o600);
  await fs.promises.rename(tmp, registryFile);
}

function removeRegistry() {
  if (!registryFile) return;
  try { fs.unlinkSync(registryFile); } catch (_) { /* already gone */ }
  registryFile = null;
}

// Every editor with Ghost Coder shares ~/.ghost-coder/bridge.js: an older version must not replace a newer one.
const newerVersion = (a, b) => {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
};

/** Copies the bridge and the tool definitions to ~/.ghost-coder (unless a newer Ghost Coder already did); returns the bridge path. */
async function installBridgeFiles() {
  const home = GC_HOME();
  const bridgePath = path.join(home, 'bridge.js');
  const versionFile = path.join(home, 'bridge.version');
  const mine = ctx.extension ? ctx.extension.packageJSON.version : '0';
  let installed = null;
  try { installed = (await fs.promises.readFile(versionFile, 'utf8')).trim(); } catch (_) { /* first install */ }
  if (installed && newerVersion(installed, mine) && fs.existsSync(bridgePath)) {
    log(`Bridge ${installed} is newer than this extension (${mine}); keeping it`);
    return bridgePath;
  }
  await writeFileAsync(bridgePath, await fs.promises.readFile(path.join(__dirname, 'bridge.js'), 'utf8'));
  await writeFileAsync(path.join(home, 'tools.json'), JSON.stringify(TOOLS));
  await writeFileAsync(versionFile, mine);
  return bridgePath;
}

/** How an agent starts the bridge: this editor's own Electron binary runs it as plain Node, no separate Node install. */
const bridgeEntry = (bridgePath) => ({ command: nodeBinary(), args: [bridgePath], env: { ELECTRON_RUN_AS_NODE: '1' } });

/**
 * Installs the bridge and makes sure ~/.cursor/mcp.json points at it.
 * @param ask  whether we may ask the user (first time); returns true if the bridge entry is in place.
 */
async function ensureBridge(ask) {
  const entry = bridgeEntry(await installBridgeFiles());
  const file = MCP_JSON();
  let json = { mcpServers: {} };
  try {
    json = JSON.parse(await fs.promises.readFile(file, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') {
      log(`Can't read ${file}: ${err.message}`);
      vscode.window.showErrorMessage(`Ghost Coder: couldn't read ${file} (${err.message}). Fix the JSON, then run "Ghost Coder: Reconnect agent".`);
      return false;
    }
  }
  json.mcpServers = json.mcpServers || {};
  const current = json.mcpServers[BRIDGE_NAME];
  if (JSON.stringify(current) === JSON.stringify(entry)) return true;

  if (!current) {
    if (!ask && ctx.globalState.get(BRIDGE_ASKED)) return false;
    const ans = await vscode.window.showInformationMessage(
      'Ghost Coder: connect to Cursor Agent? This adds a "ghost-coder" server to ~/.cursor/mcp.json '
      + '(the reliable way; extension-registered servers hit a Cursor bug).',
      'Connect', 'Not now',
    );
    await ctx.globalState.update(BRIDGE_ASKED, true);
    if (ans !== 'Connect') return false;
  }
  // Drop entries written by older versions (URL-based, random ports).
  for (const k of Object.keys(json.mcpServers)) {
    if (k !== BRIDGE_NAME && /^ghost-?coder/.test(k) && json.mcpServers[k] && json.mcpServers[k].url) delete json.mcpServers[k];
  }
  json.mcpServers[BRIDGE_NAME] = entry;
  await writeFileAsync(file, JSON.stringify(json, null, 2));
  log(`mcp.json updated: ${file}`);
  vscode.window.showInformationMessage(
    'Ghost Coder: connected via ~/.cursor/mcp.json. If Cursor shows "ghost-coder" as off under Settings → MCP, switch it on. Then tell the agent to continue.',
  );
  return true;
}

/**
 * The binary that runs the bridge. On macOS the extension host is a helper process, so use the
 * main app binary instead (the same one Cursor's own `cursor` CLI runs with ELECTRON_RUN_AS_NODE=1).
 */
function nodeBinary() {
  try {
    if (process.platform === 'darwin' && vscode.env.appRoot) {
      const found = macAppBinary(path.resolve(vscode.env.appRoot, '..', '..'), vscode.env.appName);
      if (found) return found;
    }
  } catch (_) { /* fall back */ }
  return process.execPath;
}

/**
 * The main binary of a macOS app from its Contents folder: Info.plist's CFBundleExecutable (VS Code's is "Code",
 * not its app name), else the app name, else the first file in MacOS/. Null if there is none.
 */
function macAppBinary(contents, appName) {
  const macos = path.join(contents, 'MacOS');
  try {
    const plist = fs.readFileSync(path.join(contents, 'Info.plist'), 'utf8');
    const m = /<key>CFBundleExecutable<\/key>\s*<string>([^</]+)<\/string>/.exec(plist);
    if (m && fs.existsSync(path.join(macos, m[1]))) return path.join(macos, m[1]);
  } catch (_) { /* no (readable) plist */ }
  const named = path.join(macos, appName || 'Cursor');
  if (fs.existsSync(named)) return named;
  try {
    const first = fs.readdirSync(macos).find((f) => !f.startsWith('.'));
    if (first) return path.join(macos, first);
  } catch (_) { /* no MacOS folder */ }
  return null;
}

function unregisterExtensionServers() {
  if (!hasMcpApi()) return;
  for (const n of [...OLD_SERVER_NAMES, SERVER_NAME]) {
    try { vscode.cursor.mcp.unregisterServer(n); } catch (_) { /* ignore */ }
  }
  registered = false;
}

/** Fallback only: (re)registers our HTTP server through the extension API. */
function register(reason) {
  if (!server || !hasMcpApi() || bridged) return;
  try {
    unregisterExtensionServers();
    vscode.cursor.mcp.registerServer({ name: SERVER_NAME, server: { url: serverUrl() } });
    registered = true;
    log(`Registered with Cursor as "${SERVER_NAME}" (${reason})`);
  } catch (err) {
    log(`Registration failed (${reason}): ${err.message}`);
  }
}

/** Opens the server on this project's preferred port; falls back to nearby ports, then any port. */
async function openServer(opts) {
  const base = preferredPort();
  let lastErr;
  for (const port of [base, base + 1, base + 2, base + 3, 0]) {
    try {
      return await startMcpServer({ ...opts, port });
    } catch (err) {
      lastErr = err;
      log(`Port ${port || 'random'} unavailable: ${err.code || err.message}`);
    }
  }
  throw lastErr;
}

async function enable(askForBridge = false) {
  if (!server) {
    try {
      server = await openServer({
        token,
        name: SERVER_NAME,
        version: ctx.extension ? ctx.extension.packageJSON.version : '0',
        tools: TOOLS,
        handlers: { ghost_coder_start: onStart, ghost_coder_status: onStatus },
        instructions: 'Use ghost_coder_start instead of editing files: the user types the solution themselves.',
        log: (m) => { lastRequestAt = new Date(); log(`MCP ${m}`); updateStatus(); },
      });
    } catch (err) {
      vscode.window.showErrorMessage(`Ghost Coder: couldn't start the agent server (${err.message}).`);
      return;
    }
    log(`Local server listening on 127.0.0.1:${server.port}`);
  }
  await writeRegistry();
  if (!isCursor()) {
    // Other agents are connected from the panel (agents.js); here only the files their bridge runs.
    try {
      await installBridgeFiles();
    } catch (err) {
      log(`Bridge setup failed: ${err.message}`);
    }
    enabled = true;
    notifyChange();
    return;
  }
  try {
    bridged = await ensureBridge(askForBridge);
  } catch (err) {
    log(`Bridge setup failed: ${err.message}`);
    bridged = false;
  }
  if (bridged) {
    unregisterExtensionServers(); // avoid duplicate tools from the buggy path
    if (healTimer) { clearInterval(healTimer); healTimer = null; }
    log('Connected through the mcp.json bridge');
  } else if (hasMcpApi()) {
    register('fallback');
    if (healTimer) clearInterval(healTimer);
    healTimer = setInterval(() => {
      if (enabled && server && api.getStatus().state !== 'in_progress') register('periodic refresh');
    }, REREGISTER_MS);
  }
  await installRule();
  enabled = true;
  notifyChange();
  updateStatus();
}

async function closeServer() {
  if (healTimer) { clearInterval(healTimer); healTimer = null; }
  if (registered) unregisterExtensionServers();
  removeRegistry();
  if (server) {
    const s = server;
    server = null;
    await s.close();
  }
}

async function disable() {
  // Turning agent mode off also ends a running Ghost session (otherwise the agent's edits get mis-marked).
  if (api && api.stopSession && api.getStatus().state === 'in_progress') {
    await api.stopSession('agent mode turned off, session stopped.');
  }
  await closeServer();
  if (isCursor()) await removeRules();
  enabled = false;
  notifyChange();
  updateStatus();
}

// The panel shows whether the agent server runs (its "host" message): tell the extension when that changes.
function notifyChange() {
  if (api && api.onAgentChange) api.onAgentChange();
}

function updateStatus() {
  if (!statusItem) return;
  statusItem.text = enabled ? '$(eye) Ghost Agent' : '$(eye-closed) Ghost Agent';
  const how = bridged ? 'via ~/.cursor/mcp.json ("ghost-coder")' : `via extension API ("${SERVER_NAME}")`;
  const seen = lastRequestAt ? `\nCursor last connected: ${lastRequestAt.toLocaleTimeString()}` : '\nCursor has not connected yet.';
  statusItem.tooltip = enabled
    ? `Ghost Coder agent mode ON, connected ${how}: Cursor Agent finds the solution, you type the code.${seen}\nClick to turn off. If the agent says the tool is unavailable, run "Ghost Coder: Reconnect agent".`
    : 'Ghost Coder agent mode OFF: Cursor Agent works normally.\nClick to turn on.';
  statusItem.show();
}

const serial = (fn) => { busy = busy.then(fn, fn); return busy; };

function setup(context, extApi) {
  ctx = context;
  api = extApi;

  SERVER_NAME = `${SERVER_BASE}-${workspaceHash().slice(0, 6)}`;
  token = context.globalState.get(TOKEN_KEY);
  if (!token) {
    token = crypto.randomBytes(24).toString('hex');
    context.globalState.update(TOKEN_KEY, token);
  }

  out = vscode.window.createOutputChannel('Ghost Coder');
  context.subscriptions.push(out);
  if (isCursor()) {
    statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    statusItem.command = 'ghostCoder.toggleAgentMode';
    context.subscriptions.push(statusItem);
  }

  context.subscriptions.push(
    vscode.commands.registerCommand('ghostCoder.toggleAgentMode', async () => {
      const on = !cfg().get(MODE_SETTING());
      await cfg().update(MODE_SETTING(), on, vscode.ConfigurationTarget.Global);
      // Cursor shows it in the status bar; elsewhere there is no other sign that anything happened.
      if (!isCursor()) {
        vscode.window.showInformationMessage(on
          ? 'Ghost Coder: agent mode ON. Connected agents (Claude Code, Codex, ...) can now send plans to this window; connect them in the panel\'s settings (Agents tab).'
          : 'Ghost Coder: agent mode OFF.');
      }
    }),
    vscode.commands.registerCommand('ghostCoder.reconnectAgent', () => serial(async () => {
      log('Reconnect requested');
      await closeServer();
      await enable(true);
      vscode.window.showInformationMessage(!isCursor()
        ? 'Ghost Coder: agent connection restarted. Tell the agent to continue.'
        : bridged
          ? 'Ghost Coder: agent connection restarted (via ~/.cursor/mcp.json). Tell the agent to continue.'
          : `Ghost Coder: agent connection restarted ("${SERVER_NAME}"). Tell the agent to continue.`);
    })),
    // Coming back to the window: refresh our registry entry (and the fallback registration).
    vscode.window.onDidChangeWindowState((st) => {
      if (!st.focused || !enabled || !server) return;
      writeRegistry().catch(() => {});
      if (!bridged && api.getStatus().state !== 'in_progress') register('window focused');
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => { if (enabled) writeRegistry().catch(() => {}); }),
    vscode.commands.registerCommand('ghostCoder.writeProjectRule', async () => {
      if (!isCursor()) {
        vscode.window.showInformationMessage('Ghost Coder: the project rule is for Cursor Agent only.');
        return;
      }
      await writeProjectRules();
      vscode.window.showInformationMessage('Ghost Coder: rule written to the project as .cursor/rules/ghost-coder.mdc.');
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration(`ghostCoder.${MODE_SETTING()}`)) serial(() => (cfg().get(MODE_SETTING()) ? enable(true) : disable()));
      else if (e.affectsConfiguration('ghostCoder.explanationLanguage') && enabled && isCursor()) serial(installRule);
    }),
  );

  if (cfg().get(MODE_SETTING())) serial(() => enable(true));
  else updateStatus();
}

async function teardown() {
  // On shutdown, leave project rule files and mcp.json alone; just close the server.
  await closeServer();
}

/** "127.0.0.1:<port>" while agent mode is on and the server listens, otherwise null (shown in the panel). */
const endpoint = () => (enabled && server ? `127.0.0.1:${server.port}` : null);

/** For the panel's "Connect agents": installs the bridge files and returns how an agent runs the bridge. */
async function bridgeCommand() {
  return bridgeEntry(await installBridgeFiles());
}

/** Outside Cursor, connecting an agent turns the agent server on (ghostCoder.externalAgents) and waits for it. */
async function enableExternal() {
  if (!isCursor() && !cfg().get('externalAgents')) await cfg().update('externalAgents', true, vscode.ConfigurationTarget.Global);
  await busy;
}

module.exports = {
  setup, teardown, validatePlan, endpoint, bridgeCommand, enableExternal, nodeBinary,
  _test: { onStart, onStatus, ruleContent, getServer: () => server, whenIdle: () => busy, isBridged: () => bridged, macAppBinary, newerVersion },
};
