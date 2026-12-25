'use strict';
// Outside Cursor (VS Code, Antigravity, Windsurf...): the agent server is opt-in (ghostCoder.externalAgents).
// Off: nothing is written anywhere. On: only the window registry and the bridge files, never ~/.cursor or
// .cursor/rules; an agent that runs the bridge reaches this window.
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawn } = require('child_process');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-ext-'));
const GC_HOME = path.join(HOME, 'ghost-coder');
const CURSOR_MCP = path.join(HOME, 'cursor', 'mcp.json');
process.env.GHOST_CODER_HOME = GC_HOME;
process.env.GHOST_CODER_MCP_JSON = CURSOR_MCP;
delete process.env.MOCK_CURSOR;

const M = require('./mock');
const { fsFiles, cursorApi, editorFor, openDoc } = M;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const exists = (...parts) => fs.existsSync(path.join(GC_HOME, ...parts));
const noCursorFiles = (when) => {
  assert.ok(!fs.existsSync(CURSOR_MCP), `${when}: ~/.cursor/mcp.json untouched`);
  assert.deepStrictEqual(cursorApi.paths, [], `${when}: no Cursor rule folder`);
  assert.ok(![...fsFiles.keys()].some((f) => f.includes('.cursor')), `${when}: no .cursor/rules in the project`);
};

function startBridge(entry) {
  const child = spawn(entry.command, entry.args, { env: { ...process.env, ...entry.env }, stdio: ['pipe', 'pipe', 'inherit'] });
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
  return { child, rpc };
}

