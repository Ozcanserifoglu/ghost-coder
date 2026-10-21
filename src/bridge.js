#!/usr/bin/env node
'use strict';

// Ghost Coder bridge: a stdio MCP server that Cursor launches from ~/.cursor/mcp.json (and other
// agents, e.g. Claude Code or Codex, from their own config once connected in the panel).
//
// Why: MCP servers registered by extensions (vscode.cursor.mcp.registerServer) are discovered
// by Cursor but tool calls can fail with "server not found" (a known Cursor bug). Servers from
// mcp.json work reliably, so Cursor talks to this bridge, and the bridge forwards each call to
// the Ghost Coder extension running in the right editor window.
//
// Each window's extension writes ~/.ghost-coder/windows/<id>.json:
//   { pid, port, token, folders: [absolute paths], updatedAt }
// and the tool definitions to ~/.ghost-coder/tools.json.
//
// Self-contained on purpose: this file is copied to ~/.ghost-coder/bridge.js and run with
// the editor's own Electron binary (ELECTRON_RUN_AS_NODE=1), so it can't require anything local.

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const HOME = process.env.GHOST_CODER_HOME || path.join(os.homedir(), '.ghost-coder');
const WINDOWS_DIR = path.join(HOME, 'windows');
const TOOLS_FILE = path.join(HOME, 'tools.json');
// The agent's name from initialize, sent with each forwarded call so the editor can show and count it.
let clientName = null;

const caseInsensitive = process.platform === 'darwin' || process.platform === 'win32';
const norm = (p) => {
  const r = path.resolve(p);
  return caseInsensitive ? r.toLowerCase() : r;
};

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

function windows() {
  let files = [];
  try { files = fs.readdirSync(WINDOWS_DIR).filter((f) => f.endsWith('.json')); } catch (_) { return []; }
  const out = [];
  for (const f of files) {
    try {
      const w = JSON.parse(fs.readFileSync(path.join(WINDOWS_DIR, f), 'utf8'));
      if (w && w.port && w.token && (!w.pid || alive(w.pid))) out.push(w);
    } catch (_) { /* half-written or stale file */ }
  }
  return out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

function tools() {
  try { return JSON.parse(fs.readFileSync(TOOLS_FILE, 'utf8')); } catch (_) { return []; }
}

function rpcToWindow(w, method, params) {
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: w.port, path: `/mcp/${w.token}`, method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
        ...(clientName ? { 'x-ghost-client': encodeURIComponent(clientName) } : {}),
      },
      timeout: 60000,
    }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        try {
          const j = JSON.parse(data);
          if (j.error) reject(new Error(j.error.message)); else resolve(j.result);
        } catch (err) { reject(new Error(`bad response from window (HTTP ${res.statusCode})`)); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(body);
  });
}

const textResult = (text, isError) => ({ content: [{ type: 'text', text }], isError: !!isError });
const listFolders = (ws) => ws.map((w) => (w.folders || []).join(', ') || '(no folder)').join('; ');

/** Picks the window that has project_root open (deepest matching folder wins). */
function windowFor(ws, projectRoot) {
  const want = norm(projectRoot);
  let best = null;
  let bestLen = -1;
  for (const w of ws) {
    for (const f of w.folders || []) {
      const n = norm(f);
      if ((want === n || want.startsWith(n + path.sep) || n.startsWith(want + path.sep)) && n.length > bestLen) {
        best = w;
        bestLen = n.length;
      }
    }
  }
  return best;
}

async function callTool(name, args) {
  const ws = windows();
  if (!ws.length) {
    return textResult('Ghost Coder is not running in any editor window (or its agent mode is off). '
      + 'Ask the user to open the project in an editor with Ghost Coder and turn agent mode on ("Ghost Agent" in Cursor\'s status bar, '
      + 'the "ghostCoder.externalAgents" setting in other editors) or run "Ghost Coder: Reconnect agent", then try again. Do not edit files yourself.', true);
  }
  if (name === 'ghost_coder_status') {
    // Prefer a window with a session in progress, else the most recently active one.
    const targets = args && args.project_root ? [windowFor(ws, args.project_root)].filter(Boolean) : ws;
    let fallback = null;
    for (const w of targets) {
      try {
        const r = await rpcToWindow(w, 'tools/call', { name, arguments: args || {} });
        const txt = r && r.content && r.content[0] ? r.content[0].text : '';
        if (/"in_progress"/.test(txt)) return r;
        if (!fallback) fallback = r;
      } catch (_) { /* window went away */ }
    }
    return fallback || textResult('No reachable Ghost Coder window.', true);
  }
  let target = null;
  if (args && args.project_root) target = windowFor(ws, args.project_root);
  else if (ws.length === 1) target = ws[0];
  if (!target) {
    return textResult(args && args.project_root
      ? `No editor window with Ghost Coder has ${args.project_root} open. Open windows: ${listFolders(ws)}. Ask the user to open that project (with agent mode on) and try again.`
      : `Several editor windows run Ghost Coder; set "project_root" to the absolute workspace path. Open windows: ${listFolders(ws)}.`, true);
  }
  try {
    return await rpcToWindow(target, 'tools/call', { name, arguments: args || {} });
  } catch (err) {
    return textResult(`Could not reach the Ghost Coder window for ${(target.folders || []).join(', ')} (${err.message}). `
      + 'Ask the user to run "Ghost Coder: Reconnect agent" in that window, then try again. Do not edit files yourself.', true);
  }
}

async function handle(m) {
  if (!m || m.jsonrpc !== '2.0') return null;
  if (m.id === undefined || m.id === null) return null; // notification
  const reply = (result) => ({ jsonrpc: '2.0', id: m.id, result });
  const params = m.params || {};
  switch (m.method) {
    case 'initialize': {
      // The display title if the agent gives one (e.g. "Claude Code"), else its id (e.g. "codex-mcp-client").
      const ci = params.clientInfo || {};
      const n = [ci.title, ci.name].find((v) => typeof v === 'string' && v.trim()) || '';
      // eslint-disable-next-line no-control-regex
      clientName = n.trim().replace(/[\u0000-\u001f\u007f-\u009f]/g, '').slice(0, 64).trim() || null;
      return reply({
        protocolVersion: params.protocolVersion || '2025-03-26',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'ghost-coder', version: '1' },
        instructions: 'Use ghost_coder_start instead of editing files: the user types the solution themselves.',
      });
    }
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: tools() });
    case 'tools/call':
      return reply(await callTool(params.name, params.arguments));
    default:
      return { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `Method not found: ${m.method}` } };
  }
}

// MCP stdio transport: one JSON-RPC message per line.
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf('\n')) !== -1) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch (_) {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n');
      continue;
    }
    Promise.all((Array.isArray(msg) ? msg : [msg]).map(handle)).then((rs) => {
      const out = rs.filter(Boolean);
      if (out.length) process.stdout.write(JSON.stringify(Array.isArray(msg) ? out : out[0]) + '\n');
    });
  }
});
process.stdin.on('end', () => process.exit(0));
