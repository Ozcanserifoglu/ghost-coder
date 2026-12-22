'use strict';

// Tests for src/git.js: scoped git inspection and confirmed plan file reset for Replay ("Again").
// Runs against an isolated temp git repo and verifies strict path containment and that unrelated files are never touched.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { safeRelPath, inspectPlanGitStatus, resetPlanFiles } = require('../src/git');

function git(cwd, args) {
  execFileSync('git', args, { cwd, stdio: 'pipe' });
}

(async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ghost-coder-git-'));
  try {
    // 1. Path traversal rejection
    assert.strictEqual(safeRelPath(base, '../escape.txt'), null, 'rejects parent traversal');
    assert.strictEqual(safeRelPath(base, ''), null, 'rejects empty path');
    assert.strictEqual(safeRelPath(base, 'sub/app.js'), 'sub/app.js', 'accepts inside-root path');

    // 2. Non-git folder returns canReset: false
    const nonGit = path.join(base, 'plain');
    fs.mkdirSync(nonGit);
    fs.writeFileSync(path.join(nonGit, 'a.js'), 'const a = 1;\n');
    const plainStatus = await inspectPlanGitStatus(nonGit, [{ kind: 'type', file: 'a.js' }]);
    assert.strictEqual(plainStatus.isGitRepo, false);
    assert.strictEqual(plainStatus.canReset, false);

    // 3. Real git repo: tracked modification + untracked create_file + unrelated untracked file
    const repo = path.join(base, 'repo');
    fs.mkdirSync(repo);
    git(repo, ['init']);
    git(repo, ['config', 'core.autocrlf', 'false']);
    git(repo, ['config', 'user.email', 'test@example.com']);
    git(repo, ['config', 'user.name', 'Test']);

    fs.writeFileSync(path.join(repo, 'app.js'), 'const x = 1;\n');
    fs.writeFileSync(path.join(repo, 'other.js'), 'const y = 2;\n');
    git(repo, ['add', 'app.js', 'other.js']);
    git(repo, ['commit', '-m', 'init']);

    // Simulate a completed plan: modified app.js, created new.js, plus user has an unrelated dirty file & untracked note.txt
    fs.writeFileSync(path.join(repo, 'app.js'), 'const x = 999;\n');
    fs.writeFileSync(path.join(repo, 'other.js'), 'const y = 888;\n');
    fs.writeFileSync(path.join(repo, 'new.js'), 'export const created = true;\n');
    fs.writeFileSync(path.join(repo, 'note.txt'), 'do not touch me\n');

    const steps = [
      { kind: 'type', file: 'app.js' },
      { kind: 'create_file', file: 'new.js' },
      { kind: 'type', file: '../escape.txt' }, // malicious path must be ignored
    ];

    const status = await inspectPlanGitStatus(repo, steps);
    assert.strictEqual(status.isGitRepo, true);
    assert.strictEqual(status.canReset, true);
    assert.deepStrictEqual(status.trackedChanged, ['app.js'], 'only plan tracked files listed');
    assert.deepStrictEqual(status.untrackedCreated, ['new.js'], 'only plan create_file untracked files listed');

    // Without the copies nothing is reset.
    fs.writeFileSync(path.join(base, 'blocked'), 'a file where the folder should be');
    const refused = await resetPlanFiles(repo, status, path.join(base, 'blocked'));
    assert.strictEqual(refused.ok, false);
    assert.ok(/backup failed/.test(refused.error), refused.error);
    assert.strictEqual(fs.readFileSync(path.join(repo, 'app.js'), 'utf8'), 'const x = 999;\n', 'nothing reset without a backup');

    process.env.GHOST_CODER_HOME = path.join(base, 'home');
    const res = await resetPlanFiles(repo, status);
    assert.ok(res.backupDir.startsWith(path.join(base, 'home', 'backups')), res.backupDir);
    assert.strictEqual(fs.readFileSync(path.join(res.backupDir, 'app.js'), 'utf8'), 'const x = 999;\n', 'the changes are kept as a copy');
    assert.strictEqual(fs.readFileSync(path.join(res.backupDir, 'new.js'), 'utf8'), 'export const created = true;\n');
    assert.strictEqual(res.ok, true);
    assert.strictEqual(fs.readFileSync(path.join(repo, 'app.js'), 'utf8'), 'const x = 1;\n', 'app.js reverted');
    assert.strictEqual(fs.existsSync(path.join(repo, 'new.js')), false, 'new.js removed');
    assert.strictEqual(fs.readFileSync(path.join(repo, 'other.js'), 'utf8'), 'const y = 888;\n', 'unrelated tracked file untouched');
    assert.strictEqual(fs.readFileSync(path.join(repo, 'note.txt'), 'utf8'), 'do not touch me\n', 'unrelated untracked file untouched');

    console.log('Replay git helper tests passed ✓');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
