export const BACKEND_PROTOCOL_VERSION = 2;

export const DEFAULT_HOSTED_BACKEND_URLS = [
  'https://handsmobile.ai.studio',
  'https://handsmobile-909600888417.europe-west1.run.app',
] as const;

export interface CloudflareAccountStatusView {
  slot: number;
  label: string;
  accountHint: string;
  status: 'ready' | 'cooldown' | 'incomplete' | 'invalid';
  active: boolean;
  cooldownRemainingSec: number;
  note?: string;
}

export interface CloudflarePoolStatusView {
  configuredCount: number;
  readyCount: number;
  activeSlot: number | null;
  activeLabel: string | null;
  failoverReady: boolean;
  accounts: CloudflareAccountStatusView[];
}

export interface BackendCapabilities {
  agentRun: boolean;
  agentStep: boolean;
  multiAccountCloudflare: boolean;
  inspectFiles: boolean;
  search: boolean;
  readUrl: boolean;
  apkAuth: boolean;
  updatesCheck: boolean;
  prootInstaller: boolean;
  openHandsProxy: boolean;
}

export interface BackendRuntimeConfig {
  primaryModel: string;
  fallbackModel: string;
  maxAgentStepRounds: number;
  searchResultLimit: number;
  readUrlMaxChars: number;
  recommendedBackendUrl?: string;
}

export interface NormalizedBackendStatus {
  ok: boolean;
  service: string;
  version: string;
  protocolVersion: number;
  minApkVersion: string;
  legacyBackend: boolean;
  cloudflareConfigured: boolean;
  primaryModel: string;
  fallbackModel: string;
  githubRepo: string;
  apkAuthSupported: boolean;
  mode: string;
  capabilities: BackendCapabilities;
  runtimeConfig: BackendRuntimeConfig;
  cloudflarePool?: CloudflarePoolStatusView;
}

export function isNativeCapacitorEnvironment(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as unknown as {
    Capacitor?: {
      isNativePlatform?: () => boolean;
    };
  };
  if (win.Capacitor?.isNativePlatform?.()) return true;
  const proto = window.location?.protocol || '';
  return proto === 'capacitor:' || proto === 'ionic:';
}

export function normalizeHttpsOrLoopbackOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    const isLoopback =
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === 'localhost' ||
      parsed.hostname === '[::1]';
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
      return null;
    }
    if (parsed.username || parsed.password) return null;
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/**
 * Resolves the effective backend base URL.
 * - In regular web browsers, an empty setting stays '' (same-origin relative URLs).
 * - Inside a native Capacitor APK, an empty setting automatically falls back to
 *   the baked backend URL or the hosted production URL so APK and Website decouple cleanly.
 */
export function getEffectiveBackendBase(
  configuredBackendUrl?: string,
  bakedBackendUrl?: string,
  isNative = isNativeCapacitorEnvironment()
): string {
  const configured = normalizeHttpsOrLoopbackOrigin(configuredBackendUrl ?? '');
  if (configured) return configured;

  if (!isNative) return '';

  const baked = normalizeHttpsOrLoopbackOrigin(bakedBackendUrl ?? '');
  if (baked) return baked;

  return DEFAULT_HOSTED_BACKEND_URLS[0];
}

export function pickBackendDiscoveryCandidates(params: {
  configuredBackendUrl?: string;
  bakedBackendUrl?: string;
  isNative?: boolean;
}): string[] {
  const isNative = params.isNative ?? isNativeCapacitorEnvironment();
  const candidates: string[] = [];
  const seen = new Set<string>();

  const pushIfValid = (raw?: string) => {
    const normalized = normalizeHttpsOrLoopbackOrigin(raw ?? '');
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    candidates.push(normalized);
  };

  pushIfValid(params.configuredBackendUrl);
  if (isNative) {
    pushIfValid(params.bakedBackendUrl);
    for (const url of DEFAULT_HOSTED_BACKEND_URLS) {
      pushIfValid(url);
    }
  } else if (candidates.length === 0) {
    // Web mode uses same-origin ''
    candidates.push('');
  }

  return candidates;
}

const DEFAULT_PRIMARY_MODEL = '@cf/zai-org/glm-4.7-flash';
const DEFAULT_FALLBACK_MODEL = '@cf/ibm-granite/granite-4.0-h-micro';

/**
 * Normalizes both v2 backend status payloads and legacy v1 payloads so newer APKs
 * keep working seamlessly against older deployed websites without requiring redeploys.
 */
