import type {
  AgentFileChange,
  AgentPlanItem,
  AgentToolStep,
  AutonomyMode,
  ProjectSummary,
  WebSource,
  WorkspaceFileEntry,
} from '../types/agent';
import { resolveApiUrl } from './appConfig';
import {
  LoopDetector,
  applyAtomicEdits,
  computeLineDiffStats,
  evaluateCommandApproval,
  extractFileOutline,
  formatMemoryForPrompt,
  mergeProjectMemory,
  normalizePlanSteps,
  parseProjectMemory,
  searchTextInFiles,
  sliceFileWithLineNumbers,
  type MultiEditOp,
  type ProjectMemory,
} from './agentIntelligence';

export interface LocalShellToolsStatus {
  bash: string;
  git: string;
  node: string;
  npm: string;
  python3: string;
}

export interface LocalShellStatus {
  isNative: boolean;
  packageId: string;
  targetSdk: number;
  arch: string;
  installed: boolean;
  ready: boolean;
  setupInProgress: boolean;
  prefixDir: string;
  homeDir: string;
  workspaceDir: string;
  tools: LocalShellToolsStatus;
  lastError?: string;
}

export interface LocalShellSetupEvent {
  stage: string;
  progress: number;
  message: string;
  logLine?: string;
}

export interface LocalShellExecOutputEvent {
  runId: string;
  stream: 'stdout' | 'stderr';
  chunk: string;
}

export interface LocalShellExecResult {
  runId?: string;
  stdout: string;
  stderr: string;
  exitCode: number;
  timedOut?: boolean;
  cwd?: string;
}

export interface LocalPreviewServerInfo {
  url: string;
  port: number;
  projectId: string;
}

interface ListenerHandle {
  remove: () => Promise<void> | void;
}

export interface LocalShellBridge {
  getStatus: () => Promise<LocalShellStatus>;
  setupEnvironment: (options?: { force?: boolean }) => Promise<LocalShellStatus>;
  listProjects?: () => Promise<{ projects?: ProjectSummary[] }>;
  createProject?: (options: { name: string }) => Promise<{ project: ProjectSummary }>;
  renameProject?: (options: {
    projectId: string;
    name: string;
  }) => Promise<{ project: ProjectSummary }>;
  deleteProject?: (options: { projectId: string }) => Promise<{ ok: boolean }>;
  startPreviewServer?: (options?: { projectId?: string }) => Promise<LocalPreviewServerInfo>;
  captureSnapshot?: (options?: {
    projectId?: string;
    label?: string;
  }) => Promise<{ snapshotId: string }>;
  listSnapshots?: (options?: { projectId?: string }) => Promise<{ snapshotIds?: string[] }>;
  restoreSnapshot?: (options: {
    projectId?: string;
    snapshotId: string;
  }) => Promise<{ ok: boolean; restoredFiles?: number }>;
  cancelExec?: (options: { runId: string }) => Promise<{ ok: boolean }>;
  startService?: (options: {
    projectId?: string;
    name: string;
    command: string;
    cwd?: string;
  }) => Promise<{ ok: boolean; name: string; running: boolean; command: string; logs?: string[] }>;
  readServiceLogs?: (options: {
    name: string;
    tailLines?: number;
  }) => Promise<{ name: string; running: boolean; logs?: string[] }>;
  stopService?: (options: { name: string }) => Promise<{ ok: boolean; name: string }>;
  listServices?: () => Promise<{
    services?: Array<{ name: string; projectId: string; command: string; running: boolean; uptimeSec: number }>;
  }>;
  exec: (options: {
    projectId?: string;
    command: string;
    cwd?: string;
    runId?: string;
    timeoutSec?: number;
  }) => Promise<LocalShellExecResult>;
  listFiles: (options?: { projectId?: string }) => Promise<{ files?: WorkspaceFileEntry[] }>;
  readFile: (options: {
    projectId?: string;
    path: string;
  }) => Promise<{ path: string; content: string }>;
  writeFile: (options: {
    projectId?: string;
    path: string;
    content: string;
  }) => Promise<{ path: string; bytes: number }>;
  writeBinaryFile?: (options: {
    projectId?: string;
    path: string;
    dataBase64: string;
  }) => Promise<{ path: string; bytes: number }>;
  deleteFile: (options: {
    projectId?: string;
    path: string;
  }) => Promise<{ ok: boolean; path: string }>;
  addListener?: <T = unknown>(
    eventName: string,
    listenerFunc: (event: T) => void
  ) => Promise<ListenerHandle> | ListenerHandle;
}

