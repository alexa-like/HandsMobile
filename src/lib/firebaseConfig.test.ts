import assert from 'node:assert/strict';
import test from 'node:test';
import { parseFirebaseWebConfig, resolveBuildFirebaseConfig } from './firebaseConfig';

test('parseFirebaseWebConfig accepts valid JSON string and normalizes authDomain fallback', () => {
  const parsed = parseFirebaseWebConfig(
    JSON.stringify({
      projectId: 'my-proj',
      apiKey: 'AIzaTest123',
      appId: '1:123:web:abc',
      firestoreDatabaseId: 'my-db',
    })
  );
  assert.ok(parsed);
  assert.equal(parsed.projectId, 'my-proj');
  assert.equal(parsed.apiKey, 'AIzaTest123');
  assert.equal(parsed.firestoreDatabaseId, 'my-db');
  assert.equal(parsed.authDomain, 'my-proj.firebaseapp.com');
});

test('parseFirebaseWebConfig returns null for invalid JSON or incomplete fields', () => {
  assert.equal(parseFirebaseWebConfig(''), null);
  assert.equal(parseFirebaseWebConfig('{not json'), null);
  assert.equal(parseFirebaseWebConfig({ projectId: 'only-id' }), null);
  assert.equal(
    parseFirebaseWebConfig({ projectId: 'p', apiKey: 'k', firestoreDatabaseId: '   ' }),
    null
  );
});

test('resolveBuildFirebaseConfig prefers fileText and falls back to envJson when file is absent', () => {
  const fromFile = resolveBuildFirebaseConfig({
    fileText: JSON.stringify({
      projectId: 'file-proj',
      apiKey: 'file-key',
      appId: 'app-1',
      authDomain: 'file.firebaseapp.com',
      firestoreDatabaseId: 'file-db',
    }),
    envJson: JSON.stringify({
      projectId: 'env-proj',
      apiKey: 'env-key',
      firestoreDatabaseId: 'env-db',
    }),
  });
  assert.equal(fromFile?.projectId, 'file-proj');

  const fromEnv = resolveBuildFirebaseConfig({
    fileText: null,
    envJson: JSON.stringify({
      projectId: 'env-proj',
      apiKey: 'env-key',
      firestoreDatabaseId: 'env-db',
    }),
  });
  assert.equal(fromEnv?.projectId, 'env-proj');

  const missingBoth = resolveBuildFirebaseConfig({
    fileText: null,
    envJson: '',
  });
  assert.equal(missingBoth, null);
});
