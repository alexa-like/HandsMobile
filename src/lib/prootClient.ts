import type { AgentToolStep, WebSource, WorkspaceFileEntry } from '../types/agent';
import { resolveApiUrl } from './appConfig';

export interface ProotConnection {
  baseUrl: string;
  token: string;
  engine: string;
  workspace: string;
  info: string;
}

export interface ProotExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

function authHeaders(token: string, json = false): HeadersInit {
  return {
    Authorization: `Bearer ${token.trim()}`,
    ...(json ? { 'Content-Type': 'application/json' } : {}),
  };
}

export async function probeProotBridge(
  baseUrl: string,
  token: string
): Promise<{
  ok: boolean;
  connection?: ProotConnection;
  error?: string;
}> {
  const normalized = baseUrl.trim().replace(/\/+$/, '');
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(`${normalized}/health`, {
      method: 'GET',
      headers: authHeaders(token),
      signal: controller.signal,
    });
    clearTimeout(timer);
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      engine?: string;
      workspace?: string;
      info?: string;
      error?: string;
    };
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.error || `Bridge returned HTTP ${res.status}.` };
    }
    return {
      ok: true,
      connection: {
        baseUrl: normalized,
        token: token.trim(),
        engine: data.engine || 'proot-ubuntu',
        workspace: data.workspace || '~/handsmobile-workspace',
        info: data.info || '',
      },
    };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { ok: false, error: 'Timed out connecting to the Ubuntu PRoot bridge.' };
    }
    return {
      ok: false,
      error:
        'Could not reach the local PRoot bridge. Make sure Termux is running start-proot-bridge.sh (and if using a browser, the APK or localhost browser is required).',
    };
  }
}

export async function prootListFiles(conn: ProotConnection): Promise<WorkspaceFileEntry[]> {
  const res = await fetch(`${conn.baseUrl}/files`, {
    method: 'GET',
    headers: authHeaders(conn.token),
  });
  if (!res.ok) {
    throw new Error('Failed to list files from Ubuntu PRoot.');
  }
  const data = (await res.json()) as { files?: WorkspaceFileEntry[] };
  return data.files ?? [];
}

export async function prootReadFile(
  conn: ProotConnection,
  filePath: string
): Promise<{ path: string; content: string }> {
  const res = await fetch(`${conn.baseUrl}/file?path=${encodeURIComponent(filePath)}`, {
    method: 'GET',
    headers: authHeaders(conn.token),
  });
  const data = (await res.json()) as { path?: string; content?: string; error?: string };
  if (!res.ok) {
    throw new Error(data.error || 'Failed to read file from Ubuntu PRoot.');
  }
  return { path: data.path ?? filePath, content: data.content ?? '' };
}

export async function prootWriteFile(
  conn: ProotConnection,
  filePath: string,
  content: string
): Promise<{ path: string; bytes: number }> {
  const res = await fetch(`${conn.baseUrl}/file`, {
    method: 'PUT',
    headers: authHeaders(conn.token, true),
    body: JSON.stringify({ path: filePath, content }),
  });
  const data = (await res.json()) as { path?: string; bytes?: number; error?: string };
  if (!res.ok) {
    throw new Error(data.error || 'Failed to write file to Ubuntu PRoot.');
  }
  return { path: data.path ?? filePath, bytes: data.bytes ?? content.length };
}

export async function prootDeleteFile(conn: ProotConnection, filePath: string): Promise<void> {
  const res = await fetch(`${conn.baseUrl}/file?path=${encodeURIComponent(filePath)}`, {
    method: 'DELETE',
    headers: authHeaders(conn.token),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || 'Failed to delete file in Ubuntu PRoot.');
  }
}

export async function prootExec(conn: ProotConnection, command: string): Promise<ProotExecResult> {
  const res = await fetch(`${conn.baseUrl}/exec`, {
    method: 'POST',
    headers: authHeaders(conn.token, true),
    body: JSON.stringify({ command }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    stdout?: string;
    stderr?: string;
    exitCode?: number;
    error?: string;
  };
  if (!res.ok) {
    return {
      stdout: '',
      stderr: data.error || `Bridge returned HTTP ${res.status}.`,
      exitCode: 1,
    };
  }
  return {
    stdout: data.stdout ?? '',
    stderr: data.stderr ?? '',
    exitCode: typeof data.exitCode === 'number' ? data.exitCode : 0,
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

export interface ProotAgentCallbacks {
  onToolStart: (step: AgentToolStep) => void;
  onToolFinish: (step: AgentToolStep) => void;
  onFilesChanged: () => void;
  onTerminalEntry: (entry: ProotExecResult & { command: string }) => void;
}

export async function runProotAgentTurn(options: {
  conn: ProotConnection;
  backendUrl: string;
  message: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  signal?: AbortSignal;
  callbacks: ProotAgentCallbacks;
}): Promise<{ text: string; sources: WebSource[] }> {
  const { conn, backendUrl, message, history, signal, callbacks } = options;
  const files = await prootListFiles(conn);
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
        mode: 'proot',
        engine: conn.engine,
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
            const list = await prootListFiles(conn);
            resultStr = JSON.stringify({ files: list });
            break;
          }
          case 'read_file': {
            const filePath = typeof args.path === 'string' ? args.path : '';
            const read = await prootReadFile(conn, filePath);
            resultStr = JSON.stringify(read);
            break;
          }
          case 'write_file': {
            const filePath = typeof args.path === 'string' ? args.path : '';
            const content = typeof args.content === 'string' ? args.content : '';
            const written = await prootWriteFile(conn, filePath, content);
            callbacks.onFilesChanged();
            resultStr = JSON.stringify({ ok: true, ...written });
            break;
          }
          case 'edit_file': {
            const filePath = typeof args.path === 'string' ? args.path : '';
            const target = typeof args.target === 'string' ? args.target : '';
            const replacement = typeof args.replacement === 'string' ? args.replacement : '';
            const current = await prootReadFile(conn, filePath);
            if (!target || !current.content.includes(target)) {
              throw new Error(`Target snippet not found in ${filePath}.`);
            }
            const nextContent = current.content.replace(target, replacement);
            const written = await prootWriteFile(conn, filePath, nextContent);
            callbacks.onFilesChanged();
            resultStr = JSON.stringify({ ok: true, ...written });
            break;
          }
          case 'delete_file': {
            const filePath = typeof args.path === 'string' ? args.path : '';
            await prootDeleteFile(conn, filePath);
            callbacks.onFilesChanged();
            resultStr = JSON.stringify({ ok: true, path: filePath });
            break;
          }
          case 'run_command': {
            const command = typeof args.command === 'string' ? args.command : '';
            const exec = await prootExec(conn, command);
            callbacks.onTerminalEntry({ command, ...exec });
            callbacks.onFilesChanged();
            isError = exec.exitCode !== 0;
            resultStr = JSON.stringify(exec);
            break;
          }
          case 'check_preview': {
            const list = await prootListFiles(conn);
            resultStr = JSON.stringify({
              ok: list.some((f) => f.path === 'index.html'),
              files: list.map((f) => f.path),
              note: 'Files live inside Ubuntu PRoot on the phone.',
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
          error: err instanceof Error ? err.message : 'Tool failed inside Ubuntu PRoot.',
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
    text: 'Completed maximum tool steps for this turn in Ubuntu PRoot.',
    sources: allSources,
  };
}
