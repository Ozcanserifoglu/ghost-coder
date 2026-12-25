'use strict';

// Mistyped lines (kept, practised, told to the agent), the "run" step and plans as files, end to end with the fake editor.

const fs = require('fs');
const path = require('path');
const home = fs.mkdtempSync(require('os').tmpdir() + '/gc-home-');
process.env.GHOST_CODER_HOME = home;
const assert = require('assert');
const M = require('./mock');
const { Selection, fsFiles, messages, commands, editorFor, openDoc, executed } = M;

const vscode = require('vscode');
let warn = null; // answers a warning with buttons
vscode.window.showWarningMessage = async (m, ...items) => { messages.push(`WARN ${m}`); return warn ? warn(m, items) : undefined; };
let onShellEnd = null;
vscode.window.onDidEndTerminalShellExecution = (f) => { onShellEnd = f; return { dispose() {} }; };
const copied = [];
vscode.env.clipboard.writeText = async (t) => { copied.push(t); };

let plan = null;
global.fetch = async (_url, opts) => {
  if (!opts || !opts.body) return { ok: false, status: 404, text: async () => '', json: async () => ({}) };
  return { ok: true, text: async () => JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(plan) }] }) };
};

const store = new Map();
const ext = require('../src/extension');
ext.activate({
  globalStorageUri: { fsPath: fs.mkdtempSync(require('os').tmpdir() + '/gc-') },
  subscriptions: [],
  secrets: { get: async () => 'key', store: async () => {} },
  globalState: { get: (k) => store.get(k), update: async (k, v) => { if (v === undefined) store.delete(k); else store.set(k, v); } },
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, test) => { for (let i = 0; i < 100; i++) { if (await test()) return; await sleep(20); } assert.fail(`timed out: ${what}`); };
const listFile = path.join(home, 'mistakes.json');
const listed = () => (fs.existsSync(listFile) ? JSON.parse(fs.readFileSync(listFile, 'utf8')).lines.map((l) => [l.file, l.line, l.count]) : []);

async function type(str) {
  const doc = M.getActive().document;
  let off = doc.offsetAt(M.getActive().selection.active);
  for (const ch of str) {
    M.applyEdit(doc, off, off, ch);
    off++;
  }
  const p = doc.positionAt(off);
  M.getActive().selection = new Selection(p, p);
}
function erase(n) {
  const doc = M.getActive().document;
  const off = doc.offsetAt(M.getActive().selection.active);
  M.applyEdit(doc, off - n, off, '');
  const p = doc.positionAt(off - n);
  M.getActive().selection = new Selection(p, p);
}

(async () => {
  M.config.bracketOrder = 'linear';
  fsFiles.set('/proj/src/a.js', 'a();\n');
  const a = openDoc('/proj/src/a.js');
  M.setActive(editorFor(a));
  await commands['ghostCoder.showPanel']();
  const view = M.views['ghostCoder.panel'];
  const last = (t) => view.posted.filter((m) => m.type === t).pop();
  view.receive({ type: 'ready' });
  await until('the first list', () => last('mistakes'));
  assert.strictEqual(last('mistakes').total, 0);
  view.receive({ type: 'practice' });
  await until('nothing to practise', () => /no mistyped line/.test((last('error') || {}).message || ''));

  /* ---------- A mistyped line is kept; a run step waits for the user ---------- */
  plan = { summary: 's', steps: [
    { kind: 'type', file: 'src/a.js', anchor: 'a();', title: 'T', explanation: '', code: 'const total = 1;\nreport(total);' },
    { kind: 'run', title: 'Test it', explanation: '', code: 'npm test' },
  ] };
  M.setInputs(['task']);
  await commands['ghostCoder.start']();
  await type('const total = 1;\nrepx');
  erase(1);
  await type('y');
  erase(1);
  await type('ort(total);');
  await until('the run step', () => last('state').stepIdx === 1);
  const step = last('state').steps[1];
  assert.deepStrictEqual([step.kind, step.file, step.code], ['run', null, 'npm test']);
  assert.ok(messages.some((m) => m.includes('Run this in the terminal: npm test')), messages.join(' | '));
  assert.ok(M.statusItems[0].text.includes('run: npm test'), M.statusItems[0].text);
  view.receive({ type: 'copyPath' });
  await until('the copy', () => last('copied'));
  assert.deepStrictEqual([copied, last('copied').ok], [['npm test'], true]);
  view.receive({ type: 'reveal' }); // a run step has no file: nothing happens
  view.receive({ type: 'openTerminal' });
  await until('the terminal', () => executed.some((c) => (Array.isArray(c) ? c[0] : c) === 'workbench.action.terminal.focus'));
  assert.ok(!JSON.stringify(executed).includes('npm test'), 'the command itself is never executed');

  // Another command, or the same one failing, does not end the step; the same one succeeding does.
  onShellEnd({ execution: { commandLine: { value: 'npm run build' } }, exitCode: 0 });
  onShellEnd({ execution: { commandLine: { value: 'npm test' } }, exitCode: 1 });
  onShellEnd({ execution: { commandLine: { value: 'npm test' } }, exitCode: undefined });
  await sleep(50);
  assert.strictEqual(last('state').phase, 'in_progress');
  onShellEnd({ execution: { commandLine: { value: ' npm  test' } }, exitCode: 0 });
  await until('the end', () => last('state').phase === 'finished');
  await ext._whenMistakesSaved();
  assert.deepStrictEqual(listed(), [['src/a.js', 'report(total);', 2]]);
  await until('the panel hears of it', () => last('mistakes').total === 1);
  assert.deepStrictEqual(last('mistakes').lines, [{ line: 'report(total);', file: 'a.js', count: 2 }]);

  /* ---------- The panel doesn't wait for the editor's settings to go back ---------- */
  M.config.disableConflictingFeatures = true;
  plan = { summary: 's', steps: [{ kind: 'run', title: 'Test it', explanation: '', code: 'npm test' }] };
  M.setInputs(['task']);
  await commands['ghostCoder.start']();
  await until('the features are off', () => M.globalSettings['editor.quickSuggestions'] !== undefined);
  const config = vscode.workspace.getConfiguration;
  vscode.workspace.getConfiguration = (s) => ({ ...config(s), update: async (k, v) => { await sleep(300); return config(s).update(k, v); } });
  view.receive({ type: 'check' });
  await until('the end', () => last('state').phase === 'finished');
  assert.notStrictEqual(M.globalSettings['editor.quickSuggestions'], undefined, 'the panel heard first');
  vscode.workspace.getConfiguration = config;
  await until('the settings are back', () => M.globalSettings['editor.quickSuggestions'] === undefined);
  M.config.disableConflictingFeatures = false;

  /* ---------- "I ran it" and skipping work too; nothing is ever run ---------- */
  for (const how of ['check', 'skip']) {
    plan = { summary: how, steps: [{ kind: 'run', title: 'Test it', explanation: '', code: 'npm test' }] };
    M.setInputs(['task']);
    await commands['ghostCoder.start']();
    assert.strictEqual(last('state').phase, 'in_progress');
    view.receive({ type: how });
    await until(how, () => last('state').phase === 'finished');
    assert.strictEqual(last('state').result.skipped, how === 'skip' ? 1 : 0);
  }

  /* ---------- Practice: a clean line leaves the list, a mistyped one stays ---------- */
  fs.writeFileSync(listFile, JSON.stringify({ version: 1, lines: [
    { file: 'src/a.js', line: 'report(total);', count: 2, at: 1 }, { file: 'src/b.js', line: 'save(total);', count: 1, at: 1 }, { file: 'c.py', line: 'import os', count: 1, at: 1 }] }));
  const statsBefore = view.posted.filter((m) => m.type === 'stats').length;
  await until('four recent plans', () => last('history').plans.length === 4);
  view.receive({ type: 'practice' });
  await until('the practice', () => last('state').phase === 'in_progress');
  assert.deepStrictEqual(last('state').steps.map((s) => [s.file, s.code]), [['practice.js', 'report(total);'], ['practice.js', 'save(total);']]);
  assert.ok(M.getActive().document.uri.fsPath.replace(/\\/g, '/').endsWith('/practice/practice.js'), M.getActive().document.uri.fsPath);
  await type('report(total);');
  await until('the second line', () => last('state').stepIdx === 1);
  await type('sx');
  erase(1);
  await type('ave(total);');
  await until('the practice ends', () => last('state').phase === 'finished');
  await ext._whenMistakesSaved();
  assert.deepStrictEqual(listed(), [['src/b.js', 'save(total);', 2], ['c.py', 'import os', 1]]);
  await until('practice counts as typing', () => view.posted.filter((m) => m.type === 'stats').length > statsBefore);
  view.receive({ type: 'ready' });
  await sleep(100);
  assert.strictEqual(last('history').plans.length, 4, 'a practice is no recent plan');

  // Again: the file from last time is emptied first. A stopped practice can't be resumed.
  view.receive({ type: 'practice' });
  await until('the second practice', () => last('state').phase === 'in_progress');
  assert.strictEqual(M.getActive().document.getText(), '');
  view.receive({ type: 'stop' });
  await until('stopped', () => last('state').phase === 'stopped');
  assert.strictEqual(last('state').canResume, false);

  // "Stop it and start a new one?", answered when that session is long over: the one started since goes on.
  view.receive({ type: 'practice' });
  await until('the third practice', () => last('state').phase === 'in_progress');
  let answer = null;
  warn = () => new Promise((r) => { answer = r; });
  view.receive({ type: 'practice' });
  await until('the question', () => answer);
  view.receive({ type: 'stop' });
  await until('stopped again', () => last('state').phase === 'stopped');
  view.receive({ type: 'practice' });
  await until('the fourth practice', () => last('state').phase === 'in_progress');
  answer('Yes');
  await sleep(100);
  assert.strictEqual(last('state').phase, 'in_progress', 'the new session goes on');
  warn = null;
  view.receive({ type: 'stop' });
  await until('stopped at last', () => last('state').phase === 'stopped');

  // Forgetting the list needs a yes.
  view.receive({ type: 'clearMistakes' });
  await sleep(50);
  assert.strictEqual(listed().length, 2);
  warn = (_m, items) => items.find((i) => i === 'Forget them');
  view.receive({ type: 'clearMistakes' });
  await until('forgotten', () => listed().length === 0 && last('mistakes').total === 0);
  warn = null;

  /* ---------- A plan as a file, and back ---------- */
  const historyFile = path.join(home, 'history.json');
  fs.writeFileSync(historyFile, JSON.stringify({ version: 1, plans: [
    { id: 'p1', at: 1, root: '/proj', task: 'Add b', summary: 'Calls b.', agent: 'api', outcome: 'finished', done: 2, steps: [
      { kind: 'type', file: 'src/a.js', title: 'Call b', explanation: '', anchor: '', code: 'b();' }, { kind: 'run', title: 'Test', code: 'npm test' }] },
    { id: 'p2', at: 1, root: '/proj', task: 'Env', summary: '', agent: 'api', outcome: 'finished', done: 1, steps: [{ kind: 'type', file: '.env', title: 'T', code: 'TOKEN=1' }] }] }));
  const saves = [];
  vscode.window.showSaveDialog = async (o) => { saves.push(o.defaultUri.path); return vscode.Uri.file('/share/plan.ghostplan.json'); };
  view.receive({ type: 'sharePlan', id: 'p2' });
  await until('the secret file question', () => messages.some((m) => /passwords or keys/.test(m)));
  assert.strictEqual(saves.length, 0, 'not without asking');
  view.receive({ type: 'sharePlan', id: 'p1' });
  await until('the plan file', () => fsFiles.has('/share/plan.ghostplan.json'));
  assert.deepStrictEqual(saves, ['/proj/add-b.ghostplan.json']);
  const shared = fsFiles.get('/share/plan.ghostplan.json');
  assert.ok(!shared.includes('/proj'), shared);

  const asked = [];
  const info = vscode.window.showInformationMessage;
  answer = null;
  vscode.window.showInformationMessage = async (m, o, ...items) => { if (o && o.modal) { asked.push([m, o.detail]); return answer && items.find((i) => i === answer); } return info(m); };
  vscode.window.showOpenDialog = async () => [vscode.Uri.file('/share/plan.ghostplan.json')];
  const states = () => view.posted.filter((m) => m.type === 'state').length;
  const before = states();
  view.receive({ type: 'openPlanFile' });
  await until('the question', () => asked.length === 1);
  assert.ok(asked[0][0].includes('Add b') && asked[0][1].includes('src/a.js') && asked[0][1].includes('npm test'), JSON.stringify(asked));
  await sleep(50);
  assert.strictEqual(states(), before, 'not started without a yes');
  answer = 'Start';
  view.receive({ type: 'openPlanFile' });
  await until('the shared plan', () => last('state').phase === 'in_progress');
  assert.deepStrictEqual([last('state').agent, last('state').steps.length], ['file', 2]);
  view.receive({ type: 'stop' });
  await until('stopped again', () => last('state').phase === 'stopped');

  // A file that leaves the project, or that doesn't fit it, is refused before the question.
  const errors = () => view.posted.filter((m) => m.type === 'error').map((m) => m.message);
  const n = asked.length;
  fsFiles.set('/share/plan.ghostplan.json', JSON.stringify({ ghostCoderPlan: 1, steps: [{ kind: 'create_file', file: '../../x.js', title: 'x' }] }));
  view.receive({ type: 'openPlanFile' });
  await until('outside', () => errors().some((m) => /outside the project/.test(m)));
  fsFiles.set('/share/plan.ghostplan.json', JSON.stringify({ ghostCoderPlan: 1, steps: [{ kind: 'type', file: 'src/a.js', anchor: 'nope();', title: 'x', code: 'x();' }] }));
  view.receive({ type: 'openPlanFile' });
  await until('no fit', () => errors().some((m) => /doesn't fit the project/.test(m)));
  assert.strictEqual(asked.length, n);

  console.log('Practice, run steps and plan files passed ✓');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
