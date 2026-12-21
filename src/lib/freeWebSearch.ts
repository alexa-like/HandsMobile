import dns from 'node:dns/promises';
import net from 'node:net';

export type SearchSourceFilter = 'all' | 'web' | 'docs' | 'stackoverflow' | 'github';

export interface FreeSearchResult {
  title: string;
  url: string;
  snippet: string;
  source: 'DuckDuckGo' | 'MDN' | 'StackOverflow' | 'GitHub';
}

export interface FreeSearchResponse {
  query: string;
  providersUsed: string[];
  results: FreeSearchResult[];
  warnings: string[];
}

export interface WebPageReadResult {
  url: string;
  finalUrl: string;
  title: string;
  contentType: string;
  text: string;
  truncated: boolean;
}

const MAX_RESPONSE_BYTES = 512 * 1024;
const MAX_PAGE_TEXT_CHARS = 12000;
const REQUEST_TIMEOUT_MS = 10000;
const MAX_REDIRECT_HOPS = 3;

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

export function isPrivateOrReservedIp(ip: string): boolean {
  const cleaned = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const version = net.isIP(cleaned);
  if (version === 4) {
    const parts = cleaned.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // multicast / reserved
    return false;
  }
  if (version === 6) {
    if (cleaned === '::' || cleaned === '::1') return true;
    if (cleaned.startsWith('fc') || cleaned.startsWith('fd')) return true; // ULA
    if (/^fe[89ab]/.test(cleaned)) return true; // link-local
    const mappedV4 = cleaned.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mappedV4) return isPrivateOrReservedIp(mappedV4[1]);
    return false;
  }
  return true;
}

export function validateSafePublicHttpUrl(
  rawUrl: string
): { valid: true; url: URL } | { valid: false; reason: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: false, reason: 'URL cannot be empty.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, reason: 'Invalid URL format.' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { valid: false, reason: 'Only http:// and https:// URLs are allowed.' };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, reason: 'URLs containing credentials are not allowed.' };
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname) {
    return { valid: false, reason: 'URL is missing a hostname.' };
  }
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname === 'metadata.google.internal'
  ) {
    return { valid: false, reason: 'Local or internal hostnames are blocked.' };
  }

  if (net.isIP(hostname) && isPrivateOrReservedIp(hostname)) {
    return { valid: false, reason: 'Private, loopback, or reserved IP addresses are blocked.' };
  }

  return { valid: true, url: parsed };
}

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    });
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

export function unwrapDuckDuckGoUrl(rawHref: string): string | null {
  const decodedHref = decodeHtmlEntities(rawHref.trim());
  if (!decodedHref) return null;

  let candidate = decodedHref;
  if (candidate.startsWith('//')) {
    candidate = `https:${candidate}`;
  }

  try {
    const parsed = new URL(candidate);
    if (
      (parsed.hostname === 'duckduckgo.com' || parsed.hostname.endsWith('.duckduckgo.com')) &&
      parsed.pathname === '/l/'
    ) {
      const target = parsed.searchParams.get('uddg');
      if (!target) return null;
      candidate = target;
    } else if (
      (parsed.hostname === 'duckduckgo.com' || parsed.hostname.endsWith('.duckduckgo.com')) &&
      parsed.pathname.startsWith('/y.js')
    ) {
      return null; // Skip ad tracking links
    }
  } catch {
    return null;
  }

  const check = validateSafePublicHttpUrl(candidate);
  return check.valid ? check.url.toString() : null;
}

