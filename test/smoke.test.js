'use strict';
const assert = require('assert');
const M = require('./mock');
const { Selection, fsFiles, docs, decorations, messages, commands, globalSettings, applyEdit, editorFor, openDoc, DECO } = M;
let lastRequest = null;
let plan = null;
global.fetch = async (_url, opts) => {
  lastRequest = JSON.parse(opts.body);
  return { ok: true, text: async () => JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(plan) }] }) };
};

const store = new Map();
const ext = require('../src/extension');
ext.activate({
  globalStorageUri: { fsPath: require('fs').mkdtempSync(require('os').tmpdir() + '/gc-') },
  subscriptions: [],
  secrets: { get: async () => 'key', store: async () => {} },
  globalState: { get: (k) => store.get(k), update: async (k, v) => { if (v === undefined) store.delete(k); else store.set(k, v); } },
});
Object.assign(DECO, { region: 1, ghost: 2, error: 3, hint: 4, del: 5 });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const deco = (doc, name) => decorations.get(`${doc.uri.path}#${DECO[name]}`) || [];
const ghostText = (doc) => { const g = deco(doc, 'ghost'); return g[0] ? g[0].renderOptions.after.contentText : ''; };
const cursor = () => M.getActive().document.offsetAt(M.getActive().selection.active);
async function type(str) {
  const doc = M.getActive().document;
  let off = cursor();
  for (const ch of str) {
    applyEdit(doc, off, off, ch);
    off++;
  }
  const p = doc.positionAt(off);
  M.getActive().selection = new Selection(p, p);
  M.listeners.sel.forEach((f) => f({ textEditor: M.getActive() }));
}

