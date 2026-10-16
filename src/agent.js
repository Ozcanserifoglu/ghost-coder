'use strict';

// Cursor Agent köprüsü:
//  - Extension içinde küçük bir MCP sunucusu açar ve Cursor'a kaydeder (vscode.cursor.mcp.registerServer).
//  - Agent'a "dosyaları kendin düzenleme, planı ghost_coder_start aracına gönder" diyen bir kural ekler.
//  - Gelen planı gerçek dosyalara karşı doğrular; hata varsa agent'a geri döner ki düzeltsin.

const vscode = require('vscode');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { startMcpServer } = require('./mcp');
const { planRules, normalizePlan } = require('./llm');
const { findLoose, stripWs } = require('./matcher');

// Yeni isim: Cursor eski 'ghost-coder' kaydı için takılı kalmış 'giriş gerekli' durumunu kullanmasın.
const SERVER_NAME = 'ghostcoder';
const OLD_SERVER_NAMES = ['ghost-coder'];
const TOKEN_KEY = 'ghostCoder.mcpToken';
const MCP_JSON_ASKED = 'ghostCoder.mcpJsonAsked';
const RULE_MARKER = 'ghost-coder-managed';
const RULE_FILE = 'ghost-coder.mdc';

let ctx;
let api;
let token;
let server = null;
let registered = false;
let pluginDir = null;
let statusItem;
let out; // Output paneli: 'Ghost Coder'
const log = (msg) => { if (out) out.appendLine(`[${new Date().toLocaleTimeString()}] ${msg}`); };
let enabled = false;
let busy = Promise.resolve();

const isCursor = () => !!vscode.cursor || /cursor/i.test(vscode.env.appName || '');
const cfg = () => vscode.workspace.getConfiguration('ghostCoder');

/* ------------------------------------------------------------------ */
/* Araçlar                                                              */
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
    inputSchema: { type: 'object', properties: {} },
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

