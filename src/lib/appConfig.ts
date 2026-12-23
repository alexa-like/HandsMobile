import {
  getEffectiveBackendBase,
  isNativeCapacitorEnvironment,
} from './backendConnection';

export const SETTINGS_STORAGE_KEY = 'handsmobile:settings:v1';

export interface AppSettings {
  backendUrl: string;
  githubRepo: string;
  autoCheckUpdates: boolean;
  prootBridgeUrl: string;
  rememberProotToken: boolean;
  savedProotToken: string;
}

declare const __APP_VERSION__: string | undefined;
declare const __APP_BUILD__: number | undefined;
declare const __APP_COMMIT__: string | undefined;
declare const __GITHUB_REPO__: string | undefined;
declare const __DEFAULT_BACKEND_URL__: string | undefined;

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

export function getAppBuild(): number {
  try {
    if (typeof __APP_BUILD__ === 'number' && Number.isFinite(__APP_BUILD__) && __APP_BUILD__ > 0) {
      return Math.floor(__APP_BUILD__);
    }
  } catch {
    // Running outside Vite bundle
  }
  return 0;
}

export function getAppCommit(): string {
  try {
    if (typeof __APP_COMMIT__ === 'string' && __APP_COMMIT__.trim()) {
      return __APP_COMMIT__.trim();
    }
  } catch {
    // Running outside Vite bundle
  }
  return '';
}

export function getBakedGithubRepo(): string {
  try {
    if (typeof __GITHUB_REPO__ === 'string' && __GITHUB_REPO__.trim()) {
      const check = normalizeGithubRepo(__GITHUB_REPO__);
      if (check.valid) return check.repo;
    }
  } catch {
    // Running outside Vite bundle
  }
  return '';
}

export function getDefaultBackendUrl(): string {
  let baked = '';
  try {
    if (typeof __DEFAULT_BACKEND_URL__ === 'string' && __DEFAULT_BACKEND_URL__.trim()) {
      const check = validateBackendUrl(__DEFAULT_BACKEND_URL__);
      if (check.valid) baked = check.normalizedUrl;
    }
  } catch {
    // Running outside Vite bundle
  }
  if (baked) return baked;
  return isNativeCapacitorEnvironment() ? getEffectiveBackendBase('', '', true) : '';
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  backendUrl: getDefaultBackendUrl(),
  githubRepo: getBakedGithubRepo(),
  autoCheckUpdates: true,
  prootBridgeUrl: 'http://127.0.0.1:4141',
  rememberProotToken: false,
  savedProotToken: '',
};

export function loadAppSettings(): AppSettings {
  const bakedRepo = getBakedGithubRepo();
  const bakedBackend = getDefaultBackendUrl();
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) {
      return {
        ...DEFAULT_APP_SETTINGS,
        backendUrl: bakedBackend,
        githubRepo: bakedRepo,
      };
    }
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      backendUrl:
        typeof parsed.backendUrl === 'string' && parsed.backendUrl.trim()
          ? parsed.backendUrl.trim()
          : bakedBackend,
      githubRepo:
        typeof parsed.githubRepo === 'string' && parsed.githubRepo.trim()
          ? parsed.githubRepo.trim()
          : bakedRepo,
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
    return {
      ...DEFAULT_APP_SETTINGS,
      backendUrl: bakedBackend,
      githubRepo: bakedRepo,
    };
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

