import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_CF_FALLBACK_MODEL,
  DEFAULT_CF_PRIMARY_MODEL,
  buildCloudflareChatEndpoint,
  callCloudflareWorkersAi,
  compactMessagesForTokenBudget,
  extractToolCallsFromMessage,
  getCloudflareAccounts,
  getCloudflarePoolStatus,
  isCloudflareQuotaOrAuthFailure,
  isValidCloudflareAccountId,
  isValidCloudflareModelId,
  maskCloudflareAccountId,
  resetCloudflareAccountStatesForTest,
  toOpenAiTools,
} from './cloudflareAi.ts';

const ENV_KEYS = [
  'CLOUDFLARE_ACCOUNT_ID',
  'CLOUDFLARE_API_TOKEN',
  'CLOUDFLARE_ACCOUNT_ID_1',
  'CLOUDFLARE_API_TOKEN_1',
  'CLOUDFLARE_ACCOUNT_ID_2',
  'CLOUDFLARE_API_TOKEN_2',
  'CLOUDFLARE_ACCOUNT_ID_3',
  'CLOUDFLARE_API_TOKEN_3',
] as const;

function withCleanCfEnv(
  overrides: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>,
  fn: () => Promise<void> | void
): Promise<void> {
  const prev: Record<string, string | undefined> = {};
  for (const key of ENV_KEYS) {
    prev[key] = process.env[key];
    delete process.env[key];
  }
  for (const [k, v] of Object.entries(overrides)) {
    if (v !== undefined) process.env[k] = v;
  }
  resetCloudflareAccountStatesForTest();
  return Promise.resolve(fn()).finally(() => {
    resetCloudflareAccountStatesForTest();
    for (const key of ENV_KEYS) {
      if (prev[key] === undefined) delete process.env[key];
      else process.env[key] = prev[key];
    }
  });
}

test('validates Cloudflare account IDs and model IDs strictly', () => {
  assert.equal(isValidCloudflareAccountId('0123456789abcdef0123456789abcdef'), true);
  assert.equal(isValidCloudflareAccountId('../etc/passwd'), false);
  assert.equal(isValidCloudflareAccountId('short'), false);
  assert.equal(maskCloudflareAccountId('0123456789abcdef0123456789abcdef'), '0123...cdef');

  assert.equal(isValidCloudflareModelId(DEFAULT_CF_PRIMARY_MODEL), true);
  assert.equal(isValidCloudflareModelId(DEFAULT_CF_FALLBACK_MODEL), true);
  assert.equal(isValidCloudflareModelId('gemini-helium'), false);
  assert.ok(
    buildCloudflareChatEndpoint('0123456789abcdef0123456789abcdef').endsWith(
      '/accounts/0123456789abcdef0123456789abcdef/ai/v1/chat/completions'
    )
  );
});

test('converts agent tools to OpenAI-compatible function schemas', () => {
  const converted = toOpenAiTools([
    {
      type: 'function',
      name: 'list_files',
      description: 'List workspace files',
      parameters: { type: 'object', properties: {} },
    },
  ]);
  assert.equal(converted[0].type, 'function');
  assert.equal(converted[0].function.name, 'list_files');
});

test('extracts tool calls from both standard tool_calls and <tool_call> tags', () => {
  const std = extractToolCallsFromMessage({
    content: '',
    tool_calls: [
      { id: 'call_1', function: { name: 'read_file', arguments: '{"path":"src/App.tsx"}' } },
    ],
  });
  assert.equal(std.length, 1);
  assert.equal(std[0].name, 'read_file');
  assert.deepEqual(std[0].arguments, { path: 'src/App.tsx' });

  const tagged = extractToolCallsFromMessage({
    content: '<tool_call>{"name":"list_files","arguments":{}}</tool_call>',
  });
  assert.equal(tagged.length, 1);
  assert.equal(tagged[0].name, 'list_files');
});

test('compactMessagesForTokenBudget trims oversized tool outputs to save tokens', () => {
  const huge = 'x'.repeat(20000);
  const compacted = compactMessagesForTokenBudget([
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'build app' },
    { role: 'tool', tool_call_id: '1', name: 'read_file', content: huge },
  ]);
  assert.ok((compacted[2].content?.length ?? 0) < huge.length);
  assert.ok(compacted[2].content?.includes('truncated to save tokens'));
});

test('callCloudflareWorkersAi falls back to secondary Cloudflare model when single account primary fails', async () => {
  const origFetch = globalThis.fetch;

  await withCleanCfEnv(
    {
      CLOUDFLARE_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
      CLOUDFLARE_API_TOKEN: 'test-cf-token',
    },
    async () => {
      const requestedModels: string[] = [];
      globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body || '{}')) as { model?: string };
        requestedModels.push(String(body.model));
        if (body.model === DEFAULT_CF_PRIMARY_MODEL) {
          return new Response(JSON.stringify({ errors: [{ message: 'Rate limited' }] }), {
            status: 429,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: 'Fallback succeeded.',
                },
              },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch;

      try {
        const res = await callCloudflareWorkersAi({
          messages: [
            { role: 'system', content: 'You are helpful.' },
            { role: 'user', content: 'Say hi.' },
          ],
          tools: [],
        });
        assert.deepEqual(requestedModels, [DEFAULT_CF_PRIMARY_MODEL, DEFAULT_CF_FALLBACK_MODEL]);
        assert.equal(res.modelUsed, DEFAULT_CF_FALLBACK_MODEL);
        assert.equal(res.usedFallback, true);
        assert.equal(res.accountSlot, 1);
        assert.equal(res.content, 'Fallback succeeded.');
      } finally {
        globalThis.fetch = origFetch;
      }
    }
  );
});

