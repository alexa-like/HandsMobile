import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BACKEND_PROTOCOL_VERSION,
  DEFAULT_HOSTED_BACKEND_URLS,
  getEffectiveBackendBase,
  parseBackendStatusPayload,
  pickBackendDiscoveryCandidates,
  probeBackendConnection,
} from './backendConnection.ts';

test('getEffectiveBackendBase keeps web relative and gives native APK an automatic hosted default', () => {
  assert.equal(getEffectiveBackendBase('', '', false), '');
  assert.equal(
    getEffectiveBackendBase('https://custom.example.com/', '', false),
    'https://custom.example.com'
  );
  assert.equal(getEffectiveBackendBase('', '', true), DEFAULT_HOSTED_BACKEND_URLS[0]);
  assert.equal(
    getEffectiveBackendBase('', 'https://baked.example.com/', true),
    'https://baked.example.com'
  );
  assert.equal(
    getEffectiveBackendBase('https://override.example.com/', 'https://baked.example.com/', true),
    'https://override.example.com'
  );
});

test('pickBackendDiscoveryCandidates deduplicates user, baked, and hosted fallbacks for APK', () => {
  const candidates = pickBackendDiscoveryCandidates({
    configuredBackendUrl: 'https://handsmobile.ai.studio/',
    bakedBackendUrl: 'https://handsmobile.ai.studio',
    isNative: true,
  });
  assert.deepEqual(candidates, [
    'https://handsmobile.ai.studio',
    'https://handsmobile-909600888417.europe-west1.run.app',
  ]);
  assert.deepEqual(pickBackendDiscoveryCandidates({ isNative: false }), ['']);
});

test('parseBackendStatusPayload safely normalizes both legacy v1 websites and v2 backends', () => {
  // Legacy v1 backend response (website not redeployed yet)
  const legacy = parseBackendStatusPayload({
    ok: true,
    service: 'HandsMobile AI Backend',
    version: '1.0.0',
    cloudflareConfigured: true,
    primaryModel: '@cf/zai-org/glm-4.7-flash',
    fallbackModel: '@cf/ibm-granite/granite-4.0-h-micro',
    apkAuthSupported: true,
  });
  assert.equal(legacy.ok, true);
  assert.equal(legacy.legacyBackend, true);
  assert.equal(legacy.protocolVersion, 1);
  assert.equal(legacy.capabilities.agentStep, true);
  assert.equal(legacy.capabilities.apkAuth, true);
  assert.equal(legacy.runtimeConfig.maxAgentStepRounds, 24);
  assert.equal(legacy.cloudflarePool, undefined);

  // Modern v2 backend response (website updated independently)
  const modern = parseBackendStatusPayload({
    ok: true,
    protocolVersion: BACKEND_PROTOCOL_VERSION,
    cloudflareConfigured: true,
    capabilities: {
      agentRun: true,
      agentStep: true,
      multiAccountCloudflare: true,
      inspectFiles: true,
      search: true,
      readUrl: true,
      apkAuth: true,
      updatesCheck: true,
      prootInstaller: true,
      openHandsProxy: true,
    },
    runtimeConfig: {
      primaryModel: '@cf/zai-org/glm-4.7-flash',
      fallbackModel: '@cf/ibm-granite/granite-4.0-h-micro',
      maxAgentStepRounds: 30,
      searchResultLimit: 10,
      recommendedBackendUrl: 'https://new-backend.example.com/',
    },
  });
  assert.equal(modern.legacyBackend, false);
  assert.equal(modern.protocolVersion, 2);
  assert.equal(modern.runtimeConfig.maxAgentStepRounds, 30);
  assert.equal(modern.runtimeConfig.searchResultLimit, 10);
  assert.equal(modern.runtimeConfig.recommendedBackendUrl, 'https://new-backend.example.com');
});

test('probeBackendConnection falls back to secondary hosted backend when primary is unreachable', async () => {
  const calls: string[] = [];
  const fakeFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    if (url.startsWith(DEFAULT_HOSTED_BACKEND_URLS[0])) {
      throw new Error('Network unreachable');
    }
    return new Response(
      JSON.stringify({
        ok: true,
        protocolVersion: 2,
        cloudflareConfigured: true,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  const result = await probeBackendConnection({
    isNative: true,
    fetchFn: fakeFetch,
  });

  assert.equal(result.reachable, true);
  assert.equal(result.usedFallbackOrigin, true);
  assert.equal(result.resolvedBackendUrl, DEFAULT_HOSTED_BACKEND_URLS[1]);
  assert.equal(calls.length, 2);
});
