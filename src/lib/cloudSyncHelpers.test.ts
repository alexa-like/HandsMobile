import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeSyncDelta,
  filePathToDocId,
  formatBytesCompact,
  hashTextContent,
  sanitizeCloudId,
  shouldSyncFile,
} from './cloudSyncHelpers.ts';

test('shouldSyncFile skips heavy build/dependency folders, binaries, traversal, and oversized files', () => {
  assert.equal(shouldSyncFile('src/App.tsx', 1200), true);
  assert.equal(shouldSyncFile('main.py', 400), true);
  assert.equal(shouldSyncFile('package.json', 800), true);

  assert.equal(shouldSyncFile('node_modules/react/index.js', 500), false);
  assert.equal(shouldSyncFile('dist/bundle.js', 500), false);
  assert.equal(shouldSyncFile('.venv/lib/site.py', 500), false);
  assert.equal(shouldSyncFile('__pycache__/main.cpython-311.pyc', 500), false);
  assert.equal(shouldSyncFile('.git/config', 200), false);
  assert.equal(shouldSyncFile('assets/logo.png', 2000), false);
  assert.equal(shouldSyncFile('../secret.txt', 50), false);
  assert.equal(shouldSyncFile('huge.json', 250_000), false);
});

test('computeSyncDelta uploads only changed source files and detects deletions', () => {
  const initial = computeSyncDelta(
    [
      { path: 'index.html', content: '<h1>v1</h1>' },
      { path: 'src/app.js', content: 'console.log(1);' },
      { path: 'node_modules/pkg/index.js', content: 'ignore me' },
      { path: 'assets/pic.png', content: 'binary' },
    ],
    {}
  );
  assert.equal(initial.toUpload.length, 2);
  assert.equal(initial.skippedCount, 0);
  assert.equal(initial.toDelete.length, 0);

  // Repeat sync with zero changes -> 0 B uploaded!
  const unchanged = computeSyncDelta(
    [
      { path: 'index.html', content: '<h1>v1</h1>' },
      { path: 'src/app.js', content: 'console.log(1);' },
    ],
    initial.nextManifest
  );
  assert.equal(unchanged.toUpload.length, 0);
  assert.equal(unchanged.uploadBytes, 0);
  assert.equal(unchanged.skippedCount, 2);

  // Modify one file and delete the other -> uploads only the modified file and deletes the removed one
  const changed = computeSyncDelta(
    [{ path: 'index.html', content: '<h1>v2</h1>' }],
    initial.nextManifest
  );
  assert.equal(changed.toUpload.length, 1);
  assert.equal(changed.toUpload[0].path, 'index.html');
  assert.equal(changed.toDelete.length, 1);
  assert.equal(changed.toDelete[0].path, 'src/app.js');
});

test('hashTextContent, filePathToDocId, sanitizeCloudId, and formatBytesCompact produce safe values', () => {
  const h1 = hashTextContent('hello');
  const h2 = hashTextContent('hello');
  const h3 = hashTextContent('world');
  assert.equal(h1, h2);
  assert.notEqual(h1, h3);
  assert.match(filePathToDocId('src/components/App.tsx'), /^f-[a-f0-9]{16}$/);
  assert.match(sanitizeCloudId('proj 123/abc!'), /^[a-zA-Z0-9_-]+$/);
  assert.equal(formatBytesCompact(512), '512 B');
  assert.equal(formatBytesCompact(2048), '2.0 KB');
});
