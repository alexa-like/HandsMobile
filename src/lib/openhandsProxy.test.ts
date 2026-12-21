import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildOpenHandsPaths,
  normalizeConversationList,
  normalizeOpenHandsEvents,
  validateOpenHandsConversationId,
  validateOpenHandsFilePath,
  validatePublicOpenHandsUrl,
} from './openhandsProxy';

test('validatePublicOpenHandsUrl allows public HTTPS and blocks private/metadata hosts', () => {
  const ok = validatePublicOpenHandsUrl('https://demo.trycloudflare.com///');
  assert.equal(ok.valid, true);
  assert.equal(ok.normalizedUrl, 'https://demo.trycloudflare.com');

  for (const blocked of [
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'http://169.254.169.254/latest/meta-data',
    'http://10.0.0.5:3000',
    'http://192.168.1.10:3000',
  ]) {
    assert.equal(validatePublicOpenHandsUrl(blocked).valid, false);
  }
});

test('validateOpenHandsConversationId and validateOpenHandsFilePath block traversal', () => {
  assert.equal(validateOpenHandsConversationId('conv_1234-abcd'), true);
  assert.equal(validateOpenHandsConversationId('../admin'), false);
  assert.equal(validateOpenHandsFilePath('src/app.ts'), 'src/app.ts');
  assert.equal(validateOpenHandsFilePath('../../etc/passwd'), null);
});

test('buildOpenHandsPaths supports both v1 and legacy REST API routes', () => {
  const v1 = buildOpenHandsPaths('v1', 'abc123', 'src/index.ts');
  assert.equal(v1.createConversation, '/api/v1/app-conversations');
  assert.equal(v1.sendMessage, '/api/v1/app-conversations/abc123/send-message');
  assert.equal(v1.readFile, '/api/v1/app-conversations/abc123/file?file_path=src%2Findex.ts');

  const legacy = buildOpenHandsPaths('legacy', 'abc123', 'src/index.ts');
  assert.equal(legacy.createConversation, '/api/conversations');
  assert.equal(legacy.sendMessage, '/api/conversations/abc123/message');
  assert.equal(legacy.readFile, '/api/conversations/abc123/select-file?file=src%2Findex.ts');
});

test('normalizeConversationList and normalizeOpenHandsEvents handle both formats', () => {
  const convs = normalizeConversationList({
    results: [{ conversation_id: 'c-100', title: 'Build API', status: 'running' }],
  });
  assert.equal(convs.length, 1);
  assert.equal(convs[0].id, 'c-100');
  assert.equal(convs[0].title, 'Build API');

  const evts = normalizeOpenHandsEvents({
    events: [
      { id: 1, source: 'user', message: 'Check files' },
      { id: 2, source: 'agent', action: 'run', args: { command: 'ls -la' } },
      { id: 3, source: 'environment', observation: 'run', content: 'index.html', extras: { exit_code: 0 } },
    ],
  });
  assert.equal(evts.length, 3);
  assert.equal(evts[0].source, 'user');
  assert.equal(evts[1].command, 'ls -la');
  assert.equal(evts[2].stdout, 'index.html');
});
