'use strict';

// Plan limits of the connected coding agents: the panel's "usage" message (shared/panel/PROTOCOL.md).
//  - Claude Code: the text of `claude -p /usage` (a slash command: no model call, no tokens; takes a few seconds).
//  - Codex: the last rate_limits event in its newest session log (~/.codex/sessions/YYYY/MM/DD/*.jsonl).
//  - Antigravity CLI and Antigravity: `agy -p /usage --output-format json` (also a slash command without a model call);
//    one Google account, so it runs once for both. Its limits are per model group.
//  - Gemini CLI: nothing readable, shown as unavailable.
// The parsers are shared with the Visual Studio extension (shared/testcases/usage.json).

const fs = require('fs');
const os = require('os');
const path = require('path');

const CLAUDE_ARGS = ['-p', '/usage', '--output-format', 'text', '--no-session-persistence'];
const AGY_ARGS = ['-p', '/usage', '--output-format', 'json'];
const CODEX_TAIL_BYTES = 512 * 1024; // rate limits come with every turn: the end of the log is enough
const CODEX_RECENT_DAYS = 3; // day folders to look through for the newest log

const clampPct = (n) => Math.min(100, Math.max(0, n));

/** `claude -p /usage` text -> { session, week } (each { used, resets } or null), or null when it shows no limits. */
function parseClaudeUsage(text) {
  const line = (re) => {
    const m = re.exec(String(text).replace(/\r\n/g, '\n'));
    if (!m) return null;
    const resets = m[2] ? m[2].replace(/\s*\([^)]*\)\s*$/, '').trim() : null;
    return { used: clampPct(parseFloat(m[1])), resets: resets || null };
  };
  const session = line(/^Current session:\s*(\d+(?:\.\d+)?)%\s*used(?:\s*·\s*resets\s+(.+?))?\s*$/m);
  const week = line(/^Current week \(all models\):\s*(\d+(?:\.\d+)?)%\s*used(?:\s*·\s*resets\s+(.+?))?\s*$/m);
  return session || week ? { session, week } : null;
}

/**
 * Lines of a Codex session log -> { session, week } (each { used, resetsAt } or null), or null without limits.
 * Windows up to a day long are the session window, longer ones the week; a window past its reset time is empty.
 */
function codexUsage(lines, nowSec) {
  let limits = null;
  for (const l of lines) {
    if (!l.includes('"rate_limits"')) continue;
    try {
      const rl = JSON.parse(l).payload.rate_limits;
      if (rl && (rl.primary || rl.secondary)) limits = rl;
    } catch (_) { /* a half-written or foreign line */ }
  }
  if (!limits) return null;
  const out = { session: null, week: null };
  for (const w of [limits.primary, limits.secondary]) {
    if (!w || typeof w.used_percent !== 'number') continue;
    const passed = typeof w.resets_at === 'number' && w.resets_at <= nowSec;
    const value = passed
      ? { used: 0, resetsAt: null }
      : { used: clampPct(w.used_percent), resetsAt: typeof w.resets_at === 'number' ? w.resets_at * 1000 : null };
    out[w.window_minutes > 24 * 60 ? 'week' : 'session'] = value;
  }
  return out.session || out.week ? out : null;
}

/**
 * `agy -p /usage --output-format json` output -> { session: null, week: null, groups: [{ name, session, week }] }
 * (each window { used, resetsAt } or null), or null without limits. A "weekly" bucket is the week, any other the
 * session; a window past its reset time is empty.
 */
function parseAgyUsage(text, nowMs) {
  let data = null;
  for (const line of String(text).split('\n')) {
    if (!line.trim().startsWith('{')) continue;
    try {
      const out = JSON.parse(line);
      if (out && out.command && out.command.name === 'usage' && out.command.data) data = out.command.data;
    } catch (_) { /* a log line, not the result */ }
  }
  const groups = [];
  for (const g of data && Array.isArray(data.groups) ? data.groups : []) {
    const group = { name: g && typeof g.name === 'string' ? g.name : '', session: null, week: null };
    for (const b of g && Array.isArray(g.buckets) ? g.buckets : []) {
      if (!b || typeof b.remaining_fraction !== 'number') continue;
      const resetsAt = typeof b.reset_time === 'string' ? Date.parse(b.reset_time) : NaN;
      const passed = !Number.isNaN(resetsAt) && resetsAt <= nowMs;
      const used = Math.round((1 - Math.min(1, Math.max(0, b.remaining_fraction))) * 1000) / 10;
      group[b.window === 'weekly' ? 'week' : 'session'] = passed
        ? { used: 0, resetsAt: null }
        : { used, resetsAt: Number.isNaN(resetsAt) ? null : resetsAt };
    }
    if (group.session || group.week) groups.push(group);
  }
  return groups.length ? { session: null, week: null, groups } : null;
}

