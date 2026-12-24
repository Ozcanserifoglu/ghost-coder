'use strict';
// Runs the shared test cases (shared/testcases/*.json). The Visual Studio extension runs the same files
// (visualstudio/GhostCoder.Tests/SharedCaseTests.cs), so a behavior difference between the two breaks a test.
const assert = require('assert');
const M = require('./mock');
const { match, ghostPreview, bracketPairs, findLoose, adjustRegion, shiftOffset } = require('../src/matcher');
const { normalizePlan, renderPrompt, planRules, SYSTEM_PROMPT } = require('../src/llm');
const cases = (name) => require(`../shared/testcases/${name}.json`);

// ---------- Matcher ----------
const m = cases('matcher');
for (const c of m.match) {
  const pairs = c.nested ? bracketPairs(c.target) : null;
  const r = match(c.typed, c.target, pairs, { indentSensitive: !!c.indentSensitive });
  const got = { ...r, holes: r.holes.length };
  for (const [k, v] of Object.entries(c.expect || {})) assert.deepStrictEqual(got[k], v, `${c.name}: ${k}`);
  // The ghost goes where the next typing happens; a hint starts fresh after whitespace (as in the editor).
  const before = c.typed.slice(0, r.holeAt);
  const opts = { indentSensitive: !!c.indentSensitive, nested: !!c.nested, pairs, limit: r.holeClose != null ? r.holeClose : undefined };
  for (const [mode, v] of Object.entries(c.ghost || {})) {
    assert.strictEqual(ghostPreview(c.target, r.targetIndex, !before || /\s$/.test(before), mode, 120, opts), v, `${c.name}: ghost (${mode})`);
  }
}
for (const c of m.bracketPairs) assert.strictEqual(bracketPairs(c.code).size, c.count, c.name);
for (const c of m.findLoose) assert.deepStrictEqual(findLoose(c.hay, c.needle, c.near), c.expect, c.name);
for (const c of m.adjustRegion) assert.deepStrictEqual(adjustRegion(c.region, c.a, c.b, c.len), c.expect, c.name);
for (const c of m.shiftOffset) assert.strictEqual(shiftOffset(c.offset, c.a, c.b, c.len), c.expect, c.name);

// ---------- Plan normalizer ----------
const pick = (p) => ({
  summary: p.summary,
  steps: p.steps.map((s) => ({ kind: s.kind, file: s.file, title: s.title, explanation: s.explanation, anchor: s.anchor, code: s.code })),
});
for (const c of cases('normalize').normalize) {
  if (c.error) assert.throws(() => normalizePlan(c.input), (err) => err.message === c.error, c.name);
  else assert.deepStrictEqual(pick(normalizePlan(c.input)), c.expect, c.name);
}

// ---------- Prompt templates ----------
const p = cases('prompts');
for (const c of p.render) {
  if (c.error) assert.throws(() => renderPrompt(c.template, c.vars), (err) => err.message === c.error, c.name);
  else assert.strictEqual(renderPrompt(c.template, c.vars), c.expect, c.name);
}
for (const c of p.prompts) {
  const text = c.prompt === 'system' ? SYSTEM_PROMPT(c.language) : planRules(c.language, true);
  for (const s of c.contains) assert.ok(text.includes(s), `${c.name}: should contain ${JSON.stringify(s)}`);
  for (const s of c.notContains) assert.ok(!text.includes(s), `${c.name}: should not contain ${JSON.stringify(s)}`);
}

