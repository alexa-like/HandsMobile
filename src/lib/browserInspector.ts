import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { isValidProjectId } from './workspaceSandbox.ts';
import type { BrowserScreenshotInfo } from '../types/agent.ts';

export type InspectViewportChoice = 'both' | 'desktop' | 'mobile';

export interface InspectAction {
  type: 'click' | 'fill' | 'wait';
  selector?: string;
  text?: string;
  ms?: number;
}

export interface ViewportMetrics {
  viewport: 'desktop' | 'mobile';
  width: number;
  height: number;
  title: string;
  visibleText: string;
  headings: string[];
  interactiveElements: Array<{ tag: string; label: string; disabled?: boolean }>;
  scrollWidth: number;
  innerWidth: number;
  scrollHeight: number;
  hasHorizontalOverflow: boolean;
  overflowingElements: string[];
  brokenImages: string[];
  missingLabelsCount: number;
  rootEmpty: boolean;
  bodyBg: string;
  bodyColor: string;
  consoleErrors: string[];
  consoleWarnings: string[];
  failedRequests: string[];
  screenshotUrl?: string;
  actionLog: Array<{ action: string; ok: boolean; detail: string }>;
  issues: string[];
}

export interface BrowserInspectionResult {
  ok: boolean;
  projectId: string;
  path: string;
  checkedAt: string;
  durationMs: number;
  browserAvailable: boolean;
  viewports: ViewportMetrics[];
  screenshots: BrowserScreenshotInfo[];
  summary: string;
  error?: string;
}

export const VIEWPORT_PRESETS: Record<'desktop' | 'mobile', { width: number; height: number }> = {
  desktop: { width: 1280, height: 800 },
  mobile: { width: 390, height: 844 },
};

const SHOT_ROOT = path.join(os.tmpdir(), 'handsmobile-browser-shots');
const MAX_SHOTS_PER_PROJECT = 24;
const SAFE_SHOT_NAME_RX = /^[a-zA-Z0-9._-]+\.png$/;

export function sanitizePreviewSubPath(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let trimmed = raw.trim();
  if (!trimmed || trimmed === '/') return '';
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) || trimmed.startsWith('//')) {
    throw new Error('Only relative preview paths inside the project are allowed.');
  }
  trimmed = trimmed.replace(/^\/+/, '');
  if (trimmed.includes('..') || trimmed.includes('\\') || /[\r\n\0]/.test(trimmed)) {
    throw new Error('Invalid preview path.');
  }
  return trimmed.slice(0, 200);
}

export function buildLocalPreviewUrl(port: number, projectId: string, subPath = ''): string {
  if (!isValidProjectId(projectId)) {
    throw new Error('Invalid project ID.');
  }
  const safePort = Number.isInteger(port) && port > 0 && port <= 65535 ? port : 3000;
  const safeSub = sanitizePreviewSubPath(subPath);
  return `http://127.0.0.1:${safePort}/preview/${encodeURIComponent(projectId)}/${safeSub}`;
}

export function getProjectScreenshotDir(projectId: string): string {
  if (!isValidProjectId(projectId)) {
    throw new Error('Invalid project ID.');
  }
  return path.join(SHOT_ROOT, projectId);
}

export function resolveSafeScreenshotPath(projectId: string, filename: string): string | null {
  if (!isValidProjectId(projectId) || !SAFE_SHOT_NAME_RX.test(filename)) {
    return null;
  }
  const dir = path.resolve(getProjectScreenshotDir(projectId));
  const full = path.resolve(dir, filename);
  if (!full.startsWith(dir + path.sep)) {
    return null;
  }
  return full;
}

function pruneProjectScreenshots(dir: string): void {
  try {
    const entries = fs
      .readdirSync(dir)
      .filter((name) => SAFE_SHOT_NAME_RX.test(name))
      .map((name) => ({ name, mtimeMs: fs.statSync(path.join(dir, name)).mtimeMs }))
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const stale of entries.slice(MAX_SHOTS_PER_PROJECT)) {
      fs.rmSync(path.join(dir, stale.name), { force: true });
    }
  } catch {
    // ignore cleanup errors
  }
}

