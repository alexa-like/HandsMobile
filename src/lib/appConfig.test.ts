import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compareSemver,
  evaluateGithubReleases,
  extractBuildNumber,
  isReleaseNewer,
  normalizeGithubRepo,
  pickAndroidApkAsset,
  resolveApiUrl,
  validateBackendUrl,
  validateProotBridgeUrl,
} from './appConfig.ts';

test('compareSemver orders versions accurately including v prefix', () => {
  assert.equal(compareSemver('v1.2.0', '1.1.9'), 1);
  assert.equal(compareSemver('1.0.0', 'v1.0.0'), 0);
  assert.equal(compareSemver('1.0.9', '1.1.0'), -1);
  assert.equal(compareSemver('2.0', '1.9.9'), 1);
  assert.equal(compareSemver('bad', '1.0.0'), 0);
});

test('normalizeGithubRepo accepts owner/repo and full github URLs and rejects invalid values', () => {
  assert.deepEqual(normalizeGithubRepo('alice/HandsMobile'), {
    valid: true,
    repo: 'alice/HandsMobile',
  });
  assert.deepEqual(normalizeGithubRepo('https://github.com/alice/HandsMobile.git'), {
    valid: true,
    repo: 'alice/HandsMobile',
  });
  assert.equal(normalizeGithubRepo('../evil').valid, false);
  assert.equal(normalizeGithubRepo('only-owner').valid, false);
  assert.equal(normalizeGithubRepo('alice/repo/extra').valid, false);
});

test('validateBackendUrl allows empty, https, and localhost http, blocking remote http and creds', () => {
  assert.equal(validateBackendUrl('').valid, true);
  assert.equal(validateBackendUrl('https://handsmobile.example.com/').normalizedUrl, 'https://handsmobile.example.com');
  assert.equal(validateBackendUrl('http://localhost:3000').valid, true);
  assert.equal(validateBackendUrl('http://example.com').valid, false);
  assert.equal(validateBackendUrl('https://user:pass@example.com').valid, false);
});

test('validateProotBridgeUrl allows loopback http and public https, blocks plain LAN http', () => {
  assert.equal(validateProotBridgeUrl('http://127.0.0.1:4141').valid, true);
  assert.equal(validateProotBridgeUrl('http://localhost:4141/').normalizedUrl, 'http://localhost:4141');
  assert.equal(validateProotBridgeUrl('https://my-phone.trycloudflare.com').valid, true);
  assert.equal(validateProotBridgeUrl('http://192.168.1.50:4141').valid, false);
  assert.equal(validateProotBridgeUrl('file:///etc/passwd').valid, false);
});

test('pickAndroidApkAsset chooses release HTTPS apk over non-apk assets', () => {
  const asset = pickAndroidApkAsset([
    { name: 'checksums.txt', browser_download_url: 'https://github.com/a/b/releases/checksums.txt', size: 100 },
    { name: 'HandsMobile-debug.apk', browser_download_url: 'https://github.com/a/b/releases/debug.apk', size: 1000 },
    { name: 'HandsMobile-release.apk', browser_download_url: 'https://github.com/a/b/releases/release.apk', size: 2000 },
  ]);
  assert.equal(asset?.name, 'HandsMobile-release.apk');
  assert.equal(asset?.size, 2000);
});

test('resolveApiUrl joins backend URL and relative path cleanly', () => {
  assert.equal(resolveApiUrl('/api/projects'), '/api/projects');
  assert.equal(resolveApiUrl('api/projects', 'https://app.example.com/'), 'https://app.example.com/api/projects');
});

test('extractBuildNumber parses release titles, bodies, and APK filenames', () => {
  assert.equal(extractBuildNumber('HandsMobile v1.0.0 (Build #1008)'), 1008);
  assert.equal(extractBuildNumber('Build: #1012\nCommit: a1b2c3d'), 1012);
  assert.equal(extractBuildNumber('HandsMobile-v1.0.0-b1015-debug.apk'), 1015);
  assert.equal(extractBuildNumber('no build number here'), 0);
});

test('isReleaseNewer detects newer build numbers even when version string is unchanged', () => {
  assert.equal(
    isReleaseNewer({
      currentVersion: '1.0.0',
      currentBuild: 1004,
      latestVersion: '1.0.0',
      latestBuild: 1005,
    }),
    true
  );
  assert.equal(
    isReleaseNewer({
      currentVersion: '1.0.0',
      currentBuild: 1005,
      latestVersion: '1.0.0',
      latestBuild: 1005,
    }),
    false
  );
  assert.equal(
    isReleaseNewer({
      currentVersion: '1.0.0',
      currentBuild: 1005,
      currentCommit: 'aaaa111',
      latestVersion: '1.0.0',
      latestBuild: 1005,
      latestCommit: 'bbbb222',
    }),
    true
  );
});

test('evaluateGithubReleases picks rolling latest build APK over older tagged version', () => {
  const result = evaluateGithubReleases({
    repo: 'alice/HandsMobile',
    currentVersion: '1.0.0',
    currentBuild: 1002,
    releases: [
      {
        tag_name: 'latest',
        name: 'HandsMobile v1.0.0 (Build #1007)',
        body: 'Build: #1007\nCommit: abc1234',
        published_at: '2026-12-21T10:00:00Z',
        assets: [
          {
            name: 'HandsMobile-v1.0.0-b1007-debug.apk',
            browser_download_url: 'https://github.com/alice/HandsMobile/releases/download/latest/HandsMobile-v1.0.0-b1007-debug.apk',
            size: 5120000,
          },
        ],
      },
      {
        tag_name: 'v1.0.0',
        name: 'v1.0.0',
        body: 'Build: #1001',
        published_at: '2026-12-20T10:00:00Z',
        assets: [
          {
            name: 'HandsMobile-v1.0.0-release.apk',
            browser_download_url: 'https://github.com/alice/HandsMobile/releases/download/v1.0.0/HandsMobile-v1.0.0-release.apk',
            size: 5000000,
          },
        ],
      },
    ],
  });

  assert.equal(result.hasUpdate, true);
  assert.equal(result.latestBuild, 1007);
  assert.equal(result.apkAsset?.name, 'HandsMobile-v1.0.0-b1007-debug.apk');
});

import { parseGithubExpandedAssetsHtml } from './appConfig.ts';

test('parseGithubExpandedAssetsHtml extracts APK URL and size from GitHub expanded_assets HTML', () => {
  const html = `
    <li>
      <a href="/alice/HandsMobile/releases/download/latest/HandsMobile-v1.0.0-b1022-debug.apk">HandsMobile-v1.0.0-b1022-debug.apk</a>
      <span>48.5 MB</span>
    </li>
  `;
  const assets = parseGithubExpandedAssetsHtml('alice/HandsMobile', 'latest', html);
  assert.equal(assets.length, 1);
  assert.equal(assets[0].name, 'HandsMobile-v1.0.0-b1022-debug.apk');
  assert.equal(
    assets[0].browser_download_url,
    'https://github.com/alice/HandsMobile/releases/download/latest/HandsMobile-v1.0.0-b1022-debug.apk'
  );
  assert.ok(assets[0].size > 48 * 1024 * 1024);
});
