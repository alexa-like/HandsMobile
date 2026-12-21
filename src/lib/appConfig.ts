export const SETTINGS_STORAGE_KEY = 'handsmobile:settings:v1';

export interface AppSettings {
  backendUrl: string;
  githubRepo: string;
  autoCheckUpdates: boolean;
  prootBridgeUrl: string;
  rememberProotToken: boolean;
  savedProotToken: string;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  backendUrl: '',
  githubRepo: '',
  autoCheckUpdates: true,
  prootBridgeUrl: 'http://127.0.0.1:4141',
  rememberProotToken: false,
  savedProotToken: '',
};

declare const __APP_VERSION__: string | undefined;

export function getAppVersion(): string {
  try {
    if (typeof __APP_VERSION__ === 'string' && __APP_VERSION__.trim()) {
      return __APP_VERSION__.trim();
    }
  } catch {
    // Running outside Vite bundle (e.g. node:test)
  }
  return '1.0.0';
}

export function loadAppSettings(): AppSettings {
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_APP_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      backendUrl: typeof parsed.backendUrl === 'string' ? parsed.backendUrl : '',
      githubRepo: typeof parsed.githubRepo === 'string' ? parsed.githubRepo : '',
      autoCheckUpdates:
        typeof parsed.autoCheckUpdates === 'boolean' ? parsed.autoCheckUpdates : true,
      prootBridgeUrl:
        typeof parsed.prootBridgeUrl === 'string' && parsed.prootBridgeUrl.trim()
          ? parsed.prootBridgeUrl.trim()
          : DEFAULT_APP_SETTINGS.prootBridgeUrl,
      rememberProotToken: Boolean(parsed.rememberProotToken),
      savedProotToken:
        parsed.rememberProotToken && typeof parsed.savedProotToken === 'string'
          ? parsed.savedProotToken
          : '',
    };
  } catch {
    return { ...DEFAULT_APP_SETTINGS };
  }
}

export function saveAppSettings(settings: AppSettings): void {
  try {
    const toStore: AppSettings = {
      ...settings,
      savedProotToken: settings.rememberProotToken ? settings.savedProotToken : '',
    };
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(toStore));
  } catch {
    // Ignore storage quota or restricted mode errors
  }
}

export function normalizeGithubRepo(raw: string): {
  valid: boolean;
  repo: string;
  reason?: string;
} {
  let cleaned = raw.trim();
  if (!cleaned) {
    return { valid: false, repo: '', reason: 'Enter a GitHub repository (owner/repo).' };
  }

  cleaned = cleaned
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '');

  const parts = cleaned.split('/');
  if (parts.length !== 2) {
    return { valid: false, repo: '', reason: 'Use the format owner/repository (for example, alice/HandsMobile).' };
  }

  const [owner, repo] = parts;
  const partPattern = /^[A-Za-z0-9._-]+$/;
  if (!partPattern.test(owner) || !partPattern.test(repo) || owner === '..' || repo === '..') {
    return { valid: false, repo: '', reason: 'Repository name contains invalid characters.' };
  }

  return { valid: true, repo: `${owner}/${repo}` };
}

function parseSemverParts(version: string): number[] | null {
  const cleaned = version.trim().replace(/^v/i, '').split('-')[0].split('+')[0];
  if (!/^\d+(\.\d+){0,2}$/.test(cleaned)) return null;
  const parts = cleaned.split('.').map((n) => Number(n));
  while (parts.length < 3) parts.push(0);
  return parts;
}

/**
 * Returns 1 if a > b, -1 if a < b, 0 if equal (or invalid).
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemverParts(a);
  const pb = parseSemverParts(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] > pb[i]) return 1;
    if (pa[i] < pb[i]) return -1;
  }
  return 0;
}

export interface GithubReleaseAsset {
  name: string;
  browser_download_url: string;
  size: number;
  content_type?: string;
}

export interface UpdateCheckResult {
  repo: string;
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseUrl: string;
  releaseName: string;
  releaseNotes: string;
  publishedAt: string;
  apkAsset: {
    name: string;
    downloadUrl: string;
    size: number;
  } | null;
}

export function pickAndroidApkAsset(
  assets: GithubReleaseAsset[]
): { name: string; downloadUrl: string; size: number } | null {
  const apkAssets = assets.filter(
    (a) =>
      typeof a?.name === 'string' &&
      a.name.toLowerCase().endsWith('.apk') &&
      typeof a.browser_download_url === 'string' &&
      /^https:\/\//i.test(a.browser_download_url)
  );
  if (apkAssets.length === 0) return null;

  const preferred =
    apkAssets.find((a) => /release/i.test(a.name)) ??
    apkAssets.find((a) => /universal|arm64/i.test(a.name)) ??
    apkAssets[0];

  return {
    name: preferred.name,
    downloadUrl: preferred.browser_download_url,
    size: typeof preferred.size === 'number' ? preferred.size : 0,
  };
}

export function validateBackendUrl(raw: string): {
  valid: boolean;
  normalizedUrl: string;
  reason?: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: true, normalizedUrl: '' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, normalizedUrl: '', reason: 'Enter a valid URL starting with https://.' };
  }
  const isLoopback = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
    return {
      valid: false,
      normalizedUrl: '',
      reason: 'Hosted backend URL must use https:// (http:// is allowed only for localhost).',
    };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, normalizedUrl: '', reason: 'Remove embedded credentials from the URL.' };
  }
  return { valid: true, normalizedUrl: parsed.origin + parsed.pathname.replace(/\/+$/, '') };
}

export function validateProotBridgeUrl(raw: string): {
  valid: boolean;
  normalizedUrl: string;
  reason?: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: false, normalizedUrl: '', reason: 'Enter your Ubuntu PRoot bridge URL.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, normalizedUrl: '', reason: 'Enter a valid URL (default: http://127.0.0.1:4141).' };
  }
  const isLoopback =
    parsed.hostname === '127.0.0.1' ||
    parsed.hostname === 'localhost' ||
    parsed.hostname === '[::1]';
  if (parsed.protocol === 'http:' && !isLoopback) {
    return {
      valid: false,
      normalizedUrl: '',
      reason: 'Use http://127.0.0.1:4141 for local phone PRoot, or https:// for a remote tunnel.',
    };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { valid: false, normalizedUrl: '', reason: 'Only http:// (localhost) or https:// URLs are supported.' };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, normalizedUrl: '', reason: 'Do not embed credentials in the URL; use the pairing token field.' };
  }
  return { valid: true, normalizedUrl: parsed.origin + parsed.pathname.replace(/\/+$/, '') };
}

export function resolveApiUrl(apiPath: string, backendUrl?: string): string {
  const base = (backendUrl ?? '').trim().replace(/\/+$/, '');
  const path = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
  return base ? `${base}${path}` : path;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export interface NativeApkUpdaterBridge {
  isSupported?: () => boolean;
  downloadAndInstall: (options: { url: string; fileName: string }) => Promise<{
    started?: boolean;
    needsPermission?: boolean;
    message?: string;
  }>;
  getAppVersion?: () => Promise<{ version: string; build?: number }>;
}

export function getNativeApkUpdater(): NativeApkUpdaterBridge | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    Capacitor?: {
      isNativePlatform?: () => boolean;
      Plugins?: {
        ApkUpdater?: NativeApkUpdaterBridge;
      };
    };
  };
  if (win.Capacitor?.isNativePlatform?.() && win.Capacitor.Plugins?.ApkUpdater) {
    return win.Capacitor.Plugins.ApkUpdater;
  }
  return null;
}
