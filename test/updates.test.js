'use strict';

const assert = require('assert');
const crypto = require('crypto');
const {
  normalizeVersion,
  compareVersions,
  isReleaseUrl,
  isAssetUrl,
  pickVsix,
  checkForUpdates,
  installUpdate,
  RELEASES_PAGE,
} = require('../src/updates');

assert.strictEqual(normalizeVersion('v1.2.3'), '1.2.3');
assert.strictEqual(normalizeVersion('1.2'), '1.2');
assert.strictEqual(normalizeVersion('nope'), null);
assert.strictEqual(normalizeVersion(''), null);

assert.strictEqual(compareVersions('1.2.3', '1.2.3'), 0);
assert.strictEqual(compareVersions('1.3.0', '1.2.9'), 1);
assert.strictEqual(compareVersions('1.2', '1.2.1'), -1);

assert.strictEqual(isReleaseUrl('https://github.com/Ozcanserifoglu/ghost-coder/releases/tag/v1.0.0'), true);
assert.strictEqual(isReleaseUrl('https://evil.example/Ozcanserifoglu/ghost-coder/releases'), false);
assert.strictEqual(isReleaseUrl('http://github.com/Ozcanserifoglu/ghost-coder/releases'), false);

assert.strictEqual(isAssetUrl('https://github.com/Ozcanserifoglu/ghost-coder/releases/download/v0.2.0/ghost-coder-0.2.0.vsix'), true);
assert.strictEqual(isAssetUrl('https://github.com/Ozcanserifoglu/ghost-coder/releases/tag/v0.2.0'), false);

const pad = Buffer.alloc(120, 1);
const sha = crypto.createHash('sha256').update(pad).digest('hex');
const release = {
  tag_name: 'v0.2.0',
  html_url: 'https://github.com/Ozcanserifoglu/ghost-coder/releases/tag/v0.2.0',
  assets: [
    {
      name: 'ghost-coder-0.2.0.vsix',
      digest: `sha256:${sha}`,
      browser_download_url: 'https://github.com/Ozcanserifoglu/ghost-coder/releases/download/v0.2.0/ghost-coder-0.2.0.vsix',
    },
    {
      name: 'GhostCoder-VS2026-0.2.0.vsix',
      browser_download_url: 'https://github.com/Ozcanserifoglu/ghost-coder/releases/download/v0.2.0/GhostCoder-VS2026-0.2.0.vsix',
    },
  ],
};
assert.ok(pickVsix(release, 'vscode').url.includes('ghost-coder-0.2.0.vsix'));
assert.strictEqual(pickVsix(release, 'vscode').sha256, sha);
assert.ok(pickVsix(release, 'vs2026').url.includes('GhostCoder-VS2026-0.2.0.vsix'));
assert.strictEqual(pickVsix(release, 'vs2026').sha256, null, 'a release without a digest');

(async () => {
  const available = await checkForUpdates('0.1.0', {
    fetchImpl: async () => ({ ok: true, json: async () => release }),
  });
  assert.strictEqual(available.status, 'available');
  assert.strictEqual(available.latest, '0.2.0');
  assert.ok(available.vsixUrl.includes('ghost-coder-0.2.0.vsix'));
  assert.strictEqual(available.sha256, sha);

  const latest = await checkForUpdates('0.2.0', {
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ tag_name: 'v0.2.0', html_url: RELEASES_PAGE, assets: [] }),
    }),
  });
  assert.strictEqual(latest.status, 'latest');

  const failed = await checkForUpdates('0.1.0', {
    fetchImpl: async () => ({ ok: false, status: 503 }),
  });
  assert.strictEqual(failed.status, 'error');
  assert.ok(/503/.test(failed.message));

  const unknown = await checkForUpdates(null, { fetchImpl: async () => ({ ok: true, json: async () => ({}) }) });
  assert.strictEqual(unknown.status, 'error');

  let installed = null;
  const io = {
    fetchImpl: async () => ({ ok: true, arrayBuffer: async () => pad }),
    install: async (file) => { installed = file; },
  };
  const url = release.assets[0].browser_download_url;
  await assert.rejects(installUpdate(url, null, io), /no checksum/, 'nothing to check it against');
  await assert.rejects(installUpdate(url, '0'.repeat(64), io), /does not match/, 'another file than the released one');
  assert.strictEqual(installed, null, 'neither was installed');
  await installUpdate(url, sha, io);
  assert.ok(installed && installed.endsWith('.vsix'));

  console.log('updates.test.js: ok');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
