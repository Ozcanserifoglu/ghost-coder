'use strict';
// Cursor Agent flow: the extension registers its MCP server with Cursor, the agent calls the tool over HTTP.
process.env.MOCK_CURSOR = '1';
// Keep the real ~/.ghost-coder and ~/.cursor/mcp.json untouched. The user declines the
// mcp.json bridge here, so this test covers the extension-API fallback path.
process.env.GHOST_CODER_HOME = require('fs').mkdtempSync(require('os').tmpdir() + '/gc-home-');
process.env.GHOST_CODER_MCP_JSON = process.env.GHOST_CODER_HOME + '/mcp.json';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const M = require('./mock');
const { Selection, fsFiles, decorations, messages, cursorApi, editorFor, openDoc, applyEdit, DECO } = M;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const store = new Map();
const storage = fs.mkdtempSync(require('os').tmpdir() + '/gc-');
const ext = require('../src/extension');
const agent = require('../src/agent');

let rpcId = 0;
async function rpc(method, params) {
  const s = cursorApi.servers[0];
  const r = await fetch(s.server.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...s.server.headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
  });
  return (await r.json()).result;
}
const call = (name, args) => rpc('tools/call', { name, arguments: args });

(async () => {
  fsFiles.set('/proj/src/app.js', "const items = [3, 1, 2];\nconsole.log(items);\n");
  M.globalSettings['cursor.cpp.disabledLanguages'] = ['go']; // the user's own pre-existing setting
  const app = openDoc('/proj/src/app.js');
  M.setActive(editorFor(app));

  ext.activate({
    globalStorageUri: { fsPath: storage },
    subscriptions: [],
    secrets: { get: async () => undefined, store: async () => {} },
    globalState: { get: (k) => store.get(k), update: async (k, v) => { if (v === undefined) store.delete(k); else store.set(k, v); } },
  });
  Object.assign(DECO, { region: 1, ghost: 2, error: 3, hint: 4, del: 5 });
  await agent._test.whenIdle();

  // Registration + rule
  assert.strictEqual(cursorApi.servers.length, 1, 'MCP sunucusu Cursor\'a kaydedilmeli');
  const reg = cursorApi.servers[0];
  assert.ok(/^ghostcoder-[0-9a-f]{6}$/.test(reg.name), 'per-workspace server name: ' + reg.name);
  const port1 = new URL(reg.server.url).port;
  assert.ok(+port1 >= 40000 && +port1 < 42000, 'stable per-project port: ' + port1);
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+\/mcp\/[0-9a-f]{48}$/.test(reg.server.url), reg.server.url);
  assert.strictEqual(reg.server.headers, undefined, 'no headers should be used');
  assert.strictEqual(cursorApi.paths.length, 1, 'rule folder should be registered');
  const rule = fs.readFileSync(path.join(cursorApi.paths[0], 'rules', 'ghost-coder.mdc'), 'utf8');
  assert.ok(rule.includes('alwaysApply: true') && rule.includes('ghost_coder_start'));

  const init = await rpc('initialize', { protocolVersion: '2025-06-18' });
  assert.ok(init.serverInfo.name.startsWith('ghostcoder-'));
  const list = await rpc('tools/list', {});
  assert.deepStrictEqual(list.tools.map((t) => t.name), ['ghost_coder_start', 'ghost_coder_status']);

  // Bad plan -> returned to the agent, no session starts
  let r = await call('ghost_coder_start', {
    project_root: '/proj',
    summary: 's',
    steps: [
      { kind: 'delete_code', file: 'src/app.js', title: 'x', code: 'const missing = 1;' },
      { kind: 'type', file: 'src/app.js', title: 'y', anchor: 'missing line', code: 'a();' },
      { kind: 'type', file: 'src/new.js', title: 'z', code: 'b();' },
    ],
  });
  assert.strictEqual(r.isError, true);
  const errText = r.content[0].text;
  assert.ok(/NOT started/.test(errText));
  assert.ok(/not found in the file/.test(errText), errText);
  assert.ok(/anchor line not found/.test(errText), errText);
  assert.ok(/Add a create_file step/.test(errText), errText);
  assert.strictEqual(JSON.parse((await call('ghost_coder_status', {})).content[0].text).state, 'idle');

  // Path traversal / outside-root paths must be rejected
  r = await call('ghost_coder_start', {
    project_root: '/proj',
    summary: 'escape attempt',
    steps: [
      { kind: 'create_file', file: '../../outside.js', title: 'escape rel' },
      { kind: 'create_file', file: '/other-dir/escape.js', title: 'escape abs' },
    ],
  });
  assert.strictEqual(r.isError, true, 'path traversal plan must fail validation');
  assert.ok(/outside the project root/.test(r.content[0].text), r.content[0].text);

  // Valid plan -> the user types it
  r = await call('ghost_coder_start', {
    project_root: '/proj',
    task: 'print the array sorted',
    summary: 'sort it and print it',
    steps: [
      { kind: 'delete_code', file: 'src/app.js', title: 'Old log', explanation: '', code: 'console.log(items);' },
      { kind: 'type', file: 'src/app.js', title: 'Sorted log', explanation: '', anchor: '', code: 'console.log([...items].sort((a, b) => a - b));' },
    ],
  });
  assert.strictEqual(r.isError, false, r.content[0].text);
  assert.ok(/Do NOT edit/.test(r.content[0].text));
  await sleep(100);

  assert.deepStrictEqual(M.globalSettings['cursor.cpp.disabledLanguages'], ['go', 'javascript'], 'Cursor Tab should be off for this language during the session');
  assert.deepStrictEqual(M.globalSettings['editor.quickSuggestions'], { other: 'off', comments: 'off', strings: 'off' });
  const del = decorations.get(`/proj/src/app.js#${DECO.del}`) || [];
  assert.strictEqual(app.getText(del[0].range), 'console.log(items);\n', 'line to delete should be marked');
  let st = JSON.parse((await call('ghost_coder_status', {})).content[0].text);
  assert.strictEqual(st.state, 'in_progress');
  assert.strictEqual(st.step, 1);

  // A second plan never replaces the one being typed without the user's yes
  const second = { project_root: '/proj', summary: 's2', steps: [{ kind: 'type', file: 'src/app.js', title: 'other', explanation: '', code: 'other();' }] };
  r = await call('ghost_coder_start', second);
  assert.strictEqual(r.isError, true);
  assert.ok(/NOT started/.test(r.content[0].text) && /Do NOT edit/.test(r.content[0].text), r.content[0].text);
  assert.ok(messages.some((m) => /sent a new plan. Replace the running one \(step 1\/2\)/.test(m)), messages.join(' | '));
  assert.strictEqual(JSON.parse((await call('ghost_coder_status', {})).content[0].text).step, 1, 'the running plan goes on');

  const ln = app.text.indexOf('console.log');
  applyEdit(app, ln, app.text.length, ''); // the user deleted the line
  await sleep(600);
  const ed = M.getActive();
  let off = app.offsetAt(ed.selection.active);
  applyEdit(app, off, off, 'cx'); // a mistake: the agent hears which line it was in
  applyEdit(app, off, off + 2, '');
  for (const ch of 'console.log([...items].sort((a, b) => a - b));') { applyEdit(app, off, off, ch); off++; }
  await sleep(600);
  assert.strictEqual(app.text, 'const items = [3, 1, 2];\nconsole.log([...items].sort((a, b) => a - b));');

  st = JSON.parse((await call('ghost_coder_status', {})).content[0].text);
  assert.strictEqual(st.state, 'finished', JSON.stringify(st));
  assert.deepStrictEqual(st.struggledLines, [{ file: 'src/app.js', line: 'console.log([...items].sort((a, b) => a - b));', mistakes: 1 }]);
  M.config.shareMistakes = false;
  assert.strictEqual(JSON.parse((await call('ghost_coder_status', {})).content[0].text).struggledLines, undefined, 'not when the user keeps them private');
  M.config.shareMistakes = true;
  assert.ok(messages.some((m) => /all steps done/.test(m)));
  assert.deepStrictEqual(M.globalSettings['cursor.cpp.disabledLanguages'], ['go'], "the user's list should be restored exactly");
  assert.strictEqual(M.globalSettings['editor.quickSuggestions'], undefined);

  // Turning agent mode off during a session should stop the session
  r = await call('ghost_coder_start', {
    project_root: '/proj', summary: 's',
    steps: [{ kind: 'type', file: 'src/app.js', title: 't', explanation: '', code: 'run();' }],
  });
  assert.strictEqual(r.isError, false, r.content[0].text);
  await sleep(100);
  assert.strictEqual(JSON.parse((await call('ghost_coder_status', {})).content[0].text).state, 'in_progress');
  const vscode = require('vscode');
  const warn = vscode.window.showWarningMessage;
  vscode.window.showWarningMessage = async (m, ...items) => items.find((i) => i === 'Replace');
  r = await call('ghost_coder_start', second);
  vscode.window.showWarningMessage = warn;
  assert.strictEqual(r.isError, false, 'the user said Replace: ' + r.content[0].text);
  await sleep(100);
  await M.commands['ghostCoder.toggleAgentMode']();
  await agent._test.whenIdle();
  await M.commands['ghostCoder.toggleAgentMode']();
  await agent._test.whenIdle();
  assert.strictEqual(JSON.parse((await call('ghost_coder_status', {})).content[0].text).state, 'stopped_by_user', 'session should stop when agent mode is turned off');
  // reset: remove the typed line
  app.text = 'const items = [3, 1, 2];\nconsole.log([...items].sort((a, b) => a - b));';

  // Turn agent mode off -> registrations are removed
  const url = cursorApi.servers[0].server.url;
  await M.commands['ghostCoder.toggleAgentMode']();
  await agent._test.whenIdle();
  assert.strictEqual(cursorApi.servers.length, 0, 'MCP registration should be removed');
  assert.strictEqual(cursorApi.paths.length, 0, 'rule should be removed');
  await assert.rejects(fetch(url, { method: 'POST', body: '{}' }), 'server should be closed');

  // Turn it back on
  await M.commands['ghostCoder.toggleAgentMode']();
  await agent._test.whenIdle();
  assert.strictEqual(cursorApi.servers.length, 1);
  assert.strictEqual(new URL(cursorApi.servers[0].server.url).port, port1, 'same port after restart');

  // A plan for another window's project is rejected with a pointer
  r = await call('ghost_coder_start', { project_root: '/other-project', summary: 's', steps: [{ kind: 'type', file: 'a.js', title: 't', code: 'x();' }] });
  assert.strictEqual(r.isError, true);
  assert.ok(/another editor window/.test(r.content[0].text), r.content[0].text);

  // Window focus re-registers (self-heal), and still exactly one registration
  cursorApi.servers.length = 0; // Cursor "forgot" us
  M.listeners.win.forEach((f) => f({ focused: true }));
  assert.strictEqual(cursorApi.servers.length, 1, 're-registered on focus');

  // Reconnect command restarts and re-registers on the same port
  await M.commands['ghostCoder.reconnectAgent']();
  await agent._test.whenIdle();
  assert.strictEqual(cursorApi.servers.length, 1);
  assert.strictEqual(new URL(cursorApi.servers[0].server.url).port, port1);
  assert.strictEqual(JSON.parse((await call('ghost_coder_status', {})).content[0].text).state !== undefined, true, 'server answers after reconnect');

  await agent.teardown();
  void Selection;
  console.log('Agent (MCP) test passed ✓');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