export function normalizeInspectActions(raw: unknown): InspectAction[] {
  if (!Array.isArray(raw)) return [];
  const out: InspectAction[] = [];
  for (const item of raw.slice(0, 6)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const type = obj.type;
    if (type === 'click') {
      const selector = typeof obj.selector === 'string' ? obj.selector.trim().slice(0, 200) : '';
      const text = typeof obj.text === 'string' ? obj.text.trim().slice(0, 120) : '';
      if (selector || text) {
        out.push({ type: 'click', selector: selector || undefined, text: text || undefined });
      }
    } else if (type === 'fill') {
      const selector = typeof obj.selector === 'string' ? obj.selector.trim().slice(0, 200) : '';
      const text = typeof obj.text === 'string' ? obj.text.slice(0, 300) : '';
      if (selector) {
        out.push({ type: 'fill', selector, text });
      }
    } else if (type === 'wait') {
      const rawMs = typeof obj.ms === 'number' && Number.isFinite(obj.ms) ? obj.ms : 300;
      out.push({ type: 'wait', ms: Math.max(50, Math.min(3000, Math.floor(rawMs))) });
    }
  }
  return out;
}

export function parsePlaywrightConsoleOutput(raw: string): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^\[ERROR\]/i.test(trimmed) || /^error:/i.test(trimmed) || /uncaught|typeerror|referenceerror|syntaxerror/i.test(trimmed)) {
      if (!/^###/.test(trimmed) && !/^Total messages:/i.test(trimmed)) {
        errors.push(trimmed.slice(0, 300));
      }
    } else if (/^\[WARNING\]/i.test(trimmed) || /^\[WARN\]/i.test(trimmed)) {
      warnings.push(trimmed.slice(0, 240));
    }
  }
  return {
    errors: Array.from(new Set(errors)).slice(0, 12),
    warnings: Array.from(new Set(warnings)).slice(0, 8),
  };
}

export function parsePlaywrightFailedRequests(raw: string): string[] {
  const failed: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || /^###/.test(trimmed)) continue;
    // Matches lines containing HTTP status 4xx/5xx or ERR_/failed markers
    const statusMatch = trimmed.match(/\b([45]\d{2})\b/);
    if (statusMatch || /\bfailed\b|\bERR_/i.test(trimmed)) {
      failed.push(trimmed.slice(0, 240));
    }
  }
  return Array.from(new Set(failed)).slice(0, 12);
}

function parsePlaywrightEvalResult<T>(raw: string): T | null {
  // playwright-cli --raw prints the JSON value directly; without --raw it wraps under "### Result"
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    const marker = '### Result';
    const idx = trimmed.indexOf(marker);
    if (idx === -1) return null;
    const after = trimmed.slice(idx + marker.length).trim();
    const endIdx = after.indexOf('### ');
    const jsonCandidate = (endIdx === -1 ? after : after.slice(0, endIdx)).trim();
    try {
      return JSON.parse(jsonCandidate) as T;
    } catch {
      return null;
    }
  }
}

function runPlaywrightCli(
  session: string,
  args: string[],
  timeoutMs = 20000
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolve) => {
    execFile(
      'playwright-cli',
      [`-s=${session}`, ...args],
      { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (!err) {
          resolve({ stdout: stdout || '', stderr: stderr || '', exitCode: 0 });
          return;
        }
        const code =
          typeof (err as NodeJS.ErrnoException & { code?: number | string }).code === 'number'
            ? ((err as { code: number }).code)
            : 1;
        resolve({ stdout: stdout || '', stderr: stderr || err.message || '', exitCode: code });
      }
    );
  });
}

let playwrightBinaryPresent: boolean | null = null;

export function isPlaywrightCliAvailable(): Promise<boolean> {
  if (playwrightBinaryPresent !== null) return Promise.resolve(playwrightBinaryPresent);
  return new Promise((resolve) => {
    execFile('playwright-cli', ['--version'], { timeout: 5000 }, (err) => {
      playwrightBinaryPresent = !err;
      resolve(playwrightBinaryPresent);
    });
  });
}

