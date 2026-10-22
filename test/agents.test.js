'use strict';
// "Connect agents" (src/agents.js): only our "ghost-coder" entry changes in each agent's config, with a backup.
// Runs on a fake home folder with a fake claude command line; never touches the real configs.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createConnections, AgentConfigError, _test: { codexToml, quoteArg } } = require('../src/agents');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-agents-'));
const EXE = path.join(HOME, 'Editor.app', 'Code');
fs.mkdirSync(path.dirname(EXE), { recursive: true });
fs.writeFileSync(EXE, '');
const BRIDGE = path.join(HOME, '.ghost-coder', 'bridge.js');
const ENTRY = { command: EXE, args: [BRIDGE], env: { ELECTRON_RUN_AS_NODE: '1' } };
const p = (...parts) => path.join(HOME, ...parts);
const read = (...parts) => fs.readFileSync(p(...parts), 'utf8');

// Fake claude CLI: keeps "user scope" servers in ~/.claude.json like the real one does.
const calls = [];
let claudeInstalled = true;
let claudeFails = false;
const cli = {
  find: (name) => (name === 'claude' && claudeInstalled ? '/bin/claude' : null),
  run: async (file, args) => {
    calls.push(args);
    if (claudeFails) return { code: 1, output: 'boom' };
    const json = fs.existsSync(p('.claude.json')) ? JSON.parse(read('.claude.json')) : {};
    json.mcpServers = json.mcpServers || {};
    if (args[1] === 'add') {
      const name = args[4];
      const dash = args.indexOf('--');
      json.mcpServers[name] = { command: args[dash + 1], args: args.slice(dash + 2) };
    } else if (args[1] === 'remove') {
      if (!json.mcpServers[args[4]]) return { code: 1, output: 'not found' };
      delete json.mcpServers[args[4]];
    }
    fs.writeFileSync(p('.claude.json'), JSON.stringify(json));
    return { code: 0, output: '' };
  },
};
let entryCalls = 0;
const conn = createConnections({ home: HOME, cli, command: () => EXE, entry: async () => { entryCalls++; return ENTRY; } });
const state = (id) => conn.list().find((a) => a.id === id);

