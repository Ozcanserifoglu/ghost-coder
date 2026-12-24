'use strict';
// The stats file: several windows writing at once, a corrupt file, a file from a newer version, a stale lock.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { recordSession, loadStats } = require('../src/stats');

const summary = (chars) => ({ agent: 'api', outcome: 'finished', steps: 1, skippedSteps: 0, chars, lines: 1, mistakes: 0, activeSeconds: 2, seconds: 3 });
const now = new Date(2026, 9, 21, 12, 0, 0);

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-stats-'));
  const file = path.join(dir, 'sub', 'stats.json');

  // Missing file and folder: created.
  let r = await recordSession(summary(10), { file, now });
  assert.strictEqual(r.movedAside, null);
  assert.strictEqual(r.data.days['2026-10-21'].chars, 10);

  // Ten windows finishing at the same time: no session is lost.
  await Promise.all(Array.from({ length: 10 }, () => recordSession(summary(1), { file, now })));
  let data = await loadStats(file);
  assert.strictEqual(data.days['2026-10-21'].sessions, 11);
  assert.strictEqual(data.days['2026-10-21'].chars, 20);
  assert.ok(!fs.existsSync(`${file}.lock`), 'lock removed');
  assert.deepStrictEqual(fs.readdirSync(path.dirname(file)).filter((f) => f.endsWith('.tmp')), [], 'no temp files left');

  // A lock left behind by a crashed writer is taken over once stale.
  fs.writeFileSync(`${file}.lock`, '');
  const old = new Date(Date.now() - 60 * 1000);
  fs.utimesSync(`${file}.lock`, old, old);
  await recordSession(summary(1), { file, now });
  assert.strictEqual((await loadStats(file)).days['2026-10-21'].sessions, 12);

  // A fresh lock held by another window: give up after waiting instead of writing anyway.
  fs.writeFileSync(`${file}.lock`, '');
  await assert.rejects(recordSession(summary(1), { file, now }), /locked/);
  fs.unlinkSync(`${file}.lock`);

  // Somebody reads the file at that moment (Windows doesn't replace an open file): it is written a little later.
  const reader = fs.openSync(file, 'r');
  setTimeout(() => fs.closeSync(reader), 90);
  await recordSession(summary(1), { file, now });
  assert.strictEqual((await loadStats(file)).days['2026-10-21'].sessions, 13);
  assert.deepStrictEqual(fs.readdirSync(path.dirname(file)).filter((f) => f.endsWith('.tmp')), []);

  // Corrupt file: kept aside, a new file is started.
  fs.writeFileSync(file, '{"version":1,"days":');
  r = await recordSession(summary(5), { file, now });
  assert.ok(r.movedAside && fs.readFileSync(r.movedAside, 'utf8') === '{"version":1,"days":', 'corrupt file kept');
  assert.strictEqual((await loadStats(file)).days['2026-10-21'].sessions, 1);

  // Newer version: never overwritten.
  const newer = '{"version":2,"days":{}}';
  fs.writeFileSync(file, newer);
  await assert.rejects(recordSession(summary(1), { file, now }), /newer version/);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), newer);

  fs.rmSync(dir, { recursive: true, force: true });
  console.log('Stats file test passed ✓');
})().catch((err) => { console.error(err); process.exit(1); });
