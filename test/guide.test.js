'use strict';
// The editor guide (status bar, lens, gutter ghost, hover) and the floating panel.
const assert = require('assert');
const M = require('./mock');
const { docs, commands, decorations, fsFiles, statusItems, lensProviders, floatingViews, executed, DECO } = M;

const modelRequests = []; // GET /v1/models calls
let lastBody = null; // the last plan request's body
const MODELS = { data: [
  { id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5', capabilities: { effort: { supported: true, low: { supported: true }, medium: { supported: true }, high: { supported: true }, xhigh: { supported: true }, max: { supported: true } } } },
  { id: 'claude-haiku-4-5', display_name: 'Claude Haiku 4.5', capabilities: { effort: { supported: false } } },
] };
global.fetch = async (url, opts) => {
  if (String(url).includes('/v1/models')) {
    modelRequests.push({ url: String(url), headers: opts.headers });
    return { ok: true, text: async () => JSON.stringify(MODELS) };
  }
  lastBody = JSON.parse(opts.body);
  return { ok: true, text: async () => JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(plan) }] }) };
};
let plan = null;

const store = new Map();
const ext = require('../src/extension');
ext.activate({
  globalStorageUri: { fsPath: require('fs').mkdtempSync(require('os').tmpdir() + '/gc-') },
  subscriptions: [],
  asAbsolutePath: (p) => `/ext/${p}`,
  secrets: { get: async () => 'key', store: async () => {} },
  globalState: { get: (k) => store.get(k), update: async (k, v) => { if (v === undefined) store.delete(k); else store.set(k, v); } },
});
Object.assign(DECO, { region: 1, ghost: 2, error: 3, hint: 4, del: 5, nav: 6, guide: 7 });