export function getNativeLocalShell(): LocalShellBridge | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    Capacitor?: {
      isNativePlatform?: () => boolean;
      Plugins?: {
        LocalShell?: LocalShellBridge;
      };
    };
  };
  if (win.Capacitor?.isNativePlatform?.() && win.Capacitor.Plugins?.LocalShell) {
    return win.Capacitor.Plugins.LocalShell;
  }
  return null;
}

function requireLocalShell(): LocalShellBridge {
  const bridge = getNativeLocalShell();
  if (!bridge) {
    throw new Error('Built-in Phone Linux terminal is only available inside the Android APK.');
  }
  return bridge;
}

export async function getLocalShellStatus(): Promise<LocalShellStatus> {
  const bridge = getNativeLocalShell();
  if (!bridge) {
    return {
      isNative: false,
      packageId: '',
      targetSdk: 0,
      arch: '',
      installed: false,
      ready: false,
      setupInProgress: false,
      prefixDir: '/data/data/ai.handsmb/files/usr',
      homeDir: '/data/data/ai.handsmb/files/home',
      workspaceDir: '/data/data/ai.handsmb/files/home/projects',
      tools: { bash: '', git: '', node: '', npm: '', python3: '' },
    };
  }
  return bridge.getStatus();
}

export async function subscribeLocalShellSetupProgress(
  handler: (event: LocalShellSetupEvent) => void
): Promise<() => Promise<void> | void> {
  const bridge = getNativeLocalShell();
  if (!bridge?.addListener) {
    return () => {};
  }
  const handle = await bridge.addListener<LocalShellSetupEvent>('setupProgress', handler);
  return () => handle?.remove?.();
}

export async function subscribeLocalShellExecOutput(
  handler: (event: LocalShellExecOutputEvent) => void
): Promise<() => Promise<void> | void> {
  const bridge = getNativeLocalShell();
  if (!bridge?.addListener) {
    return () => {};
  }
  const handle = await bridge.addListener<LocalShellExecOutputEvent>('execOutput', handler);
  return () => handle?.remove?.();
}

export async function setupLocalShellEnvironment(force = false): Promise<LocalShellStatus> {
  return requireLocalShell().setupEnvironment({ force });
}

export async function localShellListProjects(): Promise<ProjectSummary[]> {
  const bridge = requireLocalShell();
  if (!bridge.listProjects) {
    const now = new Date().toISOString();
    return [{ id: 'starter-app', name: 'Phone Linux Workspace', createdAt: now, updatedAt: now, fileCount: 0 }];
  }
  const res = await bridge.listProjects();
  return Array.isArray(res?.projects) ? res.projects : [];
}

export async function localShellCreateProject(name: string): Promise<ProjectSummary> {
  const bridge = requireLocalShell();
  if (!bridge.createProject) {
    throw new Error('Update the Android APK to create multiple Phone Linux projects.');
  }
  const res = await bridge.createProject({ name });
  return res.project;
}

export async function localShellRenameProject(
  projectId: string,
  name: string
): Promise<ProjectSummary> {
  const bridge = requireLocalShell();
  if (!bridge.renameProject) {
    throw new Error('Update the Android APK to rename Phone Linux projects.');
  }
  const res = await bridge.renameProject({ projectId, name });
  return res.project;
}