/** The most recently written Codex session log, or null. */
function newestCodexLog(home) {
  const root = path.join(home, '.codex', 'sessions');
  const subdirs = (dir) => {
    try {
      return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort().reverse();
    } catch (_) { return []; }
  };
  const days = [];
  for (const y of subdirs(root)) {
    for (const m of subdirs(path.join(root, y))) {
      for (const d of subdirs(path.join(root, y, m))) {
        days.push(path.join(root, y, m, d));
        if (days.length >= CODEX_RECENT_DAYS) break;
      }
      if (days.length >= CODEX_RECENT_DAYS) break;
    }
    if (days.length >= CODEX_RECENT_DAYS) break;
  }
  let best = null;
  for (const dir of days) {
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')); } catch (_) { continue; }
    for (const f of files) {
      try {
        const t = fs.statSync(path.join(dir, f)).mtimeMs;
        if (!best || t > best.t) best = { file: path.join(dir, f), t };
      } catch (_) { /* gone meanwhile */ }
    }
  }
  return best && best.file;
}

function readTailLines(file, bytes) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString('utf8').split('\n');
    if (start > 0) lines.shift(); // cut in the middle
    return lines;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * One agent's entry of the usage message.
 * @param agent  { id, name } from the agents list
 * @param opts   { home, cli: { find, run } (agents.js), now: ms }
 */
async function agentUsage(agent, opts) {
  const base = { id: agent.id, name: agent.name };
  try {
    if (agent.id === 'agy' || agent.id === 'antigravity') {
      const agy = opts.cli.find('agy');
      if (!agy) return { ...base, unavailable: true }; // the IDE alone has no command to ask
      if (!opts.agyRun) opts.agyRun = opts.cli.run(agy, AGY_ARGS); // shared by both entries of one message
      const r = await opts.agyRun;
      const u = r.code === 0 ? parseAgyUsage(r.output, opts.now) : null;
      return u ? { ...base, ...u } : { ...base, unavailable: true };
    }
    if (agent.id === 'claude') {
      const claude = opts.cli.find('claude');
      if (!claude) return { ...base, error: 'The claude command was not found.' };
      const r = await opts.cli.run(claude, CLAUDE_ARGS);
      const u = r.code === 0 ? parseClaudeUsage(r.output) : null;
      return u ? { ...base, ...u } : { ...base, unavailable: true };
    }
    if (agent.id === 'codex') {
      const log = newestCodexLog(opts.home);
      const u = log ? codexUsage(readTailLines(log, CODEX_TAIL_BYTES), opts.now / 1000) : null;
      return u ? { ...base, ...u } : { ...base, unavailable: true };
    }
  } catch (err) {
    return { ...base, error: err.message || String(err) };
  }
  return { ...base, unavailable: true };
}

/**
 * The usage message for these agents. `first`: the running plan's agent as the bridge named it ("Claude Code",
 * "codex-mcp-client", ...); the agent whose id it contains goes on top. `order`: agent ids in the order the user
 * connected them; they follow in that order.
 */
async function usageMessage(agents, opts) {
  const o = { home: os.homedir(), now: Date.now(), ...opts };
  const list = await Promise.all(agents.map((a) => agentUsage(a, o)));
  const first = typeof o.first === 'string' ? o.first.toLowerCase() : '';
  // The running plan's agent on top, then the agents in the order the user connected them (the first one stays put).
  const order = Array.isArray(o.order) ? o.order : [];
  const rank = (a) => (order.includes(a.id) ? order.indexOf(a.id) : order.length);
  list.sort((a, b) => (first ? first.includes(b.id) - first.includes(a.id) : 0) || rank(a) - rank(b));
  return { type: 'usage', agents: list };
}

module.exports = { parseClaudeUsage, codexUsage, parseAgyUsage, newestCodexLog, usageMessage, CLAUDE_ARGS, AGY_ARGS };
