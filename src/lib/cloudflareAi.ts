export const DEFAULT_CF_PRIMARY_MODEL = '@cf/zai-org/glm-4.7-flash';
export const DEFAULT_CF_FALLBACK_MODEL = '@cf/ibm-granite/granite-4.0-h-micro';

export interface CloudflareAiConfig {
  accountId: string;
  apiToken: string;
  primaryModel: string;
  fallbackModel: string;
}

export interface CloudflareAccountConfig extends CloudflareAiConfig {
  slot: number;
  label: string;
  accountHint: string;
}

export interface CloudflareAccountStatusSummary {
  slot: number;
  label: string;
  accountHint: string;
  status: 'ready' | 'cooldown' | 'incomplete' | 'invalid';
  active: boolean;
  cooldownRemainingSec: number;
  note?: string;
}

export interface CloudflarePoolStatus {
  configuredCount: number;
  readyCount: number;
  activeSlot: number | null;
  activeLabel: string | null;
  failoverReady: boolean;
  accounts: CloudflareAccountStatusSummary[];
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
  accountSlot?: number;
  accountLabel?: string;
  switchedAccount?: boolean;
  content: string;
  toolCalls: ParsedToolCall[];
  rawAssistantMessage: ChatMessage;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
  };
}

export const DEFAULT_ACCOUNT_COOLDOWN_MS = 15 * 60 * 1000;
const MAX_ACCOUNT_SLOTS = 10;

interface AccountCooldownState {
  cooldownUntil: number;
  reason: string;
}

const accountCooldowns = new Map<string, AccountCooldownState>();
let lastPreferredAccountId: string | null = null;

export function resetCloudflareAccountStatesForTest(): void {
  accountCooldowns.clear();
  lastPreferredAccountId = null;
}

export function isValidCloudflareAccountId(accountId: string): boolean {
  return /^[a-fA-F0-9]{16,64}$/.test(accountId.trim());
}

export function isValidCloudflareModelId(modelId: string): boolean {
  return /^@(?:cf|hf)\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(modelId.trim());
}

