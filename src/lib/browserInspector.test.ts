import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildLocalPreviewUrl,
  normalizeInspectActions,
  parsePlaywrightConsoleOutput,
  parsePlaywrightFailedRequests,
  resolveSafeScreenshotPath,
  sanitizePreviewSubPath,
} from './browserInspector.ts';

test('sanitizePreviewSubPath allows safe relative paths and blocks traversal or external URLs', () => {
  assert.equal(sanitizePreviewSubPath(''), '');
  assert.equal(sanitizePreviewSubPath('/'), '');
  assert.equal(sanitizePreviewSubPath('/about.html'), 'about.html');
  assert.equal(sanitizePreviewSubPath('pages/dashboard.html'), 'pages/dashboard.html');
  assert.throws(() => sanitizePreviewSubPath('http://169.254.169.254/latest/meta-data'));
  assert.throws(() => sanitizePreviewSubPath('//evil.example/x'));
  assert.throws(() => sanitizePreviewSubPath('../etc/passwd'));
  assert.throws(() => sanitizePreviewSubPath('a\\b'));
});

test('buildLocalPreviewUrl confines target strictly to 127.0.0.1 preview route', () => {
  assert.equal(
    buildLocalPreviewUrl(3000, 'proj-abc123', '/docs.html'),
    'http://127.0.0.1:3000/preview/proj-abc123/docs.html'
  );
  assert.throws(() => buildLocalPreviewUrl(3000, '../bad', ''));
});

test('resolveSafeScreenshotPath rejects traversal and non-PNG filenames', () => {
  const valid = resolveSafeScreenshotPath('proj-abc123', '1234-desktop.png');
  assert.ok(valid && valid.endsWith('/proj-abc123/1234-desktop.png'));
  assert.equal(resolveSafeScreenshotPath('proj-abc123', '../other.png'), null);
  assert.equal(resolveSafeScreenshotPath('proj-abc123', 'index.html'), null);
  assert.equal(resolveSafeScreenshotPath('bad/id', 'shot.png'), null);
});

test('normalizeInspectActions keeps valid bounded click/fill/wait steps and strips unsafe items', () => {
  const normalized = normalizeInspectActions([
    { type: 'click', text: 'Add' },
    { type: 'fill', selector: '#name', text: 'Ada' },
    { type: 'wait', ms: 99999 },
    { type: 'eval', code: 'alert(1)' },
  ]);
  assert.equal(normalized.length, 3);
  assert.deepEqual(normalized[0], { type: 'click', selector: undefined, text: 'Add' });
  assert.deepEqual(normalized[1], { type: 'fill', selector: '#name', text: 'Ada' });
  assert.deepEqual(normalized[2], { type: 'wait', ms: 3000 });
});

test('parsePlaywrightConsoleOutput separates errors and warnings cleanly', () => {
  const parsed = parsePlaywrightConsoleOutput(`
Total messages: 3 (Errors: 1, Warnings: 1)
[ERROR] TypeError: Cannot read properties of undefined
[WARNING] Deprecated API used
[INFO] App ready
`);
  assert.equal(parsed.errors.length, 1);
  assert.ok(parsed.errors[0].includes('TypeError'));
  assert.equal(parsed.warnings.length, 1);
});

test('parsePlaywrightFailedRequests catches 4xx/5xx and network failure lines', () => {
  const failed = parsePlaywrightFailedRequests(`
1 GET http://127.0.0.1:3000/preview/proj-1/ [200]
2 GET http://127.0.0.1:3000/preview/proj-1/missing.css [404]
3 GET http://127.0.0.1:3000/preview/proj-1/api/fail [500]
`);
  assert.equal(failed.length, 2);
  assert.ok(failed[0].includes('404'));
  assert.ok(failed[1].includes('500'));
});