export function parseBackendStatusPayload(raw: unknown): NormalizedBackendStatus {
  const data = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const ok = Boolean(data.ok);
  const rawProtocol = typeof data.protocolVersion === 'number' && Number.isFinite(data.protocolVersion)
    ? Math.floor(data.protocolVersion)
    : 1;
  const legacyBackend = rawProtocol < 2;

  const primaryModel =
    typeof data.primaryModel === 'string' && data.primaryModel.trim()
      ? data.primaryModel.trim()
      : DEFAULT_PRIMARY_MODEL;
  const fallbackModel =
    typeof data.fallbackModel === 'string' && data.fallbackModel.trim()
      ? data.fallbackModel.trim()
      : DEFAULT_FALLBACK_MODEL;

  const rawCaps =
    data.capabilities && typeof data.capabilities === 'object'
      ? (data.capabilities as Record<string, unknown>)
      : {};
  const rawRuntime =
    data.runtimeConfig && typeof data.runtimeConfig === 'object'
      ? (data.runtimeConfig as Record<string, unknown>)
      : {};

  const capabilities: BackendCapabilities = {
    agentRun: typeof rawCaps.agentRun === 'boolean' ? rawCaps.agentRun : ok,
    agentStep: typeof rawCaps.agentStep === 'boolean' ? rawCaps.agentStep : ok,
    multiAccountCloudflare:
      typeof rawCaps.multiAccountCloudflare === 'boolean'
        ? rawCaps.multiAccountCloudflare
        : Boolean(data.cloudflarePool),
    inspectFiles: typeof rawCaps.inspectFiles === 'boolean' ? rawCaps.inspectFiles : ok,
    search: typeof rawCaps.search === 'boolean' ? rawCaps.search : ok,
    readUrl: typeof rawCaps.readUrl === 'boolean' ? rawCaps.readUrl : ok,
    apkAuth:
      typeof rawCaps.apkAuth === 'boolean'
        ? rawCaps.apkAuth
        : Boolean(data.apkAuthSupported),
    updatesCheck: typeof rawCaps.updatesCheck === 'boolean' ? rawCaps.updatesCheck : ok,
    prootInstaller: typeof rawCaps.prootInstaller === 'boolean' ? rawCaps.prootInstaller : ok,
    openHandsProxy: typeof rawCaps.openHandsProxy === 'boolean' ? rawCaps.openHandsProxy : ok,
  };

  const maxRounds =
    typeof rawRuntime.maxAgentStepRounds === 'number' &&
    Number.isFinite(rawRuntime.maxAgentStepRounds) &&
    rawRuntime.maxAgentStepRounds >= 4
      ? Math.min(60, Math.floor(rawRuntime.maxAgentStepRounds))
      : 24;
  const searchLimit =
    typeof rawRuntime.searchResultLimit === 'number' &&
    Number.isFinite(rawRuntime.searchResultLimit) &&
    rawRuntime.searchResultLimit >= 1
      ? Math.min(20, Math.floor(rawRuntime.searchResultLimit))
      : 8;
  const readUrlMaxChars =
    typeof rawRuntime.readUrlMaxChars === 'number' &&
    Number.isFinite(rawRuntime.readUrlMaxChars) &&
    rawRuntime.readUrlMaxChars >= 1000
      ? Math.min(50000, Math.floor(rawRuntime.readUrlMaxChars))
      : 12000;

  const recommendedRaw =
    typeof rawRuntime.recommendedBackendUrl === 'string'
      ? normalizeHttpsOrLoopbackOrigin(rawRuntime.recommendedBackendUrl)
      : null;

  const rawPool = data.cloudflarePool as CloudflarePoolStatusView | undefined;
  const cloudflarePool =
    rawPool &&
    typeof rawPool === 'object' &&
    typeof rawPool.configuredCount === 'number' &&
    Array.isArray(rawPool.accounts)
      ? rawPool
      : undefined;

  return {
    ok,
    service:
      typeof data.service === 'string' && data.service.trim()
        ? data.service.trim()
        : 'HandsMobile AI Backend',
    version:
      typeof data.version === 'string' && data.version.trim() ? data.version.trim() : '1.0.0',
    protocolVersion: rawProtocol,
    minApkVersion:
      typeof data.minApkVersion === 'string' && data.minApkVersion.trim()
        ? data.minApkVersion.trim()
        : '1.0.0',
    legacyBackend,
    cloudflareConfigured: Boolean(data.cloudflareConfigured),
    primaryModel,
    fallbackModel,
    githubRepo: typeof data.githubRepo === 'string' ? data.githubRepo.trim() : '',
    apkAuthSupported: Boolean(data.apkAuthSupported ?? capabilities.apkAuth),
    mode: typeof data.mode === 'string' && data.mode.trim() ? data.mode.trim() : 'production-backend',
    capabilities,
    runtimeConfig: {
      primaryModel:
        typeof rawRuntime.primaryModel === 'string' && rawRuntime.primaryModel.trim()
          ? rawRuntime.primaryModel.trim()
          : primaryModel,
      fallbackModel:
        typeof rawRuntime.fallbackModel === 'string' && rawRuntime.fallbackModel.trim()
          ? rawRuntime.fallbackModel.trim()
          : fallbackModel,
      maxAgentStepRounds: maxRounds,
      searchResultLimit: searchLimit,
      readUrlMaxChars,
      ...(recommendedRaw ? { recommendedBackendUrl: recommendedRaw } : {}),
    },
    ...(cloudflarePool ? { cloudflarePool } : {}),
  };
}

export interface BackendProbeResult {
  reachable: boolean;
  resolvedBackendUrl: string;
  usedFallbackOrigin: boolean;
  status: NormalizedBackendStatus | null;
}

export async function probeBackendConnection(params: {
  configuredBackendUrl?: string;
  bakedBackendUrl?: string;
  isNative?: boolean;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}): Promise<BackendProbeResult> {
  const candidates = pickBackendDiscoveryCandidates({
    configuredBackendUrl: params.configuredBackendUrl,
    bakedBackendUrl: params.bakedBackendUrl,
    isNative: params.isNative,
  });
  const fetchImpl = params.fetchFn ?? globalThis.fetch;
  const timeoutMs = params.timeoutMs ?? 6000;

  for (let i = 0; i < candidates.length; i += 1) {
    const base = candidates[i];
    const url = base ? `${base}/api/backend/status` : '/api/backend/status';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, { signal: controller.signal });
      if (!res.ok) continue;
      const json = await res.json().catch(() => null);
      const parsed = parseBackendStatusPayload(json);
      if (!parsed.ok) continue;
      return {
        reachable: true,
        resolvedBackendUrl: base,
        usedFallbackOrigin: i > 0,
        status: parsed,
      };
    } catch {
      // Try next backend candidate
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    reachable: false,
    resolvedBackendUrl: candidates[0] ?? '',
    usedFallbackOrigin: false,
    status: null,
  };
}