const DOM_AUDIT_EXPR = `() => {
  const vw = window.innerWidth;
  const sw = document.documentElement ? document.documentElement.scrollWidth : document.body.scrollWidth;
  const sh = document.documentElement ? document.documentElement.scrollHeight : document.body.scrollHeight;
  const text = (document.body?.innerText || '').replace(/\\s+/g, ' ').trim();
  const headings = Array.from(document.querySelectorAll('h1,h2,h3'))
    .map((el) => (el.textContent || '').replace(/\\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 12);
  const interactiveElements = Array.from(document.querySelectorAll('button,a[href],input,select,textarea'))
    .slice(0, 24)
    .map((el) => {
      const label = (
        el.getAttribute('aria-label') ||
        el.textContent ||
        el.getAttribute('placeholder') ||
        el.getAttribute('name') ||
        ''
      ).replace(/\\s+/g, ' ').trim().slice(0, 60);
      return { tag: el.tagName.toLowerCase(), label, disabled: Boolean(el.disabled) };
    });
  const missingLabelsCount = Array.from(document.querySelectorAll('button,input,select,textarea')).filter((el) => {
    const label = (
      el.getAttribute('aria-label') ||
      el.textContent ||
      el.getAttribute('placeholder') ||
      el.getAttribute('title') ||
      ''
    ).trim();
    return !label && el.getAttribute('type') !== 'hidden';
  }).length;
  const brokenImages = Array.from(document.querySelectorAll('img'))
    .filter((img) => img.complete && img.naturalWidth === 0)
    .map((img) => (img.getAttribute('src') || 'img').slice(0, 100))
    .slice(0, 8);
  const overflowingElements = [];
  if (sw > vw + 2) {
    for (const el of Array.from(document.querySelectorAll('body *')).slice(0, 400)) {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.right > vw + 2) {
        const tag = el.tagName.toLowerCase();
        const id = el.id ? '#' + el.id : '';
        const cls = typeof el.className === 'string' && el.className.trim()
          ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.')
          : '';
        overflowingElements.push(tag + id + cls + ' (right=' + Math.round(rect.right) + 'px > ' + vw + 'px)');
        if (overflowingElements.length >= 6) break;
      }
    }
  }
  const bodyStyle = document.body ? getComputedStyle(document.body) : null;
  const rootEl = document.getElementById('root') || document.getElementById('app');
  const rootEmpty = Boolean(rootEl && rootEl.innerHTML.trim() === '' && text.length === 0);
  return JSON.stringify({
    title: document.title || '',
    visibleText: text.slice(0, 900),
    headings,
    interactiveElements,
    scrollWidth: Math.round(sw),
    innerWidth: Math.round(vw),
    scrollHeight: Math.round(sh),
    hasHorizontalOverflow: sw > vw + 2,
    overflowingElements,
    brokenImages,
    missingLabelsCount,
    rootEmpty,
    bodyBg: bodyStyle ? bodyStyle.backgroundColor : '',
    bodyColor: bodyStyle ? bodyStyle.color : '',
  });
}`;

function buildIssuesList(metrics: {
  viewport: 'desktop' | 'mobile';
  rootEmpty: boolean;
  visibleText: string;
  hasHorizontalOverflow: boolean;
  scrollWidth: number;
  innerWidth: number;
  brokenImages: string[];
  consoleErrors: string[];
  failedRequests: string[];
}): string[] {
  const issues: string[] = [];
  if (metrics.rootEmpty || !metrics.visibleText.trim()) {
    issues.push(`${metrics.viewport}: page rendered blank/empty`);
  }
  if (metrics.hasHorizontalOverflow) {
    issues.push(`${metrics.viewport}: horizontal overflow (${metrics.scrollWidth}px > ${metrics.innerWidth}px)`);
  }
  if (metrics.brokenImages.length > 0) {
    issues.push(`${metrics.viewport}: ${metrics.brokenImages.length} broken image(s)`);
  }
  if (metrics.consoleErrors.length > 0) {
    issues.push(`${metrics.viewport}: ${metrics.consoleErrors.length} console error(s)`);
  }
  if (metrics.failedRequests.length > 0) {
    issues.push(`${metrics.viewport}: ${metrics.failedRequests.length} failed network request(s)`);
  }
  return issues;
}

// Simple concurrency guard to protect container memory when multiple inspections run
let activeInspections = 0;
const waitQueue: Array<() => void> = [];

async function acquireSlot(): Promise<void> {
  if (activeInspections < 2) {
    activeInspections += 1;
    return;
  }
  await new Promise<void>((resolve) => waitQueue.push(resolve));
  activeInspections += 1;
}

function releaseSlot(): void {
  activeInspections = Math.max(0, activeInspections - 1);
  const next = waitQueue.shift();
  if (next) next();
}

