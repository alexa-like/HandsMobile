import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SlidingWindowRateLimiter,
  classifyToolchainStatus,
  getPreviewMimeType,
  isSafeRelativePreviewPath,
  isValidLocalProjectId,
  resolveWorkspaceModeLabel,
  slugifyProjectName,
} from './workspaceHelpers.ts';

test('isValidLocalProjectId accepts safe slugs and rejects traversal', () => {
  assert.equal(isValidLocalProjectId('starter-app'), true);
  assert.equal(isValidLocalProjectId('my_app_2'), true);
  assert.equal(isValidLocalProjectId('../escape'), false);
  assert.equal(isValidLocalProjectId('has spaces'), false);
  assert.equal(isValidLocalProjectId(''), false);
});

test('slugifyProjectName creates clean URL-safe project ids', () => {
  assert.equal(slugifyProjectName('My Cool App!'), 'my-cool-app');
  assert.equal(slugifyProjectName('   '), 'project');
});

test('classifyToolchainStatus flags missing npm when node is installed', () => {
  const res = classifyToolchainStatus({
    bash: 'GNU bash 5.2',
    git: 'git version 2.56.1',
    node: 'v24.24.0',
    npm: '',
    python3: 'Python 3.12',
  });
  assert.equal(res.ready, false);
  assert.equal(res.npmMissingWithNode, true);
  assert.deepEqual(res.missing, ['npm']);
  assert.ok(res.repairHint?.includes('npm is missing'));
});

test('classifyToolchainStatus marks ready when all tools present', () => {
  const res = classifyToolchainStatus({
    bash: 'bash 5.2',
    git: 'git 2.56',
    node: 'v22.14.0',
    npm: '10.9.2',
    python3: 'Python 3.12',
  });
  assert.equal(res.ready, true);
  assert.equal(res.npmMissingWithNode, false);
  assert.equal(res.repairHint, null);
});

test('preview MIME and path safety guards work as expected', () => {
  assert.equal(getPreviewMimeType('index.html'), 'text/html; charset=utf-8');
  assert.equal(getPreviewMimeType('app.mjs'), 'application/javascript; charset=utf-8');
  assert.equal(getPreviewMimeType('styles.css'), 'text/css; charset=utf-8');
  assert.equal(getPreviewMimeType('unknown.bin'), 'application/octet-stream');

  assert.equal(isSafeRelativePreviewPath('assets/logo.png'), true);
  assert.equal(isSafeRelativePreviewPath('../secret'), false);
  assert.equal(isSafeRelativePreviewPath('dir\\file.js'), false);
  assert.equal(isSafeRelativePreviewPath('foo\0bar'), false);
});

test('SlidingWindowRateLimiter enforces per-key quota and resets after window', () => {
  const limiter = new SlidingWindowRateLimiter(2, 10_000);
  const t0 = 1_000_000;

  assert.equal(limiter.check('ip:1', t0).allowed, true);
  assert.equal(limiter.check('ip:1', t0 + 1000).allowed, true);
  const blocked = limiter.check('ip:1', t0 + 2000);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.remaining, 0);
  assert.ok(blocked.retryAfterSec >= 8);

  // Separate key is independent
  assert.equal(limiter.check('ip:2', t0 + 2000).allowed, true);

  // After window expires, requests are allowed again
  assert.equal(limiter.check('ip:1', t0 + 11_000).allowed, true);
});

test('resolveWorkspaceModeLabel clearly separates primary and advanced modes', () => {
  assert.equal(
    resolveWorkspaceModeLabel({
      isNative: true,
      localShellActive: true,
      prootConnected: false,
      openHandsConnected: false,
    }).mode,
    'phone-linux'
  );
  assert.equal(
    resolveWorkspaceModeLabel({
      isNative: true,
      localShellActive: false,
      prootConnected: true,
      openHandsConnected: false,
    }).isAdvanced,
    true
  );
  assert.equal(
    resolveWorkspaceModeLabel({
      isNative: false,
      localShellActive: false,
      prootConnected: false,
      openHandsConnected: false,
    }).mode,
    'cloud'
  );
});