export function parseDuckDuckGoHtml(html: string, limit = 6): FreeSearchResult[] {
  if (!html || /anomaly-modal|captcha/i.test(html)) {
    return [];
  }

  const results: FreeSearchResult[] = [];
  const seen = new Set<string>();

  const anchorRegex = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const snippetRegex = /<a[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/gi;

  const anchors: Array<{ href: string; title: string; index: number }> = [];
  let match: RegExpExecArray | null;
  while ((match = anchorRegex.exec(html)) !== null) {
    anchors.push({ href: match[1], title: stripTags(match[2]), index: match.index });
  }

  const snippets: Array<{ text: string; index: number }> = [];
  while ((match = snippetRegex.exec(html)) !== null) {
    snippets.push({ text: stripTags(match[1]), index: match.index });
  }

  for (let i = 0; i < anchors.length && results.length < limit; i += 1) {
    const anchor = anchors[i];
    const cleanUrl = unwrapDuckDuckGoUrl(anchor.href);
    if (!cleanUrl || !anchor.title || seen.has(cleanUrl)) continue;

    const nextAnchorIdx = i + 1 < anchors.length ? anchors[i + 1].index : Number.POSITIVE_INFINITY;
    const matchingSnippet = snippets.find((s) => s.index > anchor.index && s.index < nextAnchorIdx);

    seen.add(cleanUrl);
    results.push({
      title: anchor.title,
      url: cleanUrl,
      snippet: matchingSnippet?.text || '',
      source: 'DuckDuckGo',
    });
  }

  return results;
}

export function htmlToReadableText(html: string, maxChars = MAX_PAGE_TEXT_CHARS): {
  title: string;
  text: string;
  truncated: boolean;
} {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? stripTags(titleMatch[1]) : '';

  // Prefer primary article/main region when available so nav/sidebar boilerplate is skipped
  const articleMatch = html.match(/<article[^>]*>([\s\S]*?)<\/article>/i);
  const mainMatch = html.match(/<main[^>]*>([\s\S]*?)<\/main>/i);
  let targetHtml = html;
  if (articleMatch && stripTags(articleMatch[1]).length > 180) {
    targetHtml = articleMatch[1];
  } else if (mainMatch && stripTags(mainMatch[1]).length > 180) {
    targetHtml = mainMatch[1];
  }

  const withoutNoise = targetHtml
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(head|script|style|noscript|svg|iframe|template|nav|header|footer|aside|form)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/article|\/pre|\/blockquote)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  const decoded = decodeHtmlEntities(withoutNoise)
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\r/g, '')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (decoded.length <= maxChars) {
    return { title, text: decoded, truncated: false };
  }
  return {
    title,
    text: `${decoded.slice(0, maxChars)}\n\n...[truncated]`,
    truncated: true,
  };
}

async function assertHostnameIsPublic(url: URL): Promise<void> {
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new Error('Blocked private or loopback IP address.');
    }
    return;
  }

  const records = await dns.lookup(hostname, { all: true });
  if (!records.length) {
    throw new Error(`Could not resolve hostname: ${hostname}`);
  }
  for (const record of records) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new Error(`Blocked URL resolving to private/reserved IP (${hostname}).`);
    }
  }
}

async function readResponseWithLimit(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) {
    return (await response.text()).slice(0, maxBytes);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    const remaining = maxBytes - total;
    if (remaining <= 0) {
      await reader.cancel();
      break;
    }
    if (value.byteLength > remaining) {
      chunks.push(value.subarray(0, remaining));
      total += remaining;
      await reader.cancel();
      break;
    }
    chunks.push(value);
    total += value.byteLength;
  }

  return Buffer.concat(chunks, total).toString('utf-8');
}

export async function searchDuckDuckGoWeb(query: string, limit = 6): Promise<FreeSearchResult[]> {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const res = await fetch(url, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: {
      'User-Agent': BROWSER_USER_AGENT,
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'en-US,en;q=0.9',
    },
  });
  if (!res.ok) {
    throw new Error(`DuckDuckGo returned HTTP ${res.status}.`);
  }
  const html = await readResponseWithLimit(res, MAX_RESPONSE_BYTES);
  return parseDuckDuckGoHtml(html, limit);
}

export async function searchMdnDocs(query: string, limit = 4): Promise<FreeSearchResult[]> {
  const url = `https://developer.mozilla.org/api/v1/search?q=${encodeURIComponent(query)}&size=${limit}`;
  const res = await fetch(url, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: { Accept: 'application/json', 'User-Agent': 'HandsMobile/1.0' },
  });
  if (!res.ok) {
    throw new Error(`MDN returned HTTP ${res.status}.`);
  }
  const data = (await res.json()) as {
    documents?: Array<{ mdn_url?: string; title?: string; summary?: string }>;
  };
  const docs = Array.isArray(data.documents) ? data.documents : [];
  return docs
    .filter((d) => typeof d.mdn_url === 'string' && typeof d.title === 'string')
    .slice(0, limit)
    .map((d) => ({
      title: d.title as string,
      url: `https://developer.mozilla.org${d.mdn_url}`,
      snippet: typeof d.summary === 'string' ? d.summary.replace(/\s+/g, ' ').trim() : '',
      source: 'MDN' as const,
    }));
}

