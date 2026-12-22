import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_CF_FALLBACK_MODEL,
  DEFAULT_CF_PRIMARY_MODEL,
  buildCloudflareChatEndpoint,
  callCloudflareWorkersAi,
  compactMessagesForTokenBudget,
  extractToolCallsFromMessage,
  isValidCloudflareAccountId,
  isValidCloudflareModelId,
  toOpenAiTools,
} from './cloudflareAi.ts';

test('validates Cloudflare account IDs and model IDs strictly', () => {
  assert.equal(isValidCloudflareAccountId('0123456789abcdef0123456789abcdef'), true);
  assert.equal(isValidCloudflareAccountId('../etc/passwd'), false);
  assert.equal(isValidCloudflareAccountId('short'), false);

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

test('callCloudflareWorkersAi falls back to secondary Cloudflare model when primary fails', async () => {
  const prevAcc = process.env.CLOUDFLARE_ACCOUNT_ID;
  const prevTok = process.env.CLOUDFLARE_API_TOKEN;
  const origFetch = globalThis.fetch;

  process.env.CLOUDFLARE_ACCOUNT_ID = '0123456789abcdef0123456789abcdef';
  process.env.CLOUDFLARE_API_TOKEN = 'test-cf-token';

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
    assert.equal(res.content, 'Fallback succeeded.');
  } finally {
    globalThis.fetch = origFetch;
    if (prevAcc === undefined) delete process.env.CLOUDFLARE_ACCOUNT_ID;
    else process.env.CLOUDFLARE_ACCOUNT_ID = prevAcc;
    if (prevTok === undefined) delete process.env.CLOUDFLARE_API_TOKEN;
    else process.env.CLOUDFLARE_API_TOKEN = prevTok;
  }
});
