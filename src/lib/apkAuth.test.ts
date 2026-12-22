import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildApkAuthCallbackUrl,
  buildApkAuthStartUrl,
  formatFirebaseAuthErrorMessage,
  generateApkAuthState,
  isValidApkAuthState,
  normalizeAuthRelayOrigin,
  pickApkAuthBackendCandidates,
} from './apkAuth';

test('state generation and validation enforce safe non-empty tokens', () => {
  const state = generateApkAuthState();
  assert.equal(isValidApkAuthState(state), true);
  assert.equal(isValidApkAuthState('short'), false);
  assert.equal(isValidApkAuthState('bad space token!'), false);
});

test('pickApkAuthBackendCandidates deduplicates and rejects unsafe origins', () => {
  const list = pickApkAuthBackendCandidates({
    configuredBackendUrl: 'http://evil.example.com',
    bakedBackendUrl: 'https://handsmobile.ai.studio/api',
  });
  assert.equal(list[0], 'https://handsmobile.ai.studio');
  assert.equal(list.includes('https://handsmobile-909600888417.europe-west1.run.app'), true);
  assert.equal(list.filter((x) => x === 'https://handsmobile.ai.studio').length, 1);
  assert.equal(normalizeAuthRelayOrigin('javascript:alert(1)'), null);
});

test('buildApkAuthStartUrl and buildApkAuthCallbackUrl construct strict relay and deep-link URLs', () => {
  const state = 'abc12345_xyz';
  assert.equal(
    buildApkAuthStartUrl('https://handsmobile.ai.studio/', state),
    'https://handsmobile.ai.studio/apk-auth?state=abc12345_xyz'
  );
  const cb = buildApkAuthCallbackUrl({
    state,
    idToken: 'id.tok.en',
    accessToken: 'acc.tok',
  });
  assert.ok(cb.startsWith('handsmobile://auth-callback#'));
  const fragment = new URLSearchParams(cb.split('#')[1]);
  assert.equal(fragment.get('state'), state);
  assert.equal(fragment.get('id_token'), 'id.tok.en');
  assert.equal(fragment.get('access_token'), 'acc.tok');
});

test('formatFirebaseAuthErrorMessage explains unauthorized-domain and popup-blocked clearly', () => {
  const msg = formatFirebaseAuthErrorMessage(
    { code: 'auth/unauthorized-domain', message: 'Firebase: Error (auth/unauthorized-domain).' },
    'localhost'
  );
  assert.match(msg, /localhost/);
  assert.match(msg, /Authorized domains/i);
  assert.match(
    formatFirebaseAuthErrorMessage({ code: 'auth/popup-blocked' }),
    /popup was blocked/i
  );
});
