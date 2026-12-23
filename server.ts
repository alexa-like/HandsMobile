import express from 'express';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import crypto from 'crypto';
import {
  WORKSPACES_ROOT,
  captureWorkspaceSnapshot,
  deleteWorkspaceFile,
  ensureWorkspaceDir,
  getWorkspaceDir,
  injectPreviewErrorBridge,
  isValidProjectId,
  listWorkspaceFiles,
  readWorkspaceFile,
  resolveSafeWorkspacePath,
  restoreWorkspaceSnapshot,
  runSafeWorkspaceCommand,
  writeWorkspaceBinaryFile,
  writeWorkspaceFile,
} from './src/lib/workspaceSandbox.ts';
import { runAgentStep, runCodingAgent, type AgentHistoryMessage } from './src/lib/agentRunner.ts';
import {
  buildCloudWorkspace,
  findStaticHtmlEntry,
  renderBuildErrorHtml,
  renderProjectPreviewHtml,
  resolveBuildEntry,
} from './src/lib/workspaceBuilder.ts';
import {
  getProjectScreenshotDir,
  inspectProjectInBrowser,
  normalizeInspectActions,
  resolveSafeScreenshotPath,
  sanitizePreviewSubPath,
} from './src/lib/browserInspector.ts';
import {
  DEFAULT_CF_FALLBACK_MODEL,
  DEFAULT_CF_PRIMARY_MODEL,
  getCloudflareConfig,
  getCloudflarePoolStatus,
  isCloudflareAiConfigured,
} from './src/lib/cloudflareAi.ts';
import {
  evaluateGithubReleases,
  normalizeGithubRepo,
  parseGithubExpandedAssetsHtml,
  type GithubReleaseRecord,
} from './src/lib/appConfig.ts';
import {
  BACKEND_PROTOCOL_VERSION,
  normalizeHttpsOrLoopbackOrigin,
} from './src/lib/backendConnection.ts';
import { fetchWebPage, searchFreeWeb, type SearchSourceFilter } from './src/lib/freeWebSearch.ts';
import { buildSingleFileProotInstaller } from './src/lib/prootBridgeKit.ts';
import {
  buildOpenHandsPaths,
  normalizeConversationList,
  normalizeOpenHandsEvents,
  sanitizeBearerHeader,
  validateOpenHandsConversationId,
  validateOpenHandsFilePath,
  validatePublicOpenHandsUrl,
  type OpenHandsApiMode,
} from './src/lib/openhandsProxy.ts';
import { SlidingWindowRateLimiter } from './src/lib/workspaceHelpers.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT) || 3000;

