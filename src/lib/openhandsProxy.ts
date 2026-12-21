export type OpenHandsApiMode = 'v1' | 'legacy';

export interface UrlCheckResult {
  valid: boolean;
  normalizedUrl: string;
  isLocal?: boolean;
  reason?: string;
}

const PRIVATE_HOST_PATTERNS: RegExp[] = [
  /^localhost$/i,
  /^localhost\./i,
  /\.local$/i,
  /\.internal$/i,
  /^0\.0\.0\.0$/,
  /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/,
  /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/,
  /^192\.168\.\d{1,3}\.\d{1,3}$/,
  /^169\.254\.\d{1,3}\.\d{1,3}$/,
  /^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/,
  /^\[?::1\]?$/,
  /^\[?fe80:/i,
  /^\[?fc00:/i,
  /^\[?fd[0-9a-f]{2}:/i,
  /^\[?::ffff:(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[0-1])\.)/i,
];

function isPrivateHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().trim();
  if (!lower) return true;
  if (PRIVATE_HOST_PATTERNS.some((p) => p.test(lower))) return true;
  if (/^\d+$/.test(lower) || /^0x[0-9a-f]+$/i.test(lower)) return true;
  return false;
}

export function validatePublicOpenHandsUrl(raw: string): UrlCheckResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: false, normalizedUrl: '', reason: 'Enter your OpenHands server URL.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      normalizedUrl: '',
      reason: 'Use a full URL starting with https:// (for example https://openhands.yourdomain.com).',
    };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { valid: false, normalizedUrl: '', reason: 'Only https:// or http:// URLs are supported.' };
  }
  if (parsed.username || parsed.password) {
    return {
      valid: false,
      normalizedUrl: '',
      reason: 'Do not include usernames or passwords inside the URL.',
    };
  }
  const normalizedUrl = parsed.origin + parsed.pathname.replace(/\/+$/, '');
  if (isPrivateHost(parsed.hostname)) {
    return {
      valid: false,
      normalizedUrl,
      isLocal: true,
      reason:
        'Localhost and private network URLs cannot be reached from this hosted workspace. Expose your local OpenHands container over HTTPS (for example via Cloudflare Tunnel, ngrok, Fly.io, or Cloud Run) and paste that public URL here.',
    };
  }
  return { valid: true, normalizedUrl };
}

export function validateOpenHandsConversationId(id: string): boolean {
  return /^[a-zA-Z0-9_-]{4,128}$/.test(id.trim());
}

export function sanitizeBearerHeader(token: unknown): Record<string, string> {
  if (typeof token !== 'string') return {};
  const trimmed = token.trim();
  if (!trimmed || trimmed.length > 2048 || /[\r\n]/.test(trimmed)) return {};
  return { Authorization: `Bearer ${trimmed}` };
}

export function validateOpenHandsFilePath(raw: string): string | null {
  const cleaned = raw.replace(/\\/g, '/').trim().replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('\0') || cleaned.length > 500) return null;
  if (cleaned.split('/').includes('..')) return null;
  return cleaned;
}

export interface NormalizedOpenHandsConversation {
  id: string;
  title: string;
  status: string;
  updatedAt: string;
}

export interface NormalizedOpenHandsEvent {
  id: string;
  source: 'user' | 'agent' | 'tool' | 'system';
  kind: string;
  message: string;
  command?: string;
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  path?: string;
  timestamp: string;
}

export function normalizeConversationList(json: unknown): NormalizedOpenHandsConversation[] {
  const arr = Array.isArray(json)
    ? json
    : Array.isArray((json as { results?: unknown[] } | null)?.results)
      ? (json as { results: unknown[] }).results
      : Array.isArray((json as { items?: unknown[] } | null)?.items)
        ? (json as { items: unknown[] }).items
        : [];

  return arr
    .map((item) => {
      const rec = (item ?? {}) as Record<string, unknown>;
      const id = String(rec.conversation_id ?? rec.id ?? '').trim();
      if (!id) return null;
      return {
        id,
        title: String(rec.title ?? rec.name ?? `Session ${id.slice(0, 8)}`),
        status: String(rec.status ?? 'active'),
        updatedAt: String(rec.last_updated_at ?? rec.updated_at ?? rec.created_at ?? new Date().toISOString()),
      };
    })
    .filter((x): x is NormalizedOpenHandsConversation => x !== null);
}