export async function searchStackOverflow(query: string, limit = 4): Promise<FreeSearchResult[]> {
  const url =
    `https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=relevance` +
    `&q=${encodeURIComponent(query)}&site=stackoverflow&pagesize=${limit}`;
  const res = await fetch(url, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: { Accept: 'application/json', 'User-Agent': 'HandsMobile/1.0' },
  });
  if (!res.ok) {
    throw new Error(`StackOverflow returned HTTP ${res.status}.`);
  }
  const data = (await res.json()) as {
    items?: Array<{
      title?: string;
      link?: string;
      score?: number;
      is_answered?: boolean;
      tags?: string[];
    }>;
  };
  const items = Array.isArray(data.items) ? data.items : [];
  return items
    .filter((item) => typeof item.link === 'string' && typeof item.title === 'string')
    .slice(0, limit)
    .map((item): FreeSearchResult | null => {
      const check = validateSafePublicHttpUrl(item.link as string);
      if (!check.valid) return null;
      const metaParts = [
        typeof item.score === 'number' ? `Score: ${item.score}` : '',
        item.is_answered ? 'Answered' : '',
        Array.isArray(item.tags) && item.tags.length ? `Tags: ${item.tags.slice(0, 4).join(', ')}` : '',
      ].filter(Boolean);
      return {
        title: decodeHtmlEntities(item.title as string),
        url: check.url.toString(),
        snippet: metaParts.join(' · '),
        source: 'StackOverflow',
      };
    })
    .filter((entry): entry is FreeSearchResult => entry !== null);
}

