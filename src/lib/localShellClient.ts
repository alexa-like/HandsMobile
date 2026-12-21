import type { AgentToolStep, WebSource, WorkspaceFileEntry } from '../types/agent';
import { resolveApiUrl } from './appConfig';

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

export interface LocalShellExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  timedOut?: boolean;
}

interface ListenerHandle {
  remove: () => Promise<void> | void;
}

export interface LocalShellBridge {
  getStatus: () => Promise<LocalShellStatus>;
  setupEnvironment: (options?: { force?: boolean }) => Promise<LocalShellStatus>;
  exec: (options: {
    command: string;
    cwd?: string;
    timeoutSec?: number;
  }) => Promise<LocalShellExecResult>;
  listFiles: () => Promise<{ files?: WorkspaceFileEntry[] }>;
  readFile: (options: { path: string }) => Promise<{ path: string; content: string }>;
  writeFile: (options: { path: string; content: string }) => Promise<{ path: string; bytes: number }>;
  deleteFile: (options: { path: string }) => Promise<{ ok: boolean; path: string }>;
  addListener?: (
    eventName: string,
    listenerFunc: (event: LocalShellSetupEvent) => void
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
      workspaceDir: '/data/data/ai.handsmb/files/home/workspace',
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
  const handle = await bridge.addListener('setupProgress', handler);
  return () => handle?.remove?.();
}

export async function setupLocalShellEnvironment(force = false): Promise<LocalShellStatus> {
  return requireLocalShell().setupEnvironment({ force });
}

export async function localShellListFiles(): Promise<WorkspaceFileEntry[]> {
  const res = await requireLocalShell().listFiles();
  return Array.isArray(res?.files) ? res.files : [];
}

export async function localShellReadFile(
  filePath: string
): Promise<{ path: string; content: string }> {
  const res = await requireLocalShell().readFile({ path: filePath });
  return {
    path: res?.path ?? filePath,
    content: res?.content ?? '',
  };
}

export async function localShellWriteFile(
  filePath: string,
  content: string
): Promise<{ path: string; bytes: number }> {
  const res = await requireLocalShell().writeFile({ path: filePath, content });
  return {
    path: res?.path ?? filePath,
    bytes: typeof res?.bytes === 'number' ? res.bytes : content.length,
  };
}

export async function localShellDeleteFile(filePath: string): Promise<void> {
  await requireLocalShell().deleteFile({ path: filePath });
}

export async function localShellExec(
  command: string,
  cwd?: string
): Promise<LocalShellExecResult> {
  const res = await requireLocalShell().exec({ command, cwd });
  return {
    stdout: res?.stdout ?? '',
    stderr: res?.stderr ?? '',
    exitCode: typeof res?.exitCode === 'number' ? res.exitCode : 0,
    timedOut: Boolean(res?.timedOut),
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
  onFilesChanged: () => void;
  onTerminalEntry: (entry: LocalShellExecResult & { command: string }) => void;
}

export async function runLocalShellAgentTurn(options: {
  arch?: string;
  backendUrl: string;
  message: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  signal?: AbortSignal;
  callbacks: LocalShellAgentCallbacks;
}): Promise<{ text: string; sources: WebSource[] }> {
  const { arch, backendUrl, message, history, signal, callbacks } = options;
  const files = await localShellListFiles();
  let previousInteractionId: string | undefined;
  let toolResults: Array<{ call_id: string; name: string; result: string }> | undefined;
  const allSources: WebSource[] = [];
  const seenUrls = new Set<string>();

  for (let round = 0; round < 12; round += 1) {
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
        history: round === 0 ? history.slice(-8) : undefined,
        files: round === 0 ? files.map((f) => f.path) : undefined,
        previousInteractionId,
        toolResults,
      }),
    });

    const data = (await res.json().catch(() => ({}))) as AgentStepResponse;
    if (!res.ok || data.error) {
      throw new Error(data.error || `Agent step failed (HTTP ${res.status}).`);
    }

    previousInteractionId = data.interactionId;
    for (const src of data.sources ?? []) {
      if (!seenUrls.has(src.url)) {
        seenUrls.add(src.url);
        allSources.push(src);
      }
    }

    if (data.done || !data.functionCalls || data.functionCalls.length === 0) {
      return { text: data.text?.trim() || 'Done.', sources: allSources };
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
            const list = await localShellListFiles();
            resultStr = JSON.stringify({ files: list });
            break;
          }
          case 'read_file': {
            const filePath = typeof args.path === 'string' ? args.path : '';
            const read = await localShellReadFile(filePath);
            resultStr = JSON.stringify(read);
            break;
          }
          case 'write_file': {
            const filePath = typeof args.path === 'string' ? args.path : '';
            const content = typeof args.content === 'string' ? args.content : '';
            const written = await localShellWriteFile(filePath, content);
            callbacks.onFilesChanged();
            resultStr = JSON.stringify({ ok: true, ...written });
            break;
          }
          case 'edit_file': {
            const filePath = typeof args.path === 'string' ? args.path : '';
            const target = typeof args.target === 'string' ? args.target : '';
            const replacement = typeof args.replacement === 'string' ? args.replacement : '';
            const current = await localShellReadFile(filePath);
            if (!target || !current.content.includes(target)) {
              throw new Error(`Target snippet not found in ${filePath}.`);
            }
            const nextContent = current.content.replace(target, replacement);
            const written = await localShellWriteFile(filePath, nextContent);
            callbacks.onFilesChanged();
            resultStr = JSON.stringify({ ok: true, ...written });
            break;
          }
          case 'delete_file': {
            const filePath = typeof args.path === 'string' ? args.path : '';
            await localShellDeleteFile(filePath);
            callbacks.onFilesChanged();
            resultStr = JSON.stringify({ ok: true, path: filePath });
            break;
          }
          case 'run_command': {
            const command = typeof args.command === 'string' ? args.command : '';
            const exec = await localShellExec(command);
            callbacks.onTerminalEntry({ command, ...exec });
            callbacks.onFilesChanged();
            isError = exec.exitCode !== 0;
            resultStr = JSON.stringify(exec);
            break;
          }
          case 'check_preview': {
            const list = await localShellListFiles();
            resultStr = JSON.stringify({
              ok: list.some((f) => f.path === 'index.html'),
              files: list.map((f) => f.path),
              note: 'Files live inside the built-in Phone Linux workspace.',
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
    text: 'Completed maximum tool steps for this turn in the built-in Phone Linux workspace.',
    sources: allSources,
  };
}
