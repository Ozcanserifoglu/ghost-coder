'use strict';

// Recent plans (~/.ghost-coder/history.json, shared with the Visual Studio extension): every session that ended,
// newest first, so the panel can list them and start one again to practise it. The file format and these rules are
// the same in both editors (shared/testcases/history.json).
//   { "version": 1, "plans": [ { id, at, root, task, summary, agent, outcome, done, runs, steps: [plan steps] } ] }
// `runs` = how many times the plan was typed to the end (a plan started again keeps its id and counts on): recall mode.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { withLock, replaceFile } = require('./stats');

const VERSION = 1;
const KEEP = 30;
const MAX_PLAN_CHARS = 200 * 1000; // a plan bigger than this is not kept (it would bloat the file)
const KINDS = ['type', 'delete_code', 'create_file', 'delete_file', 'run'];

const historyFile = () => path.join(process.env.GHOST_CODER_HOME || path.join(os.homedir(), '.ghost-coder'), 'history.json');
const str = (v) => (typeof v === 'string' ? v : '');

/** Times the plan was finished: the stored count, or 1 for an older entry that did finish. */
const runsOf = (p) => (Number.isInteger(p.runs) && p.runs >= 0 ? p.runs : p.outcome === 'finished' ? 1 : 0);

/** Optional run result stored on a finished plan for Recall comparison: { secs, errors, wpm }. */
function cleanResult(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null);
  const secs = num(raw.secs);
  const errors = num(raw.errors);
  const wpm = num(raw.wpm);
  if (secs == null || errors == null) return null;
  return wpm != null ? { secs, errors, wpm } : { secs, errors, wpm: 0 };
}

/** A stored plan, or null when it is not one (the file is shared and may be edited by hand). */
function cleanPlan(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id || !Array.isArray(raw.steps)) return null;
  const steps = raw.steps.filter((s) => s && typeof s === 'object' && KINDS.includes(s.kind) && (typeof s.file === 'string' || s.kind === 'run'))
    .map((s) => ({ kind: s.kind, file: s.kind === 'run' ? '' : s.file, title: str(s.title), explanation: str(s.explanation), anchor: str(s.anchor), code: str(s.code) }));
  if (!steps.length) return null;
  const entry = {
    id: raw.id,
    at: typeof raw.at === 'number' && Number.isFinite(raw.at) ? raw.at : 0,
    root: str(raw.root),
    task: str(raw.task),
    summary: str(raw.summary),
    agent: str(raw.agent) || 'api',
    outcome: raw.outcome === 'finished' ? 'finished' : 'stopped',
    done: typeof raw.done === 'number' && raw.done > 0 ? Math.min(Math.floor(raw.done), steps.length) : 0,
    runs: runsOf(raw),
    steps,
  };
  const lastResult = cleanResult(raw.lastResult);
  if (lastResult) entry.lastResult = lastResult;
  return entry;
}

/** The file's text -> { version, plans }; anything unreadable is an empty history (it is not precious). */
function parseHistory(text) {
  let raw;
  try { raw = JSON.parse(text); } catch (_) { return { version: VERSION, plans: [] }; }
  const plans = raw && Array.isArray(raw.plans) ? raw.plans.map(cleanPlan).filter(Boolean) : [];
  return { version: VERSION, plans };
}

/** Adds an ended session's plan on top (replacing one with the same id) and keeps the newest KEEP. */
function addPlan(data, plan) {
  const clean = cleanPlan(plan);
  if (!clean || JSON.stringify(clean).length > MAX_PLAN_CHARS) return data;
  data.plans = [clean, ...data.plans.filter((p) => p.id !== clean.id)].slice(0, KEEP);
  return data;
}

/**
 * The panel's "history" message. `openRoots`: this window's folders; a plan whose project is one of them (or inside
 * one) can be started again here.
 */
function historyMessage(data, openRoots, caseInsensitive = process.platform === 'win32' || process.platform === 'darwin') {
  const norm = (p) => {
    const n = p.replace(/[\\/]+$/, '').replace(/\\/g, '/');
    return caseInsensitive ? n.toLowerCase() : n;
  };
  const roots = openRoots.filter(Boolean).map(norm);
  return {
    type: 'history',
    plans: data.plans.map((p) => {
      const root = norm(p.root);
      return {
        id: p.id, at: p.at, task: p.task, summary: p.summary, agent: p.agent, outcome: p.outcome,
        steps: p.steps.length, done: p.done, runs: runsOf(p),
        project: p.root ? p.root.replace(/[\\/]+$/, '').split(/[\\/]/).pop() : '',
        here: !!root && roots.some((r) => root === r || root.startsWith(`${r}/`)),
      };
    }),
  };
}

async function loadHistory(file = historyFile()) {
  try {
    return parseHistory(await fs.promises.readFile(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return { version: VERSION, plans: [] };
    throw err;
  }
}

/** Adds an ended session (see addPlan) to the file under the shared lock. */
async function recordPlan(plan, file = historyFile()) {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  return withLock(file, async () => {
    const data = addPlan(await loadHistory(file), plan);
    const tmp = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    await fs.promises.writeFile(tmp, JSON.stringify(data, null, 1));
    await replaceFile(tmp, file);
    return data;
  });
}

const newPlanId = () => crypto.randomBytes(8).toString('hex');

/**
 * Recall mode: the hint mode for a plan that was already typed `runs` times. The hints fade with every run (the whole
 * line, then the next word, then only mistakes), but never get stronger than the mode the user chose.
 */
function recallMode(mode, runs) {
  const order = ['off', 'word', 'line'];
  const chosen = order.indexOf(mode) === -1 ? 2 : order.indexOf(mode);
  return order[Math.min(chosen, runs >= 2 ? 0 : runs === 1 ? 1 : 2)];
}

module.exports = { parseHistory, addPlan, historyMessage, loadHistory, recordPlan, historyFile, newPlanId, recallMode, KEEP };
