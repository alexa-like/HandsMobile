export const MAX_SYNC_FILE_BYTES = 200_000;
export const MAX_SYNC_FILES_PER_PROJECT = 120;
export const MAX_SYNC_MESSAGES_PER_PROJECT = 60;
export const MAX_SYNC_MESSAGE_CHARS = 16_000;

const IGNORED_DIRS = [
  'node_modules/',
  'dist/',
  'build/',
  'out/',
  '.venv/',
  'venv/',
  '__pycache__/',
  '.git/',
  '.next/',
  '.nuxt/',
  '.svelte-kit/',
  '.cache/',
  '.parcel-cache/',
  '.playwright-cli/',
  'target/',
  'vendor/',
  'coverage/',
];

const BINARY_EXT_RX = /\.(png|jpe?g|gif|webp|ico|bmp|tiff|mp4|webm|mov|mp3|wav|ogg|pdf|zip|tar|gz|7z|wasm|pyc|pyo|so|dylib|dll|exe|bin|woff2?|ttf|eot|otf|sqlite3?|db|jar|apk)$/i;

export interface SyncableFileInput {
  path: string;
  content: string;
}

export interface SyncDeltaPlan {
  toUpload: Array<{ path: string; content: string; hash: string; size: number; docId: string }>;
  toDelete: Array<{ path: string; docId: string }>;
  skippedCount: number;
  uploadBytes: number;
  nextManifest: Record<string, string>;
}

export function normalizeSyncPath(rawPath: string): string {
  return rawPath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '').trim();
}

export function shouldSyncFile(rawPath: string, sizeBytes?: number): boolean {
  const clean = normalizeSyncPath(rawPath);
  if (!clean || clean.length > 240) return false;
  if (clean.includes('..')) return false;
  if (IGNORED_DIRS.some((dir) => clean.startsWith(dir) || clean.includes(`/${dir}`))) {
    return false;
  }
  if (BINARY_EXT_RX.test(clean)) return false;
  if (typeof sizeBytes === 'number' && sizeBytes > MAX_SYNC_FILE_BYTES) return false;
  return true;
}

/**
 * Deterministic 64-bit FNV-1a hex hash (fast in both browsers and Node without crypto async overhead).
 */
export function hashTextContent(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const part2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `${part1}${part2}`;
}

export function filePathToDocId(rawPath: string): string {
  const clean = normalizeSyncPath(rawPath);
  return `f-${hashTextContent(clean)}`;
}

export function sanitizeCloudId(raw: string, fallbackPrefix = 'item'): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  const base = cleaned || `${fallbackPrefix}-${hashTextContent(raw)}`;
  return base.slice(0, 64);
}

export function computeUtf8Bytes(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/**
 * Computes minimal delta upload/delete sets against the last synced { path: hash } manifest
 * so unchanged files consume ZERO mobile data.
 */
export function computeSyncDelta(
  files: SyncableFileInput[],
  previousManifest: Record<string, string>
): SyncDeltaPlan {
  const toUpload: SyncDeltaPlan['toUpload'] = [];
  const toDelete: SyncDeltaPlan['toDelete'] = [];
  const nextManifest: Record<string, string> = {};
  let skippedCount = 0;
  let uploadBytes = 0;

  for (const file of files.slice(0, MAX_SYNC_FILES_PER_PROJECT)) {
    const clean = normalizeSyncPath(file.path);
    const size = computeUtf8Bytes(file.content);
    if (!shouldSyncFile(clean, size) || file.content.length > MAX_SYNC_FILE_BYTES) {
      continue;
    }
    const hash = hashTextContent(file.content);
    nextManifest[clean] = hash;
    if (previousManifest[clean] === hash) {
      skippedCount += 1;
      continue;
    }
    toUpload.push({
      path: clean,
      content: file.content,
      hash,
      size,
      docId: filePathToDocId(clean),
    });
    uploadBytes += size;
  }

  for (const prevPath of Object.keys(previousManifest)) {
    if (!(prevPath in nextManifest)) {
      toDelete.push({
        path: prevPath,
        docId: filePathToDocId(prevPath),
      });
    }
  }

  return { toUpload, toDelete, skippedCount, uploadBytes, nextManifest };
}

export function formatBytesCompact(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
