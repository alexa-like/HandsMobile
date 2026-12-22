export interface ToolchainProbe {
  bash: string;
  git: string;
  node: string;
  npm: string;
  python3: string;
}

export interface ToolchainAssessment {
  ready: boolean;
  missing: Array<keyof ToolchainProbe>;
  npmMissingWithNode: boolean;
  repairHint: string | null;
}

export function isValidLocalProjectId(id: string): boolean {
  return /^[a-z0-9][a-z0-9_-]{0,63}$/.test(id.trim().toLowerCase());
}

export function slugifyProjectName(name: string): string {
  const cleaned = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!cleaned) return 'project';
  return cleaned.slice(0, 32);
}

export function classifyToolchainStatus(tools: ToolchainProbe): ToolchainAssessment {
  const keys: Array<keyof ToolchainProbe> = ['bash', 'git', 'node', 'npm', 'python3'];
  const missing = keys.filter((k) => !tools[k] || !tools[k].trim());
  const npmMissingWithNode = Boolean(tools.node?.trim()) && (!tools.npm || !tools.npm.trim());
  let repairHint: string | null = null;

  if (npmMissingWithNode) {
    repairHint =
      'Node.js is installed, but npm is missing or unlinked. Tap Verify / Repair Packages to reinstall nodejs-lts and relink npm.';
  } else if (missing.length > 0) {
    repairHint = `Missing tools: ${missing.join(', ')}. Tap Install or Verify / Repair Packages to finish setup.`;
  }

  return {
    ready: missing.length === 0,
    missing,
    npmMissingWithNode,
    repairHint,
  };
}

const PREVIEW_MIME_MAP: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
};

export function getPreviewMimeType(filePath: string): string {
  const idx = filePath.lastIndexOf('.');
  if (idx < 0) return 'application/octet-stream';
  const ext = filePath.slice(idx).toLowerCase();
  return PREVIEW_MIME_MAP[ext] ?? 'application/octet-stream';
}

export function isSafeRelativePreviewPath(rawPath: string): boolean {
  if (!rawPath || rawPath.includes('\0') || rawPath.includes('\\')) return false;
  const normalized = rawPath.replace(/^\/+/, '');
  const segments = normalized.split('/');
  return segments.every((seg) => seg !== '..');
}

export interface RateLimitDecision {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

export class SlidingWindowRateLimiter {
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly buckets = new Map<string, number[]>();

  constructor(maxRequests: number, windowMs: number) {
    this.maxRequests = Math.max(1, maxRequests);
    this.windowMs = Math.max(1000, windowMs);
  }

  check(key: string, now = Date.now()): RateLimitDecision {
    const cutoff = now - this.windowMs;
    const prev = this.buckets.get(key) ?? [];
    const active = prev.filter((ts) => ts > cutoff);

    if (active.length >= this.maxRequests) {
      const oldest = active[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      this.buckets.set(key, active);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSec,
      };
    }

    active.push(now);
    this.buckets.set(key, active);

    // Opportunistic pruning if map grows large
    if (this.buckets.size > 500) {
      for (const [bucketKey, timestamps] of this.buckets.entries()) {
        if (timestamps.length === 0 || timestamps[timestamps.length - 1] <= cutoff) {
          this.buckets.delete(bucketKey);
        }
      }
    }

    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - active.length),
      retryAfterSec: 0,
    };
  }
}

export type ActiveWorkspaceMode = 'phone-linux' | 'cloud' | 'proot' | 'openhands';

export function resolveWorkspaceModeLabel(params: {
  isNative: boolean;
  localShellActive: boolean;
  prootConnected: boolean;
  openHandsConnected: boolean;
}): { mode: ActiveWorkspaceMode; label: string; isAdvanced: boolean } {
  if (params.localShellActive) {
    return { mode: 'phone-linux', label: 'Phone Linux', isAdvanced: false };
  }
  if (params.openHandsConnected) {
    return { mode: 'openhands', label: 'OpenHands', isAdvanced: true };
  }
  if (params.prootConnected) {
    return { mode: 'proot', label: 'External PRoot', isAdvanced: true };
  }
  return {
    mode: 'cloud',
    label: params.isNative ? 'Cloud Workspace' : 'Cloud Workspace',
    isAdvanced: false,
  };
}