interface StoredProjectMeta {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

interface StoredSnapshot {
  id: string;
  label: string;
  createdAt: string;
  files: Map<string, Buffer>;
}

const MAX_SNAPSHOTS_PER_PROJECT = 10;
const snapshotStacks = new Map<string, StoredSnapshot[]>();

const META_FILE = path.join(WORKSPACES_ROOT, '_projects.json');

function loadProjectsMeta(): StoredProjectMeta[] {
  fs.mkdirSync(WORKSPACES_ROOT, { recursive: true });
  if (!fs.existsSync(META_FILE)) {
    const starter: StoredProjectMeta = {
      id: 'starter-app',
      name: 'My First App',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    ensureWorkspaceDir(starter.id);
    fs.writeFileSync(META_FILE, JSON.stringify([starter], null, 2), 'utf-8');
    return [starter];
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(META_FILE, 'utf-8'));
    if (Array.isArray(parsed) && parsed.length > 0) return parsed as StoredProjectMeta[];
  } catch {
    // Recreate metadata file if corrupted
  }
  return [];
}

function saveProjectsMeta(list: StoredProjectMeta[]): void {
  fs.mkdirSync(WORKSPACES_ROOT, { recursive: true });
  fs.writeFileSync(META_FILE, JSON.stringify(list, null, 2), 'utf-8');
}

function touchProject(projectId: string): void {
  const list = loadProjectsMeta();
  const idx = list.findIndex((p) => p.id === projectId);
  if (idx !== -1) {
    list[idx].updatedAt = new Date().toISOString();
    saveProjectsMeta(list);
  }
}

const MIME_MAP: Record<string, string> = {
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
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
};

async function createServer() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  // Allow installed HandsMobile Android APK (Capacitor WebView) origins to call API and preview routes
  const ALLOWED_APK_ORIGINS = new Set([
    'capacitor://localhost',
    'ionic://localhost',
    'https://localhost',
    'http://localhost',
  ]);
  const applyApkCors: express.RequestHandler = (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && ALLOWED_APK_ORIGINS.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type,Authorization,X-HandsMobile-Version,X-HandsMobile-Platform'
      );
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    next();
  };
  app.use('/api', applyApkCors);
  app.use('/preview', applyApkCors);

  // Protect public-facing AI and web-fetch proxy routes with per-IP sliding-window rate limiting
  app.set('trust proxy', 1);
  const agentRateLimiter = new SlidingWindowRateLimiter(60, 60 * 1000);
  const webRateLimiter = new SlidingWindowRateLimiter(30, 60 * 1000);
  const createRateLimitMiddleware =
    (limiter: SlidingWindowRateLimiter, label: string): express.RequestHandler =>
    (req, res, next) => {
      const key = `${label}:${req.ip || req.socket.remoteAddress || 'unknown'}`;
      const decision = limiter.check(key);
      if (!decision.allowed) {
        res.setHeader('Retry-After', String(decision.retryAfterSec));
        res.status(429).json({
          error: `Too many ${label} requests. Please wait ${decision.retryAfterSec}s and try again.`,
        });
        return;
      }
      next();
    };
  app.use('/api/agent', createRateLimitMiddleware(agentRateLimiter, 'agent'));
  app.use('/api/search', createRateLimitMiddleware(webRateLimiter, 'search'));
  app.use('/api/read-url', createRateLimitMiddleware(webRateLimiter, 'read-url'));

  // Read current build version from package.json
  const pkgPath = path.resolve(__dirname, 'package.json');
  const getCurrentVersion = (): string => {
    try {
      const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as { version?: string };
      return parsed.version?.trim() || '1.0.0';
    } catch {
      return '1.0.0';
    }
  };

  const detectServerGithubRepo = (): string => {
    const envRepo = (process.env.GITHUB_REPOSITORY || process.env.HANDSMOBILE_GITHUB_REPO || '').trim();
    if (envRepo) {
      const check = normalizeGithubRepo(envRepo);
      if (check.valid) return check.repo;
    }
    try {
      const gitConfigPath = path.resolve(__dirname, '.git', 'config');
      if (fs.existsSync(gitConfigPath)) {
        const cfg = fs.readFileSync(gitConfigPath, 'utf-8');
        const match = cfg.match(/github\.com[:/]([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+?)(?:\.git)?\s/i);
        if (match?.[1]) {
          const check = normalizeGithubRepo(match[1]);
          if (check.valid) return check.repo;
        }
      }
    } catch {
      // Ignore missing .git/config
    }
    return '';
  };

  app.get('/api/app/version', (_req, res) => {
    res.json({
      appName: 'HandsMobile',
      version: getCurrentVersion(),
      githubRepo: detectServerGithubRepo(),
      updatedAt: new Date().toISOString(),
    });
  });

  app.get('/api/backend/status', (_req, res) => {
    const cfConfig = getCloudflareConfig();
    const cfPool = getCloudflarePoolStatus();
    const primaryModel = cfConfig?.primaryModel ?? DEFAULT_CF_PRIMARY_MODEL;
    const fallbackModel = cfConfig?.fallbackModel ?? DEFAULT_CF_FALLBACK_MODEL;
    const recommendedBackendUrl =
      normalizeHttpsOrLoopbackOrigin(process.env.HANDSMOBILE_PUBLIC_URL || '') ?? undefined;

    res.json({
      ok: true,
      service: 'HandsMobile AI Backend',
      provider: 'cloudflare-workers-ai',
      version: getCurrentVersion(),
      protocolVersion: BACKEND_PROTOCOL_VERSION,
      minApkVersion: '1.0.0',
      cloudflareConfigured: isCloudflareAiConfigured(),
      cloudflarePool: cfPool,
      primaryModel,
      fallbackModel,
      githubRepo: detectServerGithubRepo(),
      apkAuthSupported: true,
      capabilities: {
        agentRun: true,
        agentStep: true,
        multiAccountCloudflare: true,
        inspectFiles: true,
        search: true,
        readUrl: true,
        apkAuth: true,
        updatesCheck: true,
        prootInstaller: true,
        openHandsProxy: true,
      },
      runtimeConfig: {
        primaryModel,
        fallbackModel,
        maxAgentStepRounds: 24,
        searchResultLimit: 8,
        readUrlMaxChars: 12000,
        ...(recommendedBackendUrl ? { recommendedBackendUrl } : {}),
      },
      mode: process.env.NODE_ENV === 'production' ? 'production-backend' : 'development',
    });
  });

  // Serve single-file self-contained Ubuntu PRoot installer (no ZIP needed)
  app.get('/api/proot/install.sh', (req, res) => {
    const asAttachment = req.query.download === '1';
    res.setHeader('Content-Type', 'text/x-shellscript; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `${asAttachment ? 'attachment' : 'inline'}; filename="install-handsmobile-proot.sh"`
    );
    res.setHeader('Cache-Control', 'no-store');
    res.send(buildSingleFileProotInstaller());
  });

  // Check GitHub Releases (including rolling 'latest' build releases) for newer APK builds
  app.get('/api/updates/check', async (req, res) => {
    const queryRepo = typeof req.query.repo === 'string' ? req.query.repo.trim() : '';
    const rawRepo = queryRepo || detectServerGithubRepo();
    const currentVersion =
      typeof req.query.currentVersion === 'string' && req.query.currentVersion.trim()
        ? req.query.currentVersion.trim().slice(0, 32)
        : getCurrentVersion();
    const parsedBuild = Number(req.query.currentBuild || 0);
    const currentBuild = Number.isFinite(parsedBuild) && parsedBuild > 0 ? Math.floor(parsedBuild) : 0;
    const currentCommit =
      typeof req.query.currentCommit === 'string' ? req.query.currentCommit.trim().slice(0, 40) : '';

    if (!rawRepo) {
      res.json({
        configured: false,
        repo: '',
        currentVersion,
        currentBuild,
        currentCommit,
        latestVersion: currentVersion,
        latestBuild: currentBuild,
        hasUpdate: false,
        releaseUrl: '',
        releaseName: '',
        releaseNotes: '',
        publishedAt: '',
        apkAsset: null,
        message: 'Automatic build updates connect to your repository once the APK is built via GitHub Actions.',
      });
      return;
    }

    const check = normalizeGithubRepo(rawRepo);
    if (!check.valid) {
      res.status(400).json({ error: check.reason || 'Invalid GitHub repository.' });
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const upstream = await fetch(
        `https://api.github.com/repos/${check.repo}/releases?per_page=10`,
        {
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': 'HandsMobile-Updater/1.0',
          },
          signal: controller.signal,
        }
      );
      if (upstream.ok) {
        const releases = (await upstream.json()) as GithubReleaseRecord[];
        const evaluated = evaluateGithubReleases({
          repo: check.repo,
          releases: Array.isArray(releases) ? releases : [],
          currentVersion,
          currentBuild,
          currentCommit,
        });
        res.json(evaluated);
        return;
      }

      if (upstream.status === 404) {
        res.status(404).json({
          error: `Repository ${check.repo} could not be accessed. Make sure it is public so the APK updater can read Releases.`,
        });
        return;
      }

      // Rate-limit / CDN fallback via public HTML release pages (no REST API quota)
      const [tagHtmlRes, assetsHtmlRes] = await Promise.all([
        fetch(`https://github.com/${check.repo}/releases/tag/latest`, {
          headers: { 'User-Agent': 'HandsMobile-Updater/1.0' },
          signal: controller.signal,
        }).catch(() => null),
        fetch(`https://github.com/${check.repo}/releases/expanded_assets/latest`, {
          headers: { 'User-Agent': 'HandsMobile-Updater/1.0' },
          signal: controller.signal,
        }).catch(() => null),
      ]);

      if (assetsHtmlRes && assetsHtmlRes.ok) {
        const assetsHtml = await assetsHtmlRes.text();
        const parsedAssets = parseGithubExpandedAssetsHtml(check.repo, 'latest', assetsHtml);
        if (parsedAssets.length > 0) {
          const tagHtml = tagHtmlRes && tagHtmlRes.ok ? await tagHtmlRes.text() : '';
          const titleMatch = tagHtml.match(/<title>([^<]+)<\/title>/i);
          const fallbackReleases: GithubReleaseRecord[] = [
            {
              tag_name: 'latest',
              name: titleMatch?.[1]?.replace(/^Release\s+/i, '').split('·')[0].trim() || parsedAssets[0].name,
              html_url: `https://github.com/${check.repo}/releases/tag/latest`,
              assets: parsedAssets,
            },
          ];
          res.json(
            evaluateGithubReleases({
              repo: check.repo,
              releases: fallbackReleases,
              currentVersion,
              currentBuild,
              currentCommit,
            })
          );
          return;
        }
      }

      res.status(upstream.status).json({
        error: `GitHub API returned HTTP ${upstream.status} while checking releases.`,
      });
    } catch (err) {
      res.status(502).json({
        error:
          err instanceof Error && err.name === 'AbortError'
            ? 'Timed out checking GitHub Releases.'
            : 'Could not reach GitHub Releases.',
      });
    } finally {
      clearTimeout(timer);
    }
  });

  // Single-step Gemini reasoning route for client-executed Ubuntu PRoot tools
  app.post('/api/agent/step', async (req, res) => {
    try {
      const result = await runAgentStep({
        engine: typeof req.body?.engine === 'string' ? req.body.engine.slice(0, 40) : undefined,
        message: typeof req.body?.message === 'string' ? req.body.message.slice(0, 12000) : undefined,
        history: Array.isArray(req.body?.history) ? req.body.history.slice(-16) : undefined,
        files: Array.isArray(req.body?.files) ? req.body.files.slice(0, 250) : undefined,
        memory: typeof req.body?.memory === 'string' ? req.body.memory.slice(0, 2500) : undefined,
        round: typeof req.body?.round === 'number' ? req.body.round : undefined,
        stuckCount: typeof req.body?.stuckCount === 'number' ? req.body.stuckCount : undefined,
        reasoningMode:
          req.body?.reasoningMode === 'fast' || req.body?.reasoningMode === 'deep'
            ? req.body.reasoningMode
            : 'auto',
        previewErrors: Array.isArray(req.body?.previewErrors)
          ? req.body.previewErrors.slice(0, 8)
          : undefined,
        previousInteractionId:
          typeof req.body?.previousInteractionId === 'string'
            ? req.body.previousInteractionId
            : undefined,
        toolResults: Array.isArray(req.body?.toolResults) ? req.body.toolResults.slice(0, 20) : undefined,
      });
      res.json({
        ...result,
        protocolVersion: BACKEND_PROTOCOL_VERSION,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Agent step failed.',
      });
    }
  });

  // Ensure starter workspace exists at boot
  loadProjectsMeta();

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // List all projects
  app.get('/api/projects', (_req, res) => {
    const list = loadProjectsMeta();
    const enriched = list.map((proj) => {
      const dir = ensureWorkspaceDir(proj.id);
      const files = listWorkspaceFiles(dir);
      return { ...proj, fileCount: files.length };
    });
    res.json({ projects: enriched });
  });

  // Create a new isolated project workspace
  app.post('/api/projects', (req, res) => {
    const rawName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const name = (rawName || 'New App').slice(0, 60);
    const id = `proj-${crypto.randomBytes(5).toString('hex')}`;
    const now = new Date().toISOString();

    const dir = ensureWorkspaceDir(id);

    const list = loadProjectsMeta();
    const entry: StoredProjectMeta = { id, name, createdAt: now, updatedAt: now };
    list.unshift(entry);
    saveProjectsMeta(list);

    res.status(201).json({
      project: { ...entry, fileCount: listWorkspaceFiles(dir).length },
    });
  });

  // Rename a project workspace
  app.patch('/api/projects/:projectId', (req, res) => {
    const { projectId } = req.params;
    if (!isValidProjectId(projectId)) {
      res.status(400).json({ error: 'Invalid project ID.' });
      return;
    }
    const rawName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const name = rawName.slice(0, 60);
    if (!name) {
      res.status(400).json({ error: 'Enter a project name.' });
      return;
    }
    const list = loadProjectsMeta();
    const idx = list.findIndex((p) => p.id === projectId);
    if (idx === -1) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    list[idx].name = name;
    list[idx].updatedAt = new Date().toISOString();
    saveProjectsMeta(list);
    const dir = ensureWorkspaceDir(projectId);
    res.json({ project: { ...list[idx], fileCount: listWorkspaceFiles(dir).length } });
  });

  // Delete a project workspace
  app.delete('/api/projects/:projectId', (req, res) => {
    const { projectId } = req.params;
    if (!isValidProjectId(projectId)) {
      res.status(400).json({ error: 'Invalid project ID.' });
      return;
    }
    const list = loadProjectsMeta();
    if (list.length <= 1) {
      res.status(400).json({ error: 'Keep at least one project workspace.' });
      return;
    }
    const next = list.filter((p) => p.id !== projectId);
    saveProjectsMeta(next);
    snapshotStacks.delete(projectId);
    const dir = getWorkspaceDir(projectId);
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    const shotDir = getProjectScreenshotDir(projectId);
    if (fs.existsSync(shotDir)) {
      fs.rmSync(shotDir, { recursive: true, force: true });
    }
    res.json({ ok: true });
  });

  // Serve real headless browser inspection screenshots safely (no directory traversal, strict PNG)
  app.get('/api/projects/:projectId/screenshots/:filename', (req, res) => {
    const { projectId, filename } = req.params;
    const resolved = resolveSafeScreenshotPath(projectId, filename);
    if (!resolved || !fs.existsSync(resolved)) {
      res.status(404).json({ error: 'Screenshot not found.' });
      return;
    }
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(resolved);
  });

  // Run a live headless browser check on both desktop (1280x800) and mobile (390x844) viewports
  app.post('/api/projects/:projectId/inspect', async (req, res) => {
    const { projectId } = req.params;
    if (!isValidProjectId(projectId)) {
      res.status(400).json({ error: 'Invalid project ID.' });
      return;
    }
    try {
      const rawViewport = req.body?.viewport;
      const viewport =
        rawViewport === 'desktop' || rawViewport === 'mobile' || rawViewport === 'both'
          ? rawViewport
          : 'both';
      const subPath = sanitizePreviewSubPath(req.body?.path);
      const actions = normalizeInspectActions(req.body?.actions);
      const fullPage = Boolean(req.body?.fullPage);
      const result = await inspectProjectInBrowser({
        projectId,
        port: PORT,
        subPath,
        viewport,
        actions,
        fullPage,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Browser inspection failed.' });
    }
  });

  // Stateless Playwright browser inspection for remote Phone Linux / PRoot workspaces
  app.post('/api/inspect-files', express.json({ limit: '6mb' }), async (req, res) => {
    const rawFiles = Array.isArray(req.body?.files) ? req.body.files : [];
    if (rawFiles.length === 0) {
      res.status(400).json({ error: 'Provide at least one project file to inspect.' });
      return;
    }

    const tempProjectId = `inspect-${crypto.randomBytes(6).toString('hex')}`;
    const tempDir = ensureWorkspaceDir(tempProjectId);
    try {
      let writtenCount = 0;
      for (const item of rawFiles.slice(0, 80)) {
        if (!item || typeof item !== 'object') continue;
        const relPath = typeof item.path === 'string' ? item.path.trim() : '';
        const content = typeof item.content === 'string' ? item.content : '';
        if (!relPath || Buffer.byteLength(content, 'utf-8') > 1024 * 1024) continue;
        writeWorkspaceFile(tempDir, relPath, content);
        writtenCount += 1;
      }
      if (writtenCount === 0) {
        res.status(400).json({ error: 'No valid inspectable project files were provided.' });
        return;
      }

      const rawViewport = req.body?.viewport;
      const viewport =
        rawViewport === 'desktop' || rawViewport === 'mobile' || rawViewport === 'both'
          ? rawViewport
          : 'both';
      const subPath = sanitizePreviewSubPath(req.body?.path);
      const actions = normalizeInspectActions(req.body?.actions);
      const fullPage = Boolean(req.body?.fullPage);
      const result = await inspectProjectInBrowser({
        projectId: tempProjectId,
        port: PORT,
        subPath,
        viewport,
        actions,
        fullPage,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Stateless browser inspection failed.' });
    } finally {
      if (fs.existsSync(tempDir)) {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    }
  });

  // Upload files or images into the project workspace
  app.post('/api/projects/:projectId/upload', express.json({ limit: '15mb' }), (req, res) => {
    const { projectId } = req.params;
    if (!isValidProjectId(projectId)) {
      res.status(400).json({ error: 'Invalid project ID.' });
      return;
    }
    const items = Array.isArray(req.body?.files) ? req.body.files : [];
    if (items.length === 0) {
      res.status(400).json({ error: 'No files provided.' });
      return;
    }
    if (items.length > 20) {
      res.status(400).json({ error: 'Upload up to 20 files at once.' });
      return;
    }

    try {
      const dir = ensureWorkspaceDir(projectId);
      const uploaded: Array<{ path: string; bytes: number }> = [];
      let totalBytes = 0;

      for (const item of items) {
        const relPath = typeof item?.path === 'string' ? item.path.trim() : '';
        const base64 = typeof item?.contentBase64 === 'string' ? item.contentBase64.trim() : '';
        if (!relPath || !base64) {
          throw new Error('Each uploaded file must include a path and content.');
        }
        const buf = Buffer.from(base64, 'base64');
        totalBytes += buf.byteLength;
        if (totalBytes > 10 * 1024 * 1024) {
          throw new Error('Total upload size exceeds the 10 MB limit.');
        }
        uploaded.push(writeWorkspaceBinaryFile(dir, relPath, buf));
      }

      touchProject(projectId);
      res.status(201).json({ ok: true, uploaded });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Upload failed.' });
    }
  });

  // List undo snapshot metadata for a project
  app.get('/api/projects/:projectId/snapshots', (req, res) => {
    const { projectId } = req.params;
    if (!isValidProjectId(projectId)) {
      res.status(400).json({ error: 'Invalid project ID.' });
      return;
    }
    const stack = snapshotStacks.get(projectId) ?? [];
    res.json({
      snapshots: stack.map((s) => ({
        id: s.id,
        label: s.label,
        createdAt: s.createdAt,
        fileCount: s.files.size,
      })),
    });
  });

  // Restore workspace to a previous snapshot before an agent edit
  app.post('/api/projects/:projectId/undo', (req, res) => {
    const { projectId } = req.params;
    if (!isValidProjectId(projectId)) {
      res.status(400).json({ error: 'Invalid project ID.' });
      return;
    }
    const stack = snapshotStacks.get(projectId) ?? [];
    if (stack.length === 0) {
      res.status(404).json({ error: 'No undo snapshots available for this project.' });
      return;
    }

    const requestedId = typeof req.body?.snapshotId === 'string' ? req.body.snapshotId : '';
    const idx = requestedId ? stack.findIndex((s) => s.id === requestedId) : stack.length - 1;
    if (idx === -1) {
      res.status(404).json({ error: 'Requested snapshot was not found or already undone.' });
      return;
    }

    try {
      const target = stack[idx];
      const dir = ensureWorkspaceDir(projectId);
      const outcome = restoreWorkspaceSnapshot(dir, target.files);
      snapshotStacks.set(projectId, stack.slice(0, idx));
      touchProject(projectId);
      res.json({ ok: true, snapshotId: target.id, label: target.label, ...outcome });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to restore snapshot.' });
    }
  });

  // List files inside a project workspace
  app.get('/api/projects/:projectId/files', (req, res) => {
    const { projectId } = req.params;
    if (!isValidProjectId(projectId)) {
      res.status(400).json({ error: 'Invalid project ID.' });
      return;
    }
    try {
      const dir = ensureWorkspaceDir(projectId);
      const files = listWorkspaceFiles(dir);
      res.json({ files });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to list files.' });
    }
  });

  // Read a single file
  app.get('/api/projects/:projectId/file', (req, res) => {
    const { projectId } = req.params;
    const filePath = typeof req.query.path === 'string' ? req.query.path : '';
    if (!isValidProjectId(projectId)) {
      res.status(400).json({ error: 'Invalid project ID.' });
      return;
    }
    try {
      const dir = ensureWorkspaceDir(projectId);
      const content = readWorkspaceFile(dir, filePath);
      res.json({ path: filePath, content });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'File not found.' });
    }
  });

  // Create or save a single file
  app.put('/api/projects/:projectId/file', (req, res) => {
    const { projectId } = req.params;
    const filePath = typeof req.body?.path === 'string' ? req.body.path : '';
    const content = typeof req.body?.content === 'string' ? req.body.content : '';
    if (!isValidProjectId(projectId)) {
      res.status(400).json({ error: 'Invalid project ID.' });
      return;
    }
    try {
      const dir = ensureWorkspaceDir(projectId);
      const result = writeWorkspaceFile(dir, filePath, content);
      touchProject(projectId);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to save file.' });
    }
  });

  // Delete a single file
  app.delete('/api/projects/:projectId/file', (req, res) => {
    const { projectId } = req.params;
    const filePath = typeof req.query.path === 'string' ? req.query.path : '';
    if (!isValidProjectId(projectId)) {
      res.status(400).json({ error: 'Invalid project ID.' });
      return;
    }
    try {
      const dir = ensureWorkspaceDir(projectId);
      const result = deleteWorkspaceFile(dir, filePath);
      touchProject(projectId);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to delete file.' });
    }
  });

  // Run a safe allowlisted command inside the project workspace
  app.post('/api/projects/:projectId/terminal', async (req, res) => {
    const { projectId } = req.params;
    const command = typeof req.body?.command === 'string' ? req.body.command : '';
    if (!isValidProjectId(projectId)) {
      res.status(400).json({ error: 'Invalid project ID.' });
      return;
    }
    try {
      const dir = ensureWorkspaceDir(projectId);
      const result = await runSafeWorkspaceCommand(dir, command);
      touchProject(projectId);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Command failed.' });
    }
  });

  // Stream AI Coding Agent turn via Server-Sent Events (SSE)
  app.post('/api/agent/run', async (req, res) => {
    const projectId = typeof req.body?.projectId === 'string' ? req.body.projectId : '';
    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    const rawHistory = Array.isArray(req.body?.history) ? req.body.history : [];

    if (!isValidProjectId(projectId)) {
      res.status(400).json({ error: 'Invalid project ID.' });
      return;
    }
    if (!message) {
      res.status(400).json({ error: 'Enter an instruction for the agent.' });
      return;
    }
    if (message.length > 8000) {
      res.status(400).json({ error: 'Instruction is too long (maximum 8,000 characters).' });
      return;
    }

    const history: AgentHistoryMessage[] = rawHistory
      .filter(
        (m: unknown): m is AgentHistoryMessage =>
          typeof m === 'object' &&
          m !== null &&
          ((m as AgentHistoryMessage).role === 'user' || (m as AgentHistoryMessage).role === 'assistant') &&
          typeof (m as AgentHistoryMessage).content === 'string'
      )
      .slice(-16);
    const reasoningMode: 'auto' | 'fast' | 'deep' =
      req.body?.reasoningMode === 'fast' || req.body?.reasoningMode === 'deep'
        ? req.body.reasoningMode
        : 'auto';

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendEvent = (event: string, data: unknown) => {
      if (!res.writableEnded) {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      }
    };

    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) {
        controller.abort();
      }
    });

    const workspaceDir = ensureWorkspaceDir(projectId);
    const preSnapshot = captureWorkspaceSnapshot(workspaceDir);
    let filesChangedDuringRun = false;
    let snapshotSaved = false;

    const saveSnapshotIfNeeded = () => {
      if (!filesChangedDuringRun || snapshotSaved) return;
      snapshotSaved = true;
      const snap: StoredSnapshot = {
        id: `snap-${crypto.randomBytes(4).toString('hex')}`,
        label: message.slice(0, 60),
        createdAt: new Date().toISOString(),
        files: preSnapshot,
      };
      const stack = snapshotStacks.get(projectId) ?? [];
      stack.push(snap);
      if (stack.length > MAX_SNAPSHOTS_PER_PROJECT) {
        stack.shift();
      }
      snapshotStacks.set(projectId, stack);
      sendEvent('snapshot_created', {
        snapshotId: snap.id,
        label: snap.label,
        fileCount: snap.files.size,
      });
    };

    try {
      const result = await runCodingAgent(
        projectId,
        message,
        history,
        {
          onToolStart: (step) => sendEvent('tool_start', step),
          onToolFinish: (step) => sendEvent('tool_finish', step),
          onPlanUpdate: (steps) => sendEvent('plan_update', { steps }),
          onFilesChanged: () => {
            filesChangedDuringRun = true;
            touchProject(projectId);
            sendEvent('files_changed', { projectId });
          },
          onTerminalEntry: (entry) => sendEvent('terminal_entry', entry),
          onText: (text, sources, modelUsed, meta) =>
            sendEvent('assistant_message', {
              text,
              sources,
              modelUsed,
              changes: meta?.changes,
              hitMaxRounds: meta?.hitMaxRounds,
            }),
        },
        controller.signal,
        reasoningMode,
        Array.isArray(req.body?.previewErrors) ? req.body.previewErrors.slice(0, 8) : undefined,
        PORT
      );

      if (result.filesChanged) {
        filesChangedDuringRun = true;
      }
      saveSnapshotIfNeeded();
      sendEvent('done', { ok: true });
    } catch (err) {
      saveSnapshotIfNeeded();
      if (err instanceof Error && err.name === 'AbortError') {
        sendEvent('agent_cancelled', { ok: true });
      } else {
        const msg = err instanceof Error ? err.message : 'Agent execution failed.';
        sendEvent('agent_error', { error: msg });
      }
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  // Free, no-API-key web search (DuckDuckGo, MDN Web Docs, StackOverflow, GitHub)
  app.post('/api/search', async (req, res) => {
    const query = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
    const rawSource = typeof req.body?.source === 'string' ? req.body.source : 'all';
    const allowed: SearchSourceFilter[] = ['all', 'web', 'docs', 'stackoverflow', 'github'];
    const source: SearchSourceFilter = allowed.includes(rawSource as SearchSourceFilter)
      ? (rawSource as SearchSourceFilter)
      : 'all';

    if (!query) {
      res.status(400).json({ error: 'Enter a search query.' });
      return;
    }
    if (query.length > 300) {
      res.status(400).json({ error: 'Search query is too long (maximum 300 characters).' });
      return;
    }

    try {
      const result = await searchFreeWeb(query, { source, limit: 8 });
      res.json(result);
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Search failed.' });
    }
  });

  // Safe public webpage reader (no API key required)
  app.post('/api/read-url', async (req, res) => {
    const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (!url) {
      res.status(400).json({ error: 'Provide a public http:// or https:// URL.' });
      return;
    }
    try {
      const page = await fetchWebPage(url);
      res.json(page);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not read webpage.' });
    }
  });

  // --- OpenHands Backend Operator Proxy Routes (supports v1 & legacy APIs) ---
  const openHandsFetch = async (url: string, init: RequestInit = {}) => {
    const response = await fetch(url, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    const text = await response.text();
    let json: unknown = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    return { response, text, json };
  };

  app.post('/api/openhands/probe', async (req, res) => {
    const check = validatePublicOpenHandsUrl(typeof req.body?.baseUrl === 'string' ? req.body.baseUrl : '');
    if (!check.valid) {
      res.status(400).json({ reachable: false, url: check.normalizedUrl, message: check.reason });
      return;
    }

    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...sanitizeBearerHeader(req.body?.token),
    };

    try {
      // Probe OpenHands v1 API first
      const v1Paths = buildOpenHandsPaths('v1');
      const v1 = await openHandsFetch(`${check.normalizedUrl}${v1Paths.listConversations}`, {
        method: 'GET',
        headers,
      });

      if (v1.response.ok) {
        const list = normalizeConversationList(v1.json);
        res.json({
          reachable: true,
          url: check.normalizedUrl,
          apiMode: 'v1' satisfies OpenHandsApiMode,
          conversationCount: list.length,
          message: `Connected to OpenHands v1 API (${list.length} sessions).`,
        });
        return;
      }

      if (v1.response.status === 401 || v1.response.status === 403) {
        res.json({
          reachable: false,
          url: check.normalizedUrl,
          message: 'OpenHands requires an access token. Enter it above and try again.',
        });
        return;
      }

      // Fallback probe: classic/legacy OpenHands REST API
      const legacyPaths = buildOpenHandsPaths('legacy');
      const legacy = await openHandsFetch(`${check.normalizedUrl}${legacyPaths.listConversations}`, {
        method: 'GET',
        headers,
      });

      if (legacy.response.ok) {
        const list = normalizeConversationList(legacy.json);
        res.json({
          reachable: true,
          url: check.normalizedUrl,
          apiMode: 'legacy' satisfies OpenHandsApiMode,
          conversationCount: list.length,
          message: `Connected to OpenHands API (${list.length} sessions).`,
        });
        return;
      }

      if (legacy.response.status === 401 || legacy.response.status === 403) {
        res.json({
          reachable: false,
          url: check.normalizedUrl,
          message: 'OpenHands requires an access token. Enter it above and try again.',
        });
        return;
      }

      res.json({
        reachable: false,
        url: check.normalizedUrl,
        message: `Server responded with HTTP ${legacy.response.status}. Confirm this URL points to an OpenHands instance.`,
      });
    } catch (err) {
      res.status(502).json({
        reachable: false,
        url: check.normalizedUrl,
        message: `Could not reach ${check.normalizedUrl}: ${err instanceof Error ? err.message : 'network error'}`,
      });
    }
  });

  app.post('/api/openhands/conversations/list', async (req, res) => {
    const check = validatePublicOpenHandsUrl(typeof req.body?.baseUrl === 'string' ? req.body.baseUrl : '');
    if (!check.valid) {
      res.status(400).json({ error: check.reason });
      return;
    }
    const mode: OpenHandsApiMode = req.body?.apiMode === 'v1' ? 'v1' : 'legacy';
    const paths = buildOpenHandsPaths(mode);

    try {
      const { response, json } = await openHandsFetch(`${check.normalizedUrl}${paths.listConversations}`, {
        method: 'GET',
        headers: { Accept: 'application/json', ...sanitizeBearerHeader(req.body?.token) },
      });
      if (!response.ok) {
        res.status(response.status).json({ error: `OpenHands returned HTTP ${response.status}.` });
        return;
      }
      res.json({ conversations: normalizeConversationList(json) });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to list conversations.' });
    }
  });

  app.post('/api/openhands/conversations', async (req, res) => {
    const check = validatePublicOpenHandsUrl(typeof req.body?.baseUrl === 'string' ? req.body.baseUrl : '');
    if (!check.valid) {
      res.status(400).json({ error: check.reason });
      return;
    }
    const mode: OpenHandsApiMode = req.body?.apiMode === 'v1' ? 'v1' : 'legacy';
    const paths = buildOpenHandsPaths(mode);
    const initialMsg = typeof req.body?.initialMessage === 'string' ? req.body.initialMessage.trim() : '';

    try {
      const bodyPayload =
        mode === 'v1'
          ? { initial_message: { role: 'user', content: [{ type: 'text', text: initialMsg || 'Hello' }] } }
          : initialMsg
            ? { initial_user_msg: initialMsg }
            : {};

      const { response, json } = await openHandsFetch(`${check.normalizedUrl}${paths.createConversation}`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...sanitizeBearerHeader(req.body?.token),
        },
        body: JSON.stringify(bodyPayload),
      });
      if (!response.ok) {
        res.status(response.status).json({ error: `OpenHands returned HTTP ${response.status} creating session.` });
        return;
      }
      const list = normalizeConversationList([json]);
      res.json({ conversation: list[0] ?? null, raw: json });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to create session.' });
    }
  });

  app.post('/api/openhands/conversations/events', async (req, res) => {
    const check = validatePublicOpenHandsUrl(typeof req.body?.baseUrl === 'string' ? req.body.baseUrl : '');
    const conversationId = typeof req.body?.conversationId === 'string' ? req.body.conversationId : '';
    if (!check.valid || !validateOpenHandsConversationId(conversationId)) {
      res.status(400).json({ error: 'Invalid OpenHands URL or session ID.' });
      return;
    }
    const mode: OpenHandsApiMode = req.body?.apiMode === 'v1' ? 'v1' : 'legacy';
    const paths = buildOpenHandsPaths(mode, conversationId);

    try {
      const { response, json } = await openHandsFetch(`${check.normalizedUrl}${paths.events}`, {
        method: 'GET',
        headers: { Accept: 'application/json', ...sanitizeBearerHeader(req.body?.token) },
      });
      if (!response.ok) {
        res.status(response.status).json({ error: `OpenHands returned HTTP ${response.status} loading events.` });
        return;
      }
      res.json({ events: normalizeOpenHandsEvents(json) });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to load events.' });
    }
  });

  app.post('/api/openhands/conversations/message', async (req, res) => {
    const check = validatePublicOpenHandsUrl(typeof req.body?.baseUrl === 'string' ? req.body.baseUrl : '');
    const conversationId = typeof req.body?.conversationId === 'string' ? req.body.conversationId : '';
    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    if (!check.valid || !validateOpenHandsConversationId(conversationId) || !message) {
      res.status(400).json({ error: 'Provide a valid URL, session ID, and message.' });
      return;
    }
    const mode: OpenHandsApiMode = req.body?.apiMode === 'v1' ? 'v1' : 'legacy';
    const paths = buildOpenHandsPaths(mode, conversationId);

    try {
      const payload =
        mode === 'v1'
          ? { role: 'user', content: [{ type: 'text', text: message }] }
          : { message };
      const { response } = await openHandsFetch(`${check.normalizedUrl}${paths.sendMessage}`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...sanitizeBearerHeader(req.body?.token),
        },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        res.status(response.status).json({ error: `OpenHands returned HTTP ${response.status} sending message.` });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to send message.' });
    }
  });

  app.post('/api/openhands/conversations/files', async (req, res) => {
    const check = validatePublicOpenHandsUrl(typeof req.body?.baseUrl === 'string' ? req.body.baseUrl : '');
    const conversationId = typeof req.body?.conversationId === 'string' ? req.body.conversationId : '';
    if (!check.valid || !validateOpenHandsConversationId(conversationId)) {
      res.status(400).json({ error: 'Invalid OpenHands URL or session ID.' });
      return;
    }
    const mode: OpenHandsApiMode = req.body?.apiMode === 'v1' ? 'v1' : 'legacy';
    const paths = buildOpenHandsPaths(mode, conversationId);

    try {
      const { response, json } = await openHandsFetch(`${check.normalizedUrl}${paths.listFiles}`, {
        method: 'GET',
        headers: { Accept: 'application/json', ...sanitizeBearerHeader(req.body?.token) },
      });
      if (!response.ok) {
        res.status(response.status).json({ error: `OpenHands returned HTTP ${response.status} listing files.` });
        return;
      }
      const rawFiles = Array.isArray(json)
        ? json
        : Array.isArray((json as { files?: unknown[] } | null)?.files)
          ? (json as { files: unknown[] }).files
          : [];
      const files = rawFiles
        .map((entry) => {
          const p = typeof entry === 'string' ? entry : String((entry as { path?: string })?.path ?? '');
          return p ? { path: p.replace(/^\/+/, ''), size: 0, updatedAt: new Date().toISOString() } : null;
        })
        .filter((f): f is { path: string; size: number; updatedAt: string } => f !== null);
      res.json({ files });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to list OpenHands files.' });
    }
  });

  app.post('/api/openhands/conversations/file', async (req, res) => {
    const check = validatePublicOpenHandsUrl(typeof req.body?.baseUrl === 'string' ? req.body.baseUrl : '');
    const conversationId = typeof req.body?.conversationId === 'string' ? req.body.conversationId : '';
    const safePath = validateOpenHandsFilePath(typeof req.body?.path === 'string' ? req.body.path : '');
    if (!check.valid || !validateOpenHandsConversationId(conversationId) || !safePath) {
      res.status(400).json({ error: 'Invalid OpenHands URL, session ID, or file path.' });
      return;
    }
    const mode: OpenHandsApiMode = req.body?.apiMode === 'v1' ? 'v1' : 'legacy';
    const paths = buildOpenHandsPaths(mode, conversationId, safePath);

    try {
      const { response, text, json } = await openHandsFetch(`${check.normalizedUrl}${paths.readFile}`, {
        method: 'GET',
        headers: { Accept: 'application/json, text/plain', ...sanitizeBearerHeader(req.body?.token) },
      });
      if (!response.ok) {
        res.status(response.status).json({ error: `OpenHands returned HTTP ${response.status} reading file.` });
        return;
      }
      const content =
        json && typeof (json as { code?: unknown }).code === 'string'
          ? (json as { code: string }).code
          : json && typeof (json as { content?: unknown }).content === 'string'
            ? (json as { content: string }).content
            : text;
      res.json({ path: safePath, content });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to read OpenHands file.' });
    }
  });

  // Live sandboxed browser preview serving ANY framework (React, Vue, Preact, Solid, TS, HTML roots, or project card)
  const servePreview = async (req: express.Request, res: express.Response) => {
    const { projectId } = req.params;
    if (!isValidProjectId(projectId)) {
      res.status(400).send('Invalid project ID');
      return;
    }

    const wildcard = (req.params as Record<string, string>)[0] || '';
    const relPath = wildcard.trim() || 'index.html';
    const isRootRequest = !wildcard.trim() || relPath === 'index.html';

    try {
      const dir = ensureWorkspaceDir(projectId);
      const allPaths = listWorkspaceFiles(dir).map((f) => f.path);
      const buildMeta = resolveBuildEntry(dir, allPaths);
      const isBundledProject = Boolean(buildMeta.entry);

      if (isBundledProject && isRootRequest) {
        const buildRes = await buildCloudWorkspace(dir);
        if (!buildRes.ok) {
          res.setHeader('Cache-Control', 'no-store');
          res.status(200).type('text/html').send(renderBuildErrorHtml(buildRes));
          return;
        }
      }

      const staticEntry = !isBundledProject ? findStaticHtmlEntry(allPaths) : null;
      const staticRootDir =
        staticEntry && staticEntry.includes('/')
          ? staticEntry.slice(0, staticEntry.lastIndexOf('/'))
          : '';

      let fullPath = resolveSafeWorkspacePath(dir, relPath);
      if (isBundledProject) {
        const distCandidate = resolveSafeWorkspacePath(dir, path.join('dist', relPath));
        if (fs.existsSync(distCandidate) && fs.statSync(distCandidate).isFile()) {
          fullPath = distCandidate;
        }
      } else if (staticRootDir) {
        const rootCandidate = resolveSafeWorkspacePath(dir, path.join(staticRootDir, relPath));
        if (fs.existsSync(rootCandidate) && fs.statSync(rootCandidate).isFile()) {
          fullPath = rootCandidate;
        }
      }

      if (!fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
        if (!path.extname(relPath)) {
          const fallbackEntry = isBundledProject
            ? 'dist/index.html'
            : staticEntry ?? findStaticHtmlEntry(listWorkspaceFiles(dir).map((f) => f.path));
          if (fallbackEntry) {
            const candidate = resolveSafeWorkspacePath(dir, fallbackEntry);
            if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
              fullPath = candidate;
            }
          }
        }
      }
      if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
        if (isRootRequest) {
          if (allPaths.length === 0) {
            res
              .status(200)
              .type('text/html')
              .send(
                '<!doctype html><html lang="en"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1.0"/><title>Workspace is empty</title></head><body style="margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;font-family:system-ui,-apple-system,sans-serif;background:#f8fafc;color:#0f172a"><main style="max-width:440px;text-align:center"><h1 style="font-size:18px;font-weight:600;margin:0 0 8px">Workspace is empty</h1><p style="font-size:13px;line-height:1.6;color:#475569;margin:0">Ask the agent to build anything in the best language or framework for your goal.</p></main></body></html>'
              );
            return;
          }
          const cardHtml = await renderProjectPreviewHtml(dir);
          res.setHeader('Cache-Control', 'no-store');
          res.status(200).type('text/html').send(cardHtml);
          return;
        }
        res.status(404).type('text/html').send('<!doctype html><html><body style="font-family:system-ui;padding:24px;color:#475569">Preview asset not found.</body></html>');
        return;
      }

      const ext = path.extname(fullPath).toLowerCase();
      res.setHeader('Content-Type', MIME_MAP[ext] ?? 'application/octet-stream');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      if (ext === '.html' || ext === '.htm') {
        const html = fs.readFileSync(fullPath, 'utf-8');
        res.send(injectPreviewErrorBridge(html, projectId));
        return;
      }
      if (['.js', '.mjs', '.css', '.json', '.svg', '.woff', '.woff2'].includes(ext)) {
        res.setHeader('Access-Control-Allow-Origin', 'null');
      }
      fs.createReadStream(fullPath).pipe(res);
    } catch {
      res.status(403).send('Forbidden');
    }
  };

  app.get('/preview/:projectId', servePreview);
  app.get('/preview/:projectId/*', servePreview);

  const renderBackendStatusPage = (_req: express.Request, res: express.Response) => {
    const cfReady = isCloudflareAiConfigured();
    const cfConfig = getCloudflareConfig();
    const cfPool = getCloudflarePoolStatus();
    const version = getCurrentVersion();
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>HandsMobile AI Backend</title>
  <style>
    body{font-family:system-ui,-apple-system,sans-serif;background:#F6F7F9;color:#0F172A;margin:0;padding:24px;display:flex;min-height:100vh;align-items:center;justify-content:center;box-sizing:border-box}
    .card{background:#fff;border:1px solid #E2E6EC;border-radius:16px;max-width:520px;width:100%;padding:24px;box-shadow:0 6px 24px rgba(15,23,42,.06)}
    .badge{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:999px;font-size:12px;font-weight:600;margin-bottom:12px}
    .ok{background:#F0FDF4;color:#166534;border:1px solid #BBF7D0}
    .warn{background:#FEF2F2;color:#B91C1C;border:1px solid #FECACA}
    h1{margin:0 0 8px;font-size:20px}
    p{margin:0 0 14px;font-size:14px;line-height:1.5;color:#475569}
    .url-box{display:flex;gap:8px;align-items:center;background:#F6F7F9;border:1px solid #CBD2DC;border-radius:10px;padding:10px 12px;font-family:ui-monospace,monospace;font-size:12px;word-break:break-all;margin-bottom:16px}
    button{background:#1D4ED8;color:#fff;border:none;border-radius:8px;padding:8px 12px;font-size:12px;font-weight:600;cursor:pointer;flex-shrink:0}
    .meta{font-size:12px;color:#64748B;border-top:1px solid #E2E6EC;padding-top:12px;display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap}
    a{color:#1D4ED8;text-decoration:none;font-weight:500}
  </style>
</head>
<body>
  <main class="card">
    <div class="badge ${cfReady ? 'ok' : 'warn'}">${
      cfReady
        ? `Cloudflare Workers AI Ready (${cfPool.configuredCount} ${cfPool.configuredCount === 1 ? 'account' : 'accounts'}${cfPool.failoverReady ? ' · failover active' : ''})`
        : 'Cloudflare Workers AI Keys Not Set'
    }</div>
    <h1>HandsMobile AI Backend</h1>
    <p>This deployment serves the Cloudflare Workers AI agent (<code>${cfConfig?.primaryModel ?? DEFAULT_CF_PRIMARY_MODEL}</code> with fallback <code>${cfConfig?.fallbackModel ?? DEFAULT_CF_FALLBACK_MODEL}</code>), isolated app workspaces, live preview, web search, and update endpoints for the <strong>HandsMobile Android APK</strong>.</p>
    <div class="url-box">
      <span id="backend-origin" style="flex:1"></span>
      <button type="button" onclick="navigator.clipboard&&navigator.clipboard.writeText(location.origin).then(()=>{this.textContent='Copied!'})">Copy URL</button>
    </div>
    <p style="font-size:12px">Set <code>CLOUDFLARE_ACCOUNT_ID</code> and <code>CLOUDFLARE_API_TOKEN</code> on this server (plus optional <code>CLOUDFLARE_ACCOUNT_ID_2</code> and <code>CLOUDFLARE_API_TOKEN_2</code> for automatic failover), then paste this URL into <strong>Settings</strong> inside the Android APK.</p>
    <div class="meta">
      <span>API v${version}</span>
      <a href="/api/backend/status">JSON Status</a>
    </div>
  </main>
  <script>document.getElementById('backend-origin').textContent=location.origin;</script>
</body>
</html>`);
  };

  app.get('/backend', renderBackendStatusPage);

  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(__dirname, 'dist');

  if (!isProd || !fs.existsSync(distDir)) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.get('/', renderBackendStatusPage);
    app.use(express.static(distDir));
    app.get('/app*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
    app.get('/apk-auth*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
    app.get('*', (_req, res) => {
      res.redirect(302, '/');
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`HandsMobile Agent IDE running on http://localhost:${PORT}`);
  });
}

createServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