export function maskCloudflareAccountId(accountId: string): string {
  const trimmed = accountId.trim();
  if (!trimmed) return 'Not set';
  if (trimmed.length <= 8) return '****';
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

function resolveModelsForSlot(slot: number): { primaryModel: string; fallbackModel: string } {
  const globalPrimary = (process.env.CLOUDFLARE_AI_MODEL || '').trim();
  const globalFallback = (process.env.CLOUDFLARE_AI_FALLBACK_MODEL || '').trim();
  const slotPrimary =
    slot === 1
      ? globalPrimary
      : (process.env[`CLOUDFLARE_AI_MODEL_${slot}`] || '').trim() || globalPrimary;
  const slotFallback =
    slot === 1
      ? globalFallback
      : (process.env[`CLOUDFLARE_AI_FALLBACK_MODEL_${slot}`] || '').trim() || globalFallback;

  return {
    primaryModel: isValidCloudflareModelId(slotPrimary)
      ? slotPrimary
      : isValidCloudflareModelId(globalPrimary)
        ? globalPrimary
        : DEFAULT_CF_PRIMARY_MODEL,
    fallbackModel: isValidCloudflareModelId(slotFallback)
      ? slotFallback
      : isValidCloudflareModelId(globalFallback)
        ? globalFallback
        : DEFAULT_CF_FALLBACK_MODEL,
  };
}

interface RawSlotRead {
  slot: number;
  label: string;
  accountId: string;
  apiToken: string;
}

function readRawAccountSlots(): RawSlotRead[] {
  const slots: RawSlotRead[] = [];

  const slot1Id = (
    process.env.CLOUDFLARE_ACCOUNT_ID ||
    process.env.CLOUDFLARE_ACCOUNT_ID_1 ||
    ''
  ).trim();
  const slot1Token = (
    process.env.CLOUDFLARE_API_TOKEN ||
    process.env.CLOUDFLARE_API_TOKEN_1 ||
    ''
  ).trim();

  if (slot1Id || slot1Token) {
    slots.push({
      slot: 1,
      label: 'Account 1',
      accountId: slot1Id,
      apiToken: slot1Token,
    });
  }

  for (let slot = 2; slot <= MAX_ACCOUNT_SLOTS; slot += 1) {
    const accountId = (process.env[`CLOUDFLARE_ACCOUNT_ID_${slot}`] || '').trim();
    const apiToken = (process.env[`CLOUDFLARE_API_TOKEN_${slot}`] || '').trim();
    if (!accountId && !apiToken) continue;
    slots.push({
      slot,
      label: `Account ${slot}`,
      accountId,
      apiToken,
    });
  }

  return slots;
}

export function getCloudflareAccounts(): CloudflareAccountConfig[] {
  const rawSlots = readRawAccountSlots();
  const seenPairs = new Set<string>();
  const validAccounts: CloudflareAccountConfig[] = [];

  for (const raw of rawSlots) {
    if (!raw.accountId || !raw.apiToken) continue;
    if (!isValidCloudflareAccountId(raw.accountId)) continue;
    const dedupeKey = `${raw.accountId}:${raw.apiToken}`;
    if (seenPairs.has(dedupeKey)) continue;
    seenPairs.add(dedupeKey);

    const models = resolveModelsForSlot(raw.slot);
    validAccounts.push({
      slot: raw.slot,
      label: raw.label,
      accountId: raw.accountId,
      accountHint: maskCloudflareAccountId(raw.accountId),
      apiToken: raw.apiToken,
      primaryModel: models.primaryModel,
      fallbackModel: models.fallbackModel,
    });
  }

  return validAccounts;
}

function getOrderedUsableAccounts(now = Date.now()): {
  accounts: CloudflareAccountConfig[];
  preferredAccountId: string | null;
} {
  const accounts = getCloudflareAccounts();
  if (accounts.length === 0) {
    return { accounts: [], preferredAccountId: null };
  }

  // Clear expired cooldowns automatically so Account 1 recovers after quota reset
  for (const acc of accounts) {
    const cd = accountCooldowns.get(acc.accountId);
    if (cd && cd.cooldownUntil <= now) {
      accountCooldowns.delete(acc.accountId);
    }
  }

  const readyAccounts = accounts.filter((acc) => !accountCooldowns.has(acc.accountId));
  const cooldownAccounts = accounts
    .filter((acc) => accountCooldowns.has(acc.accountId))
    .sort((a, b) => {
      const aUntil = accountCooldowns.get(a.accountId)?.cooldownUntil ?? 0;
      const bUntil = accountCooldowns.get(b.accountId)?.cooldownUntil ?? 0;
      return aUntil - bUntil;
    });

  // If sticky preferred account is ready, put it first so ongoing steps don't bounce back to an exhausted account
  const stickyReadyIdx = lastPreferredAccountId
    ? readyAccounts.findIndex((acc) => acc.accountId === lastPreferredAccountId)
    : -1;
  if (stickyReadyIdx > 0) {
    const [sticky] = readyAccounts.splice(stickyReadyIdx, 1);
    readyAccounts.unshift(sticky);
  }

  const ordered = [...readyAccounts, ...cooldownAccounts];
  return {
    accounts: ordered,
    preferredAccountId: ordered[0]?.accountId ?? null,
  };
}

export function getCloudflareConfig(): CloudflareAiConfig | null {
  const { accounts } = getOrderedUsableAccounts();
  const first = accounts[0];
  if (!first) return null;
  return {
    accountId: first.accountId,
    apiToken: first.apiToken,
    primaryModel: first.primaryModel,
    fallbackModel: first.fallbackModel,
  };
}

export function isCloudflareAiConfigured(): boolean {
  return getCloudflareAccounts().length > 0;
}

export function getCloudflarePoolStatus(now = Date.now()): CloudflarePoolStatus {
  const rawSlots = readRawAccountSlots();
  const { accounts: orderedUsable, preferredAccountId } = getOrderedUsableAccounts(now);
  const usableBySlot = new Map(orderedUsable.map((acc) => [acc.slot, acc]));
  const summaries: CloudflareAccountStatusSummary[] = [];

  for (const raw of rawSlots) {
    const usable = usableBySlot.get(raw.slot);
    if (usable) {
      const cd = accountCooldowns.get(usable.accountId);
      const remainingSec = cd && cd.cooldownUntil > now ? Math.ceil((cd.cooldownUntil - now) / 1000) : 0;
      summaries.push({
        slot: usable.slot,
        label: usable.label,
        accountHint: usable.accountHint,
        status: remainingSec > 0 ? 'cooldown' : 'ready',
        active: usable.accountId === preferredAccountId,
        cooldownRemainingSec: remainingSec,
        ...(remainingSec > 0 && cd?.reason ? { note: cd.reason } : {}),
      });
      continue;
    }

    if (!raw.accountId || !raw.apiToken) {
      const missingKey =
        raw.slot === 1
          ? !raw.accountId
            ? 'Missing CLOUDFLARE_ACCOUNT_ID'
            : 'Missing CLOUDFLARE_API_TOKEN'
          : !raw.accountId
            ? `Missing CLOUDFLARE_ACCOUNT_ID_${raw.slot}`
            : `Missing CLOUDFLARE_API_TOKEN_${raw.slot}`;
      summaries.push({
        slot: raw.slot,
        label: raw.label,
        accountHint: maskCloudflareAccountId(raw.accountId),
        status: 'incomplete',
        active: false,
        cooldownRemainingSec: 0,
        note: missingKey,
      });
      continue;
    }

    if (!isValidCloudflareAccountId(raw.accountId)) {
      summaries.push({
        slot: raw.slot,
        label: raw.label,
        accountHint: maskCloudflareAccountId(raw.accountId),
        status: 'invalid',
        active: false,
        cooldownRemainingSec: 0,
        note: 'Account ID must be a 16-64 character hex string',
      });
    }
  }

  const readyCount = summaries.filter((s) => s.status === 'ready').length;
  const activeSummary = summaries.find((s) => s.active) ?? null;

  return {
    configuredCount: orderedUsable.length,
    readyCount,
    activeSlot: activeSummary?.slot ?? null,
    activeLabel: activeSummary?.label ?? null,
    failoverReady: orderedUsable.length >= 2,
    accounts: summaries,
  };
}

export function isCloudflareQuotaOrAuthFailure(status: number, message: string): boolean {
  if (status === 401 || status === 402 || status === 403 || status === 429) {
    return true;
  }
  const lower = message.toLowerCase();
  return (
    /quota|neuron|free allocation|daily limit|usage limit|limit exceeded|exhausted|rate limit|too many requests|credit|billing|payment required|authentication error|unauthorized|invalid.*token|not authorized/.test(
      lower
    )
  );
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
  const { accounts } = getOrderedUsableAccounts();
  if (accounts.length === 0) {
    throw new Error(
      'Cloudflare Workers AI is not configured. Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN (and optional CLOUDFLARE_ACCOUNT_ID_2 / CLOUDFLARE_API_TOKEN_2) in server environment secrets.'
    );
  }

  const compactedMessages = compactMessagesForTokenBudget(params.messages);
  const openAiTools = toOpenAiTools(params.tools);
  const maxTokens = Math.max(256, Math.min(8192, params.maxTokens ?? 4096));

  let lastError = 'Cloudflare Workers AI request failed.';
  const triedLabels: string[] = [];
  const triedModels = new Set<string>();

  for (let accountIdx = 0; accountIdx < accounts.length; accountIdx += 1) {
    const acc = accounts[accountIdx];
    const hasAnotherAccount = accountIdx < accounts.length - 1;
    const endpoint = buildCloudflareChatEndpoint(acc.accountId);
    const candidates = buildModelCandidates(params.preferredModel, acc);
    triedLabels.push(`${acc.label} (${acc.accountHint})`);

    for (let i = 0; i < candidates.length; i += 1) {
      const model = candidates[i];
      triedModels.add(model);
      const isFallbackAttempt = i > 0;
      const controller = new AbortController();
      const timeoutTimer = setTimeout(() => controller.abort(), 90000);
      const onOuterAbort = () => controller.abort();
      params.signal?.addEventListener('abort', onOuterAbort, { once: true });

      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${acc.apiToken}`,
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
          const errMsg =
            cfErrors ||
            (typeof (payload.error as { message?: string } | undefined)?.message === 'string'
              ? (payload.error as { message: string }).message
              : `Cloudflare Workers AI HTTP ${response.status} on ${model}`);
          lastError = `[${acc.label}] ${errMsg}`;

          if (isCloudflareQuotaOrAuthFailure(response.status, errMsg)) {
            accountCooldowns.set(acc.accountId, {
              cooldownUntil: Date.now() + DEFAULT_ACCOUNT_COOLDOWN_MS,
              reason: errMsg.slice(0, 140),
            });
            if (hasAnotherAccount) {
              // Fail over straight to the next configured Cloudflare account on its primary model
              break;
            }
          }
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
          lastError = `[${acc.label}] Unexpected empty response from Cloudflare Workers AI (${model}).`;
          continue;
        }

        accountCooldowns.delete(acc.accountId);
        lastPreferredAccountId = acc.accountId;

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
          accountSlot: acc.slot,
          accountLabel: acc.label,
          switchedAccount: accountIdx > 0,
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
              ? `[${acc.label}] Cloudflare Workers AI timed out on ${model}.`
              : `[${acc.label}] ${err.message}`
            : `[${acc.label}] Network error calling Cloudflare Workers AI (${model}).`;
      } finally {
        clearTimeout(timeoutTimer);
        params.signal?.removeEventListener('abort', onOuterAbort);
      }
    }
  }

  throw new Error(
    `All configured Cloudflare Workers AI accounts/models failed (${triedLabels.join(' -> ')} | ${Array.from(triedModels).join(' -> ')}): ${lastError}`
  );
}
