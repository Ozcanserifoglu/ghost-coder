'use strict';

// Ghost skins and the settings shared by every editor (~/.ghost-coder/settings.json).
// The host only lists the files; the panel parses them (shared/panel/ghost.js parseSkin), so the format has one
// implementation. The Visual Studio extension does the same in GhostCoder.Core/Skins.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const home = () => process.env.GHOST_CODER_HOME || path.join(os.homedir(), '.ghost-coder');
const userSkinsDir = () => path.join(home(), 'skins');
const settingsFile = () => path.join(home(), 'settings.json');
const BUILT_IN = path.join(__dirname, '..', 'shared', 'skins');

const DEFAULT_SKIN = 'classic';
const ID = /^[a-z0-9_-]{1,40}$/i;
const MAX_BYTES = 8192;
const MAX_FILES = 60;

/** Skin files of one folder: [{ id, text } | { id, error }], at most MAX_FILES, plain files only. */
async function readFolder(dir) {
  let names;
  try {
    names = await fs.promises.readdir(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const out = [];
  for (const name of names.filter((n) => /\.txt$/i.test(n)).sort()) {
    const id = name.slice(0, -4);
    if (!ID.test(id)) continue;
    if (out.length >= MAX_FILES) break;
    const file = path.join(dir, name);
    const st = await fs.promises.lstat(file).catch(() => null);
    if (!st || !st.isFile()) continue; // no links or folders
    if (st.size > MAX_BYTES) { out.push({ id, error: `larger than ${MAX_BYTES} bytes` }); continue; }
    out.push({ id, text: await fs.promises.readFile(file, 'utf8') });
  }
  return out;
}

/** Built-in skins (classic first) and the user's own; a user file with a built-in id replaces it. */
async function listSkins(builtInDir = BUILT_IN, userDir = userSkinsDir()) {
  const builtIn = (await readFolder(builtInDir)).map((s) => ({ ...s, user: false }));
  builtIn.sort((a, b) => (a.id === DEFAULT_SKIN ? -1 : b.id === DEFAULT_SKIN ? 1 : a.id.localeCompare(b.id)));
  const user = (await readFolder(userDir)).map((s) => ({ ...s, user: true }));
  const byId = new Map(builtIn.map((s) => [s.id.toLowerCase(), s]));
  const extra = [];
  for (const s of user) {
    if (byId.has(s.id.toLowerCase())) byId.set(s.id.toLowerCase(), s);
    else extra.push(s);
  }
  return [...byId.values(), ...extra];
}

/** The settings object; a missing or unreadable file reads as {} (an unreadable one is not overwritten silently). */
async function readSettings(file = settingsFile()) {
  try {
    const v = JSON.parse((await fs.promises.readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch (_) {
    return {};
  }
}

/** Sets one key, keeping the others. An unreadable file is kept as settings.json.bad first. */
async function writeSetting(key, value, file = settingsFile()) {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  let current = {};
  try {
    const raw = (await fs.promises.readFile(file, 'utf8')).replace(/^\uFEFF/, '');
    try {
      const v = JSON.parse(raw);
      if (v && typeof v === 'object' && !Array.isArray(v)) current = v;
      else throw new Error('not an object');
    } catch (_) {
      await fs.promises.writeFile(`${file}.bad`, raw);
    }
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  current[key] = value;
  const tmp = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await fs.promises.writeFile(tmp, JSON.stringify(current, null, 2));
  await fs.promises.rename(tmp, file);
}

/** The selected skin id from the settings (the default if missing or not a valid id). */
const selectedSkin = (settings) => (typeof settings.skin === 'string' && ID.test(settings.skin) ? settings.skin : DEFAULT_SKIN);

/** The panel's colour theme id from the settings, or null (missing or not a valid id): the panel picks its default. */
const selectedTheme = (settings) => (typeof settings.theme === 'string' && ID.test(settings.theme) ? settings.theme : null);

/** The hero's background scene (sky) id from the settings, or null (theme default). */
const selectedSky = (settings) => (typeof settings.sky === 'string' && ID.test(settings.sky) ? settings.sky : null);

/** The panel UI language ("en" or "tr"), defaulting to "en". */
const selectedLang = (settings) => (settings.lang === 'tr' || settings.lang === 'en' ? settings.lang : 'en');

/** Creates the user's skins folder with a short README (shared/skins/README.md) the first time. */
async function ensureUserFolder(dir = userSkinsDir()) {
  await fs.promises.mkdir(dir, { recursive: true });
  const readme = path.join(dir, 'README.md');
  if (!fs.existsSync(readme)) await fs.promises.copyFile(path.join(BUILT_IN, 'README.md'), readme).catch(() => {});
  return dir;
}

module.exports = {
  listSkins, readSettings, writeSetting, selectedSkin, selectedTheme, selectedSky, selectedLang, ensureUserFolder, userSkinsDir, settingsFile, home, ID, DEFAULT_SKIN,
};