(async () => {
  // Nothing installed but claude: the rest are "missing" and can't be connected.
  assert.deepStrictEqual(conn.list().map((a) => [a.id, a.state]), [['claude', 'off'], ['codex', 'missing'], ['gemini', 'missing'], ['antigravity', 'missing'], ['agy', 'missing']]);
  await assert.rejects(conn.connect('codex'), AgentConfigError);
  await assert.rejects(conn.connect('nope'), /Unknown agent/);
  assert.strictEqual(entryCalls, 0, 'nothing installed for an agent that is not there');

  // Claude Code: through its own CLI, with the env var as -e before "--".
  await conn.connect('claude');
  assert.deepStrictEqual(calls.pop(), ['mcp', 'add', '--scope', 'user', 'ghost-coder', '-e', 'ELECTRON_RUN_AS_NODE=1', '--', EXE, BRIDGE]);
  assert.strictEqual(state('claude').state, 'connected');
  await conn.connect('claude'); // again: remove ours first, then add
  assert.deepStrictEqual(calls.slice(-2).map((c) => c[1]), ['remove', 'add']);
  await conn.disconnect('claude');
  assert.strictEqual(state('claude').state, 'off');
  claudeFails = true;
  await assert.rejects(conn.connect('claude'), /claude mcp add failed: boom/);
  claudeFails = false;

  // Gemini CLI: the user's settings and other servers stay; a backup is made; CRLF is kept.
  fs.mkdirSync(p('.gemini'));
  const before = '{\r\n  "theme": "Dark",\r\n  "mcpServers": {\r\n    "other": { "command": "x" }\r\n  }\r\n}\r\n';
  fs.writeFileSync(p('.gemini', 'settings.json'), before);
  assert.strictEqual(state('gemini').state, 'off');
  await conn.connect('gemini');
  const g = JSON.parse(read('.gemini', 'settings.json'));
  assert.strictEqual(g.theme, 'Dark');
  assert.deepStrictEqual(g.mcpServers.other, { command: 'x' });
  assert.deepStrictEqual(g.mcpServers['ghost-coder'], ENTRY);
  assert.ok(read('.gemini', 'settings.json').includes('\r\n'), 'line endings kept');
  assert.strictEqual(read('.gemini', 'settings.json.ghost-coder.bak'), before, 'backup of the original');
  assert.strictEqual(state('gemini').state, 'connected');
  await conn.disconnect('gemini');
  assert.deepStrictEqual(Object.keys(JSON.parse(read('.gemini', 'settings.json')).mcpServers), ['other']);
  assert.ok(!fs.readdirSync(p('.gemini')).some((f) => f.endsWith('.tmp')), 'no temp files left');

  // Someone else's ghost-coder entry: "different"; one whose program is gone also says why.
  fs.writeFileSync(p('.gemini', 'settings.json'), JSON.stringify({ mcpServers: { 'ghost-coder': { command: 'node' } } }));
  assert.deepStrictEqual([state('gemini').state, state('gemini').error], ['different', undefined]);
  fs.writeFileSync(p('.gemini', 'settings.json'), JSON.stringify({ mcpServers: { 'ghost-coder': { command: p('gone', 'Code') } } }));
  assert.strictEqual(state('gemini').state, 'different');
  assert.ok(/no longer exists/.test(state('gemini').error));
  await conn.connect('gemini'); // Connect replaces it
  assert.strictEqual(state('gemini').state, 'connected');

  // Files it can't write back as they were: refused, shown next to the agent, file untouched.
  for (const [text, msg] of [
    ['{ // mine\n "a": 1 }', /has comments/],
    ['{ "a": ', /not valid JSON/],
    ['[1]', /not a JSON object/],
    ['{ "mcpServers": [] }', /"mcpServers" in settings.json is not an object/],
  ]) {
    fs.writeFileSync(p('.gemini', 'settings.json'), text);
    assert.ok(msg.test(state('gemini').error), `${text} -> ${state('gemini').error}`);
    await assert.rejects(conn.connect('gemini'), msg);
    assert.strictEqual(read('.gemini', 'settings.json'), text, 'unchanged');
  }

  // Antigravity: an empty config file is an empty object.
  fs.mkdirSync(p('.gemini', 'antigravity'));
  fs.writeFileSync(p('.gemini', 'antigravity', 'mcp_config.json'), '');
  await conn.connect('antigravity');
  assert.deepStrictEqual(JSON.parse(read('.gemini', 'antigravity', 'mcp_config.json')), { mcpServers: { 'ghost-coder': ENTRY } });
  assert.ok(!fs.existsSync(p('.gemini', 'antigravity', 'mcp_config.json.ghost-coder.bak')), 'nothing to back up');

  // Antigravity CLI: its own list in ~/.gemini/config (made when missing); the IDE's stays as it is.
  fs.mkdirSync(p('.gemini', 'antigravity-cli'));
  assert.strictEqual(state('agy').state, 'off');
  const ide = read('.gemini', 'antigravity', 'mcp_config.json');
  await conn.connect('agy');
  assert.deepStrictEqual(JSON.parse(read('.gemini', 'config', 'mcp_config.json')), { mcpServers: { 'ghost-coder': ENTRY } });
  assert.strictEqual(read('.gemini', 'antigravity', 'mcp_config.json'), ide);
  assert.strictEqual(state('agy').state, 'connected');
  await conn.disconnect('agy');
  assert.strictEqual(state('agy').state, 'off');

  // Codex: only our table changes, every other line stays as it was.
  fs.mkdirSync(p('.codex'));
  const toml = 'model = "o3" # mine\n\n[mcp_servers.other]\ncommand = "x"\n\n[mcp_servers.ghost-coder]\ncommand = "old"\n\n[mcp_servers.ghost-coder.env]\nA = "1"\n\n[profiles.x]\nmodel = "y"\n';
  fs.writeFileSync(p('.codex', 'config.toml'), toml);
  assert.strictEqual(state('codex').state, 'different');
  await conn.connect('codex');
  const exe = EXE.replace(/\\/g, '\\\\');
  const bridge = BRIDGE.replace(/\\/g, '\\\\');
  assert.strictEqual(read('.codex', 'config.toml'), 'model = "o3" # mine\n\n[mcp_servers.other]\ncommand = "x"\n\n'
    + `[mcp_servers.ghost-coder]\ncommand = "${exe}"\nargs = ["${bridge}"]\nenv = { ELECTRON_RUN_AS_NODE = "1" }\n\n[profiles.x]\nmodel = "y"\n`);
  assert.strictEqual(state('codex').state, 'connected');
  await conn.disconnect('codex');
  assert.strictEqual(read('.codex', 'config.toml'), 'model = "o3" # mine\n\n[mcp_servers.other]\ncommand = "x"\n\n[profiles.x]\nmodel = "y"\n');
  assert.strictEqual(state('codex').state, 'off');

  // TOML pieces
  assert.strictEqual(codexToml.setServer('', { command: 'a"b\\c', args: [], env: {} }), '[mcp_servers.ghost-coder]\ncommand = "a\\"b\\\\c"\nargs = []\n');
  assert.strictEqual(codexToml.readCommand('[mcp_servers."ghost-coder"] # x\ncommand = \'C:\\x\\y\'\n').command, 'C:\\x\\y', 'literal string, quoted name');
  assert.strictEqual(codexToml.readCommand('[mcp_servers.ghost-coder]\ncommand = "a\\u0041\\n"').command, 'aA\n');
  assert.deepStrictEqual(codexToml.readCommand('[a]\ncommand = "x"\n'), { present: false, command: null });
  assert.strictEqual(codexToml.removeServer('a = 1\r\n[mcp_servers.ghost-coder]\r\ncommand = "x"\r\n'), 'a = 1\r\n', 'CRLF kept');
  assert.strictEqual(codexToml.removeServer('a = 1\n'), 'a = 1\n', 'nothing to remove');
  for (const bad of ['mcp_servers = { ghost-coder = { command = "x" } }', 'mcp_servers.ghost-coder.command = "x"', '[mcp_servers]\nghost-coder = { command = "x" }']) {
    assert.throws(() => codexToml.setServer(bad, ENTRY), /can't edit safely/, bad);
  }

  // Windows command lines (cmd.exe shims)
  assert.strictEqual(quoteArg('plain'), 'plain');
  assert.strictEqual(quoteArg('C:\\Program Files\\Code.exe'), '"C:\\Program Files\\Code.exe"');
  assert.strictEqual(quoteArg('a\\"b'), '"a\\\\\\"b"');
  assert.strictEqual(quoteArg('dir\\ x\\'), '"dir\\ x\\\\"');
  assert.strictEqual(quoteArg(''), '""');

  // No claude command: Claude Code is "missing".
  claudeInstalled = false;
  assert.strictEqual(state('claude').state, 'missing');

  // Claude Code installed only as an editor extension: its bundled binary is found (newest version wins)
  {
    const { _test: { bundledClaude }, processCli } = require('../src/agents');
    const os = require('os');
    const h = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-claude-ext-'));
    assert.strictEqual(bundledClaude(h), null, 'nothing installed');
    const exe = process.platform === 'win32' ? 'claude.exe' : 'claude';
    const mk = (root, dir) => {
      const d = path.join(h, root, 'extensions', dir, 'resources', 'native-binary');
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, exe), '#!/bin/sh\n');
      fs.chmodSync(path.join(d, exe), 0o755);
      return path.join(d, exe);
    };
    mk('.vscode', 'anthropic.claude-code-2.1.9-darwin-arm64');
    const newest = mk('.vscode', 'anthropic.claude-code-2.1.308-darwin-arm64');
    mk('.cursor', 'anthropic.claude-code-2.0.50-darwin-arm64');
    assert.strictEqual(bundledClaude(h), newest, 'newest bundled claude wins (2.1.308 > 2.1.9)');
    const saved = process.env.PATH;
    process.env.PATH = '';
    try {
      // A real CLI in the usual folders still wins; otherwise the extension's binary is used.
      const system = process.platform === 'win32' ? null : ['/opt/homebrew/bin', '/usr/local/bin'].map((d) => path.join(d, exe)).find((f) => fs.existsSync(f));
      assert.strictEqual(processCli(h).find('claude'), system || newest, 'find("claude") falls back to the extension binary');
      assert.strictEqual(processCli(h).find('codex'), null);
    } finally { process.env.PATH = saved; }
  }

  console.log('Connect agents test passed ✓');
})().catch((e) => { console.error(e); process.exit(1); });
