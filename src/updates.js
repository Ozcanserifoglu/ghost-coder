'use strict';

// Check the GitHub Releases feed for a newer Ghost Coder build, and install the matching VSIX.

const fs = require('fs');
const os = require('os');
const path = require('path');

const RELEASES_API = 'https://api.github.com/repos/Ozcanserifoglu/ghost-coder/releases/latest';
const RELEASES_PAGE = 'https://github.com/Ozcanserifoglu/ghost-coder/releases/latest';
const RELEASE_HOST = 'github.com';
const RELEASE_PATH_PREFIX = '/Ozcanserifoglu/ghost-coder/';
const ASSET_PATH_PREFIX = '/Ozcanserifoglu/ghost-coder/releases/download/';

/** Strip a leading v and keep dotted numeric versions only. */
function normalizeVersion(v) {
  if (typeof v !== 'string') return null;
  const s = v.trim().replace(/^v/i, '');
  if (!/^\d+(\.\d+)*$/.test(s)) return null;
  return s;
}

/** Compare two normalized versions: -1 / 0 / 1. */
function compareVersions(a, b) {
  const pa = String(a).split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b).split('.').map((x) => parseInt(x, 10) || 0);
  const n = Math.max(pa.length, pb.length);
  for (let i = 0; i < n; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** Only allow opening our own GitHub release pages from the panel. */
function isReleaseUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname === RELEASE_HOST && u.pathname.startsWith(RELEASE_PATH_PREFIX);
  } catch (_) {
    return false;
  }
}

/** Only allow downloading VSIX assets from our releases. */
function isAssetUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname === RELEASE_HOST && u.pathname.startsWith(ASSET_PATH_PREFIX) && /\.vsix$/i.test(u.pathname);
  } catch (_) {
    return false;
  }
}

/** Pick the VSIX asset for this editor family from a GitHub release payload. */
function pickVsixUrl(data, flavor = 'vscode') {
  const assets = data && Array.isArray(data.assets) ? data.assets : [];
  for (const a of assets) {
    if (!a || typeof a.name !== 'string' || typeof a.browser_download_url !== 'string') continue;
    if (!isAssetUrl(a.browser_download_url)) continue;
    const name = a.name;
    if (flavor === 'vs2026') {
      if (/VS2026/i.test(name) && /\.vsix$/i.test(name)) return a.browser_download_url;
    } else if (/^ghost-coder-.*\.vsix$/i.test(name) && !/VS2026/i.test(name)) {
      return a.browser_download_url;
    }
  }
  return null;
}

function defaultFetch() {
  return typeof fetch === 'function' ? fetch.bind(globalThis) : null;
}

/**
 * Ask GitHub for the latest release and compare it to `currentVersion`.
 * Returns { status: 'latest'|'available'|'error', current, latest?, url?, vsixUrl?, message? }.
 * `flavor`: 'vscode' (default) or 'vs2026' — which VSIX asset to attach.
 */
async function checkForUpdates(currentVersion, { fetchImpl, flavor = 'vscode' } = {}) {
  const current = normalizeVersion(currentVersion);
  if (!current) return { status: 'error', current: currentVersion || null, message: 'Unknown installed version' };
  const fetchFn = fetchImpl || defaultFetch();
  if (!fetchFn) return { status: 'error', current, message: 'No network fetch available' };
  try {
    const res = await fetchFn(RELEASES_API, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'ghost-coder' },
    });
    if (!res.ok) return { status: 'error', current, message: `GitHub returned ${res.status}` };
    const data = await res.json();
    const latest = normalizeVersion(data && (data.tag_name || data.name));
    if (!latest) return { status: 'error', current, message: 'No release tag found' };
    const url = data && typeof data.html_url === 'string' && isReleaseUrl(data.html_url)
      ? data.html_url
      : RELEASES_PAGE;
    const vsixUrl = pickVsixUrl(data, flavor);
    return {
      status: compareVersions(latest, current) > 0 ? 'available' : 'latest',
      current,
      latest,
      url,
      vsixUrl: vsixUrl || undefined,
    };
  } catch (err) {
    return { status: 'error', current, message: (err && err.message) || String(err) };
  }
}

/** Download a VSIX to a temp file. Returns the absolute path. */
async function downloadVsix(vsixUrl, { fetchImpl } = {}) {
  if (!isAssetUrl(vsixUrl)) throw new Error('Refusing to download from an unexpected URL');
  const fetchFn = fetchImpl || defaultFetch();
  if (!fetchFn) throw new Error('No network fetch available');
  const res = await fetchFn(vsixUrl, {
    headers: { Accept: 'application/octet-stream', 'User-Agent': 'ghost-coder' },
    redirect: 'follow',
  });
  if (!res.ok) throw new Error(`Download failed: ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 100) throw new Error('Downloaded VSIX looks empty');
  const dest = path.join(os.tmpdir(), `ghost-coder-update-${Date.now()}.vsix`);
  await fs.promises.writeFile(dest, buf);
  return dest;
}

/**
 * Download the VSIX and hand it to `install(filePath)`.
 * `install` is the editor's "Install from VSIX" hook (injected for tests).
 */
async function installUpdate(vsixUrl, { fetchImpl, install } = {}) {
  if (typeof install !== 'function') throw new Error('No installer provided');
  const file = await downloadVsix(vsixUrl, { fetchImpl });
  try {
    await install(file);
  } finally {
    fs.promises.unlink(file).catch(() => {});
  }
  return file;
}

module.exports = {
  RELEASES_API,
  RELEASES_PAGE,
  normalizeVersion,
  compareVersions,
  isReleaseUrl,
  isAssetUrl,
  pickVsixUrl,
  checkForUpdates,
  downloadVsix,
  installUpdate,
};
