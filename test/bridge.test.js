'use strict';
// End-to-end: the extension writes the mcp.json bridge entry, then the bridge runs as a separate
// process (as Cursor would launch it) and routes tool calls over stdio to the right window.
process.env.MOCK_CURSOR = '1';
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawn } = require('child_process');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-bridge-'));
const MCP_JSON = path.join(HOME, 'cursor-mcp.json');
process.env.GHOST_CODER_HOME = HOME;
process.env.GHOST_CODER_MCP_JSON = MCP_JSON;
// The user's existing mcp.json: another server to keep, and a URL entry from an old version to drop.
fs.writeFileSync(MCP_JSON, JSON.stringify({ mcpServers: { Origin: { url: 'https://origin.example/mcp' }, 'ghostcoder-abc123': { url: 'http://127.0.0.1:1/mcp/x' } } }));

const M = require('./mock');
const { fsFiles, cursorApi, editorFor, openDoc } = M;
const { startMcpServer } = require('../src/mcp');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startBridge(entry) {
  const child = spawn(entry.command, entry.args, { env: { ...process.env, ...entry.env, GHOST_CODER_HOME: HOME }, stdio: ['pipe', 'pipe', 'inherit'] });
  let buf = '';
  const waiting = new Map();
  child.stdout.on('data', (c) => {
    buf += c;
    let nl;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const msg = JSON.parse(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
      const w = waiting.get(msg.id);
      if (w) { waiting.delete(msg.id); w(msg); }
    }
  });
  let id = 0;
  const rpc = (method, params) => new Promise((resolve) => {
    const myId = ++id;
    waiting.set(myId, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: myId, method, params }) + '\n');
  });
  const notify = (method) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n');
  return { child, rpc, notify };
}

(async () => {
  fsFiles.set('/proj/src/app.js', 'const a = 1;\n');
  const app = openDoc('/proj/src/app.js');
  M.setActive(editorFor(app));
  M.setInfoAnswer((m) => (/connect to Cursor Agent/.test(m) ? 'Connect' : undefined));

  const store = new Map();
  const ext = require('../src/extension');
  const agent = require('../src/agent');
  ext.activate({
    globalStorageUri: { fsPath: fs.mkdtempSync(path.join(os.tmpdir(), 'gc-gs-')) },
    subscriptions: [],
    secrets: { get: async () => undefined, store: async () => {} },
    globalState: { get: (k) => store.get(k), update: async (k, v) => { if (v === undefined) store.delete(k); else store.set(k, v); } },
  });
  await agent._test.whenIdle();

  // mcp.json: bridge entry added, user's other server kept, stale URL entry removed
  const cfg = JSON.parse(fs.readFileSync(MCP_JSON, 'utf8'));
  const entry = cfg.mcpServers['ghost-coder'];
  assert.ok(entry, 'bridge entry written');
  assert.strictEqual(entry.command, process.execPath);
  assert.deepStrictEqual(entry.args, [path.join(HOME, 'bridge.js')]);
  assert.strictEqual(entry.env.ELECTRON_RUN_AS_NODE, '1');
  assert.ok(cfg.mcpServers.Origin, "user's other servers are kept");
  assert.ok(!cfg.mcpServers['ghostcoder-abc123'], 'old URL entry removed');
  assert.ok(agent._test.isBridged());
  assert.strictEqual(cursorApi.servers.length, 0, 'no extension-API registration when bridged');
  const regFiles = fs.readdirSync(path.join(HOME, 'windows'));
  assert.strictEqual(regFiles.length, 1, 'this window registered');

  // Launch the bridge exactly like Cursor would
  const b = startBridge(entry);
  const init = await b.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'cursor' } });
  assert.strictEqual(init.result.serverInfo.name, 'ghost-coder');
  b.notify('notifications/initialized');
  const list = await b.rpc('tools/list', {});
  assert.deepStrictEqual(list.result.tools.map((t) => t.name), ['ghost_coder_start', 'ghost_coder_status']);

  // A second Cursor window with another project
  let otherClient;
  const other = await startMcpServer({
    token: 't2', name: 'x', version: '1', tools: [],
    handlers: { ghost_coder_start: async (a, call) => { otherClient = call.client; return { text: 'handled by the other window' }; } },
  });
  fs.writeFileSync(path.join(HOME, 'windows', 'other.json'), JSON.stringify({ pid: process.pid, port: other.port, token: 't2', folders: ['/other'], updatedAt: 1 }));
  // A window that crashed (dead pid)
  fs.writeFileSync(path.join(HOME, 'windows', 'dead.json'), JSON.stringify({ pid: 999999, port: 1, token: 'x', folders: ['/dead'], updatedAt: 2 }));

  // Call routed to this window: the session starts
  let r = await b.rpc('tools/call', { name: 'ghost_coder_start', arguments: {
    project_root: '/proj', summary: 's', steps: [{ kind: 'type', file: 'src/app.js', title: 't', explanation: '', code: 'run();' }],
  } });
  assert.strictEqual(r.result.isError, false, r.result.content[0].text);
  await sleep(100);
  r = await b.rpc('tools/call', { name: 'ghost_coder_status', arguments: {} });
  assert.strictEqual(JSON.parse(r.result.content[0].text).state, 'in_progress', 'status finds the window with a session');

  // Routed to the other window by project_root
  r = await b.rpc('tools/call', { name: 'ghost_coder_start', arguments: { project_root: '/other/sub', summary: 's', steps: [] } });
  assert.strictEqual(r.result.content[0].text, 'handled by the other window');
  assert.strictEqual(otherClient, 'cursor', 'the agent name from initialize is forwarded (X-Ghost-Client)');

  // Dead window and unknown project: clear error, no crash
  r = await b.rpc('tools/call', { name: 'ghost_coder_start', arguments: { project_root: '/dead', summary: 's', steps: [] } });
  assert.strictEqual(r.result.isError, true);
  assert.ok(/No editor window/.test(r.result.content[0].text), r.result.content[0].text);

  // Window closes: its registry entry is removed
  await agent.teardown();
  assert.ok(!fs.readdirSync(path.join(HOME, 'windows')).some((f) => /-\d+\.json$/.test(f) && !f.startsWith('other') && !f.startsWith('dead')), 'registry removed on close');
  r = await b.rpc('tools/call', { name: 'ghost_coder_start', arguments: { project_root: '/proj', summary: 's', steps: [] } });
  assert.ok(/No editor window/.test(r.result.content[0].text));

  b.child.kill();
  await other.close();
  console.log('Bridge (mcp.json, real process) test passed ✓');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
