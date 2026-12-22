export const DEFAULT_CF_PRIMARY_MODEL = '@cf/zai-org/glm-4.7-flash';
export const DEFAULT_CF_FALLBACK_MODEL = '@cf/ibm-granite/granite-4.0-h-micro';

export interface CloudflareAiConfig {
  accountId: string;
  apiToken: string;
  primaryModel: string;
  fallbackModel: string;
}

export interface AgentToolDeclaration {
  type: 'function';
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface OpenAiToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface ParsedToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ChatToolCallWire {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: ChatToolCallWire[];
  tool_call_id?: string;
  name?: string;
}

export interface CloudflareAiCallResult {
  modelUsed: string;
  usedFallback: boolean;
  content: string;
  toolCalls: ParsedToolCall[];
  rawAssistantMessage: ChatMessage;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
  };
}

export function isValidCloudflareAccountId(accountId: string): boolean {
  return /^[a-fA-F0-9]{16,64}$/.test(accountId.trim());
}

export function isValidCloudflareModelId(modelId: string): boolean {
  return /^@(?:cf|hf)\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(modelId.trim());
}

export function getCloudflareConfig(): CloudflareAiConfig | null {
  const accountId = (process.env.CLOUDFLARE_ACCOUNT_ID || '').trim();
  const apiToken = (process.env.CLOUDFLARE_API_TOKEN || '').trim();
  if (!accountId || !apiToken) return null;

  const envPrimary = (process.env.CLOUDFLARE_AI_MODEL || '').trim();
  const envFallback = (process.env.CLOUDFLARE_AI_FALLBACK_MODEL || '').trim();

  const primaryModel = isValidCloudflareModelId(envPrimary)
    ? envPrimary
    : DEFAULT_CF_PRIMARY_MODEL;
  const fallbackModel = isValidCloudflareModelId(envFallback)
    ? envFallback
    : DEFAULT_CF_FALLBACK_MODEL;

  return { accountId, apiToken, primaryModel, fallbackModel };
}

export function isCloudflareAiConfigured(): boolean {
  const cfg = getCloudflareConfig();
  return Boolean(cfg && isValidCloudflareAccountId(cfg.accountId));
}

export function buildCloudflareChatEndpoint(accountId: string): string {
  const trimmed = accountId.trim();
  if (!isValidCloudflareAccountId(trimmed)) {
    throw new Error('CLOUDFLARE_ACCOUNT_ID must be a valid Cloudflare hex account ID.');
  }
  return `https://api.cloudflare.com/client/v4/accounts/${trimmed}/ai/v1/chat/completions`;
}

export function toOpenAiTools(tools: AgentToolDeclaration[]): OpenAiToolDefinition[] {
  return tools.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));
}

function safeParseJsonObject(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw !== 'string') return {};
  const trimmed = raw.trim();
  if (!trimmed) return {};
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function extractToolCallsFromMessage(message: {
  content?: unknown;
  tool_calls?: unknown;
}): ParsedToolCall[] {
  const calls: ParsedToolCall[] = [];

  if (Array.isArray(message.tool_calls)) {
    for (let i = 0; i < message.tool_calls.length; i += 1) {
      const entry = message.tool_calls[i] as Record<string, unknown>;
      const fn = (entry?.function ?? {}) as Record<string, unknown>;
      const name = typeof fn.name === 'string' ? fn.name.trim() : '';
      if (!name) continue;
      const id =
        typeof entry?.id === 'string' && entry.id.trim()
          ? entry.id.trim()
          : `cf-call-${Date.now()}-${i}`;
      calls.push({
        id,
        name,
        arguments: safeParseJsonObject(fn.arguments),
      });
    }
  }

  if (calls.length > 0) {
    return calls;
  }

  // Fallback parser for models that emit <tool_call>{...}</tool_call> tags in text content
  if (typeof message.content === 'string' && message.content.includes('<tool_call>')) {
    const rx = /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/gi;
    let match: RegExpExecArray | null;
    let idx = 0;
    while ((match = rx.exec(message.content)) !== null) {
      const parsed = safeParseJsonObject(match[1]);
      const name = typeof parsed.name === 'string' ? parsed.name.trim() : '';
      if (!name) continue;
      calls.push({
        id: `cf-tag-${Date.now()}-${idx}`,
        name,
        arguments: safeParseJsonObject(parsed.arguments),
      });
      idx += 1;
    }
  }

  return calls;
}

export function stripToolCallTags(text: string): string {
  return text.replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, '').trim();
}

export function compactMessagesForTokenBudget(
  messages: ChatMessage[],
  maxTotalChars = 48000,
  maxToolResultChars = 6000
): ChatMessage[] {
  const cloned = messages.map((m) => ({ ...m }));

  // First trim oversized individual tool outputs (keep head + tail hints)
  for (let i = 0; i < cloned.length; i += 1) {
    const msg = cloned[i];
    if (msg.role === 'tool' && typeof msg.content === 'string' && msg.content.length > maxToolResultChars) {
      const keepHead = Math.floor(maxToolResultChars * 0.7);
      const keepTail = Math.floor(maxToolResultChars * 0.2);
      msg.content = `${msg.content.slice(0, keepHead)}\n...[truncated to save tokens]...\n${msg.content.slice(-keepTail)}`;
    }
  }

  const measure = (list: ChatMessage[]) =>
    list.reduce((sum, m) => {
      const c = typeof m.content === 'string' ? m.content.length : 0;
      const t = m.tool_calls ? JSON.stringify(m.tool_calls).length : 0;
      return sum + c + t + 32;
    }, 0);

  if (measure(cloned) <= maxTotalChars || cloned.length <= 4) {
    return cloned;
  }

  // Keep system message (index 0) and initial user prompt (index 1) intact, then shrink oldest middle tool outputs first
  for (let i = 2; i < cloned.length - 4; i += 1) {
    if (measure(cloned) <= maxTotalChars) break;
    const msg = cloned[i];
    if (msg.role === 'tool' && typeof msg.content === 'string' && msg.content.length > 400) {
      msg.content = `${msg.content.slice(0, 320)}...[trimmed]`;
    }
  }

  // If still over budget, drop oldest middle messages in pairs/groups while preserving role order
  while (measure(cloned) > maxTotalChars && cloned.length > 6) {
    cloned.splice(2, 1);
  }
  return cloned;
}