/** Planı adım adım "sanal" dosyalar üzerinde çalıştırıp sorunları bulur. */
async function validatePlan(plan, root, originUri) {
  const errors = [];
  const virtual = new Map(); // key -> metin | null (yok)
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
  log(`ghost_coder_start: ${Array.isArray(args.steps) ? args.steps.length : 0} adım`);
  let plan;
  try {
    plan = normalizePlan({ summary: args.summary, steps: args.steps });
  } catch (err) {
    return { text: `Invalid plan: ${err.message}`, isError: true };
  }
  const folders = vscode.workspace.workspaceFolders || [];
  const root = args.project_root
    ? vscode.Uri.file(args.project_root)
    : (folders[0] ? folders[0].uri : null);
  const active = vscode.window.activeTextEditor;
  const originUri = active ? active.document.uri : null;

  const errors = await validatePlan(plan, root, originUri);
  if (errors.length) {
    log(`Plan reddedildi:\n  - ${errors.join('\n  - ')}`);
    return {
      text: `The plan was NOT started. Fix these problems and call ghost_coder_start again:\n- ${errors.join('\n- ')}`,
      isError: true,
    };
  }

  const firstFile = plan.steps[0].file;
  api.startSession({
    plan,
    prompt: args.task || plan.summary || 'Cursor Agent planı',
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
/* Kural (Cursor rule)                                                  */
/* ------------------------------------------------------------------ */

function ruleContent() {
  const lang = cfg().get('explanationLanguage') || 'Turkish';
  return `---
description: Ghost Coder mode - the user types the code themselves (${RULE_MARKER})
alwaysApply: true
---
# Ghost Coder mode is ON

The user wants to learn by carrying out code changes by hand. For ANY request that needs code or file changes:

1. Investigate and work out the solution as you normally would (read files, search, reason; read-only commands are fine).
2. Do NOT edit, create or delete files yourself, and do not run commands that modify files.
3. Instead call the \`ghost_coder_start\` tool (MCP server "${SERVER_NAME}") ONCE with the complete solution as ordered steps. The editor shows the code to the user as ghost text and they type it; they also delete code and create/delete files themselves.
4. If the tool returns validation errors, fix the plan and call it again.
5. After a successful call, reply with a short summary and stop. When the user says they finished, call \`ghost_coder_status\`, verify the result (tests/build/lint) and, if needed, send a follow-up plan with ghost_coder_start.

Questions that need no code change are answered normally. If the user explicitly asks you to edit the files yourself, you may do so.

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
    } catch (_) { /* proje kuralına düş */ }
  }
  await writeProjectRules();
}

async function writeProjectRules() {
  const content = ruleContent();
  for (const p of projectRulePaths()) await writeFileAsync(p, content);
}

async function removeRules() {
  if (pluginDir) {
    try { vscode.cursor.plugins.unregisterPath(pluginDir); } catch (_) { /* yoksay */ }
    pluginDir = null;
  }
  for (const p of projectRulePaths()) {
    try {
      const t = await fs.promises.readFile(p, 'utf8');
      if (t.includes(RULE_MARKER)) await fs.promises.unlink(p);
    } catch (_) { /* yoksa sorun değil */ }
  }
}

/* ------------------------------------------------------------------ */
/* MCP kaydı                                                            */
/* ------------------------------------------------------------------ */

async function ensureMcpJson(url) {
  // Eski Cursor sürümleri (registerServer API'si yok): ~/.cursor/mcp.json'a ekle.
  const file = path.join(os.homedir(), '.cursor', 'mcp.json');
  let json = { mcpServers: {} };
  try {
    json = JSON.parse(await fs.promises.readFile(file, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') {
      vscode.window.showErrorMessage(`Ghost Coder: ${file} okunamadı (${err.message}). Agent bağlantısı kurulamadı.`);
      return;
    }
  }
  json.mcpServers = json.mcpServers || {};
  const entry = { url };
  for (const old of OLD_SERVER_NAMES) delete json.mcpServers[old];
  if (JSON.stringify(json.mcpServers[SERVER_NAME]) === JSON.stringify(entry)) return;
  if (!ctx.globalState.get(MCP_JSON_ASKED)) {
    const ans = await vscode.window.showInformationMessage(
      'Ghost Coder: Cursor Agent bağlantısı için ~/.cursor/mcp.json dosyasına "ghost-coder" sunucusu eklensin mi?',
      'Ekle', 'Hayır',
    );
    await ctx.globalState.update(MCP_JSON_ASKED, true);
    if (ans !== 'Ekle') return;
  }
  json.mcpServers[SERVER_NAME] = entry;
  await writeFileAsync(file, JSON.stringify(json, null, 2));
  vscode.window.showInformationMessage('Ghost Coder: mcp.json güncellendi. Cursor Settings → MCP bölümünde "ghost-coder"ı açık konuma getir.');
}

async function enable() {
  if (!server) {
    const hasApi = !!(vscode.cursor && vscode.cursor.mcp && typeof vscode.cursor.mcp.registerServer === 'function');
    try {
      server = await startMcpServer({
        token,
        port: hasApi ? 0 : cfg().get('mcpPort'),
        name: SERVER_NAME,
        version: ctx.extension ? ctx.extension.packageJSON.version : '0',
        tools: TOOLS,
        handlers: { ghost_coder_start: onStart, ghost_coder_status: onStatus },
        instructions: 'Use ghost_coder_start instead of editing files: the user types the solution themselves.',
        log: (m) => log(`MCP ${m}`),
      });
    } catch (err) {
      vscode.window.showErrorMessage(`Ghost Coder: agent sunucusu başlatılamadı (${err.message}).`);
      return;
    }
    const url = `http://127.0.0.1:${server.port}/mcp/${token}`;
    log(`MCP sunucusu açıldı: 127.0.0.1:${server.port} (Cursor API: ${hasApi ? 'var' : 'yok'})`);
    if (hasApi) {
      try {
        for (const old of OLD_SERVER_NAMES) { try { vscode.cursor.mcp.unregisterServer(old); } catch (_) { /* yoksay */ } }
        vscode.cursor.mcp.registerServer({ name: SERVER_NAME, server: { url } });
        log(`Cursor'a kaydedildi: ${SERVER_NAME}`);
        registered = true;
      } catch (err) {
        vscode.window.showWarningMessage(`Ghost Coder: Cursor'a MCP kaydı başarısız (${err.message}), mcp.json deneniyor.`);
        await ensureMcpJson(url);
      }
    } else {
      await ensureMcpJson(url);
    }
  }
  await installRule();
  enabled = true;
  updateStatus();
}

async function disable() {
  // Agent modu kapanınca açık Ghost oturumu da kapansın (yoksa agent'ın değişiklikleri yanlış işaretlenir).
  if (api && api.stopSession && api.getStatus().state === 'in_progress') {
    await api.stopSession('agent modu kapatıldı, oturum durduruldu.');
  }
  if (registered) {
    try { vscode.cursor.mcp.unregisterServer(SERVER_NAME); } catch (_) { /* yoksay */ }
    registered = false;
  }
  if (server) {
    const s = server;
    server = null;
    await s.close();
  }
  await removeRules();
  enabled = false;
  updateStatus();
}

function updateStatus() {
  if (!statusItem) return;
  statusItem.text = enabled ? '$(eye) Ghost Agent' : '$(eye-closed) Ghost Agent';
  statusItem.tooltip = enabled
    ? 'Ghost Coder agent modu AÇIK: Cursor Agent çözümü bulur, kodu sen yazarsın.\nKapatmak için tıkla.'
    : 'Ghost Coder agent modu KAPALI: Cursor Agent normal çalışır.\nAçmak için tıkla.';
  statusItem.show();
}

const serial = (fn) => { busy = busy.then(fn, fn); return busy; };

function setup(context, extApi) {
  ctx = context;
  api = extApi;
  if (!isCursor()) return;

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
    vscode.commands.registerCommand('ghostCoder.writeProjectRule', async () => {
      await writeProjectRules();
      vscode.window.showInformationMessage('Ghost Coder: kural .cursor/rules/ghost-coder.mdc olarak projeye yazıldı.');
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('ghostCoder.agentMode')) serial(() => (cfg().get('agentMode') ? enable() : disable()));
      else if (e.affectsConfiguration('ghostCoder.explanationLanguage') && enabled) serial(installRule);
    }),
  );

  if (cfg().get('agentMode')) serial(enable);
  else updateStatus();
}

async function teardown() {
  // Kapanışta proje kural dosyalarına dokunmuyoruz; sadece sunucuyu kapat.
  if (registered) {
    try { vscode.cursor.mcp.unregisterServer(SERVER_NAME); } catch (_) { /* yoksay */ }
    registered = false;
  }
  if (server) { await server.close(); server = null; }
}

module.exports = { setup, teardown, validatePlan, _test: { onStart, onStatus, ruleContent, getServer: () => server, whenIdle: () => busy } };