export async function inspectProjectInBrowser(options: {
  projectId: string;
  port: number;
  subPath?: string;
  viewport?: InspectViewportChoice;
  actions?: InspectAction[];
  fullPage?: boolean;
  waitMs?: number;
}): Promise<BrowserInspectionResult> {
  const startedAt = Date.now();
  const checkedAt = new Date().toISOString();
  const subPath = sanitizePreviewSubPath(options.subPath);
  const targetUrl = buildLocalPreviewUrl(options.port, options.projectId, subPath);
  const viewportChoice: InspectViewportChoice =
    options.viewport === 'desktop' || options.viewport === 'mobile' ? options.viewport : 'both';
  const requestedViewports: Array<'desktop' | 'mobile'> =
    viewportChoice === 'both' ? ['desktop', 'mobile'] : [viewportChoice];
  const actions = normalizeInspectActions(options.actions);
  const waitMs = Math.max(150, Math.min(3500, Math.floor(options.waitMs ?? 600)));

  const available = await isPlaywrightCliAvailable();
  if (!available) {
    return {
      ok: false,
      projectId: options.projectId,
      path: subPath ? `/${subPath}` : '/',
      checkedAt,
      durationMs: Date.now() - startedAt,
      browserAvailable: false,
      viewports: [],
      screenshots: [],
      summary: 'Headless browser (playwright-cli) is not installed on this host.',
      error: 'playwright-cli unavailable',
    };
  }

  const shotDir = getProjectScreenshotDir(options.projectId);
  fs.mkdirSync(shotDir, { recursive: true });
  const runId = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const session = `hm-${crypto.randomBytes(4).toString('hex')}`;

  await acquireSlot();
  const viewports: ViewportMetrics[] = [];
  const screenshots: BrowserScreenshotInfo[] = [];

  try {
    const opened = await runPlaywrightCli(session, ['open', targetUrl], 25000);
    if (opened.exitCode !== 0) {
      throw new Error(opened.stderr || opened.stdout || 'Failed to launch headless browser.');
    }

    for (const vp of requestedViewports) {
      const dims = VIEWPORT_PRESETS[vp];
      await runPlaywrightCli(session, ['resize', String(dims.width), String(dims.height)], 10000);
      await runPlaywrightCli(session, ['goto', targetUrl], 20000);
      await new Promise((r) => setTimeout(r, waitMs));

      const actionLog: Array<{ action: string; ok: boolean; detail: string }> = [];
      for (const act of actions) {
        if (act.type === 'wait') {
          await new Promise((r) => setTimeout(r, act.ms ?? 300));
          actionLog.push({ action: `wait ${act.ms ?? 300}ms`, ok: true, detail: 'waited' });
          continue;
        }
        if (act.type === 'click') {
          const expr = `() => {
            const sel = ${JSON.stringify(act.selector || '')};
            const txt = ${JSON.stringify((act.text || '').toLowerCase())};
            let target = sel ? document.querySelector(sel) : null;
            if (!target && txt) {
              target = Array.from(document.querySelectorAll('button,a,[role="button"]')).find((el) =>
                (el.textContent || el.getAttribute('aria-label') || '').toLowerCase().includes(txt)
              ) || null;
            }
            if (!target) return JSON.stringify({ ok: false, detail: 'Element not found' });
            target.click();
            return JSON.stringify({ ok: true, detail: 'Clicked ' + (target.tagName.toLowerCase()) + ' ' + ((target.textContent || '').trim().slice(0, 40)) });
          }`;
          const res = await runPlaywrightCli(session, ['eval', '--raw', expr], 10000);
          const parsed = parsePlaywrightEvalResult<string>(res.stdout);
          const info = typeof parsed === 'string' ? JSON.parse(parsed) as { ok: boolean; detail: string } : { ok: res.exitCode === 0, detail: res.stderr || 'click executed' };
          actionLog.push({ action: `click ${act.selector || act.text || ''}`.trim(), ok: info.ok, detail: info.detail });
          await new Promise((r) => setTimeout(r, 200));
        } else if (act.type === 'fill' && act.selector) {
          const expr = `() => {
            const el = document.querySelector(${JSON.stringify(act.selector)});
            if (!el) return JSON.stringify({ ok: false, detail: 'Input not found' });
            const val = ${JSON.stringify(act.text ?? '')};
            el.focus();
            const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
            if (setter) setter.call(el, val); else el.value = val;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            return JSON.stringify({ ok: true, detail: 'Filled ' + ${JSON.stringify(act.selector)} });
          }`;
          const res = await runPlaywrightCli(session, ['eval', '--raw', expr], 10000);
          const parsed = parsePlaywrightEvalResult<string>(res.stdout);
          const info = typeof parsed === 'string' ? JSON.parse(parsed) as { ok: boolean; detail: string } : { ok: res.exitCode === 0, detail: res.stderr || 'fill executed' };
          actionLog.push({ action: `fill ${act.selector}`, ok: info.ok, detail: info.detail });
          await new Promise((r) => setTimeout(r, 150));
        }
      }

      const evalRes = await runPlaywrightCli(session, ['eval', '--raw', DOM_AUDIT_EXPR], 12000);
      const rawJsonStr = parsePlaywrightEvalResult<string>(evalRes.stdout);
      const domData =
        rawJsonStr && typeof rawJsonStr === 'string'
          ? (JSON.parse(rawJsonStr) as Partial<ViewportMetrics>)
          : rawJsonStr && typeof rawJsonStr === 'object'
            ? (rawJsonStr as Partial<ViewportMetrics>)
            : {};

      const consoleRes = await runPlaywrightCli(session, ['console'], 8000);
      const { errors: consoleErrors, warnings: consoleWarnings } = parsePlaywrightConsoleOutput(
        `${consoleRes.stdout}\n${consoleRes.stderr}`
      );

      const reqRes = await runPlaywrightCli(session, ['requests'], 8000);
      const failedRequests = parsePlaywrightFailedRequests(`${reqRes.stdout}\n${reqRes.stderr}`);

      const shotName = `${runId}-${vp}.png`;
      const shotPath = path.join(shotDir, shotName);
      const shotArgs = ['screenshot', '--filename', shotPath];
      if (options.fullPage) {
        shotArgs.push('--full-page');
      }
      const shotRes = await runPlaywrightCli(session, shotArgs, 15000);
      const screenshotExists = shotRes.exitCode === 0 && fs.existsSync(shotPath);
      const screenshotUrl = screenshotExists
        ? `/api/projects/${encodeURIComponent(options.projectId)}/screenshots/${encodeURIComponent(shotName)}`
        : undefined;

      const metrics: ViewportMetrics = {
        viewport: vp,
        width: dims.width,
        height: dims.height,
        title: domData.title ?? '',
        visibleText: domData.visibleText ?? '',
        headings: Array.isArray(domData.headings) ? domData.headings : [],
        interactiveElements: Array.isArray(domData.interactiveElements) ? domData.interactiveElements : [],
        scrollWidth: Number(domData.scrollWidth ?? dims.width),
        innerWidth: Number(domData.innerWidth ?? dims.width),
        scrollHeight: Number(domData.scrollHeight ?? dims.height),
        hasHorizontalOverflow: Boolean(domData.hasHorizontalOverflow),
        overflowingElements: Array.isArray(domData.overflowingElements) ? domData.overflowingElements : [],
        brokenImages: Array.isArray(domData.brokenImages) ? domData.brokenImages : [],
        missingLabelsCount: Number(domData.missingLabelsCount ?? 0),
        rootEmpty: Boolean(domData.rootEmpty),
        bodyBg: domData.bodyBg ?? '',
        bodyColor: domData.bodyColor ?? '',
        consoleErrors,
        consoleWarnings,
        failedRequests,
        screenshotUrl,
        actionLog,
        issues: [],
      };
      metrics.issues = buildIssuesList(metrics);
      viewports.push(metrics);

      if (screenshotUrl) {
        screenshots.push({
          viewport: vp,
          width: dims.width,
          height: dims.height,
          url: screenshotUrl,
          hasHorizontalOverflow: metrics.hasHorizontalOverflow,
          issueCount: metrics.issues.length,
        });
      }
    }

    pruneProjectScreenshots(shotDir);

    const allIssues = viewports.flatMap((v) => v.issues);
    const ok = allIssues.length === 0;
    const summary = ok
      ? `Live browser check passed on ${requestedViewports.join(' & ')} (${viewports.map((v) => `${v.width}x${v.height}`).join(', ')}) with 0 errors and no horizontal overflow.`
      : `Live browser check found ${allIssues.length} issue${allIssues.length === 1 ? '' : 's'}: ${allIssues.join('; ')}`;

    return {
      ok,
      projectId: options.projectId,
      path: subPath ? `/${subPath}` : '/',
      checkedAt,
      durationMs: Date.now() - startedAt,
      browserAvailable: true,
      viewports,
      screenshots,
      summary,
    };
  } catch (err) {
    return {
      ok: false,
      projectId: options.projectId,
      path: subPath ? `/${subPath}` : '/',
      checkedAt,
      durationMs: Date.now() - startedAt,
      browserAvailable: true,
      viewports,
      screenshots,
      summary: `Browser inspection failed: ${err instanceof Error ? err.message : 'unknown error'}`,
      error: err instanceof Error ? err.message : 'unknown error',
    };
  } finally {
    await runPlaywrightCli(session, ['close'], 5000).catch(() => undefined);
    releaseSlot();
  }
}
