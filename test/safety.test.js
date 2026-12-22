'use strict';

// What leaves the computer and what may replace a session: secret files, plans that do not fit, a second plan of an
// agent, Tab in the statistics and "Explain this line".

const home = require('fs').mkdtempSync(require('os').tmpdir() + '/gc-home-');
process.env.GHOST_CODER_HOME = home;
const assert = require('assert');
const M = require('./mock');
const { Selection, fsFiles, messages, commands, editorFor, openDoc } = M;

const bodies = [];
let plans = [];
let answer = null; // a plain text answer instead of a plan
global.fetch = async (_url, opts) => {
  if (!opts || !opts.body) return { ok: false, status: 404, text: async () => '', json: async () => ({}) };
  bodies.push(JSON.parse(opts.body));
  const text = answer || JSON.stringify(plans.length > 1 ? plans.shift() : plans[0]);
  return { ok: true, text: async () => JSON.stringify({ content: [{ type: 'text', text }] }) };
};

const vscode = require('vscode');
let warn = null; // answers a warning with buttons
vscode.window.showWarningMessage = async (m, ...items) => { messages.push(`WARN ${m}`); return warn ? warn(m, items) : undefined; };

let apiKey = 'key';
const store = new Map();
const ext = require('../src/extension');
ext.activate({
  globalStorageUri: { fsPath: require('fs').mkdtempSync(require('os').tmpdir() + '/gc-') },
  subscriptions: [],
  secrets: { get: async () => apiKey, store: async () => {} },
  globalState: { get: (k) => store.get(k), update: async (k, v) => { if (v === undefined) store.delete(k); else store.set(k, v); } },
});

const userText = () => { const c = bodies[bodies.length - 1].messages[0].content; return typeof c === 'string' ? c : c.map((x) => x.text).join(''); };
const step = (code, anchor = 'a();') => ({ summary: 's', steps: [{ kind: 'type', file: 'src/a.js', anchor, title: 'T', explanation: 'E', code }] });
async function start() {
  messages.length = 0;
  bodies.length = 0;
  M.setInputs(['task']);
  await commands['ghostCoder.start']();
}

(async () => {
  M.config.bracketOrder = 'linear';
  fsFiles.set('/proj/src/a.js', 'a();\nz();\n');
  fsFiles.set('/proj/.env', 'TOKEN=do-not-send\n');
  const a = openDoc('/proj/src/a.js');
  const env = openDoc('/proj/.env');
  M.setActive(editorFor(a));

  // An open .env stays here; as the current file it is only sent after a yes.
  plans = [step('b();')];
  await start();
  assert.strictEqual(bodies.length, 1);
  assert.ok(!JSON.stringify(bodies[0]).includes('do-not-send'), 'an open .env must not be sent');
  await commands['ghostCoder.stop']();
  M.setActive(editorFor(env));
  await start();
  assert.strictEqual(bodies.length, 0, 'not without asking');
  assert.ok(messages.some((m) => /passwords or keys/.test(m)), messages.join(' | '));
  M.setActive(editorFor(a));

  // A plan that does not fit the files goes back once, with the reasons.
  plans = [step('b();', 'nowhere();'), step('b();')];
  await start();
  assert.strictEqual(bodies.length, 2, 'asked again');
  assert.ok(userText().includes('was rejected') && userText().includes('nowhere();'), userText());
  await commands['ghostCoder.stop']();
  plans = [step('b();', 'nowhere();')];
  await start();
  assert.strictEqual(bodies.length, 2, 'only once');
  assert.ok(messages.some((m) => /does not fit your files/.test(m)), messages.join(' | '));

  // Explain this line: one request per line, no file content in it.
  plans = [step('b(1);\nc(2);')];
  await start();
  M.setActive(editorFor(a));
  answer = 'It calls b.';
  bodies.length = 0;
  await commands['ghostCoder.explainLine']();
  const view = M.views['ghostCoder.panel'];
  const last = () => view.posted.filter((m) => m.type === 'lineExplanation').pop();
  assert.deepStrictEqual(last(), { type: 'lineExplanation', stepIdx: 0, line: 'b(1);', status: 'ready', text: 'It calls b.' });
  assert.ok(userText().includes('<line>\nb(1);\n</line>') && !userText().includes('z();'), userText());
  await commands['ghostCoder.explainLine']();
  assert.strictEqual(bodies.length, 1, 'the same line is not asked twice');

  // A connected agent answers from an empty folder; agy's copy of the question is removed again.
  const { askAgent } = require('../src/explain');
  const id = '6f350aa8-6ad5-4b71-a9a4-6744551d9b0f';
  const runs = [];
  const cli = { find: (n) => `${n}.exe`, run: async (file, args, opts) => { runs.push([file, args, opts]);
    return { code: 0, output: '', stdout: opts ? JSON.stringify({ conversation_id: id, status: 'SUCCESS', response: 'It sorts.\n' }) : '' }; } };
  assert.strictEqual(await askAgent(cli, 'agy', 's', 'u'), 'It sorts.');
  assert.deepStrictEqual(require('fs').readdirSync(runs[0][2].cwd), []);
  assert.deepStrictEqual(runs[1].slice(0, 2), ['agy.exe', ['conversations', 'clean', '--yes', id]]);

  // The question reaches the tool on stdin as it is, and a tool that hangs is ended.
  const { processCli } = require('../src/agents');
  const real = processCli(home);
  const text = 'x "ğüş" %PATH% & y\nz';
  assert.strictEqual((await real.run(process.execPath, ['-e', 'process.stdin.pipe(process.stdout)'], { stdin: text })).stdout, text);
  await assert.rejects(real.run(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { timeoutMs: 700 }), /did not finish in 0.7 seconds/);

  // Without a key and without a connected agent it says what to do.
  apiKey = '';
  const doc = M.getActive().document;
  const at = doc.offsetAt(M.getActive().selection.active);
  M.applyEdit(doc, at, at, 'x');
  M.getActive().selection = new Selection(doc.positionAt(at + 1), doc.positionAt(at + 1));
  await commands['ghostCoder.explainLine']();
  assert.strictEqual(last().status, 'error');
  assert.ok(/API key/.test(last().message), last().message);
  apiKey = 'key';
  answer = null;
  await commands['ghostCoder.stop']();
  console.log('Safety tests passed ✓');
  process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
