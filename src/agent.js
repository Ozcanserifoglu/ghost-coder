'use strict';

// Cursor Agent integration:
//  - Starts a small local MCP server and connects it to Cursor (via the mcp.json bridge, see bridge.js).
//  - Adds a rule telling the agent "don't edit files yourself, send the plan to the ghost_coder_start tool".
//  - Validates incoming plans against the real files; on problems it returns them to the agent to fix.

const vscode = require('vscode');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { startMcpServer } = require('./mcp');
const { planRules, normalizePlan } = require('./llm');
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

/* ------------------------------------------------------------------ */
/* Tools                                                                */
/* ------------------------------------------------------------------ */

const STEP_SCHEMA = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: ['type', 'delete_code', 'create_file', 'delete_file'] },
    file: { type: 'string', description: 'Path relative to project_root (or absolute).' },
    title: { type: 'string', description: 'Very short step title.' },
    explanation: { type: 'string', description: '1-3 sentences: what this step does and why.' },
    anchor: { type: 'string', description: 'type steps only: a complete existing line; the code is typed on a new line after it. Omit or leave empty for null.' },
    code: { type: 'string', description: 'type: code the user types. delete_code: existing lines to delete, verbatim.' },
  },
  required: ['kind', 'file', 'title'],
};

const TOOLS = [
  {
    name: 'ghost_coder_start',
    description:
      'Ghost Coder: hand your solution to the user so they carry it out BY HAND in the editor. '
      + 'The user types every line themselves (shown as ghost text, mistakes are highlighted), and they also delete code and create/delete files themselves. '
      + 'Use this INSTEAD of editing files whenever the task needs code changes. Investigate first (read/search files), then send the full solution as ordered steps. '
      + 'The plan is validated against the current files; if errors come back, fix the plan and call again. After a successful call do NOT edit any files.',
    inputSchema: {
      type: 'object',
      properties: {
        project_root: { type: 'string', description: 'Absolute path of the project root; step file paths are relative to it.' },
        task: { type: 'string', description: "The user's request, in their words." },
        summary: { type: 'string', description: 'Short explanation of the approach and why.' },
        steps: { type: 'array', items: STEP_SCHEMA, minItems: 1 },
      },
      required: ['project_root', 'summary', 'steps'],
    },
  },
  {
    name: 'ghost_coder_status',
    description: 'Ghost Coder: progress of the plan the user is typing (in_progress / finished / stopped_by_user / idle). Call it when the user says they are done, before verifying their work.',
    inputSchema: { type: 'object', properties: { project_root: { type: 'string', description: 'Absolute path of the project root (optional).' } } },
  },
];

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

/** Runs the plan step by step on "virtual" files to find problems. */
async function validatePlan(plan, root, originUri) {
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
    let uri = null;
    if (!s.file) uri = originUri;
    else uri = api.resolveIn(root, s.file);
    if (!uri) {
      errors.push(`${label}: "file" is required (and project_root must be an absolute path).`);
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

async function onStart(args) {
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
        text: `This Ghost Coder server ("${SERVER_NAME}") belongs to another Cursor window (${folders.map((f) => f.uri.fsPath).join(', ')}). `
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

  const firstFile = plan.steps[0].file;
  api.startSession({
    plan,
    prompt: args.task || plan.summary || 'Cursor Agent plan',
    root,
    originUri: originUri || (firstFile ? api.resolveIn(root, firstFile) : null),
    viewColumn: active ? active.viewColumn : undefined,
    lastEnd: {},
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

async function writeFileAsync(file, content) {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  await fs.promises.writeFile(file, content, 'utf8');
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
async function writeRegistry() {
  if (!server) return;
  registryFile = path.join(GC_HOME(), 'windows', `${workspaceHash().slice(0, 12)}-${process.pid}.json`);
  const data = { pid: process.pid, port: server.port, token, folders: workspaceFolderPaths(), name: SERVER_NAME, updatedAt: Date.now() };
  const tmp = `${registryFile}.${crypto.randomBytes(4).toString('hex')}.tmp`; // unique: writes can overlap
  await writeFileAsync(tmp, JSON.stringify(data));
  await fs.promises.rename(tmp, registryFile);
}

function removeRegistry() {
  if (!registryFile) return;
  try { fs.unlinkSync(registryFile); } catch (_) { /* already gone */ }
  registryFile = null;
}

/**
 * Installs the bridge and makes sure ~/.cursor/mcp.json points at it.
 * @param ask  whether we may ask the user (first time); returns true if the bridge entry is in place.
 */
async function ensureBridge(ask) {
  const home = GC_HOME();
  const bridgePath = path.join(home, 'bridge.js');
  await writeFileAsync(bridgePath, await fs.promises.readFile(path.join(__dirname, 'bridge.js'), 'utf8'));
  await writeFileAsync(path.join(home, 'tools.json'), JSON.stringify(TOOLS));

  // Cursor's own Electron binary runs the bridge as plain Node, so no separate Node install is needed.
  const entry = { command: nodeBinary(), args: [bridgePath], env: { ELECTRON_RUN_AS_NODE: '1' } };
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
      const macos = path.resolve(vscode.env.appRoot, '..', '..', 'MacOS');
      const named = path.join(macos, vscode.env.appName || 'Cursor');
      if (fs.existsSync(named)) return named;
      const first = fs.readdirSync(macos).find((f) => !f.startsWith('.'));
      if (first) return path.join(macos, first);
    }
  } catch (_) { /* fall back */ }
  return process.execPath;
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
  await removeRules();
  enabled = false;
  updateStatus();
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
  if (!isCursor()) return;

  SERVER_NAME = `${SERVER_BASE}-${workspaceHash().slice(0, 6)}`;
  token = context.globalState.get(TOKEN_KEY);
  if (!token) {
    token = crypto.randomBytes(24).toString('hex');
    context.globalState.update(TOKEN_KEY, token);
  }

  out = vscode.window.createOutputChannel('Ghost Coder');
  context.subscriptions.push(out);
  statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusItem.command = 'ghostCoder.toggleAgentMode';

  context.subscriptions.push(
    statusItem,
    vscode.commands.registerCommand('ghostCoder.toggleAgentMode', async () => {
      await cfg().update('agentMode', !cfg().get('agentMode'), vscode.ConfigurationTarget.Global);
    }),
    vscode.commands.registerCommand('ghostCoder.reconnectAgent', () => serial(async () => {
      log('Reconnect requested');
      await closeServer();
      await enable(true);
      vscode.window.showInformationMessage(bridged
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
      await writeProjectRules();
      vscode.window.showInformationMessage('Ghost Coder: rule written to the project as .cursor/rules/ghost-coder.mdc.');
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('ghostCoder.agentMode')) serial(() => (cfg().get('agentMode') ? enable(true) : disable()));
      else if (e.affectsConfiguration('ghostCoder.explanationLanguage') && enabled) serial(installRule);
    }),
  );

  if (cfg().get('agentMode')) serial(() => enable(true));
  else updateStatus();
}

async function teardown() {
  // On shutdown, leave project rule files and mcp.json alone; just close the server.
  await closeServer();
}

module.exports = {
  setup, teardown, validatePlan,
  _test: { onStart, onStatus, ruleContent, getServer: () => server, whenIdle: () => busy, isBridged: () => bridged },
};
