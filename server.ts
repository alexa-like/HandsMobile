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
  seedStarterWorkspace,
  writeWorkspaceBinaryFile,
  writeWorkspaceFile,
} from './src/lib/workspaceSandbox.ts';
import { runAgentStep, runCodingAgent, type AgentHistoryMessage } from './src/lib/agentRunner.ts';
import { compareSemver, normalizeGithubRepo, pickAndroidApkAsset, type GithubReleaseAsset } from './src/lib/appConfig.ts';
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
    const dir = ensureWorkspaceDir(starter.id);
    seedStarterWorkspace(dir, starter.name);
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

  // Allow installed HandsMobile Android APK (Capacitor WebView) origins to call API routes
  const ALLOWED_APK_ORIGINS = new Set([
    'capacitor://localhost',
    'ionic://localhost',
    'https://localhost',
    'http://localhost',
  ]);
  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && ALLOWED_APK_ORIGINS.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    next();
  });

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

  app.get('/api/app/version', (_req, res) => {
    res.json({
      appName: 'HandsMobile',
      version: getCurrentVersion(),
      updatedAt: new Date().toISOString(),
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

  // Check GitHub Releases for newer APK updates (validates owner/repo strictly)
  app.get('/api/updates/check', async (req, res) => {
    const rawRepo = typeof req.query.repo === 'string' ? req.query.repo : '';
    const currentVersion =
      typeof req.query.currentVersion === 'string' && req.query.currentVersion.trim()
        ? req.query.currentVersion.trim().slice(0, 32)
        : getCurrentVersion();

    const check = normalizeGithubRepo(rawRepo);
    if (!check.valid) {
      res.status(400).json({ error: check.reason || 'Invalid GitHub repository.' });
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const upstream = await fetch(
        `https://api.github.com/repos/${check.repo}/releases/latest`,
        {
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': 'HandsMobile-Updater/1.0',
          },
          signal: controller.signal,
        }
      );
      if (upstream.status === 404) {
        res.status(404).json({
          error: `No published releases found yet for ${check.repo}. Push a version tag like v1.0.1 to publish an APK release.`,
        });
        return;
      }
      if (!upstream.ok) {
        res.status(upstream.status).json({
          error: `GitHub API returned HTTP ${upstream.status}. Check that the repository is public.`,
        });
        return;
      }
      const data = (await upstream.json()) as {
        tag_name?: string;
        name?: string;
        body?: string;
        html_url?: string;
        published_at?: string;
        assets?: GithubReleaseAsset[];
      };
      const latestVersion = String(data.tag_name || '').trim().replace(/^v/i, '') || '0.0.0';
      const apkAsset = pickAndroidApkAsset(Array.isArray(data.assets) ? data.assets : []);
      res.json({
        repo: check.repo,
        currentVersion,
        latestVersion,
        hasUpdate: compareSemver(latestVersion, currentVersion) > 0,
        releaseUrl: typeof data.html_url === 'string' && /^https:\/\//i.test(data.html_url) ? data.html_url : '',
        releaseName: typeof data.name === 'string' ? data.name.slice(0, 120) : `v${latestVersion}`,
        releaseNotes: typeof data.body === 'string' ? data.body.slice(0, 4000) : '',
        publishedAt: typeof data.published_at === 'string' ? data.published_at : '',
        apkAsset,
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
        history: Array.isArray(req.body?.history) ? req.body.history.slice(-8) : undefined,
        files: Array.isArray(req.body?.files) ? req.body.files.slice(0, 200) : undefined,
        previousInteractionId:
          typeof req.body?.previousInteractionId === 'string'
            ? req.body.previousInteractionId
            : undefined,
        toolResults: Array.isArray(req.body?.toolResults) ? req.body.toolResults.slice(0, 20) : undefined,
      });
      res.json(result);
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
    seedStarterWorkspace(dir, name);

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
    res.json({ ok: true });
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
      .slice(-10);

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
          onFilesChanged: () => {
            filesChangedDuringRun = true;
            touchProject(projectId);
            sendEvent('files_changed', { projectId });
          },
          onTerminalEntry: (entry) => sendEvent('terminal_entry', entry),
          onText: (text, sources) => sendEvent('assistant_message', { text, sources }),
        },
        controller.signal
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

  // Live sandboxed browser preview serving generated workspace files
  const servePreview = (req: express.Request, res: express.Response) => {
    const { projectId } = req.params;
    if (!isValidProjectId(projectId)) {
      res.status(400).send('Invalid project ID');
      return;
    }

    const wildcard = (req.params as Record<string, string>)[0] || '';
    const relPath = wildcard.trim() || 'index.html';

    try {
      const dir = ensureWorkspaceDir(projectId);
      let fullPath = resolveSafeWorkspacePath(dir, relPath);
      if (!fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
        if (!path.extname(relPath)) {
          fullPath = resolveSafeWorkspacePath(dir, 'index.html');
        }
      }
      if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
        res.status(404).type('text/html').send('<!doctype html><html><body style="font-family:system-ui;padding:24px;color:#475569">No preview file found. Ask the agent to create <code>index.html</code>.</body></html>');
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
      if (ext === '.js' || ext === '.mjs') {
        res.setHeader('Access-Control-Allow-Origin', 'null');
      }
      fs.createReadStream(fullPath).pipe(res);
    } catch {
      res.status(403).send('Forbidden');
    }
  };

  app.get('/preview/:projectId', servePreview);
  app.get('/preview/:projectId/*', servePreview);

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
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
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
