'use strict';

// Who turned the conflicting editor features off. The settings are global, so every window of the editor shares them:
// the user's own values are kept in one file (in the extension's global storage) together with the windows that run a
// session. Only the last of them puts the values back; a window that crashed does not count any more.
//   { "owners": [ { "pid": 123, "at": <ms> } ], "saved": { "editor.tabCompletion": null, ... } }

const fs = require('fs');
const os = require('os');
const path = require('path');
const { withLock } = require('./stats');

const MAX_AGE_MS = 12 * 60 * 60 * 1000; // no session runs this long: the process id was given to another program

/** The window still runs: its process exists and the entry is not from before a restart of the computer. */
function alive(owner, now = Date.now()) {
  if (!owner || !Number.isInteger(owner.pid) || typeof owner.at !== 'number') return false;
  if (now - owner.at > MAX_AGE_MS || owner.at < now - os.uptime() * 1000) return false;
  try {
    process.kill(owner.pid, 0); // signal 0 only asks whether it exists
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

async function load(file) {
  try {
    const data = JSON.parse(await fs.promises.readFile(file, 'utf8'));
    return {
      owners: Array.isArray(data.owners) ? data.owners : [],
      saved: data.saved && typeof data.saved === 'object' ? data.saved : null,
    };
  } catch (err) {
    if (err.code === 'ENOENT' || err instanceof SyntaxError) return { owners: [], saved: null };
    throw err;
  }
}

/**
 * This window starts a session. `read` returns the user's own values and `apply` turns the features off; both only run
 * when no other window did it already (the current values would not be the user's own).
 */
async function claim(file, read, apply, pid = process.pid) {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  await withLock(file, async () => {
    const data = await load(file);
    const first = !data.saved;
    const owners = data.owners.filter((o) => o.pid !== pid && alive(o));
    // Written before the settings change: a crash half way can still be undone.
    await fs.promises.writeFile(file, JSON.stringify({ owners: [...owners, { pid, at: Date.now() }], saved: data.saved || read() }));
    if (first) await apply();
  });
}

/** This window has no session (any more): `restore(saved)` puts the user's values back unless another window needs them off. */
async function release(file, restore, pid = process.pid) {
  if (!fs.existsSync(file)) return;
  await withLock(file, async () => {
    const data = await load(file);
    const owners = data.owners.filter((o) => o.pid !== pid && alive(o));
    if (data.saved && owners.length) {
      await fs.promises.writeFile(file, JSON.stringify({ owners, saved: data.saved }));
      return;
    }
    if (data.saved) await restore(data.saved);
    await fs.promises.unlink(file);
  });
}

module.exports = { claim, release, alive };