export async function searchGitHubRepos(query: string, limit = 4): Promise<FreeSearchResult[]> {
  const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&per_page=${limit}`;
  const res = await fetch(url, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'HandsMobile/1.0',
    },
  });
  if (!res.ok) {
    throw new Error(`GitHub returned HTTP ${res.status}.`);
  }
  const data = (await res.json()) as {
    items?: Array<{
      full_name?: string;
      html_url?: string;
      description?: string | null;
      stargazers_count?: number;
      language?: string | null;
    }>;
  };
  const items = Array.isArray(data.items) ? data.items : [];
  return items
    .filter((item) => typeof item.html_url === 'string' && typeof item.full_name === 'string')
    .slice(0, limit)
    .map((item): FreeSearchResult | null => {
      const check = validateSafePublicHttpUrl(item.html_url as string);
      if (!check.valid) return null;
      const parts = [
        item.description?.trim() || '',
        typeof item.stargazers_count === 'number' ? `Stars: ${item.stargazers_count}` : '',
        item.language ? `Language: ${item.language}` : '',
      ].filter(Boolean);
      return {
        title: item.full_name as string,
        url: check.url.toString(),
        snippet: parts.join(' · '),
        source: 'GitHub',
      };
    })
    .filter((entry): entry is FreeSearchResult => entry !== null);
}

export async function searchFreeWeb(
  rawQuery: string,
  options: { source?: SearchSourceFilter; limit?: number } = {}
): Promise<FreeSearchResponse> {
  const query = rawQuery.trim().slice(0, 300);
  if (!query) {
    return { query: '', providersUsed: [], results: [], warnings: ['Search query cannot be empty.'] };
  }

  const source: SearchSourceFilter = options.source ?? 'all';
  const maxResults = Math.min(Math.max(options.limit ?? 8, 1), 12);

  const tasks: Array<{ name: string; run: () => Promise<FreeSearchResult[]> }> = [];
  if (source === 'web') {
    tasks.push({ name: 'DuckDuckGo', run: () => searchDuckDuckGoWeb(query, maxResults) });
  } else if (source === 'docs') {
    tasks.push({ name: 'MDN', run: () => searchMdnDocs(query, maxResults) });
  } else if (source === 'stackoverflow') {
    tasks.push({ name: 'StackOverflow', run: () => searchStackOverflow(query, maxResults) });
  } else if (source === 'github') {
    tasks.push({ name: 'GitHub', run: () => searchGitHubRepos(query, maxResults) });
  } else {
    tasks.push(
      { name: 'DuckDuckGo', run: () => searchDuckDuckGoWeb(query, 5) },
      { name: 'MDN', run: () => searchMdnDocs(query, 3) }
    );
  }

  const settled = await Promise.allSettled(tasks.map((t) => t.run()));
  const providersUsed: string[] = [];
  const warnings: string[] = [];
  const deduped: FreeSearchResult[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < settled.length; i += 1) {
    const outcome = settled[i];
    const name = tasks[i].name;
    if (outcome.status === 'fulfilled') {
      if (outcome.value.length > 0) {
        providersUsed.push(name);
        for (const item of outcome.value) {
          if (!seen.has(item.url) && deduped.length < maxResults) {
            seen.add(item.url);
            deduped.push(item);
          }
        }
      }
    } else {
      warnings.push(outcome.reason instanceof Error ? outcome.reason.message : `${name} search failed.`);
    }
  }

  // Fallback to StackOverflow automatically if 'all' produced zero hits
  if (source === 'all' && deduped.length === 0) {
    try {
      const soResults = await searchStackOverflow(query, Math.min(maxResults, 5));
      if (soResults.length > 0) {
        providersUsed.push('StackOverflow');
        for (const item of soResults) {
          if (!seen.has(item.url) && deduped.length < maxResults) {
            seen.add(item.url);
            deduped.push(item);
          }
        }
      }
    } catch (err) {
      warnings.push(err instanceof Error ? err.message : 'StackOverflow fallback failed.');
    }
  }

  return { query, providersUsed, results: deduped, warnings };
}

export async function fetchWebPage(rawUrl: string): Promise<WebPageReadResult> {
  const initialCheck = validateSafePublicHttpUrl(rawUrl);
  if (!initialCheck.valid) {
    throw new Error(initialCheck.reason);
  }

  let currentUrl = initialCheck.url;
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    await assertHostnameIsPublic(currentUrl);

    const res = await fetch(currentUrl.toString(), {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: {
        'User-Agent': BROWSER_USER_AGENT,
        Accept: 'text/html,text/plain,application/json,text/markdown;q=0.9,*/*;q=0.1',
      },
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) {
        throw new Error(`Redirect response (${res.status}) missing Location header.`);
      }
      if (hop === MAX_REDIRECT_HOPS) {
        throw new Error('Too many redirects while reading page.');
      }
      const nextUrlStr = new URL(location, currentUrl).toString();
      const nextCheck = validateSafePublicHttpUrl(nextUrlStr);
      if (!nextCheck.valid) {
        throw new Error(`Blocked redirect target: ${nextCheck.reason}`);
      }
      currentUrl = nextCheck.url;
      continue;
    }

    if (!res.ok) {
      throw new Error(`Page returned HTTP ${res.status}.`);
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const isReadable =
      contentType.includes('text/') ||
      contentType.includes('application/json') ||
      contentType.includes('application/xml') ||
      contentType.includes('application/xhtml+xml') ||
      !contentType;

    if (!isReadable) {
      throw new Error(`Unsupported content type for reading: ${contentType}`);
    }

    const body = await readResponseWithLimit(res, MAX_RESPONSE_BYTES);
    if (contentType.includes('html') || /^\s*<!doctype html|^\s*<html/i.test(body)) {
      const parsed = htmlToReadableText(body, MAX_PAGE_TEXT_CHARS);
      return {
        url: rawUrl,
        finalUrl: currentUrl.toString(),
        title: parsed.title,
        contentType,
        text: parsed.text,
        truncated: parsed.truncated,
      };
    }

    const truncated = body.length > MAX_PAGE_TEXT_CHARS;
    return {
      url: rawUrl,
      finalUrl: currentUrl.toString(),
      title: '',
      contentType,
      text: truncated ? `${body.slice(0, MAX_PAGE_TEXT_CHARS)}\n\n...[truncated]` : body,
      truncated,
    };
  }

  throw new Error('Unable to read webpage.');
}
