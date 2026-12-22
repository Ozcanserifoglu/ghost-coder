'use strict';

// Safe git inspection and scoped file reset for replaying recent plans ("Again").
// Never uses a shell; strictly validates every path stays inside the project root and only
// touches files explicitly referenced by the plan.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const GIT_TIMEOUT_MS = 8000;

function runGit(root, args) {
  return new Promise((resolve) => {
    execFile('git', args, { cwd: root, timeout: GIT_TIMEOUT_MS, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err ? err.code : 0, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

/** Resolves a plan step path inside `root`, returning a POSIX relative path or null if it escapes `root`. */
function safeRelPath(root, file) {
  if (!root || typeof file !== 'string' || !file.trim()) return null;
  const resolvedRoot = path.resolve(root);
  const resolvedFile = path.resolve(resolvedRoot, file);
  const cmpRoot = process.platform === 'win32' ? resolvedRoot.toLowerCase() : resolvedRoot;
  const cmpFile = process.platform === 'win32' ? resolvedFile.toLowerCase() : resolvedFile;
  if (cmpFile === cmpRoot || !cmpFile.startsWith(cmpRoot + path.sep)) return null;
  return path.relative(resolvedRoot, resolvedFile).replace(/\\/g, '/');
}

/** Collects safe relative paths referenced by `steps`, plus the subset created by `create_file` steps. */
function planPaths(root, steps) {
  const all = new Set();
  const created = new Set();
  for (const s of Array.isArray(steps) ? steps : []) {
    if (!s || typeof s !== 'object') continue;
    const rel = safeRelPath(root, s.file);
    if (!rel) continue;
    all.add(rel);
    if (s.kind === 'create_file') created.add(rel.toLowerCase());
  }
  return { all: [...all], created };
}

/**
 * Inspects git status for only the files touched by `steps`.
 * Returns { isGitRepo, trackedChanged, untrackedCreated, canReset }.
 */
async function inspectPlanGitStatus(root, steps) {
  const empty = { isGitRepo: false, trackedChanged: [], untrackedCreated: [], canReset: false };
  if (!root || !fs.existsSync(root)) return empty;
  const { all, created } = planPaths(root, steps);
  if (!all.length) return empty;

  const probe = await runGit(root, ['rev-parse', '--is-inside-work-tree']);
  if (!probe.ok || probe.stdout.trim() !== 'true') return empty;

  const st = await runGit(root, ['status', '--porcelain', '-z', '--', ...all]);
  if (!st.ok) return { isGitRepo: true, trackedChanged: [], untrackedCreated: [], canReset: false };

  const trackedChanged = [];
  const untrackedCreated = [];
  const tokens = st.stdout.split('\0').filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i];
    if (entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    const file = entry.slice(3).replace(/\\/g, '/');
    // Rename/copy entries carry an extra NUL-terminated source path; skip it.
    if (xy[0] === 'R' || xy[0] === 'C') i++;
    const rel = safeRelPath(root, file);
    if (!rel) continue;
    if (xy === '??') {
      if (created.has(rel.toLowerCase())) untrackedCreated.push(rel);
    } else {
      trackedChanged.push(rel);
    }
  }

  return {
    isGitRepo: true,
    trackedChanged,
    untrackedCreated,
    canReset: trackedChanged.length > 0 || untrackedCreated.length > 0,
  };
}

/** A new folder for the copies of one reset: ~/.ghost-coder/backups/<time>. */
const newBackupDir = () => path.join(process.env.GHOST_CODER_HOME || path.join(os.homedir(), '.ghost-coder'), 'backups',
  new Date().toISOString().replace(/[:.]/g, '-'));

/**
 * Reverts only the tracked files and deletes only the untracked `create_file` files reported by inspectPlanGitStatus.
 * git can't tell the plan's changes from the ones the user made in the same files before it, so every file is copied
 * to `backupDir` first; without the copies nothing is reset. Call ONLY after explicit user confirmation.
 */
async function resetPlanFiles(root, status, backupDir = newBackupDir()) {
  if (!root || !status || !status.canReset) return { ok: false, error: 'Nothing to reset.' };

  const tracked = (status.trackedChanged || []).map((f) => safeRelPath(root, f)).filter(Boolean);
  const untracked = (status.untrackedCreated || []).map((f) => safeRelPath(root, f)).filter(Boolean);

  const resolvedRoot = path.resolve(root);
  try {
    for (const rel of [...tracked, ...untracked]) {
      const abs = path.resolve(resolvedRoot, rel);
      const st = await fs.promises.lstat(abs).catch((err) => { if (err.code === 'ENOENT') return null; throw err; });
      if (!st || !st.isFile()) continue; // deleted: git has it
      const copy = path.join(backupDir, rel);
      await fs.promises.mkdir(path.dirname(copy), { recursive: true });
      await fs.promises.copyFile(abs, copy);
    }
  } catch (err) {
    return { ok: false, error: `the backup failed: ${err.message}` };
  }

  if (tracked.length) {
    let res = await runGit(root, ['checkout', 'HEAD', '--', ...tracked]);
    if (!res.ok) res = await runGit(root, ['checkout', '--', ...tracked]);
    if (!res.ok) return { ok: false, error: (res.stderr || 'git checkout failed').trim() };
  }

  for (const rel of untracked) {
    const abs = path.resolve(resolvedRoot, rel);
    const st = await fs.promises.lstat(abs).catch(() => null);
    if (st && st.isFile()) await fs.promises.unlink(abs);
  }

  return { ok: true, backupDir };
}

module.exports = { safeRelPath, inspectPlanGitStatus, resetPlanFiles, newBackupDir };
