export const APK_AUTH_CALLBACK_SCHEME = 'handsmobile';
export const APK_AUTH_CALLBACK_HOST = 'auth-callback';
export const APK_AUTH_CALLBACK_BASE = `${APK_AUTH_CALLBACK_SCHEME}://${APK_AUTH_CALLBACK_HOST}`;
export const DEFAULT_APK_AUTH_RELAYS = [
  'https://handsmobile.ai.studio',
  'https://handsmobile-909600888417.europe-west1.run.app',
];

export function isValidApkAuthState(raw: string): boolean {
  return /^[a-zA-Z0-9_-]{8,128}$/.test(raw.trim());
}

export function generateApkAuthState(): string {
  const bytes = new Uint8Array(18);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function normalizeAuthRelayOrigin(raw: string): string | null {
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
    return parsed.origin;
  } catch {
    return null;
  }
}

export function pickApkAuthBackendCandidates(params: {
  configuredBackendUrl?: string;
  bakedBackendUrl?: string;
}): string[] {
  const rawList = [
    params.configuredBackendUrl ?? '',
    params.bakedBackendUrl ?? '',
    ...DEFAULT_APK_AUTH_RELAYS,
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of rawList) {
    const normalized = normalizeAuthRelayOrigin(item);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

export function buildApkAuthStartUrl(relayOrigin: string, state: string): string {
  const origin = normalizeAuthRelayOrigin(relayOrigin);
  if (!origin) {
    throw new Error('Invalid auth relay origin.');
  }
  if (!isValidApkAuthState(state)) {
    throw new Error('Invalid auth state token.');
  }
  return `${origin}/apk-auth?state=${encodeURIComponent(state.trim())}`;
}

export function buildApkAuthCallbackUrl(params: {
  state: string;
  idToken?: string | null;
  accessToken?: string | null;
  error?: string | null;
}): string {
  if (!isValidApkAuthState(params.state)) {
    throw new Error('Invalid auth state token.');
  }
  const search = new URLSearchParams();
  search.set('state', params.state.trim());
  if (params.idToken) search.set('id_token', params.idToken);
  if (params.accessToken) search.set('access_token', params.accessToken);
  if (params.error) search.set('error', params.error.slice(0, 240));
  return `${APK_AUTH_CALLBACK_BASE}#${search.toString()}`;
}

export function formatFirebaseAuthErrorMessage(err: unknown, currentHostname?: string): string {
  const code = (err as { code?: string })?.code || '';
  const message = err instanceof Error ? err.message : String(err || '');

  if (code === 'auth/popup-blocked') {
    return 'Sign-in popup was blocked. Allow popups for this site and try again.';
  }
  if (code === 'auth/unauthorized-domain' || message.includes('auth/unauthorized-domain')) {
    const hostLabel = currentHostname?.trim() || 'this origin';
    return `Domain "${hostLabel}" is not authorized in Firebase Authentication. Sign in from your published HandsMobile URL, or add "${hostLabel}" under Firebase Console -> Authentication -> Settings -> Authorized domains.`;
  }
  if (code === 'auth/network-request-failed') {
    return 'Network error while contacting Google Sign-In. Check your internet connection and try again.';
  }
  if (code === 'auth/account-exists-with-different-credential') {
    return 'An account already exists with this email using a different sign-in method.';
  }
  if (message.trim()) {
    return message;
  }
  return 'Could not sign in with Google.';
}