export function normalizeOpenHandsEvents(json: unknown): NormalizedOpenHandsEvent[] {
  const arr = Array.isArray(json)
    ? json
    : Array.isArray((json as { events?: unknown[] } | null)?.events)
      ? (json as { events: unknown[] }).events
      : [];

  return arr.map((raw, idx) => {
    const rec = (raw ?? {}) as Record<string, unknown>;
    const args = (rec.args && typeof rec.args === 'object' ? rec.args : {}) as Record<string, unknown>;
    const extras = (rec.extras && typeof rec.extras === 'object' ? rec.extras : {}) as Record<string, unknown>;
    const sourceRaw = String(rec.source ?? '').toLowerCase();
    const action = typeof rec.action === 'string' ? rec.action : '';
    const observation = typeof rec.observation === 'string' ? rec.observation : '';
    const kind = action || observation || String(rec.kind ?? 'event');

    const command =
      typeof args.command === 'string'
        ? args.command
        : typeof extras.command === 'string'
          ? extras.command
          : undefined;
    const filePath =
      typeof args.path === 'string'
        ? args.path
        : typeof extras.path === 'string'
          ? extras.path
          : undefined;

    const message =
      typeof rec.message === 'string'
        ? rec.message
        : typeof rec.content === 'string'
          ? rec.content
          : typeof args.content === 'string'
            ? args.content
            : typeof command === 'string'
              ? command
              : JSON.stringify(args);

    let source: NormalizedOpenHandsEvent['source'] = 'tool';
    if (sourceRaw === 'user') source = 'user';
    else if (sourceRaw === 'agent' && (action === 'message' || kind === 'message' || !action)) source = 'agent';
    else if (sourceRaw === 'environment') source = 'system';

    const exitCode =
      typeof extras.exit_code === 'number'
        ? extras.exit_code
        : typeof rec.exit_code === 'number'
          ? rec.exit_code
          : undefined;

    return {
      id: String(rec.id ?? `evt-${idx}`),
      source,
      kind,
      message,
      command,
      stdout: observation === 'run' && typeof rec.content === 'string' ? rec.content : undefined,
      exitCode,
      path: filePath,
      timestamp: String(rec.timestamp ?? new Date().toISOString()),
    };
  });
}

export function buildOpenHandsPaths(mode: OpenHandsApiMode, conversationId?: string, filePath?: string) {
  const encodedId = conversationId ? encodeURIComponent(conversationId.trim()) : '';
  const encodedFile = filePath ? encodeURIComponent(filePath) : '';

  if (mode === 'v1') {
    return {
      listConversations: '/api/v1/app-conversations/search?limit=25',
      createConversation: '/api/v1/app-conversations',
      events: `/api/v1/conversation/${encodedId}/events?limit=80`,
      sendMessage: `/api/v1/app-conversations/${encodedId}/send-message`,
      listFiles: `/api/v1/app-conversations/${encodedId}/files`,
      readFile: `/api/v1/app-conversations/${encodedId}/file?file_path=${encodedFile}`,
    };
  }

  return {
    listConversations: '/api/conversations?limit=25',
    createConversation: '/api/conversations',
    events: `/api/conversations/${encodedId}/events?limit=80`,
    sendMessage: `/api/conversations/${encodedId}/message`,
    listFiles: `/api/conversations/${encodedId}/list-files`,
    readFile: `/api/conversations/${encodedId}/select-file?file=${encodedFile}`,
  };
}
