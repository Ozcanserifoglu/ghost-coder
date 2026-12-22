'use strict';

// Two windows share the editor settings (src/overrides.js): only the last running session puts them back.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { claim, release, alive } = require('../src/overrides');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-over-'));
  const file = path.join(dir, 'storage', 'saved.json');
  let settings = { tab: 'mine' };
  const read = () => ({ ...settings });
  const apply = async () => { settings = { tab: 'off' }; };
  const restore = async (saved) => { settings = { ...saved }; };
  const other = process.ppid; // a process that runs for as long as this test
  try {
    await release(file, restore); // nothing saved: nothing to do
    assert.strictEqual(settings.tab, 'mine');

    await claim(file, read, apply);
    assert.strictEqual(settings.tab, 'off');
    await claim(file, read, apply, other); // the second window must not save "off" as the user's value
    await release(file, restore);
    assert.strictEqual(settings.tab, 'off', 'the other window still types');
    await release(file, restore, 999999999); // a third window that only opens
    assert.strictEqual(settings.tab, 'off', 'opening a window changes nothing');
    await release(file, restore, other);
    assert.strictEqual(settings.tab, 'mine', 'the last one restores');
    assert.ok(!fs.existsSync(file));

    // A window that crashed does not block it.
    await claim(file, read, apply, 999999999);
    await release(file, restore);
    assert.strictEqual(settings.tab, 'mine', 'the owner is gone');

    assert.ok(alive({ pid: process.pid, at: Date.now() }));
    assert.ok(!alive({ pid: process.pid, at: Date.now() - 13 * 3600 * 1000 }), 'too old: the id was reused');
    assert.ok(!alive({ pid: 'x' }) && !alive(null));

    // A damaged file never stops a session.
    fs.writeFileSync(file, '{ half');
    await claim(file, read, apply);
    await release(file, restore);
    assert.strictEqual(settings.tab, 'mine');
    console.log('Shared settings tests passed ✓');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((err) => { console.error(err); process.exit(1); });