(async () => {
  /* ---------- Scenario 1: multiple files ---------- */
  M.config.bracketOrder = 'linear';
  fsFiles.set('/proj/src/app.js', "const { add } = require('./old');\nconsole.log(add(1, 2));\n");
  fsFiles.set('/proj/src/old.js', 'exports.add = (a, b) => a + b;\n');
  const app = openDoc('/proj/src/app.js');
  M.setActive(editorFor(app));

  plan = {
    summary: 'Create math.js and use it instead of old.js.',
    steps: [
      { kind: 'create_file', file: 'src/math.js', title: 'File', explanation: '' },
      { kind: 'type', file: 'src/math.js', anchor: null, title: 'Function', explanation: '', code: 'function add(a, b) {\n  return a + b;\n}' },
      { kind: 'type', file: 'src/math.js', anchor: null, title: 'Export', explanation: '', code: 'module.exports = { add };' },
      { kind: 'delete_code', file: null, title: 'Old import', explanation: '', code: "const { add } = require('./old');" },
      { kind: 'type', file: null, anchor: null, title: 'New import', explanation: '', code: "const { add } = require('./math');" },
      { kind: 'delete_file', file: 'src/old.js', title: 'Delete old file', explanation: '' },
    ],
  };

  M.setInputs(['use math.js instead of old.js']);
  await commands['ghostCoder.start']();
  assert.ok(/src\/old\.js/.test(lastRequest.messages[0].content), 'project file list should be sent');

  // Step 1: waits until the user creates the file; never creates it itself
  assert.ok(messages.some((m) => m.includes('Create this file: src/math.js')), messages.join(' | '));
  await sleep(1300);
  assert.ok(!fsFiles.has('/proj/src/math.js'), 'extension must not create the file itself');
  fsFiles.set('/proj/src/math.js', ''); // the user created it in the Explorer
  await sleep(1300);

  // Step 2: in the new file
  const math = docs.get('/proj/src/math.js');
  assert.ok(math, 'new file should be opened');
  assert.strictEqual(M.getActive().document, math);
  assert.strictEqual(ghostText(math), 'function add(a, b) {');
  await type('function add(a, b) {\n');
  await sleep(50);
  assert.strictEqual(fsFiles.get('/proj/src/math.js'), math.text, 'save after every line: flushed after a completed line');
  assert.strictEqual(math.isDirty, false, 'document is clean after line save');
  await type('  return a + b;\n}');
  await sleep(600);
  // Step 3: right below the previous code
  assert.strictEqual(ghostText(math), 'module.exports = { add };');
  await type('module.exports = { add };');
  await sleep(600);
  assert.strictEqual(math.text, 'function add(a, b) {\n  return a + b;\n}\nmodule.exports = { add };');
  assert.ok(fsFiles.get('/proj/src/math.js').includes('module.exports = { add };'), 'save after every line: one-liner step reaches disk');

  // Step 4: code to delete in app.js is marked red
  assert.strictEqual(M.getActive().document, app);
  const del = deco(app, 'del');
  assert.strictEqual(del.length, 1, 'code to delete should be marked');
  assert.strictEqual(app.getText(del[0].range), "const { add } = require('./old');\n");
  // delete in the wrong place: part of the console.log line
  const before = app.text;
  const i = app.text.indexOf('add(1');
  applyEdit(app, i, i + 3, '');
  assert.ok(deco(app, 'hint')[0].renderOptions.after.contentText.includes('Ctrl+Z'), 'wrong-place warning');
  applyEdit(app, i, i, 'add'); // Ctrl+Z
  assert.strictEqual(app.text, before);
  assert.ok(deco(app, 'hint')[0].renderOptions.after.contentText.includes('Delete this'), 'warning should clear after undo');
  // delete the right line (like Ctrl+Shift+K)
  const lineLen = app.lineAt(0).text.length + 1;
  applyEdit(app, 0, lineLen, '');
  await sleep(600);

  // Step 5: type where the code was deleted
  assert.strictEqual(ghostText(app), "const { add } = require('./math');");
  assert.strictEqual(cursor(), 0);
  await type("const { add } = require('./math');");
  await sleep(600);
  assert.strictEqual(app.text, "const { add } = require('./math');\nconsole.log(add(1, 2));\n");

  // Step 6: deleting the file is left to the user
  assert.ok(messages.some((m) => m.includes('Delete this file: src/old.js')));
  await sleep(1300);
  assert.ok(fsFiles.has('/proj/src/old.js'), 'extension must not delete the file itself');
  fsFiles.delete('/proj/src/old.js'); // the user deleted it
  await sleep(1300);
  assert.ok(messages.some((m) => /all steps done/.test(m)), 'should finish: ' + messages.join(' | '));
  assert.strictEqual(globalSettings['editor.autoClosingBrackets'], undefined, 'settings should be restored');
  console.log('Scenario 1 (multiple files) passed ✓');

  /* ---------- Scenario 2: plan forgets create_file + skipping ---------- */
  messages.length = 0;
  plan = {
    summary: '',
    steps: [
      { kind: 'type', file: 'src/new.js', anchor: null, title: 'Write', explanation: '', code: 'const x = 1;' },
      { kind: 'delete_file', file: 'src/math.js', title: 'Delete', explanation: '' },
    ],
  };
  M.setActive(editorFor(app));
  M.setInputs(['test']);
  await commands['ghostCoder.start']();
  assert.ok(messages.some((m) => m.includes('Create this file: src/new.js')), 'missing create step should be inserted');
  await commands['ghostCoder.skipStep'](); // "create it for me"
  await sleep(100);
  assert.ok(fsFiles.has('/proj/src/new.js'));
  const nw = docs.get('/proj/src/new.js');
  await type('const x = 2');
  assert.strictEqual(deco(nw, 'error').length, 1, 'wrong digit should show an error');
  assert.ok(deco(nw, 'hint')[0].renderOptions.after.contentText.includes('expected: 1'));
  applyEdit(nw, nw.text.length - 1, nw.text.length, '1;');
  await sleep(600);
  await commands['ghostCoder.skipStep'](); // "skip without deleting"
  await sleep(100);
  assert.ok(fsFiles.has('/proj/src/math.js'), 'skip must not delete the file');
  assert.ok(messages.some((m) => /all steps done/.test(m)));
  console.log('Scenario 2 (missing create + skip) passed ✓');

  /* ---------- Scenario 3: outside-in bracket typing ---------- */
  M.config.bracketOrder = 'outsideIn';
  messages.length = 0;
  fsFiles.set('/proj/src/c.js', 'async function main() {\n}\n');
  const c = openDoc('/proj/src/c.js');
  M.setActive(editorFor(c));
  M.getActive().selection = new Selection(c.positionAt(23), c.positionAt(23)); // end of the "{" line
  plan = { summary: '', steps: [{ kind: 'type', file: 'src/c.js', anchor: 'async function main() {', title: 'Call', explanation: '', code: '  await foo(bar(x), y).then(() => {\n    done();\n  });' }] };
  M.setInputs(['test']);
  await commands['ghostCoder.start']();
  const ed = M.getActive();
  const at = () => c.offsetAt(ed.selection.active);
  const moveTo = (o) => { ed.selection = new Selection(c.positionAt(o), c.positionAt(o)); listenersSel(); };
  const listenersSel = () => M.listeners.sel.forEach((f) => f({ textEditor: ed }));
  const ghostAt = () => { const gg = deco(c, 'ghost')[0]; return gg ? [c.offsetAt(gg.range.start), gg.renderOptions.after.contentText] : [null, '']; };
  const navText = () => { const n = (decorations.get(`${c.uri.path}#6`) || [])[0]; return n ? n.renderOptions.after.contentText : ''; };

  assert.strictEqual(ghostAt()[1], 'await foo().then();', 'outermost structure should be shown collapsed');
  await type('await foo()');
  // cursor after ); ghost inside the parens, hint "step inside"
  let open1 = c.text.indexOf('foo(') + 4;
  assert.strictEqual(ghostAt()[0], open1, 'ghost should be between ( and )');
  assert.strictEqual(ghostAt()[1], 'bar(), y');
  assert.strictEqual(navText(), '◂ step inside (←)', 'cursor after ): step-inside hint');
  moveTo(open1); // stepped inside with ←
  assert.strictEqual(navText(), '', 'no hint at the right place');
  await type('bar()');
  assert.strictEqual(ghostAt()[1], 'x');
  moveTo(at() - 1);
  await type('x');
  assert.strictEqual(navText(), '▸ move on (→)', 'bar contents done: move-on hint');
  moveTo(at() + 1); // → step out of bar
  await type(', y');
  moveTo(at() + 1); // → step out of foo
  assert.strictEqual(ghostAt()[1], '.then();');
  await type('.then()');
  moveTo(at() - 1);
  await type('() => {}');
  moveTo(at() - 1);
  // Enter: editor makes "{\n    \n  }"
  const o = at();
  applyEdit(c, o, o, '\n    \n  ');
  moveTo(o + 5);
  assert.strictEqual(ghostAt()[1], 'done();', 'after Enter the ghost is on the middle line: ' + ghostAt()[1]);
  assert.strictEqual(ghostAt()[0], o + 5);
  await type('done();');
  // function body done: only ";" after ")" is left
  const close = c.text.lastIndexOf('})') + 2;
  moveTo(close);
  assert.strictEqual(ghostAt()[1], ';');
  await type(';');
  await sleep(600);
  assert.ok(messages.some((m) => /all steps done/.test(m)), 'should finish: ' + messages.join(' | ') + '\n' + c.text);
  assert.strictEqual(c.text, 'async function main() {\n  await foo(bar(x), y).then(() => {\n    done();\n  });\n}\n');
  console.log('Scenario 3 (outside-in) passed ✓');

  /* ---------- Scenario 4: bulk external change stops the session ---------- */
  messages.length = 0;
  fsFiles.set('/proj/src/d.js', 'a();\nb();\n');
  const d = openDoc('/proj/src/d.js');
  M.setActive(editorFor(d));
  plan = { summary: '', steps: [{ kind: 'type', file: 'src/d.js', anchor: 'b();', title: 'x', explanation: '', code: 'c();' }] };
  M.setInputs(['test']);
  await commands['ghostCoder.start']();
  await type('c'); // the user is typing: fine
  assert.ok(!messages.some((m) => /outside Ghost/.test(m)));
  applyEdit(d, 0, 0, 'x1();\nx2();\nx3();\n'); // the agent added 3 lines at the top of the file
  await sleep(50);
  assert.ok(messages.some((m) => /outside Ghost/.test(m)), 'session should stop: ' + messages.join(' | '));
  assert.strictEqual((decorations.get(`/proj/src/d.js#${DECO.ghost}`) || []).length, 0, 'ghost should be cleared');
  console.log('Scenario 4 (external change) passed ✓');

  await ext._whenStatsSaved();
  const statsNow = () => {
    const day = JSON.parse(require('fs').readFileSync(require('path').join(process.env.GHOST_CODER_HOME, 'stats.json'), 'utf8')).days;
    return day[require('../src/stats').localDay()];
  };
  const typedBefore = statsNow().chars;

  /* ---------- Scenario 5: Tab accepts ghost text (line, newline+indent, error recovery) ---------- */
  M.config.bracketOrder = 'linear';
  messages.length = 0;
  fsFiles.set('/proj/src/tab.scss', '  opacity: 0;\n');
  const tabDoc = openDoc('/proj/src/tab.scss');
  M.setActive(editorFor(tabDoc));
  plan = {
    summary: '',
    steps: [{
      kind: 'type',
      file: 'src/tab.scss',
      anchor: '  opacity: 0;',
      title: 'Tab test',
      explanation: '',
      code: '  &.is-lit {\n    transform: scale(1.1);\n  }',
    }],
  };
  M.setInputs(['tab test']);
  await commands['ghostCoder.start']();
  // Default linear mode shows full line without collapsing brackets
  assert.strictEqual(ghostText(tabDoc), '&.is-lit {');
  // Setting tabAccept='word' in Full line mode inserts just one token per Tab
  M.config.tabAccept = 'word';
  await commands['ghostCoder.acceptGhost']();
  assert.strictEqual(tabDoc.text, '  opacity: 0;\n  &\n');
  // Switch back to tabAccept='line': Tab finishes the rest of the line cleanly
  M.config.tabAccept = 'line';
  await commands['ghostCoder.acceptGhost']();
  assert.strictEqual(ghostText(tabDoc), '⏎ transform: scale(1.1);');
  // Typo recovery via Tab: mistype a char, press Tab -> fixes typo and completes line
  await type('\n    trX');
  assert.strictEqual(deco(tabDoc, 'error').length, 1);
  await commands['ghostCoder.acceptGhost']();
  assert.strictEqual(deco(tabDoc, 'error').length, 0);
  assert.strictEqual(ghostText(tabDoc), '⏎ }');
  // Accept final line with Tab -> completes step
  await commands['ghostCoder.acceptGhost']();
  await sleep(600);
  assert.ok(messages.some((m) => /all steps done/.test(m)), 'Tab should complete the step: ' + messages.join(' | '));
  assert.strictEqual(tabDoc.text, '  opacity: 0;\n  &.is-lit {\n    transform: scale(1.1);\n  }\n');
  console.log('Scenario 5 (Tab accept) passed ✓');

  /* ---------- Daily stats from the five sessions above ---------- */
  await ext._whenStatsSaved();
  const stats = JSON.parse(require('fs').readFileSync(require('path').join(process.env.GHOST_CODER_HOME, 'stats.json'), 'utf8'));
  const today = require('../src/stats').localDay();
  if (process.env.MOCK_LOG) console.log(JSON.stringify(stats.days[today]));
  const rec = stats.days[today];
  assert.ok(rec, 'today should be recorded');
  assert.strictEqual(rec.chars - typedBefore, 2, 'scenario 5: only the "tr" typed by hand counts, not what Tab filled in');
  assert.deepStrictEqual([rec.sessions, rec.finished, rec.stopped, rec.agents], [5, 4, 1, { api: 5 }]);
  assert.ok(rec.chars > 0 && rec.lines > 0 && rec.steps > 0, JSON.stringify(rec));
  assert.ok(rec.skippedSteps >= 2, 'scenario 2 skipped steps: ' + JSON.stringify(rec));
  console.log('Stats recorded ✓');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