(async () => {
  fsFiles.set('/proj/src/app.js', 'const a = 1;\n');
  M.setActive(editorFor(openDoc('/proj/src/app.js')));
  assert.strictEqual(M.config.agentMode, true, "Cursor's own switch is on, and must not matter here");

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

  // Off by default: no server, nothing written.
  assert.strictEqual(agent.endpoint(), null, 'no agent server');
  assert.ok(!exists('windows') && !exists('bridge.js') && !exists('tools.json'), 'nothing in ~/.ghost-coder');
  noCursorFiles('off');

  // On (the toggle command flips externalAgents here): server, registry and bridge files only.
  await M.commands['ghostCoder.toggleAgentMode']();
  await agent._test.whenIdle();
  assert.strictEqual(M.config.externalAgents, true);
  assert.ok(M.messages.some((m) => /agent mode ON/.test(m)), 'the toggle says what happened (no status bar here)');
  assert.ok(agent.endpoint(), 'agent server listening');
  assert.strictEqual(fs.readdirSync(path.join(GC_HOME, 'windows')).length, 1, 'this window registered');
  assert.ok(exists('bridge.js') && exists('tools.json') && exists('bridge.version'), 'bridge files installed');
  noCursorFiles('on');
  assert.deepStrictEqual(cursorApi.servers, [], 'no Cursor API registration');

  // An agent runs the bridge the way its config says, and its plan lands in this window.
  const entry = await agent.bridgeCommand();
  assert.deepStrictEqual(entry, { command: process.execPath, args: [path.join(GC_HOME, 'bridge.js')], env: { ELECTRON_RUN_AS_NODE: '1' } });
  const b = startBridge(entry);
  await b.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', title: 'Claude Code' } });
  let r = await b.rpc('tools/call', { name: 'ghost_coder_start', arguments: {
    project_root: '/proj', summary: 's', steps: [{ kind: 'type', file: 'src/app.js', title: 't', explanation: '', code: 'run();' }],
  } });
  assert.strictEqual(r.result.isError, false, r.result.content[0].text);
  await sleep(100);
  r = await b.rpc('tools/call', { name: 'ghost_coder_status', arguments: {} });
  assert.strictEqual(JSON.parse(r.result.content[0].text).state, 'in_progress');
  b.child.kill();

  // The panel opened with the session as a side bar view, and the editor kept the focus.
  assert.deepStrictEqual(M.executed.filter((c) => /ghostCoder\.panel|focusActiveEditorGroup/.test(c)), ['ghostCoder.panel.focus', 'workbench.action.focusActiveEditorGroup']);
  assert.deepStrictEqual(M.executed.filter((c) => c === 'vscode.moveViews'), ['vscode.moveViews'], 'put under the chat, once');
  const view = M.views['ghostCoder.panel'];
  assert.ok(view && view.webview.html.includes('<html'), 'the view shows the panel');
  view.receive({ type: 'ready' });
  await sleep(50);
  const host = view.posted.find((m) => m.type === 'host');
  assert.deepStrictEqual(host.features, { reveal: true, compact: true, terminal: true, planFiles: true }, 'the compact (widget) look');
  assert.ok(view.posted.some((m) => m.type === 'state' && m.phase === 'in_progress' && m.agent === 'Claude Code'), 'the plan and who sent it');
  assert.ok(view.posted.some((m) => m.type === 'agents'), 'Connect agents is offered here too');
  await M.commands['ghostCoder.showPanel']();
  assert.strictEqual(view.shown, 1, 'Show panel reveals the existing view');

  // A newer Ghost Coder (another editor) installed the bridge: an older one keeps it.
  fs.writeFileSync(path.join(GC_HOME, 'bridge.version'), '99.0.0');
  fs.writeFileSync(path.join(GC_HOME, 'bridge.js'), '// newer');
  await agent.bridgeCommand();
  assert.strictEqual(fs.readFileSync(path.join(GC_HOME, 'bridge.js'), 'utf8'), '// newer');
  const { newerVersion, macAppBinary } = agent._test;
  assert.ok(newerVersion('0.10.0', '0.9.9') && !newerVersion('0.6.1', '0.6.1') && !newerVersion('0.6', '0.6.1'));

  // Off again: the server closes and its registry entry goes; the session stops.
  await M.commands['ghostCoder.toggleAgentMode']();
  await agent._test.whenIdle();
  assert.strictEqual(agent.endpoint(), null);
  assert.deepStrictEqual(fs.readdirSync(path.join(GC_HOME, 'windows')), [], 'registry removed');
  await sleep(50);
  const lastHost = view.posted.filter((m) => m.type === 'host').pop();
  assert.strictEqual(lastHost.mcp, null, 'the panel is told the agent server stopped');

  // The stopped session's plan went to the recent plans, and "Again" starts it from the first step.
  await sleep(200);
  const saved = JSON.parse(fs.readFileSync(path.join(GC_HOME, 'history.json'), 'utf8'));
  assert.strictEqual(saved.plans.length, 1);
  assert.deepStrictEqual([saved.plans[0].agent, saved.plans[0].outcome, saved.plans[0].root], ['Claude Code', 'stopped', '/proj']);
  const hist = view.posted.filter((m) => m.type === 'history').pop();
  assert.ok(hist && hist.plans[0].here, 'the panel lists it, and it can be started again here');
  view.receive({ type: 'replay', id: hist.plans[0].id });
  await sleep(200);
  const again = view.posted.filter((m) => m.type === 'state').pop();
  assert.strictEqual(again.phase, 'in_progress', 'Again starts the plan');
  assert.strictEqual(again.stepIdx, 0);
  // The panel's hint mode picker: the running session and the next ones.
  view.receive({ type: 'setGhostMode', mode: 'word' });
  await sleep(50);
  assert.strictEqual(view.posted.filter((m) => m.type === 'state').pop().ghostMode, 'word');
  assert.strictEqual(view.posted.filter((m) => m.type === 'host').pop().ghostMode, 'word');
  view.receive({ type: 'setGhostMode', mode: 'nope' });
  await sleep(50);
  assert.strictEqual(view.posted.filter((m) => m.type === 'host').pop().ghostMode, 'word', 'an unknown mode is ignored');
  // Recall mode (off by default): a plan typed before comes back with fewer hints, and the run count carries on.
  const H = require('../src/history');
  const recallEntry = (id, runs) => ({ id, at: Date.now(), root: '/proj', task: 't', summary: 's', agent: 'api', outcome: 'finished', done: 1, runs,
    steps: [{ kind: 'type', file: 'src/app.js', title: 't', explanation: '', anchor: '', code: 'run();' }] });
  const lastState = () => view.posted.filter((m) => m.type === 'state').pop();
  M.config.ghostMode = 'line';
  await H.recordPlan(recallEntry('rc1', 1));
  await H.recordPlan(recallEntry('rc2', 2));
  view.receive({ type: 'replay', id: 'rc1' });
  await sleep(200);
  assert.deepStrictEqual([lastState().ghostMode, lastState().recall], ['line', 0], 'recall mode is off by default');
  view.receive({ type: 'setRecallMode', value: true });
  await sleep(50);
  assert.strictEqual(M.config.recallMode, true);
  assert.strictEqual(view.posted.filter((m) => m.type === 'host').pop().recallMode, true, 'the panel is told');
  view.receive({ type: 'setSaveAfterEveryLine', value: false });
  await sleep(50);
  assert.strictEqual(M.config.saveAfterEveryLine, false);
  assert.strictEqual(view.posted.filter((m) => m.type === 'host').pop().saveAfterEveryLine, false, 'save-after-line off');
  view.receive({ type: 'setSaveAfterEveryLine', value: true });
  await sleep(50);
  assert.strictEqual(M.config.saveAfterEveryLine, true);
  view.receive({ type: 'replay', id: 'rc1' });
  await sleep(200);
  assert.deepStrictEqual([lastState().ghostMode, lastState().recall], ['word', 2], 'second run: the next word');
  view.receive({ type: 'replay', id: 'rc2' });
  await sleep(200);
  assert.deepStrictEqual([lastState().ghostMode, lastState().recall], ['off', 3], 'third run: mistakes only');
  assert.strictEqual(M.config.ghostMode, 'line', 'the chosen mode is not changed by it');
  await sleep(50);
  M.config.recallMode = false;
  view.receive({ type: 'replay', id: 'nope' });
  await sleep(50);
  assert.ok(view.posted.some((m) => m.type === 'error' && /not in the history/.test(m.message)), 'an unknown plan says so');
  noCursorFiles('off again');

  // macOS: the app binary comes from Info.plist (VS Code's is "Code", not its app name).
  const contents = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-app-'));
  fs.mkdirSync(path.join(contents, 'MacOS'));
  fs.writeFileSync(path.join(contents, 'MacOS', 'Code'), '');
  fs.writeFileSync(path.join(contents, 'MacOS', 'Visual Studio Code'), '');
  fs.writeFileSync(path.join(contents, 'Info.plist'), '<plist><dict>\n\t<key>CFBundleExecutable</key>\n\t<string>Code</string>\n</dict></plist>');
  assert.strictEqual(macAppBinary(contents, 'Visual Studio Code'), path.join(contents, 'MacOS', 'Code'));
  fs.unlinkSync(path.join(contents, 'Info.plist'));
  assert.strictEqual(macAppBinary(contents, 'Visual Studio Code'), path.join(contents, 'MacOS', 'Visual Studio Code'), 'no plist: the app name');
  assert.strictEqual(macAppBinary(path.join(contents, 'nope'), 'X'), null);

  await agent.teardown();
  console.log('External agents (outside Cursor) test passed ✓');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
