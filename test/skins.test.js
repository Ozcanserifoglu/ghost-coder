'use strict';
// Skin listing and the shared settings file (src/skins.js), in a temporary ~/.ghost-coder.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.GHOST_CODER_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-skins-'));
const skins = require('../src/skins');
const Ghost = require('../shared/panel/ghost');

(async () => {
  const home = process.env.GHOST_CODER_HOME;

  // First use: the folder is created with the README; only built-in skins, classic first.
  const dir = await skins.ensureUserFolder();
  assert.strictEqual(dir, path.join(home, 'skins'));
  assert.ok(fs.readFileSync(path.join(dir, 'README.md'), 'utf8').includes('# Ghost skins'));
  let list = await skins.listSkins();
  assert.strictEqual(list[0].id, 'classic');
  assert.ok(list.length >= 5 && list.every((s) => !s.user && typeof s.text === 'string'));
  for (const s of list) Ghost.parseSkin(s.text); // every built-in one is valid

  // The user's own: a new one, one replacing a built-in, and files that are skipped or refused.
  fs.writeFileSync(path.join(dir, 'mine.txt'), '---\nname: Mine\n---\n');
  fs.writeFileSync(path.join(dir, 'TopHat.txt'), '---\nname: My top hat\n---\n');
  fs.writeFileSync(path.join(dir, 'bad name!.txt'), '---\nname: x\n---\n');
  fs.writeFileSync(path.join(dir, 'notes.md'), 'not a skin');
  fs.writeFileSync(path.join(dir, 'huge.txt'), 'x'.repeat(9000));
  fs.mkdirSync(path.join(dir, 'folder.txt'));
  list = await skins.listSkins();
  const ids = list.map((s) => s.id);
  assert.ok(!ids.includes('bad name!') && !ids.includes('notes') && !ids.includes('folder'), ids.join());
  assert.strictEqual(list.find((s) => s.id.toLowerCase() === 'tophat').text, '---\nname: My top hat\n---\n', 'the user file replaces the built-in one');
  assert.strictEqual(ids.filter((id) => id.toLowerCase() === 'tophat').length, 1);
  assert.deepStrictEqual(list.find((s) => s.id === 'mine'), { id: 'mine', text: '---\nname: Mine\n---\n', user: true });
  assert.match(list.find((s) => s.id === 'huge').error, /larger than/);
  assert.ok(ids.indexOf('mine') > ids.indexOf('classic'), 'own skins come after the built-in ones');

  // Settings: missing file, the default skin, merging keys, an unreadable file kept aside.
  assert.deepStrictEqual(await skins.readSettings(), {});
  assert.strictEqual(skins.selectedSkin({}), 'classic');
  assert.strictEqual(skins.selectedSkin({ skin: '../../evil' }), 'classic', 'not a valid id');
  assert.strictEqual(skins.selectedTheme({}), null, 'no theme: the panel uses its default');
  assert.strictEqual(skins.selectedTheme({ theme: 'cyberpunk' }), 'cyberpunk');
  assert.strictEqual(skins.selectedTheme({ theme: '<script>' }), null, 'not a valid id');
  assert.strictEqual(skins.selectedTheme({ theme: 3 }), null);
  await skins.writeSetting('other', 1);
  await skins.writeSetting('skin', 'mine');
  assert.deepStrictEqual(await skins.readSettings(), { other: 1, skin: 'mine' });
  fs.writeFileSync(skins.settingsFile(), '{ broken');
  assert.deepStrictEqual(await skins.readSettings(), {});
  await skins.writeSetting('skin', 'crown');
  assert.strictEqual(fs.readFileSync(`${skins.settingsFile()}.bad`, 'utf8'), '{ broken');
  assert.deepStrictEqual(await skins.readSettings(), { skin: 'crown' });
  assert.deepStrictEqual(fs.readdirSync(home).filter((f) => f.endsWith('.tmp')), []);

  fs.rmSync(home, { recursive: true, force: true });
  console.log('Skins test passed ✓');
})().catch((err) => { console.error(err); process.exit(1); });