// ---------- Stats ----------
const S = require('../src/stats');
const st = cases('stats');
const clone = (v) => JSON.parse(JSON.stringify(v));
const dayRec = (chars) => ({ sessions: 1, finished: 1, stopped: 0, steps: 1, skippedSteps: 0, chars, lines: 1, mistakes: 0, activeSeconds: 1, agents: { api: 1 } });
for (const c of st.session) {
  let t = null;
  let summary = null;
  for (const e of c.events) {
    if (e.type === 'start') t = new S.StatsTracker(e.agent, e.at);
    else if (e.type === 'input') t.input(e.at);
    else if (e.type === 'mistake') t.mistake();
    else if (e.type === 'step') t.step(e);
    else if (e.type === 'end') summary = t.end(e.outcome, e.at);
  }
  assert.deepStrictEqual(summary, c.expect, c.name);
}
for (const c of st.stepCredit) assert.deepStrictEqual(S.stepCredit(c.kind, c.code, c.typed, c.errorAt, c.skipped, c.accepted), c.expect, c.name);
for (const c of st.addSession) assert.deepStrictEqual(S.addSession({ version: 1, days: clone(c.days) }, c.day, c.summary).days, c.expect, c.name);
for (const c of st.prune) {
  const data = { version: 1, days: Object.fromEntries(c.days.map((d) => [d, dayRec(1)])) };
  assert.deepStrictEqual(Object.keys(S.prune(data, c.today, c.keepDays).days).sort(), c.expect, c.name);
}
for (const c of st.streak) {
  const days = {};
  for (const d of c.activeDays) days[d] = dayRec(10);
  for (const d of c.idleDays || []) days[d] = dayRec(0);
  assert.strictEqual(S.streak({ version: 1, days }, c.today), c.expect, c.name);
}
for (const c of st.totals) assert.deepStrictEqual(S.totals({ version: 1, days: clone(c.days) }, c.today, c.span), c.expect, c.name);
for (const c of st.message) assert.deepStrictEqual(S.statsMessage({ version: 1, days: clone(c.days) }, c.today), c.expect, c.name);
for (const c of st.parse) {
  if (c.error) assert.throws(() => S.parseStats(c.text), (err) => err.message === c.error, c.name);
  else assert.deepStrictEqual(S.parseStats(c.text), c.expect, c.name);
}