export function extractBuildNumber(text: string): number {
  if (!text) return 0;
  const labeled = text.match(/\bbuild\s*[:#-]?\s*#?\s*(\d{2,10})\b/i);
  if (labeled) return Number(labeled[1]) || 0;
  const fileTag = text.match(/-b(\d{2,10})(?:[-.]|$)/i);
  if (fileTag) return Number(fileTag[1]) || 0;
  return 0;
}

export function extractVersionFromRelease(
  tagName: string,
  releaseName: string,
  assetName?: string
): string {
  const tagClean = tagName.trim().replace(/^v/i, '');
  if (/^\d+\.\d+(\.\d+)?/.test(tagClean)) {
    return tagClean.split('-')[0];
  }
  const sources = [releaseName, assetName ?? ''];
  for (const src of sources) {
    const m = src.match(/\bv?(\d+\.\d+\.\d+)\b/i);
    if (m) return m[1];
  }
  return '1.0.0';
}

export function extractCommitSha(text: string): string {
  if (!text) return '';
  const m = text.match(/\bcommit\s*[:#]?\s*([0-9a-f]{7,40})\b/i);
  return m ? m[1].slice(0, 7).toLowerCase() : '';
}

export function isReleaseNewer(params: {
  currentVersion: string;
  currentBuild: number;
  currentCommit?: string;
  latestVersion: string;
  latestBuild: number;
  latestCommit?: string;
}): boolean {
  const verCmp = compareSemver(params.latestVersion, params.currentVersion);
  if (verCmp > 0) return true;
  if (verCmp < 0) return false;

  if (params.latestBuild > 0 && params.currentBuild > 0) {
    if (params.latestBuild > params.currentBuild) return true;
    if (params.latestBuild < params.currentBuild) return false;
  } else if (params.latestBuild > 0 && params.currentBuild === 0) {
    return true;
  }

  const curCommit = (params.currentCommit ?? '').trim().toLowerCase().slice(0, 7);
  const newCommit = (params.latestCommit ?? '').trim().toLowerCase().slice(0, 7);
  if (curCommit && newCommit && curCommit !== newCommit) {
    return true;
  }

  return false;
}

export interface GithubReleaseAsset {
  name: string;
  browser_download_url: string;
  size: number;
  content_type?: string;
}

export interface GithubReleaseRecord {
  tag_name?: string;
  name?: string;
  body?: string;
  html_url?: string;
  published_at?: string;
  created_at?: string;
  draft?: boolean;
  assets?: GithubReleaseAsset[];
}

export interface UpdateCheckResult {
  configured: boolean;
  repo: string;
  currentVersion: string;
  currentBuild: number;
  currentCommit?: string;
  latestVersion: string;
  latestBuild: number;
  latestCommit?: string;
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
  message?: string;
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

export function evaluateGithubReleases(params: {
  repo: string;
  releases: GithubReleaseRecord[];
  currentVersion: string;
  currentBuild: number;
  currentCommit?: string;
}): UpdateCheckResult {
  const validReleases = params.releases.filter((r) => !r.draft);
  const withMetadata = validReleases.map((r) => {
    const apkAsset = pickAndroidApkAsset(Array.isArray(r.assets) ? r.assets : []);
    const tag = String(r.tag_name || '').trim();
    const title = String(r.name || tag || '').trim();
    const body = String(r.body || '');
    const latestVersion = extractVersionFromRelease(tag, title, apkAsset?.name);
    const latestBuild =
      extractBuildNumber(title) ||
      extractBuildNumber(body) ||
      extractBuildNumber(apkAsset?.name ?? '');
    const latestCommit = extractCommitSha(body);
    const ts = Date.parse(r.published_at || r.created_at || '') || 0;
    return {
      raw: r,
      apkAsset,
      title: title || `v${latestVersion}`,
      body,
      latestVersion,
      latestBuild,
      latestCommit,
      ts,
    };
  });

  // Prefer releases that actually have an APK attached; sort newest build / publish time first
  const pool = withMetadata.some((m) => m.apkAsset)
    ? withMetadata.filter((m) => m.apkAsset)
    : withMetadata;

  pool.sort((a, b) => {
    const verCmp = compareSemver(b.latestVersion, a.latestVersion);
    if (verCmp !== 0) return verCmp;
    if (b.latestBuild !== a.latestBuild) return b.latestBuild - a.latestBuild;
    return b.ts - a.ts;
  });

  const best = pool[0];
  if (!best) {
    return {
      configured: true,
      repo: params.repo,
      currentVersion: params.currentVersion,
      currentBuild: params.currentBuild,
      currentCommit: params.currentCommit,
      latestVersion: params.currentVersion,
      latestBuild: params.currentBuild,
      hasUpdate: false,
      releaseUrl: `https://github.com/${params.repo}/releases`,
      releaseName: 'No APK builds published yet',
      releaseNotes: '',
      publishedAt: '',
      apkAsset: null,
      message: 'No published APK builds found yet. Push to main to build and publish one.',
    };
  }

  const hasUpdate = isReleaseNewer({
    currentVersion: params.currentVersion,
    currentBuild: params.currentBuild,
    currentCommit: params.currentCommit,
    latestVersion: best.latestVersion,
    latestBuild: best.latestBuild,
    latestCommit: best.latestCommit,
  });

  return {
    configured: true,
    repo: params.repo,
    currentVersion: params.currentVersion,
    currentBuild: params.currentBuild,
    currentCommit: params.currentCommit,
    latestVersion: best.latestVersion,
    latestBuild: best.latestBuild,
    latestCommit: best.latestCommit,
    hasUpdate,
    releaseUrl:
      typeof best.raw.html_url === 'string' && /^https:\/\//i.test(best.raw.html_url)
        ? best.raw.html_url
        : `https://github.com/${params.repo}/releases`,
    releaseName: best.title.slice(0, 120),
    releaseNotes: best.body.slice(0, 4000),
    publishedAt: typeof best.raw.published_at === 'string' ? best.raw.published_at : '',
    apkAsset: best.apkAsset,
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
  const effectiveBase = getEffectiveBackendBase(
    backendUrl,
    getDefaultBackendUrl(),
    isNativeCapacitorEnvironment()
  );
  const path = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
  return effectiveBase ? `${effectiveBase}${path}` : path;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export interface ApkUpdateProgressEvent {
  stage: 'permission' | 'downloading' | 'verifying' | 'ready' | 'installing' | 'error' | 'cancelled';
  progress: number;
  downloadedBytes: number;
  totalBytes: number;
  speedBytesPerSec: number;
  fileName: string;
  message: string;
  conflictReason?: 'signature' | 'package' | 'downgrade' | 'corrupt' | 'network' | 'installer' | string;
}

export interface NativeApkUpdaterBridge {
  isSupported?: () => boolean;
  downloadAndInstall: (options: {
    url: string;
    fileName: string;
    expectedSize?: number;
  }) => Promise<{
    started?: boolean;
    needsPermission?: boolean;
    message?: string;
  }>;
  cancelDownload?: () => Promise<{ cancelled?: boolean }>;
  openDownloadedInstaller?: () => Promise<{
    opened?: boolean;
    needsPermission?: boolean;
    message?: string;
  }>;
  getAppVersion?: () => Promise<{
    version: string;
    build?: number;
    packageId?: string;
    signingSha256?: string;
    canInstallPackages?: boolean;
    hasReadyInstaller?: boolean;
  }>;
  addListener?: (
    eventName: 'updateProgress',
    listenerFunc: (event: ApkUpdateProgressEvent) => void
  ) => Promise<{ remove: () => Promise<void> | void }> | { remove: () => void };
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

export async function subscribeApkUpdateProgress(
  listener: (event: ApkUpdateProgressEvent) => void
): Promise<() => Promise<void> | void> {
  const updater = getNativeApkUpdater();
  if (!updater?.addListener) {
    return () => {};
  }
  try {
    const handle = await updater.addListener('updateProgress', listener);
    return () => handle?.remove?.();
  } catch {
    return () => {};
  }
}

export interface InstalledAppIdentity {
  version: string;
  build: number;
  commit: string;
  packageId?: string;
  signingSha256?: string;
  canInstallPackages?: boolean;
  hasReadyInstaller?: boolean;
}

export async function getInstalledAppIdentity(): Promise<InstalledAppIdentity> {
  const fallbackVersion = getAppVersion();
  const fallbackBuild = getAppBuild();
  const commit = getAppCommit();
  const nativeUpdater = getNativeApkUpdater();

  if (nativeUpdater?.getAppVersion) {
    try {
      const info = await nativeUpdater.getAppVersion();
      return {
        version: typeof info?.version === 'string' && info.version.trim() ? info.version.trim() : fallbackVersion,
        build:
          typeof info?.build === 'number' && Number.isFinite(info.build) && info.build > 0
            ? Math.floor(info.build)
            : fallbackBuild,
        commit,
        packageId: typeof info?.packageId === 'string' ? info.packageId : undefined,
        signingSha256: typeof info?.signingSha256 === 'string' ? info.signingSha256 : undefined,
        canInstallPackages:
          typeof info?.canInstallPackages === 'boolean' ? info.canInstallPackages : undefined,
        hasReadyInstaller:
          typeof info?.hasReadyInstaller === 'boolean' ? info.hasReadyInstaller : undefined,
      };
    } catch {
      // Fallback to Vite-baked identity
    }
  }

  return {
    version: fallbackVersion,
    build: fallbackBuild,
    commit,
  };
}

/**
 * Parses APK asset links from GitHub's non-API `releases/expanded_assets/<tag>` HTML fragment
 * as a zero-rate-limit fallback if `api.github.com` hits an unauthenticated quota limit.
 */
export function parseGithubExpandedAssetsHtml(
  repo: string,
  tag: string,
  html: string
): GithubReleaseAsset[] {
  const cleanRepo = repo.replace(/^\/+|\/+$/g, '');
  const escapedRepo = cleanRepo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(
    `href=["']([^"']*\\/${escapedRepo}\\/releases\\/download\\/[^"']+\\.apk)["']`,
    'gi'
  );

  const seen = new Set<string>();
  const assets: GithubReleaseAsset[] = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html)) !== null) {
    const rawHref = match[1];
    const url = rawHref.startsWith('http') ? rawHref : `https://github.com${rawHref}`;
    if (seen.has(url)) continue;
    seen.add(url);

    const fileName = decodeURIComponent(url.split('/').pop() || `HandsMobile-${tag}.apk`);
    // Try reading nearby size text (e.g. "45.2 MB" or "48000 KB") inside the following list block
    const snippet = html.slice(match.index, Math.min(html.length, match.index + 650));
    const sizeMatch = snippet.match(/(\d+(?:\.\d+)?)\s*(MB|KB|Bytes?)\b/i);
    let size = 0;
    if (sizeMatch) {
      const val = Number(sizeMatch[1]);
      const unit = sizeMatch[2].toUpperCase();
      if (Number.isFinite(val)) {
        if (unit === 'MB') size = Math.round(val * 1024 * 1024);
        else if (unit === 'KB') size = Math.round(val * 1024);
        else size = Math.round(val);
      }
    }

    assets.push({
      name: fileName,
      browser_download_url: url,
      size,
    });
  }
  return assets;
}