test('multi-account pool discovers Account 1 and Account 2 without exposing tokens and reports incomplete slots', async () => {
  await withCleanCfEnv(
    {
      CLOUDFLARE_ACCOUNT_ID: '11111111111111111111111111111111',
      CLOUDFLARE_API_TOKEN: 'secret-token-1',
      CLOUDFLARE_ACCOUNT_ID_2: '22222222222222222222222222222222',
      CLOUDFLARE_API_TOKEN_2: 'secret-token-2',
      CLOUDFLARE_API_TOKEN_3: 'secret-token-3-missing-id',
    },
    () => {
      const accounts = getCloudflareAccounts();
      assert.equal(accounts.length, 2);
      assert.equal(accounts[0].slot, 1);
      assert.equal(accounts[1].slot, 2);

      const status = getCloudflarePoolStatus();
      assert.equal(status.configuredCount, 2);
      assert.equal(status.readyCount, 2);
      assert.equal(status.failoverReady, true);
      assert.equal(status.activeSlot, 1);
      assert.equal(status.accounts.length, 3);
      assert.equal(status.accounts[2].status, 'incomplete');
      assert.equal(status.accounts[2].note, 'Missing CLOUDFLARE_ACCOUNT_ID_3');

      const serialized = JSON.stringify(status);
      assert.equal(serialized.includes('secret-token'), false);
      assert.equal(serialized.includes('11111111111111111111111111111111'), false);
    }
  );
});

test('automatically switches from exhausted Account 1 to Account 2 and sticks to Account 2', async () => {
  const origFetch = globalThis.fetch;
  const acc1 = '11111111111111111111111111111111';
  const acc2 = '22222222222222222222222222222222';

  await withCleanCfEnv(
    {
      CLOUDFLARE_ACCOUNT_ID: acc1,
      CLOUDFLARE_API_TOKEN: 'tok-acc-1',
      CLOUDFLARE_ACCOUNT_ID_2: acc2,
      CLOUDFLARE_API_TOKEN_2: 'tok-acc-2',
    },
    async () => {
      const attempts: Array<{ url: string; auth: string; model: string }> = [];
      globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
        const target = String(url);
        const headers = (init?.headers || {}) as Record<string, string>;
        const body = JSON.parse(String(init?.body || '{}')) as { model?: string };
        attempts.push({
          url: target,
          auth: headers.Authorization || '',
          model: String(body.model),
        });

        if (target.includes(acc1)) {
          return new Response(
            JSON.stringify({
              errors: [{ message: 'Daily free allocation of 10000 neurons exhausted for account.' }],
            }),
            { status: 429, headers: { 'Content-Type': 'application/json' } }
          );
        }

        return new Response(
          JSON.stringify({
            choices: [{ message: { role: 'assistant', content: 'Answered by Account 2.' } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch;

      try {
        // First request hits Account 1 -> quota exhausted -> automatically switches to Account 2 on primary model
        const first = await callCloudflareWorkersAi({
          messages: [{ role: 'user', content: 'Hello' }],
          tools: [],
        });
        assert.equal(first.accountSlot, 2);
        assert.equal(first.accountLabel, 'Account 2');
        assert.equal(first.switchedAccount, true);
        assert.equal(first.modelUsed, DEFAULT_CF_PRIMARY_MODEL);
        assert.equal(first.content, 'Answered by Account 2.');
        assert.equal(attempts.length, 2);
        assert.equal(attempts[0].auth, 'Bearer tok-acc-1');
        assert.equal(attempts[1].auth, 'Bearer tok-acc-2');

        // Pool status now shows Account 1 in cooldown and Account 2 active
        const pool = getCloudflarePoolStatus();
        assert.equal(pool.configuredCount, 2);
        assert.equal(pool.readyCount, 1);
        assert.equal(pool.activeSlot, 2);
        assert.equal(pool.accounts[0].status, 'cooldown');
        assert.equal(pool.accounts[1].status, 'ready');
        assert.equal(pool.accounts[1].active, true);

        // Next request goes directly to Account 2 without retrying exhausted Account 1
        const second = await callCloudflareWorkersAi({
          messages: [{ role: 'user', content: 'Next step' }],
          tools: [],
        });
        assert.equal(second.accountSlot, 2);
        assert.equal(second.switchedAccount, false);
        assert.equal(attempts.length, 3);
        assert.equal(attempts[2].auth, 'Bearer tok-acc-2');
      } finally {
        globalThis.fetch = origFetch;
      }
    }
  );
});

test('isCloudflareQuotaOrAuthFailure detects quota, neuron, billing, and auth signals', () => {
  assert.equal(isCloudflareQuotaOrAuthFailure(429, 'Too many requests'), true);
  assert.equal(isCloudflareQuotaOrAuthFailure(402, 'Payment required'), true);
  assert.equal(isCloudflareQuotaOrAuthFailure(401, 'Invalid API token'), true);
  assert.equal(isCloudflareQuotaOrAuthFailure(400, 'Daily free neurons exhausted'), true);
  assert.equal(isCloudflareQuotaOrAuthFailure(500, 'Transient upstream timeout'), false);
});