export async function localShellDeleteProject(projectId: string): Promise<void> {
  const bridge = requireLocalShell();
  if (!bridge.deleteProject) {
    throw new Error('Update the Android APK to delete Phone Linux projects.');
  }
  await bridge.deleteProject({ projectId });
}

export async function localShellStartPreviewServer(
  projectId?: string
): Promise<LocalPreviewServerInfo | null> {
  const bridge = getNativeLocalShell();
  if (!bridge?.startPreviewServer) return null;
  return bridge.startPreviewServer({ projectId });
}

export async function localShellCaptureSnapshot(
  projectId?: string,
  label?: string
): Promise<string | null> {
  const bridge = getNativeLocalShell();
  if (!bridge?.captureSnapshot) return null;
  const res = await bridge.captureSnapshot({ projectId, label });
  return res?.snapshotId ?? null;
}

export async function localShellListSnapshots(projectId?: string): Promise<string[]> {
  const bridge = getNativeLocalShell();
  if (!bridge?.listSnapshots) return [];
  const res = await bridge.listSnapshots({ projectId });
  return Array.isArray(res?.snapshotIds) ? res.snapshotIds : [];
}

export async function localShellRestoreSnapshot(
  snapshotId: string,
  projectId?: string
): Promise<void> {
  const bridge = requireLocalShell();
  if (!bridge.restoreSnapshot) {
    throw new Error('Update the Android APK to restore undo snapshots on Phone Linux.');
  }
  await bridge.restoreSnapshot({ projectId, snapshotId });
}

export async function localShellCancelExec(runId: string): Promise<void> {
  const bridge = getNativeLocalShell();
  if (!bridge?.cancelExec || !runId) return;
  await bridge.cancelExec({ runId });
}

export async function localShellListFiles(projectId?: string): Promise<WorkspaceFileEntry[]> {
  const res = await requireLocalShell().listFiles({ projectId });
  return Array.isArray(res?.files) ? res.files : [];
}

export async function localShellReadFile(
  filePath: string,
  projectId?: string
): Promise<{ path: string; content: string }> {
  const res = await requireLocalShell().readFile({ projectId, path: filePath });
  return {
    path: res?.path ?? filePath,
    content: res?.content ?? '',
  };
}

export async function localShellWriteFile(
  filePath: string,
  content: string,
  projectId?: string
): Promise<{ path: string; bytes: number }> {
  const res = await requireLocalShell().writeFile({ projectId, path: filePath, content });
  return {
    path: res?.path ?? filePath,
    bytes: typeof res?.bytes === 'number' ? res.bytes : content.length,
  };
}

export async function localShellWriteBinaryFile(
  filePath: string,
  dataBase64: string,
  projectId?: string
): Promise<{ path: string; bytes: number }> {
  const bridge = requireLocalShell();
  if (!bridge.writeBinaryFile) {
    throw new Error('Update the Android APK to upload binary files to Phone Linux.');
  }
  const res = await bridge.writeBinaryFile({ projectId, path: filePath, dataBase64 });
  return {
    path: res?.path ?? filePath,
    bytes: typeof res?.bytes === 'number' ? res.bytes : 0,
  };
}

export async function localShellDeleteFile(filePath: string, projectId?: string): Promise<void> {
  await requireLocalShell().deleteFile({ projectId, path: filePath });
}

export async function localShellExec(
  command: string,
  cwd?: string,
  options?: { projectId?: string; runId?: string; timeoutSec?: number }
): Promise<LocalShellExecResult> {
  const res = await requireLocalShell().exec({
    command,
    cwd,
    projectId: options?.projectId,
    runId: options?.runId,
    timeoutSec: options?.timeoutSec,
  });
  return {
    runId: res?.runId ?? options?.runId,
    stdout: res?.stdout ?? '',
    stderr: res?.stderr ?? '',
    exitCode: typeof res?.exitCode === 'number' ? res.exitCode : 0,
    timedOut: Boolean(res?.timedOut),
    cwd: res?.cwd,
  };
}

