import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compareSemver,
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