function buildModelCandidates(preferredModel: string | undefined, cfg: CloudflareAiConfig): string[] {
  const ordered = [preferredModel, cfg.primaryModel, cfg.fallbackModel].filter(
    (m): m is string => Boolean(m && isValidCloudflareModelId(m))
  );
  return Array.from(new Set(ordered));
}

export async function callCloudflareWorkersAi(params: {
  messages: ChatMessage[];
  tools: AgentToolDeclaration[];
  preferredModel?: string;
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
}): Promise<CloudflareAiCallResult> {
  const cfg = getCloudflareConfig();
  if (!cfg) {
    throw new Error(
      'Cloudflare Workers AI is not configured. Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in server environment secrets.'
    );
  }

  const endpoint = buildCloudflareChatEndpoint(cfg.accountId);
  const candidates = buildModelCandidates(params.preferredModel, cfg);
  const compactedMessages = compactMessagesForTokenBudget(params.messages);
  const openAiTools = toOpenAiTools(params.tools);
  const maxTokens = Math.max(256, Math.min(8192, params.maxTokens ?? 4096));

  let lastError = 'Cloudflare Workers AI request failed.';

  for (let i = 0; i < candidates.length; i += 1) {
    const model = candidates[i];
    const isFallbackAttempt = i > 0;
    const controller = new AbortController();
    const timeoutTimer = setTimeout(() => controller.abort(), 90000);
    const onOuterAbort = () => controller.abort();
    params.signal?.addEventListener('abort', onOuterAbort, { once: true });

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.apiToken}`,
          'Content-Type': 'application/json',
        },
        signal: controller.signal,
        body: JSON.stringify({
          model,
          messages: compactedMessages,
          tools: openAiTools,
          tool_choice: 'auto',
          temperature: params.temperature ?? 0.2,
          max_tokens: maxTokens,
        }),
      });

      const rawText = await response.text();
      let payload: Record<string, unknown> = {};
      try {
        payload = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : {};
      } catch {
        payload = {};
      }

      if (!response.ok) {
        const cfErrors = Array.isArray(payload.errors)
          ? (payload.errors as Array<{ message?: string }>)
              .map((e) => e?.message)
              .filter(Boolean)
              .join('; ')
          : '';
        lastError =
          cfErrors ||
          (typeof (payload.error as { message?: string } | undefined)?.message === 'string'
            ? (payload.error as { message: string }).message
            : `Cloudflare Workers AI HTTP ${response.status} on ${model}`);
        continue;
      }

      // Support both OpenAI-compatible { choices: [...] } and native { result: { response, tool_calls } } shapes
      let assistantMsg: { content?: unknown; tool_calls?: unknown } | null = null;
      if (Array.isArray(payload.choices) && payload.choices.length > 0) {
        const firstChoice = payload.choices[0] as { message?: { content?: unknown; tool_calls?: unknown } };
        if (firstChoice?.message) {
          assistantMsg = firstChoice.message;
        }
      } else if (payload.result && typeof payload.result === 'object') {
        const resObj = payload.result as Record<string, unknown>;
        assistantMsg = {
          content: resObj.response ?? resObj.content ?? '',
          tool_calls: resObj.tool_calls,
        };
      }

      if (!assistantMsg) {
        lastError = `Unexpected empty response from Cloudflare Workers AI (${model}).`;
        continue;
      }

      const toolCalls = extractToolCallsFromMessage(assistantMsg);
      const rawContent = typeof assistantMsg.content === 'string' ? assistantMsg.content : '';
      const cleanContent = toolCalls.length > 0 ? stripToolCallTags(rawContent) : rawContent.trim();

      const wireToolCalls: ChatToolCallWire[] | undefined =
        toolCalls.length > 0
          ? toolCalls.map((c) => ({
              id: c.id,
              type: 'function',
              function: {
                name: c.name,
                arguments: JSON.stringify(c.arguments),
              },
            }))
          : undefined;

      const usageObj = payload.usage as
        | { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
        | undefined;

      return {
        modelUsed: model,
        usedFallback: isFallbackAttempt,
        content: cleanContent,
        toolCalls,
        rawAssistantMessage: {
          role: 'assistant',
          content: cleanContent || null,
          ...(wireToolCalls ? { tool_calls: wireToolCalls } : {}),
        },
        usage: usageObj
          ? {
              promptTokens: usageObj.prompt_tokens,
              completionTokens: usageObj.completion_tokens,
              totalTokens: usageObj.total_tokens,
            }
          : undefined,
      };
    } catch (err) {
      if (params.signal?.aborted) {
        const abortErr = new Error('Stopped by user.');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      lastError =
        err instanceof Error
          ? err.name === 'AbortError'
            ? `Cloudflare Workers AI timed out on ${model}.`
            : err.message
          : `Network error calling Cloudflare Workers AI (${model}).`;
    } finally {
      clearTimeout(timeoutTimer);
      params.signal?.removeEventListener('abort', onOuterAbort);
    }
  }

  throw new Error(
    `All configured Cloudflare Workers AI models failed (${candidates.join(' -> ')}): ${lastError}`
  );
}
