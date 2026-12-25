'use strict';

// Typing statistics. A StatsTracker follows one session; when it ends, its summary is added to the day's
// record in ~/.ghost-coder/stats.json, which the Visual Studio extension shares (GhostCoder.Core/Stats).
// shared/testcases/stats.json keeps both implementations identical.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { stripWs } = require('./matcher');

const VERSION = 1;
const IDLE_GAP_MS = 30 * 1000; // a longer pause between two edits is not counted as active typing
const KEEP_DAYS = 400; // enough for a long streak; a day is about 150 bytes
const FIELDS = ['sessions', 'finished', 'stopped', 'steps', 'skippedSteps', 'chars', 'lines', 'mistakes', 'activeSeconds'];

class StatsTracker {
  constructor(agent, at) {
    this.agent = agent;
    this.startedAt = at;
    this.lastInputAt = null;
    this.activeMs = 0;
    this.result = null;
    this.counts = { steps: 0, skippedSteps: 0, chars: 0, lines: 0, mistakes: 0 };
  }

  /** An edit by the user in the current step. */
  input(at) {
    if (this.result) return;
    if (this.lastInputAt != null && at - this.lastInputAt <= IDLE_GAP_MS) this.activeMs += at - this.lastInputAt;
    this.lastInputAt = at;
  }

  /** The user went wrong (counted once per mistake, not per key). */
  mistake() {
    if (!this.result) this.counts.mistakes++;
  }

  /** A step was completed or skipped; credit comes from stepCredit(). */
  step({ skipped, chars, lines }) {
    if (this.result) return;
    this.counts.steps++;
    if (skipped) this.counts.skippedSteps++;
    this.counts.chars += chars;
    this.counts.lines += lines;
  }

  /** Ends the session ("finished" or "stopped") and returns its summary; later calls return the same summary. */
  end(outcome, at) {
    if (!this.result) {
      this.result = {
        agent: this.agent,
        outcome,
        ...this.counts,
        activeSeconds: Math.floor(this.activeMs / 1000),
        seconds: Math.floor((at - this.startedAt) / 1000),
      };
    }
    return this.result;
  }
}

/**
 * What the user typed themselves in a step. A typed step earns all of its code; a skipped one only what was
 * typed correctly before skipping (up to errorAt). Whitespace is not counted. Other kinds earn nothing.
 * `accepted`: the non-whitespace characters Tab filled in; they are not typed, and the lines shrink in proportion.
 */
function stepCredit(kind, code, typed, errorAt, skipped, accepted = 0) {
  if (kind !== 'type') return { chars: 0, lines: 0 };
  const good = skipped ? (typed || '').slice(0, errorAt != null ? errorAt : undefined) : code;
  const chars = stripWs(good).length;
  const lines = skipped ? 0 : code.split('\n').filter((l) => l.trim()).length;
  const own = Math.max(0, chars - accepted);
  return { chars: own, lines: own === chars ? lines : Math.floor((lines * own) / chars) };
}

/* ------------------------------------------------------------------ */
/* Daily records                                                        */
/* ------------------------------------------------------------------ */

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const count = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
const emptyDay = () => ({ ...Object.fromEntries(FIELDS.map((f) => [f, 0])), agents: {} });
const emptyStats = () => ({ version: VERSION, days: {} });

/** "YYYY-MM-DD" of a local time. */
function localDay(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
}

/** The day `n` days after `day` (negative: before). Calendar arithmetic only, no time zones involved. */
function addDays(day, n) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

function cleanDay(raw) {
  const day = emptyDay();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return day;
  for (const f of FIELDS) day[f] = count(raw[f]);
  if (raw.agents && typeof raw.agents === 'object' && !Array.isArray(raw.agents)) {
    for (const [name, n] of Object.entries(raw.agents)) if (count(n)) day.agents[name] = count(n);
  }
  return day;
}

const statsError = (message, code) => Object.assign(new Error(message), { code });