(async () => {
  const status = statusItems[0];
  assert.ok(status.shown && /Ghost Coder/.test(status.text), 'the status bar entry is there before any session');

  fsFiles.set('/proj/g.js', 'a();\nb();\n');
  const g = M.openDoc('/proj/g.js');
  M.setActive(M.editorFor(g));
  plan = {
    summary: 'Adds c.',
    steps: [
      { kind: 'type', file: 'g.js', anchor: 'b();', title: 'Add the call to c', explanation: 'Calls c after b.', code: 'c();' },
      { kind: 'type', file: 'g.js', anchor: 'c();', title: 'Add d', explanation: '', code: 'd();' },
    ],
  };
  M.setInputs(['add c']);
  await commands['ghostCoder.start']();

  // The status bar shows the step and a bar; its tooltip tells the step's story with links to our commands only.
  assert.ok(/Ghost 1\/2/.test(status.text) && status.text.includes('▱▱'), status.text);
  assert.ok(status.tooltip.value.includes('Add the call to c') && status.tooltip.value.includes('Calls c after b'), status.tooltip.value);
  assert.ok(Array.isArray(status.tooltip.isTrusted.enabledCommands)
    && status.tooltip.isTrusted.enabledCommands.every((c) => c.startsWith('ghostCoder.')), 'only our commands may run from the tooltip');

  // The lens above the step, with the step's actions.
  const lenses = lensProviders[0].provideCodeLenses(g);
  assert.deepStrictEqual(lenses.map((l) => l.command.command),
    ['ghostCoder.showPanel', 'ghostCoder.explainStep', 'ghostCoder.skipStep', 'ghostCoder.cycleGhostMode']);
  assert.ok(lenses[0].command.title.includes('Step 1/2') && lenses[0].command.title.includes('Add the call to c'));
  assert.deepStrictEqual(lensProviders[0].provideCodeLenses(M.openDoc('/proj/other.js')), [], 'no lens in another file');

  // The ghost in the gutter and the story on hover.
  assert.strictEqual((decorations.get(`/proj/g.js#${DECO.guide}`) || []).length, 1, 'the ghost sits in the gutter');
  const region = decorations.get(`/proj/g.js#${DECO.region}`);
  assert.ok(region && region[0].hoverMessage.value.includes('Calls c after b'), 'hovering the step shows its explanation');

  // Turned off: no lens, no gutter ghost, no hover.
  M.config.editorGuide = false;
  M.listeners.config.forEach((f) => f({ affectsConfiguration: (n) => n === 'ghostCoder.editorGuide' }));
  assert.deepStrictEqual(lensProviders[0].provideCodeLenses(g), []);
  assert.strictEqual((decorations.get(`/proj/g.js#${DECO.guide}`) || []).length, 0);
  assert.strictEqual(decorations.get(`/proj/g.js#${DECO.region}`)[0].hoverMessage, undefined);
  M.config.editorGuide = true;

  // "Why?" on the lens explains the step in a notification.
  await commands['ghostCoder.explainStep']();
  assert.ok(M.messages.some((m) => /step 1\/2: Add the call to c — Calls c after b/.test(m)), M.messages.join(' | '));

  // Stopping removes the lens and the entry falls back to the way into the panel.
  await commands['ghostCoder.stop']();
  assert.deepStrictEqual(lensProviders[0].provideCodeLenses(g), []);
  assert.ok(status.shown && /Ghost Coder/.test(status.text) && !/Ghost 1/.test(status.text), status.text);

  // ghostCoder.statusBar = false hides the idle entry.
  M.config.statusBar = false;
  M.listeners.config.forEach((f) => f({ affectsConfiguration: (n) => n === 'ghostCoder.statusBar' }));
  assert.ok(!status.shown, 'statusBar off: nothing in the status bar');
  M.config.statusBar = true;
  console.log('Editor guide passed ✓');

  // The floating panel: an editor tab moved to its own window; both panels get the messages.
  await commands['ghostCoder.showPanel']();
  assert.strictEqual(floatingViews.length, 0);
  await commands['ghostCoder.openFloating']();
  assert.strictEqual(floatingViews.length, 1, 'a panel opened as an editor tab');
  assert.ok(executed.includes('workbench.action.moveEditorToNewWindow'), 'and moved to a new window');
  const float = floatingViews[0];
  assert.ok(float.webview.html.includes('<canvas'), 'it shows the same panel');
  await float.receive({ type: 'ready' });
  assert.ok(float.posted.some((m) => m.type === 'host'), 'the floating panel gets the host info');
  const side = M.views['ghostCoder.panel'];
  const before = side.posted.length;
  await float.receive({ type: 'ready' });
  assert.ok(side.posted.length > before, 'the side bar view is kept up to date too');
  await commands['ghostCoder.openFloating'](); // already there: shows it again, no second one
  assert.strictEqual(floatingViews.length, 1);
  console.log('Floating panel passed ✓');

  // The model picker: the panel asks for the models of the API key, picks a model and an effort.
  const sideView = M.views['ghostCoder.panel'];
  await sideView.receive({ type: 'listModels' });
  assert.strictEqual(modelRequests.length, 1);
  assert.strictEqual(modelRequests[0].headers['x-api-key'], 'key');
  const answer = sideView.posted.filter((m) => m.type === 'models').pop();
  assert.deepStrictEqual(answer.models.map((m) => [m.id, m.efforts.length]), [['claude-opus-5-5', 5], ['claude-haiku-4-5', 0]]);
  await sideView.receive({ type: 'setModel', id: 'claude-opus-5-5' });
  await sideView.receive({ type: 'setModel', id: 'not a model!' }); // ignored
  assert.strictEqual(M.config.model, 'claude-opus-5-5');
  await sideView.receive({ type: 'setEffort', value: 'low' });
  await sideView.receive({ type: 'setEffort', value: 'turbo' }); // ignored
  assert.strictEqual(M.config.effort, 'low');
  const host = sideView.posted.filter((m) => m.type === 'host').pop();
  assert.deepStrictEqual([host.model, host.effort], ['claude-opus-5-5', 'low'], 'the host info carries the choice');

  // Generate plan sends the model and the effort; automatic effort sends none.
  const send = async () => {
    M.setInputs(['add c']);
    await commands['ghostCoder.start']();
    const body = lastBody;
    await commands['ghostCoder.stop']();
    return body;
  };
  let body = await send();
  assert.strictEqual(body.model, 'claude-opus-5-5');
  assert.deepStrictEqual(body.output_config, { effort: 'low' });
  M.config.effort = '';
  body = await send();
  assert.ok(!('output_config' in body), 'automatic effort: nothing sent');
  console.log('Model picker passed ✓');
})().catch((err) => { console.error(err); process.exit(1); });