interface AgentStepResponse {
  done?: boolean;
  interactionId?: string;
  text?: string;
  sources?: WebSource[];
  functionCalls?: Array<{
    id: string;
    name: string;
    arguments: Record<string, unknown>;
  }>;
  error?: string;
}

export interface LocalShellAgentCallbacks {
  onToolStart: (step: AgentToolStep) => void;
  onToolFinish: (step: AgentToolStep) => void;
  onPlanUpdate?: (steps: AgentPlanItem[]) => void;
  onFilesChanged: () => void;
  onTerminalEntry: (entry: LocalShellExecResult & { command: string }) => void;
  onRequestApproval?: (req: { command: string; reason: string }) => Promise<boolean>;
}

const MEMORY_FILE_PATH = '.handsmobile/memory.json';

export async function runLocalShellAgentTurn(options: {
  projectId?: string;
  arch?: string;
  backendUrl: string;
  message: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  reasoningMode?: 'auto' | 'fast' | 'deep';
  autonomyMode?: AutonomyMode;
  previewErrors?: Array<{ message: string; source?: string; line?: number }>;
  signal?: AbortSignal;
  callbacks: LocalShellAgentCallbacks;
}): Promise<{
  text: string;
  sources: WebSource[];
  modelUsed?: string;
  changes: AgentFileChange[];
  hitMaxRounds: boolean;
}> {
  const {
    projectId,
    arch,
    backendUrl,
    message,
    history,
    reasoningMode,
    autonomyMode = 'ask_risky',
    previewErrors,
    signal,
    callbacks,
  } = options;
  const files = await localShellListFiles(projectId);
  let memoryText = '';
  let existingMemory: ProjectMemory = parseProjectMemory('');
  if (files.some((f) => f.path === MEMORY_FILE_PATH)) {
    try {
      const memFile = await localShellReadFile(MEMORY_FILE_PATH, projectId);
      existingMemory = parseProjectMemory(memFile.content);
      memoryText = formatMemoryForPrompt(existingMemory);
    } catch {
      // Optional memory file
    }
  }
  const loopDetector = new LoopDetector(3);
  let stuckCount = 0;
  let lastModelUsed: string | undefined;
  let previousInteractionId: string | undefined;
  let toolResults: Array<{ call_id: string; name: string; result: string }> | undefined;
  const allSources: WebSource[] = [];
  const seenUrls = new Set<string>();
  const changeMap = new Map<string, AgentFileChange>();
  const recordChange = (change: AgentFileChange) => {
    const prev = changeMap.get(change.path);
    if (!prev) {
      changeMap.set(change.path, change);
      return;
    }
    changeMap.set(change.path, {
      ...change,
      action: prev.action === 'created' && change.action === 'modified' ? 'created' : change.action,
      added: prev.added + change.added,
      removed: prev.removed + change.removed,
      preview: change.preview || prev.preview,
    });
  };

  for (let round = 0; round < 30; round += 1) {
    if (signal?.aborted) {
      const err = new Error('Stopped by user.');
      err.name = 'AbortError';
      throw err;
    }

    const res = await fetch(resolveApiUrl('/api/agent/step', backendUrl), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({
        mode: 'local-shell',
        engine: arch ? `Phone Linux (${arch})` : 'Phone Linux',
        message: round === 0 ? message : undefined,
        history: round === 0 ? history.slice(-24) : undefined,
        files: round === 0 ? files.map((f) => f.path) : undefined,
        memory: round === 0 ? memoryText : undefined,
        previewErrors: round === 0 && previewErrors?.length ? previewErrors.slice(0, 8) : undefined,
        round,
        stuckCount,
        reasoningMode: reasoningMode ?? 'auto',
        previousInteractionId,
        toolResults,
      }),
    });

    const data = (await res.json().catch(() => ({}))) as AgentStepResponse & { modelUsed?: string };
    if (!res.ok || data.error) {
      throw new Error(data.error || `Agent step failed (HTTP ${res.status}).`);
    }

    if (data.modelUsed) lastModelUsed = data.modelUsed;
    previousInteractionId = data.interactionId;
    for (const src of data.sources ?? []) {
      if (!seenUrls.has(src.url)) {
        seenUrls.add(src.url);
        allSources.push(src);
      }
    }

    if (data.done || !data.functionCalls || data.functionCalls.length === 0) {
      return {
        text: data.text?.trim() || 'Done.',
        sources: allSources,
        modelUsed: lastModelUsed,
        changes: Array.from(changeMap.values()),
        hitMaxRounds: false,
      };
    }

    const nextResults: Array<{ call_id: string; name: string; result: string }> = [];

    for (const call of data.functionCalls) {
      if (signal?.aborted) {
        const err = new Error('Stopped by user.');
        err.name = 'AbortError';
        throw err;
      }

      const args = call.arguments ?? {};
      const step: AgentToolStep = { id: call.id, name: call.name, args, status: 'running' };
      callbacks.onToolStart(step);
      const startedAt = Date.now();
      let resultStr = '';
      let isError = false;

      try {
        switch (call.name) {
          case 'list_files': {
            const list = await localShellListFiles(projectId);
            resultStr = JSON.stringify({ files: list });
            break;
          }
          case 'read_file': {
            const filePath = typeof args.path === 'string' ? args.path : '';
            const read = await localShellReadFile(filePath, projectId);
            resultStr = JSON.stringify(read);
            break;
          }
          case 'write_file': {
            const filePath = typeof args.path === 'string' ? args.path : '';
            const content = typeof args.content === 'string' ? args.content : '';
            let before = '';
            let existed = false;
            try {
              const existing = await localShellReadFile(filePath, projectId);
              before = existing.content;
              existed = true;
            } catch {
              existed = false;
            }
            const written = await localShellWriteFile(filePath, content, projectId);
            const diff = computeLineDiffStats(before, content);
            recordChange({ path: filePath, action: existed ? 'modified' : 'created', ...diff });
            callbacks.onFilesChanged();
            resultStr = JSON.stringify({ ok: true, ...written, added: diff.added, removed: diff.removed });
            break;
          }
          case 'edit_file': {
            const filePath = typeof args.path === 'string' ? args.path : '';
            const target = typeof args.target === 'string' ? args.target : '';
            const replacement = typeof args.replacement === 'string' ? args.replacement : '';
            const current = await localShellReadFile(filePath, projectId);
            if (!target || !current.content.includes(target)) {
              throw new Error(`Target snippet not found in ${filePath}.`);
            }
            const nextContent = current.content.replace(target, replacement);
            const written = await localShellWriteFile(filePath, nextContent, projectId);
            const diff = computeLineDiffStats(current.content, nextContent);
            recordChange({ path: filePath, action: 'modified', ...diff });
            callbacks.onFilesChanged();
            resultStr = JSON.stringify({ ok: true, ...written, added: diff.added, removed: diff.removed });
            break;
          }
          case 'move_file': {
            const fromPath = typeof args.from === 'string' ? args.from.trim() : '';
            const toPath = typeof args.to === 'string' ? args.to.trim() : '';
            if (!fromPath || !toPath) {
              throw new Error('Both "from" and "to" paths are required.');
            }
            const srcFile = await localShellReadFile(fromPath, projectId);
            await localShellWriteFile(toPath, srcFile.content, projectId);
            await localShellDeleteFile(fromPath, projectId);
            recordChange({ path: fromPath, action: 'moved', newPath: toPath, added: 0, removed: 0 });
            callbacks.onFilesChanged();
            resultStr = JSON.stringify({ ok: true, from: fromPath, to: toPath });
            break;
          }
          case 'file_outline': {
            const filePath = typeof args.path === 'string' ? args.path : '';
            const read = await localShellReadFile(filePath, projectId);
            const symbols = extractFileOutline(read.path, read.content);
            resultStr = JSON.stringify({
              path: read.path,
              lineCount: read.content.split(/\r?\n/).length,
              symbols,
            });
            break;
          }
          case 'delete_file': {
            const filePath = typeof args.path === 'string' ? args.path : '';
            let removed = 0;
            try {
              const read = await localShellReadFile(filePath, projectId);
              removed = read.content ? read.content.split(/\r?\n/).length : 0;
            } catch {
              removed = 0;
            }
            await localShellDeleteFile(filePath, projectId);
            recordChange({ path: filePath, action: 'deleted', added: 0, removed });
            callbacks.onFilesChanged();
            resultStr = JSON.stringify({ ok: true, path: filePath });
            break;
          }
          case 'run_command': {
            const command = typeof args.command === 'string' ? args.command : '';
            const risk = evaluateCommandApproval(command, autonomyMode);
            if (risk.decision === 'block') {
              isError = true;
              resultStr = JSON.stringify({
                error: `Blocked catastrophic command (${risk.reason}). Ask the user to run it manually in the Terminal tab if truly intended.`,
              });
              break;
            }
            if (risk.decision === 'ask') {
              const approved = callbacks.onRequestApproval
                ? await callbacks.onRequestApproval({ command, reason: risk.reason || 'Potentially risky command' })
                : false;
              if (!approved) {
                isError = true;
                resultStr = JSON.stringify({
                  error: `Command denied by user (${risk.reason}). Choose a safer alternative or ask how to proceed.`,
                });
                break;
              }
            }
            const exec = await localShellExec(command, undefined, { projectId });
            callbacks.onTerminalEntry({ command, ...exec });
            callbacks.onFilesChanged();
            isError = exec.exitCode !== 0;
            resultStr = JSON.stringify(exec);
            break;
          }
          case 'read_file_range': {
            const filePath = typeof args.path === 'string' ? args.path : '';
            const read = await localShellReadFile(filePath, projectId);
            const sliced = sliceFileWithLineNumbers(
              read.content,
              typeof args.start_line === 'number' ? args.start_line : 1,
              typeof args.end_line === 'number' ? args.end_line : 250
            );
            resultStr = JSON.stringify({ path: read.path, ...sliced });
            break;
          }
          case 'search_text': {
            const query = typeof args.query === 'string' ? args.query : '';
            const list = await localShellListFiles(projectId);
            const loaded: Array<{ path: string; content: string }> = [];
            for (const entry of list.slice(0, 120)) {
              if (entry.size > 256 * 1024) continue;
              if (/\.(png|jpe?g|gif|webp|ico|bmp|woff2?|ttf|pdf|zip)$/i.test(entry.path)) continue;
              try {
                const file = await localShellReadFile(entry.path, projectId);
                loaded.push({ path: file.path, content: file.content });
              } catch {
                // skip unreadable binary files
              }
            }
            const found = searchTextInFiles(loaded, query, {
              isRegex: Boolean(args.is_regex),
              caseSensitive: Boolean(args.case_sensitive),
              maxHits: typeof args.max_hits === 'number' ? args.max_hits : 50,
            });
            resultStr = JSON.stringify(found);
            break;
          }
          case 'apply_edits': {
            const filePath = typeof args.path === 'string' ? args.path : '';
            const rawEdits = Array.isArray(args.edits) ? (args.edits as MultiEditOp[]) : [];
            const current = await localShellReadFile(filePath, projectId);
            const applied = applyAtomicEdits(current.content, rawEdits);
            if (!applied.ok) {
              isError = true;
              resultStr = JSON.stringify(applied);
              break;
            }
            await localShellWriteFile(filePath, applied.content, projectId);
            const diff = computeLineDiffStats(current.content, applied.content);
            recordChange({ path: filePath, action: 'modified', ...diff });
            callbacks.onFilesChanged();
            resultStr = JSON.stringify({
              ok: true,
              path: filePath,
              appliedCount: applied.appliedCount,
              added: diff.added,
              removed: diff.removed,
            });
            break;
          }
          case 'update_plan': {
            const planSteps = normalizePlanSteps(args.steps);
            callbacks.onPlanUpdate?.(planSteps);
            resultStr = JSON.stringify({ ok: true, steps: planSteps });
            break;
          }
          case 'update_memory': {
            existingMemory = mergeProjectMemory(existingMemory, args as Partial<ProjectMemory>);
            await localShellWriteFile(
              MEMORY_FILE_PATH,
              JSON.stringify(existingMemory, null, 2),
              projectId
            );
            callbacks.onFilesChanged();
            resultStr = JSON.stringify({ ok: true, memory: existingMemory });
            break;
          }
          case 'start_service': {
            const bridge = requireLocalShell();
            if (!bridge.startService) {
              isError = true;
              resultStr = JSON.stringify({ error: 'Update the Android APK to run background services.' });
              break;
            }
            const command = typeof args.command === 'string' ? args.command : '';
            const risk = evaluateCommandApproval(command, autonomyMode);
            if (risk.decision === 'block') {
              isError = true;
              resultStr = JSON.stringify({ error: `Blocked unsafe service command (${risk.reason}).` });
              break;
            }
            if (risk.decision === 'ask') {
              const approved = callbacks.onRequestApproval
                ? await callbacks.onRequestApproval({ command, reason: risk.reason || 'Potentially risky service command' })
                : false;
              if (!approved) {
                isError = true;
                resultStr = JSON.stringify({ error: `Service command denied by user (${risk.reason}).` });
                break;
              }
            }
            const svc = await bridge.startService({
              projectId,
              name: typeof args.name === 'string' ? args.name : 'dev',
              command,
              cwd: typeof args.cwd === 'string' ? args.cwd : undefined,
            });
            resultStr = JSON.stringify(svc);
            break;
          }
          case 'read_service_logs': {
            const bridge = requireLocalShell();
            if (!bridge.readServiceLogs) {
              isError = true;
              resultStr = JSON.stringify({ error: 'Update the Android APK to read service logs.' });
              break;
            }
            const logs = await bridge.readServiceLogs({
              name: typeof args.name === 'string' ? args.name : '',
              tailLines: typeof args.tail_lines === 'number' ? args.tail_lines : 80,
            });
            resultStr = JSON.stringify(logs);
            break;
          }
          case 'stop_service': {
            const bridge = requireLocalShell();
            if (!bridge.stopService) {
              isError = true;
              resultStr = JSON.stringify({ error: 'Update the Android APK to stop services.' });
              break;
            }
            const stopped = await bridge.stopService({
              name: typeof args.name === 'string' ? args.name : '',
            });
            resultStr = JSON.stringify(stopped);
            break;
          }
          case 'list_services': {
            const bridge = requireLocalShell();
            if (!bridge.listServices) {
              resultStr = JSON.stringify({ services: [] });
              break;
            }
            const list = await bridge.listServices();
            resultStr = JSON.stringify(list);
            break;
          }
          case 'build_project': {
            const buildCmd =
              existingMemory.buildCommand?.trim() ||
              (files.some((f) => f.path === 'package.json') ? 'npm run build' : '');
            if (!buildCmd) {
              resultStr = JSON.stringify({
                ok: false,
                error: 'No buildCommand configured and no package.json found. Pass or run your build command via run_command.',
              });
              isError = true;
              break;
            }
            const exec = await localShellExec(buildCmd, undefined, { projectId, timeoutSec: 180 });
            callbacks.onTerminalEntry({ command: buildCmd, ...exec });
            callbacks.onFilesChanged();
            isError = exec.exitCode !== 0;
            resultStr = JSON.stringify({ command: buildCmd, ...exec });
            break;
          }
          case 'check_diagnostics': {
            const list = await localShellListFiles(projectId);
            const hasTs = list.some((f) => f.path === 'tsconfig.json');
            const hasPy = list.some((f) => f.path.endsWith('.py'));
            const cmd = hasTs
              ? 'npx --no-install tsc --noEmit'
              : hasPy
                ? 'python3 -m compileall -q .'
                : 'node --version';
            const exec = await localShellExec(cmd, undefined, { projectId, timeoutSec: 60 });
            callbacks.onTerminalEntry({ command: cmd, ...exec });
            isError = exec.exitCode !== 0;
            resultStr = JSON.stringify({ ok: exec.exitCode === 0, command: cmd, ...exec });
            break;
          }
          case 'check_preview': {
            const list = await localShellListFiles(projectId);
            const hasIndex = list.some(
              (f) => f.path === 'index.html' || f.path === 'dist/index.html'
            );
            resultStr = JSON.stringify({
              ok: hasIndex,
              files: list.map((f) => f.path),
              note: hasIndex
                ? 'Live preview is served locally over loopback in the Preview tab.'
                : 'No index.html or dist/index.html found yet (expected for CLI/backend projects, or run your build script for web frameworks).',
            });
            break;
          }
          case 'web_search': {
            const sRes = await fetch(resolveApiUrl('/api/search', backendUrl), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                query: typeof args.query === 'string' ? args.query : '',
                source: typeof args.source === 'string' ? args.source : 'all',
              }),
            });
            const sData = (await sRes.json()) as {
              results?: Array<{ url: string; title: string }>;
              error?: string;
            };
            if (!sRes.ok) throw new Error(sData.error || 'Search failed.');
            for (const item of sData.results ?? []) {
              if (!seenUrls.has(item.url)) {
                seenUrls.add(item.url);
                allSources.push({ url: item.url, title: item.title });
              }
            }
            resultStr = JSON.stringify(sData);
            break;
          }
          case 'read_webpage': {
            const pRes = await fetch(resolveApiUrl('/api/read-url', backendUrl), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ url: typeof args.url === 'string' ? args.url : '' }),
            });
            const pData = (await pRes.json()) as {
              finalUrl?: string;
              title?: string;
              error?: string;
            };
            if (!pRes.ok) throw new Error(pData.error || 'Failed to read webpage.');
            if (pData.finalUrl && !seenUrls.has(pData.finalUrl)) {
              seenUrls.add(pData.finalUrl);
              allSources.push({ url: pData.finalUrl, title: pData.title || pData.finalUrl });
            }
            resultStr = JSON.stringify(pData);
            break;
          }
          default:
            isError = true;
            resultStr = JSON.stringify({ error: `Unknown tool: ${call.name}` });
        }
      } catch (err) {
        isError = true;
        resultStr = JSON.stringify({
          error: err instanceof Error ? err.message : 'Tool failed in built-in Phone Linux terminal.',
        });
      }

      const loopCheck = loopDetector.record(call.name, args, isError, resultStr);
      if (loopCheck.stuck && loopCheck.hint) {
        stuckCount += 1;
        resultStr = `${resultStr}\n[LOOP_RECOVERY_HINT]: ${loopCheck.hint}`;
      }

      callbacks.onToolFinish({
        ...step,
        status: isError ? 'error' : 'done',
        result: resultStr.slice(0, 2000),
        durationMs: Date.now() - startedAt,
      });

      nextResults.push({
        call_id: call.id,
        name: call.name,
        result: resultStr,
      });
    }

    toolResults = nextResults;
  }

  return {
    text: 'Reached the 30-step limit for this turn in Phone Linux. Tap Continue below to keep working from where I stopped.',
    sources: allSources,
    modelUsed: lastModelUsed,
    changes: Array.from(changeMap.values()),
    hitMaxRounds: true,
  };
}