/** Reads the file's text; throws (code EBADSTATS / ENEWERSTATS) on anything that would lose data if overwritten. */
function parseStats(text) {
  let raw;
  try { raw = JSON.parse(text); } catch (_) { raw = null; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw statsError('The stats file is not valid.', 'EBADSTATS');
  if (typeof raw.version === 'number' && raw.version > VERSION) throw statsError('The stats file was written by a newer version of Ghost Coder.', 'ENEWERSTATS');
  const data = emptyStats();
  if (raw.days && typeof raw.days === 'object' && !Array.isArray(raw.days)) {
    for (const [day, rec] of Object.entries(raw.days)) if (DAY_RE.test(day)) data.days[day] = cleanDay(rec);
  }
  return data;
}

function addSession(data, day, summary) {
  const rec = data.days[day] || (data.days[day] = emptyDay());
  rec.sessions++;
  if (summary.outcome === 'finished') rec.finished++;
  else rec.stopped++;
  for (const f of ['steps', 'skippedSteps', 'chars', 'lines', 'mistakes', 'activeSeconds']) rec[f] += summary[f];
  rec.agents[summary.agent] = (rec.agents[summary.agent] || 0) + 1;
  return data;
}

/** Drops days before the last `keepDays` days (today included). Days after today are kept. */
function prune(data, today, keepDays = KEEP_DAYS) {
  const first = addDays(today, -(keepDays - 1));
  for (const day of Object.keys(data.days)) if (day < first) delete data.days[day];
  return data;
}

/** Consecutive days with typed code, ending today (or yesterday, while today has nothing yet). */
function streak(data, today) {
  const active = (day) => !!(data.days[day] && data.days[day].chars > 0);
  let day = active(today) ? today : addDays(today, -1);
  let n = 0;
  while (active(day)) { n++; day = addDays(day, -1); }
  return n;
}

/** Sums of the last `span` days (today included); accuracy = chars / (chars + mistakes), in %. */
function totals(data, today, span) {
  const sum = emptyDay();
  for (let i = 0; i < span; i++) {
    const rec = data.days[addDays(today, -i)];
    if (!rec) continue;
    for (const f of FIELDS) sum[f] += rec[f];
    for (const [name, n] of Object.entries(rec.agents)) sum.agents[name] = (sum.agents[name] || 0) + n;
  }
  const all = sum.chars + sum.mistakes;
  sum.accuracy = all ? Math.floor((sum.chars * 100) / all + 0.5) : null;
  return sum;
}

/** Per-day summary for the last `span` days (oldest first, today last) for the panel sparkline. */
function dailySeries(data, today, span = 7) {
  const out = [];
  for (let i = span - 1; i >= 0; i--) {
    const day = addDays(today, -i);
    const rec = data.days[day];
    const chars = rec ? rec.chars : 0;
    const mistakes = rec ? rec.mistakes : 0;
    const all = chars + mistakes;
    out.push({ day, chars, accuracy: all ? Math.floor((chars * 100) / all + 0.5) : null });
  }
  return out;
}

/** The panel's "stats" message (shared/panel/PROTOCOL.md). */
function statsMessage(data, today) {
  return { type: 'stats', today: totals(data, today, 1), week: totals(data, today, 7), daily: dailySeries(data, today, 7), streak: streak(data, today) };
}

/* ------------------------------------------------------------------ */
/* The file                                                             */
/* ------------------------------------------------------------------ */

const statsFile = () => path.join(process.env.GHOST_CODER_HOME || path.join(os.homedir(), '.ghost-coder'), 'stats.json');
const LOCK_STALE_MS = 10 * 1000;
const LOCK_WAIT_MS = 3000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Both editors (and every window) write the same file: an exclusive lock file guards read-modify-write. */
async function withLock(file, fn) {
  const lock = `${file}.lock`;
  const until = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      const h = await fs.promises.open(lock, 'wx');
      await h.close();
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      try {
        // A writer that crashed leaves its lock behind.
        if (Date.now() - (await fs.promises.stat(lock)).mtimeMs > LOCK_STALE_MS) await fs.promises.unlink(lock);
      } catch (_) { /* gone meanwhile */ }
      if (Date.now() > until) throw new Error('The stats file is locked by another window.');
      await sleep(50);
    }
  }
  try {
    return await fn();
  } finally {
    await fs.promises.unlink(lock).catch(() => {});
  }
}

async function loadStats(file = statsFile()) {
  let text;
  try {
    text = await fs.promises.readFile(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return emptyStats();
    throw err;
  }
  return parseStats(text);
}

/** Puts tmp in the file's place. Windows refuses while somebody reads the file (they don't take the lock), so retry briefly. */
async function replaceFile(tmp, file) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fs.promises.rename(tmp, file);
    } catch (err) {
      if (attempt < 5 && ['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) {
        await new Promise((r) => setTimeout(r, 50));
        continue;
      }
      await fs.promises.unlink(tmp).catch(() => {});
      throw err;
    }
  }
}

/**
 * Adds a finished/stopped session to today's record. An unreadable file is moved aside
 * (stats.json.corrupt-<time>, returned as movedAside) and a new one started; a file from a newer version
 * is left alone (throws).
 */
async function recordSession(summary, { file = statsFile(), now = new Date() } = {}) {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  return withLock(file, async () => {
    let data;
    let movedAside = null;
    try {
      data = await loadStats(file);
    } catch (err) {
      if (err.code !== 'EBADSTATS') throw err;
      movedAside = `${file}.corrupt-${now.getTime()}`;
      await fs.promises.rename(file, movedAside);
      data = emptyStats();
    }
    const today = localDay(now);
    prune(addSession(data, today, summary), today);
    const days = Object.fromEntries(Object.keys(data.days).sort().map((d) => [d, data.days[d]]));
    const tmp = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    await fs.promises.writeFile(tmp, JSON.stringify({ version: VERSION, days }, null, 1));
    await replaceFile(tmp, file);
    return { data, movedAside };
  });
}

module.exports = {
  StatsTracker, stepCredit, parseStats, addSession, prune, streak, totals, statsMessage, addDays, localDay,
  loadStats, recordSession, statsFile, emptyStats, withLock, replaceFile,
};
