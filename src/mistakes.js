'use strict';

// The lines the user mistyped (~/.ghost-coder/mistakes.json, shared with the Visual Studio extension), so they can be
// practised again. Only the plan's own line is kept, never what was typed instead, and nothing from files that usually
// hold passwords. The file stays on this computer. The rules are the same in both editors
// (shared/testcases/mistakes.json).
//   { "version": 1, "lines": [ { file, line, count, at } ] }   newest first

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { withLock, replaceFile } = require('./stats');
const { stripWs } = require('./matcher');
const { isSecretFile } = require('./llm');

const VERSION = 1;
const KEEP = 200;
const MAX_LINE = 200; // characters: a longer line is no exercise
const MIN_CHARS = 3; // without whitespace: "}" or ");" is not worth practising
const PER_PRACTICE = 10;
const SHOWN = 3; // lines the panel lists
const FOR_AGENT = 10; // lines ghost_coder_status names

const mistakesFile = () => path.join(process.env.GHOST_CODER_HOME || path.join(os.homedir(), '.ghost-coder'), 'mistakes.json');
const baseName = (file) => String(file || '').split(/[\\/]/).pop();

/** ".js" of "src/app.js", or "" (also for ".env": that is a name, not an extension). */
function extOf(file) {
  const m = /[^.](\.[A-Za-z0-9]{1,10})$/.exec(baseName(file));
  return m ? m[1].toLowerCase() : '';
}

const keepable = (file, line) => stripWs(line).length >= MIN_CHARS && line.length <= MAX_LINE && !isSecretFile(file);
const sameLine = (a, b) => a.line === b.line && extOf(a.file) === extOf(b.file);

/** The file's text -> { version, lines }; anything unreadable is an empty list (it is not precious). */
function parseMistakes(text) {
  let raw;
  try { raw = JSON.parse(text); } catch (_) { return { version: VERSION, lines: [] }; }
  const lines = (raw && Array.isArray(raw.lines) ? raw.lines : [])
    .filter((l) => l && typeof l === 'object' && typeof l.file === 'string' && typeof l.line === 'string' && keepable(l.file, l.line)
      && Number.isInteger(l.count) && l.count > 0)
    .map((l) => ({ file: l.file, line: l.line, count: l.count, at: Number.isInteger(l.at) && l.at > 0 ? l.at : 0 }));
  return { version: VERSION, lines };
}

/** Adds a session's mistyped lines ([{ file, line, count }]) on top; a line already there counts on. */
function addMistakes(data, found, at) {
  const fresh = [];
  for (const f of found) {
    if (!keepable(f.file, f.line)) continue;
    const again = fresh.find((l) => sameLine(l, f));
    if (again) { again.count += f.count; continue; }
    const old = data.lines.find((l) => sameLine(l, f));
    fresh.push({ file: f.file, line: f.line, count: f.count + (old ? old.count : 0), at });
  }
  data.lines = [...fresh, ...data.lines.filter((l) => !fresh.some((f) => sameLine(f, l)))].slice(0, KEEP);
  return data;
}

const worstFirst = (lines) => lines.map((l, i) => [l, i]).sort((a, b) => b[0].count - a[0].count || a[1] - b[1]).map(([l]) => l);

/** What to practise: the worst lines of the language with the most mistakes, as a plan for one empty file. Null: nothing. */
function practicePlan(data) {
  const sums = new Map();
  for (const l of data.lines) sums.set(extOf(l.file), (sums.get(extOf(l.file)) || 0) + l.count);
  let ext = null;
  for (const [e, sum] of sums) if (ext === null || sum > sums.get(ext)) ext = e;
  if (ext === null) return null;
  const file = `practice${ext || '.txt'}`;
  const lines = worstFirst(data.lines.filter((l) => extOf(l.file) === ext)).slice(0, PER_PRACTICE);
  return {
    summary: 'The lines you mistyped, once more.',
    steps: lines.map((l) => ({
      kind: 'type',
      file,
      title: `A line from ${baseName(l.file)}`,
      explanation: `Mistakes so far: ${l.count}. Type it without one and it leaves the list.`,
      anchor: null,
      code: l.line,
    })),
  };
}

/** After a practice: [{ file, line, mistakes, byHand }]. A line typed by hand without a mistake leaves the list. */
function settlePractice(data, results, at) {
  const again = [];
  for (const r of results) {
    if (r.mistakes > 0) again.push({ file: r.file, line: r.line, count: r.mistakes });
    else if (r.byHand) data.lines = data.lines.filter((l) => !sameLine(l, r));
  }
  // The practice file's name must not replace the name of the file the line came from.
  for (const a of again) a.file = (data.lines.find((l) => sameLine(l, a)) || a).file;
  return addMistakes(data, again, at);
}

/** The panel's "mistakes" message (shared/panel/PROTOCOL.md). */
function mistakesMessage(data) {
  return {
    type: 'mistakes',
    total: data.lines.length,
    lines: worstFirst(data.lines).slice(0, SHOWN).map((l) => ({ line: l.line, file: baseName(l.file), count: l.count })),
  };
}

/** What ghost_coder_status tells the agent about a session's mistyped lines: they come from the agent's own plan. */
function struggledLines(found) {
  return worstFirst(found.filter((f) => keepable(f.file, f.line))).slice(0, FOR_AGENT)
    .map((f) => ({ file: f.file, line: f.line, mistakes: f.count }));
}

async function loadMistakes(file = mistakesFile()) {
  try {
    return parseMistakes(await fs.promises.readFile(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return { version: VERSION, lines: [] };
    throw err;
  }
}

/** Changes the list under the shared lock: change(data) returns the new one. */
async function updateMistakes(change, file = mistakesFile()) {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  return withLock(file, async () => {
    const data = change(await loadMistakes(file));
    const tmp = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    await fs.promises.writeFile(tmp, JSON.stringify(data, null, 1));
    await replaceFile(tmp, file);
    return data;
  });
}

module.exports = { parseMistakes, addMistakes, practicePlan, settlePractice, mistakesMessage, struggledLines, loadMistakes, updateMistakes, mistakesFile, KEEP };