// ---------- Plan validator (against an in-memory project at /proj) ----------
(async () => {
  const vscode = require('vscode'); // the mock
  require('../src/extension').activate({
    globalStorageUri: { fsPath: require('fs').mkdtempSync(require('os').tmpdir() + '/gc-') },
    subscriptions: [],
    secrets: { get: async () => undefined, store: async () => {} },
    globalState: { get: () => undefined, update: async () => {} },
  });
  const { validatePlan } = require('../src/agent');
  for (const c of cases('validate').validate) {
    M.fsFiles.clear();
    for (const [rel, text] of Object.entries(c.files)) M.fsFiles.set(`/proj/${rel}`, text);
    const errors = await validatePlan(normalizePlan(c.plan), vscode.Uri.file('/proj'), null);
    assert.deepStrictEqual(errors, c.errors, c.name);
  }
  // ---------- Agent plan limits (the panel's usage message) ----------
  const { parseClaudeUsage, codexUsage, parseAgyUsage } = require('../src/usage');
  const u = cases('usage');
  for (const c of u.claude) assert.deepStrictEqual(parseClaudeUsage(c.text), c.expect, c.name);
  for (const c of u.codex) assert.deepStrictEqual(codexUsage(c.lines, c.now), c.expect, c.name);
  for (const c of u.agy) assert.deepStrictEqual(parseAgyUsage(c.text, c.nowMs), c.expect, c.name);
  // The IDE and the CLI share one account: agy runs once for both; the running plan's agent comes first.
  const runs = [];
  const fakeCli = { find: (n) => (n === 'agy' ? 'agy.exe' : null), run: async (f, args) => { runs.push(args); return { code: 0, output: u.agy[0].text }; } };
  const msg = await require('../src/usage').usageMessage(
    [{ id: 'antigravity', name: 'Antigravity' }, { id: 'agy', name: 'Antigravity CLI' }, { id: 'gemini', name: 'Gemini CLI' }],
    { cli: fakeCli, now: u.agy[0].nowMs, first: 'agy-cli' });
  assert.deepStrictEqual(runs, [['-p', '/usage', '--output-format', 'json']]);
  assert.deepStrictEqual(msg.agents.map((a) => [a.id, !!a.groups, !!a.unavailable]), [['agy', true, false], ['antigravity', true, false], ['gemini', false, true]]);

  // No plan running: the agents come in the order the user connected them (the first one stays on top).
  const ordered = await require('../src/usage').usageMessage(
    [{ id: 'antigravity', name: 'Antigravity' }, { id: 'agy', name: 'Antigravity CLI' }, { id: 'gemini', name: 'Gemini CLI' }],
    { cli: fakeCli, now: u.agy[0].nowMs, order: ['gemini', 'agy'] });
  assert.deepStrictEqual(ordered.agents.map((a) => a.id), ['gemini', 'agy', 'antigravity']);

  // ---------- The user message of a plan request ----------
  const { buildUserMessage } = require('../src/llm');
  for (const c of cases('user-message').cases) {
    const input = { ...c.input };
    if (input.textLines) input.text = Array(input.textLines.count).fill(input.textLines.line).join('\n');
    const out = buildUserMessage(input);
    if (c.expect !== undefined) assert.strictEqual(out, c.expect, c.name);
    for (const s of c.expectContains || []) assert.ok(out.includes(s), `${c.name}: ${s}`);
    if (c.expectFileLines) {
      assert.strictEqual(out.slice(out.indexOf('<file>\n') + 7, out.indexOf('\n</file>')).split('\n').length, c.expectFileLines, c.name);
    }
  }

  for (const c of cases('user-message').retry) assert.strictEqual(require('../src/llm').buildRetryMessage(c.message, c.errors), c.expect, c.name);

  // ---------- Files whose content is not sent ----------
  for (const f of cases('secret-files').secret) assert.ok(require('../src/llm').isSecretFile(f), `secret: ${f}`);
  for (const f of cases('secret-files').normal) assert.ok(!require('../src/llm').isSecretFile(f), `not secret: ${f}`);

  // ---------- Explain this line ----------
  const E = require('../src/explain');
  for (const c of cases('explain').currentLine) assert.deepStrictEqual(E.currentLine(c.code, c.index), c.expect, c.name);
  for (const c of cases('explain').message) assert.strictEqual(E.buildExplainMessage(c.input), c.expect, c.name);
  for (const c of cases('explain').pick) assert.strictEqual(E.pickAsker(c.connected, c.first, c.order, (id) => c.installed.includes(id)), c.expect, c.name);
  for (const c of cases('explain').command) assert.deepStrictEqual(E.ASKERS[c.agent].ask('SYSTEM', 'USER', 'POLICY'), { args: c.args, stdin: c.stdin }, c.agent);
  for (const c of cases('explain').answer) {
    if (c.error) assert.throws(() => E.readAnswer(c.agent, c), { message: c.error }, c.name);
    else assert.strictEqual(E.readAnswer(c.agent, c), c.expect, c.name);
  }
  assert.ok(require('../src/llm').EXPLAIN_PROMPT('Turkish').includes('(in Turkish)'));

  // ---------- The model picker (GET /v1/models) ----------
  const L = require('../src/llm');
  for (const c of cases('models').parse) assert.deepStrictEqual(L.parseModels(c.body), c.expect, c.name);

  // ---------- Recent plans (history.json) ----------
  const H = require('../src/history');
  const hc = cases('history');
  for (const c of hc.parse) assert.deepStrictEqual(H.parseHistory(c.text), c.expect, c.name);
  for (const c of hc.add) {
    const d = H.addPlan({ version: 1, plans: JSON.parse(JSON.stringify(c.plans)) }, c.add);
    assert.deepStrictEqual(d.plans.map((p) => p.id), c.expect, c.name);
    if (c.expectFirstSummary) assert.strictEqual(d.plans[0].summary, c.expectFirstSummary, c.name);
  }
  for (const c of hc.runs) assert.strictEqual(H.parseHistory(JSON.stringify({ plans: [c.plan] })).plans[0].runs, c.expect, c.name);
  for (const c of hc.recall) assert.strictEqual(H.recallMode(c.mode, c.runs), c.expect, `recall ${c.mode} ${c.runs}`);
  for (const c of hc.message) {
    assert.deepStrictEqual(H.historyMessage({ plans: c.plans }, c.openRoots, c.caseInsensitive).plans, c.expect, c.name);
  }
  let many = { version: 1, plans: [] };
  for (let i = 0; i < H.KEEP + 5; i++) many = H.addPlan(many, { id: `p${i}`, steps: [{ kind: 'type', file: 'a.js' }] });
  assert.strictEqual(many.plans.length, H.KEEP, 'only the newest are kept');
  assert.strictEqual(many.plans[0].id, `p${H.KEEP + 4}`);

  // ---------- Mistyped lines (mistakes.json) ----------
  const K = require('../src/mistakes');
  const mc = cases('mistakes');
  const toLines = (list) => ({ version: 1, lines: list.map(([file, line, count, at]) => ({ file, line, count, at })) });
  const asRows = (d) => d.lines.map((l) => [l.file, l.line, l.count, l.at]);
  const toFound = (list) => list.map(([file, line, count]) => ({ file, line, count }));
  for (const c of mc.parse) assert.deepStrictEqual(asRows(K.parseMistakes(c.text)), c.expect, c.name);
  for (const c of mc.add) assert.deepStrictEqual(asRows(K.addMistakes(toLines(c.lines), toFound(c.found), c.at)), c.expect, c.name);
  for (const c of mc.practice) {
    const plan = K.practicePlan(toLines(c.lines));
    const want = c.expect && c.expect.map(([title, code, n]) => ({
      kind: 'type', file: c.file, title, explanation: `Mistakes so far: ${n}. Type it without one and it leaves the list.`, anchor: null, code,
    }));
    assert.deepStrictEqual(plan && plan.steps, want, c.name);
  }
  for (const c of mc.settle) {
    const results = c.results.map(([file, line, mistakes, byHand]) => ({ file, line, mistakes, byHand }));
    assert.deepStrictEqual(asRows(K.settlePractice(toLines(c.lines), results, c.at)), c.expect, c.name);
  }
  for (const c of mc.message) assert.deepStrictEqual(K.mistakesMessage(toLines(c.lines)), c.expect, c.name);
  for (const c of mc.struggled) assert.deepStrictEqual(K.struggledLines(toFound(c.found)), c.expect, c.name);
  const lots = Array.from({ length: K.KEEP + 5 }, (_, i) => ({ file: 'a.js', line: `line${i}`, count: 1 }));
  assert.strictEqual(K.addMistakes(toLines([]), lots, 1).lines.length, K.KEEP, 'only the newest are kept');

  // ---------- Plans as files ----------
  const F = require('../src/planfile');
  const fc = cases('planfile');
  for (const c of fc.export) {
    if (c.error) assert.throws(() => F.exportPlan(c.entry), { message: c.error }, c.name);
    else assert.deepStrictEqual(F.exportPlan(c.entry), c.expect, c.name);
  }
  for (const c of fc.parse) {
    if (c.error) assert.throws(() => F.parsePlanFile(c.text), { message: c.error }, c.name);
    else assert.deepStrictEqual(F.parsePlanFile(c.text), c.expect, c.name);
  }
  for (const c of fc.fileName) assert.strictEqual(F.planFileName(c), c.expect);
  for (const c of fc.describe) assert.strictEqual(F.describePlan(c), c.expect, c.name);
  for (const c of fc.secretFiles) assert.deepStrictEqual(F.secretFilesOf(c.steps), c.expect);

  console.log('Shared test cases passed ✓');
})().catch((err) => { console.error(err); process.exit(1); });
