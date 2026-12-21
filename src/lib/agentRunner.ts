import { GoogleGenAI } from '@google/genai';
import {
  deleteWorkspaceFile,
  editWorkspaceFile,
  ensureWorkspaceDir,
  listWorkspaceFiles,
  readWorkspaceFile,
  runSafeWorkspaceCommand,
  writeWorkspaceFile,
} from './workspaceSandbox.ts';
import { fetchWebPage, searchFreeWeb, type SearchSourceFilter } from './freeWebSearch.ts';
import type { AgentToolStep, WebSource } from '../types/agent.ts';

const AGENT_MODEL = 'gemini-3.5-flash-lite';
const MAX_TOOL_ROUNDS = 12;

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('Server API key is not configured. Check Settings > Secrets.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

const SYSTEM_INSTRUCTION = `You are a skilled autonomous software engineering agent inside a live coding workspace.
Your workspace serves files directly into a live browser preview starting at index.html.

Available tools:
- list_files: inspect files inside the project workspace.
- read_file: read existing file contents before editing.
- write_file: create or overwrite a file (HTML, CSS, JS, JSON, SVG, Markdown).
- edit_file: replace an exact snippet inside an existing file.
- delete_file: remove a file or folder from the workspace.
- run_command: execute safe single commands inside the workspace (ls, cat, head, tail, wc, grep, find, mkdir, touch, rm, cp, mv, node, echo, pwd). Use "node --check app.js" to verify JavaScript syntax after editing. No shell chaining (&&, |, ;).
- check_preview: verify index.html exists and check linked CSS/JS files exist in the workspace.
- web_search: free, no-API-key search across DuckDuckGo Web, MDN Web Docs, StackOverflow, and GitHub repositories. Use source="docs" for HTML/CSS/JS specs, source="stackoverflow" for debugging Q&A, source="github" for open-source repos, source="web" for general web search, or source="all" (default: DuckDuckGo + MDN, with StackOverflow fallback).
- read_webpage: fetch and read readable text from a public http/https documentation or article URL returned by web_search (or provided by the user).

Workflow rules:
1. Always inspect the workspace with list_files (and read_file if modifying existing code) before making edits.
2. Build clean, complete, responsive, self-contained web apps using standard HTML, CSS, and vanilla JavaScript (or CDN libraries only when essential, preferring clean local CSS/JS that works instantly offline in the sandboxed preview iframe).
3. Remember: the preview iframe runs with sandbox="allow-scripts allow-forms allow-modals" (no allow-same-origin), so handle state in memory cleanly and avoid crashing if localStorage throws.
4. After writing or editing JavaScript, run "node --check <file>" and call check_preview to verify there are no missing files or syntax errors.
5. Use web_search and read_webpage whenever the user asks to search the web, verify current library docs/APIs, or debug unfamiliar errors—do not waste extra calls on simple standalone HTML/CSS/JS builds.
6. Keep your final reply concise, friendly, and clear—summarize what you created, changed, deleted, searched, and checked.`;

const AGENT_TOOLS = [
  {
    type: 'function' as const,
    name: 'list_files',
    description: 'List all files inside the current project workspace.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    type: 'function' as const,
    name: 'read_file',
    description: 'Read the UTF-8 contents of a file inside the project workspace.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path, e.g. index.html or src/app.js' },
      },
      required: ['path'],
    },
  },
  {
    type: 'function' as const,
    name: 'write_file',
    description: 'Create a new file or completely overwrite an existing file inside the workspace.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path inside the workspace.' },
        content: { type: 'string', description: 'Complete file content to write.' },
      },
      required: ['path', 'content'],
    },
  },
  {
    type: 'function' as const,
    name: 'edit_file',
    description: 'Replace an exact text snippet in an existing file with replacement text.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path inside the workspace.' },
        target: { type: 'string', description: 'Exact existing text to replace.' },
        replacement: { type: 'string', description: 'New text to substitute in place of target.' },
      },
      required: ['path', 'target', 'replacement'],
    },
  },
  {
    type: 'function' as const,
    name: 'delete_file',
    description: 'Delete a file or directory inside the project workspace.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path to delete.' },
      },
      required: ['path'],
    },
  },
  {
    type: 'function' as const,
    name: 'run_command',
    description:
      'Run a single safe command inside the workspace (allowed: ls, cat, head, tail, wc, grep, find, mkdir, touch, rm, cp, mv, node, echo, pwd). Use node --check file.js to validate JS syntax.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Single command without &&, |, ;, or redirects.' },
      },
      required: ['command'],
    },
  },
  {
    type: 'function' as const,
    name: 'check_preview',
    description: 'Inspect index.html and verify referenced local CSS/JS files exist in the workspace.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    type: 'function' as const,
    name: 'web_search',
    description:
      'Free web search (no API key or Gemini search quota) across DuckDuckGo, MDN Web Docs, StackOverflow, and GitHub.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Concise search query.' },
        source: {
          type: 'string',
          enum: ['all', 'web', 'docs', 'stackoverflow', 'github'],
          description: 'Optional source filter. Defaults to "all" (DuckDuckGo + MDN).',
        },
      },
      required: ['query'],
    },
  },
  {
    type: 'function' as const,
    name: 'read_webpage',
    description: 'Fetch and extract clean readable text from a public http/https URL (e.g., docs or search results).',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Public http:// or https:// URL to read.' },
      },
      required: ['url'],
    },
  },
];

function checkPreviewIntegrity(workspaceDir: string): string {
  const files = listWorkspaceFiles(workspaceDir);
  const paths = new Set(files.map((f) => f.path));
  if (!paths.has('index.html')) {
    return JSON.stringify({
      ok: false,
      error: 'Missing index.html at workspace root. Create index.html so the live preview can render.',
      files: Array.from(paths),
    });
  }

  const html = readWorkspaceFile(workspaceDir, 'index.html');
  const refs: string[] = [];
  const missing: string[] = [];

  const assetRegex = /(?:src|href)=["']([^"']+)["']/gi;
  let match: RegExpExecArray | null;
  while ((match = assetRegex.exec(html)) !== null) {
    const raw = match[1].trim();
    if (!raw || /^(https?:|data:|mailto:|tel:|#)/i.test(raw)) continue;
    const clean = raw.replace(/^\.\//, '').replace(/^\/+/, '').split('?')[0].split('#')[0];
    if (!clean) continue;
    refs.push(clean);
    if (!paths.has(clean)) {
      missing.push(clean);
    }
  }

  return JSON.stringify({
    ok: missing.length === 0,
    entry: 'index.html',
    htmlBytes: Buffer.byteLength(html, 'utf-8'),
    referencedLocalAssets: refs,
    missingAssets: missing,
    allFiles: Array.from(paths),
  });
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function extractSources(interaction: { steps?: Array<Record<string, unknown>> }): WebSource[] {
  const seen = new Set<string>();
  const sources: WebSource[] = [];
  for (const step of interaction.steps ?? []) {
    if (step.type === 'model_output' && Array.isArray(step.content)) {
      for (const block of step.content as Array<Record<string, unknown>>) {
        if (block.type === 'text' && Array.isArray(block.annotations)) {
          for (const ann of block.annotations as Array<Record<string, unknown>>) {
            if (ann.type === 'url_citation' && typeof ann.url === 'string' && !seen.has(ann.url)) {
              seen.add(ann.url);
              sources.push({
                url: ann.url,
                title: typeof ann.title === 'string' ? ann.title : undefined,
              });
            }
          }
        }
      }
    }
  }
  return sources;
}

export interface AgentStreamCallbacks {
  onToolStart: (step: AgentToolStep) => void;
  onToolFinish: (step: AgentToolStep) => void;
  onFilesChanged: () => void;
  onTerminalEntry: (entry: { command: string; stdout: string; stderr: string; exitCode: number }) => void;
  onText: (text: string, sources: WebSource[]) => void;
}

export interface AgentHistoryMessage {
  role: 'user' | 'assistant';
  content: string;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const err = new Error('Stopped by user.');
    err.name = 'AbortError';
    throw err;
  }
}

export async function runCodingAgent(
  projectId: string,
  userMessage: string,
  history: AgentHistoryMessage[],
  callbacks: AgentStreamCallbacks,
  signal?: AbortSignal
): Promise<{ text: string; sources: WebSource[]; filesChanged: boolean }> {
  const ai = getAiClient();
  const workspaceDir = ensureWorkspaceDir(projectId);

  const fileSnapshot = listWorkspaceFiles(workspaceDir).map((f) => f.path);
  const recentHistory = history
    .slice(-8)
    .map((m) => `${m.role === 'user' ? 'User' : 'Agent'}: ${m.content.slice(0, 1200)}`)
    .join('\n\n');

  const contextualPrompt =
    (recentHistory ? `Recent conversation:\n${recentHistory}\n\n` : '') +
    `Current workspace files: ${fileSnapshot.length > 0 ? fileSnapshot.join(', ') : '(empty)'}\n\n` +
    `User instruction:\n${userMessage}`;

  let currentInput: unknown = contextualPrompt;
  let previousInteractionId: string | undefined;
  let filesChanged = false;
  const allSources: WebSource[] = [];
  const seenUrls = new Set<string>();
  let finalText = '';

  for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
    throwIfAborted(signal);
    const interaction = await ai.interactions.create({
      model: AGENT_MODEL,
      input: currentInput as never,
      ...(previousInteractionId ? { previous_interaction_id: previousInteractionId } : {}),
      system_instruction: SYSTEM_INSTRUCTION,
      tools: AGENT_TOOLS,
    });
    throwIfAborted(signal);

    previousInteractionId = interaction.id;

    for (const src of extractSources(interaction as unknown as { steps?: Array<Record<string, unknown>> })) {
      if (!seenUrls.has(src.url)) {
        seenUrls.add(src.url);
        allSources.push(src);
      }
    }

    const steps = (interaction.steps ?? []) as Array<{
      type?: string;
      id?: string;
      name?: string;
      arguments?: Record<string, unknown>;
    }>;

    const functionCalls = steps.filter(
      (s): s is { type: 'function_call'; id: string; name: string; arguments: Record<string, unknown> } =>
        s.type === 'function_call' && typeof s.id === 'string' && typeof s.name === 'string'
    );

    if (functionCalls.length === 0) {
      finalText = interaction.output_text?.trim() || 'Done.';
      callbacks.onText(finalText, allSources);
      return { text: finalText, sources: allSources, filesChanged };
    }

    const resultSteps: Array<{ type: 'function_result'; call_id: string; name: string; result: string }> = [];

    for (const call of functionCalls) {
      throwIfAborted(signal);
      const args = call.arguments && typeof call.arguments === 'object' ? call.arguments : {};
      const stepRecord: AgentToolStep = {
        id: call.id,
        name: call.name,
        args,
        status: 'running',
      };
      callbacks.onToolStart(stepRecord);

      const startedAt = Date.now();
      let resultStr = '';
      let isError = false;

      try {
        switch (call.name) {
          case 'list_files': {
            const list = listWorkspaceFiles(workspaceDir);
            resultStr = JSON.stringify({ files: list });
            break;
          }
          case 'read_file': {
            const filePath = asString(args.path);
            const content = readWorkspaceFile(workspaceDir, filePath);
            resultStr = JSON.stringify({ path: filePath, content });
            break;
          }
          case 'write_file': {
            const filePath = asString(args.path);
            const content = asString(args.content);
            const written = writeWorkspaceFile(workspaceDir, filePath, content);
            filesChanged = true;
            callbacks.onFilesChanged();
            resultStr = JSON.stringify({ ok: true, ...written });
            break;
          }
          case 'edit_file': {
            const filePath = asString(args.path);
            const target = asString(args.target);
            const replacement = asString(args.replacement);
            const edited = editWorkspaceFile(workspaceDir, filePath, target, replacement);
            filesChanged = true;
            callbacks.onFilesChanged();
            resultStr = JSON.stringify({ ok: true, ...edited });
            break;
          }
          case 'delete_file': {
            const filePath = asString(args.path);
            const deleted = deleteWorkspaceFile(workspaceDir, filePath);
            filesChanged = true;
            callbacks.onFilesChanged();
            resultStr = JSON.stringify({ ok: true, ...deleted });
            break;
          }
          case 'run_command': {
            const command = asString(args.command);
            const exec = await runSafeWorkspaceCommand(workspaceDir, command);
            callbacks.onTerminalEntry({ command, ...exec });
            if (['rm', 'mv', 'cp', 'touch', 'mkdir'].some((prefix) => command.trim().startsWith(`${prefix} `))) {
              filesChanged = true;
              callbacks.onFilesChanged();
            }
            isError = exec.exitCode !== 0;
            resultStr = JSON.stringify(exec);
            break;
          }
          case 'check_preview': {
            resultStr = checkPreviewIntegrity(workspaceDir);
            break;
          }
          case 'web_search': {
            const query = asString(args.query).trim();
            if (!query) {
              isError = true;
              resultStr = JSON.stringify({ error: 'Search query cannot be empty.' });
              break;
            }
            const rawSource = asString(args.source);
            const allowedSources: SearchSourceFilter[] = ['all', 'web', 'docs', 'stackoverflow', 'github'];
            const source: SearchSourceFilter = allowedSources.includes(rawSource as SearchSourceFilter)
              ? (rawSource as SearchSourceFilter)
              : 'all';
            const searchRes = await searchFreeWeb(query, { source, limit: 8 });
            for (const item of searchRes.results) {
              if (!seenUrls.has(item.url)) {
                seenUrls.add(item.url);
                allSources.push({ url: item.url, title: item.title });
              }
            }
            if (searchRes.results.length === 0 && searchRes.warnings.length > 0) {
              isError = true;
            }
            resultStr = JSON.stringify(searchRes);
            break;
          }
          case 'read_webpage': {
            const url = asString(args.url).trim();
            const page = await fetchWebPage(url);
            if (!seenUrls.has(page.finalUrl)) {
              seenUrls.add(page.finalUrl);
              allSources.push({ url: page.finalUrl, title: page.title || page.finalUrl });
            }
            resultStr = JSON.stringify(page);
            break;
          }
          default: {
            isError = true;
            resultStr = JSON.stringify({ error: `Unknown tool: ${call.name}` });
          }
        }
      } catch (err) {
        isError = true;
        const message = err instanceof Error ? err.message : 'Tool execution error.';
        resultStr = JSON.stringify({ error: message });
      }

      const durationMs = Date.now() - startedAt;
      callbacks.onToolFinish({
        ...stepRecord,
        status: isError ? 'error' : 'done',
        result: resultStr.slice(0, 2000),
        durationMs,
      });

      resultSteps.push({
        type: 'function_result',
        call_id: call.id,
        name: call.name,
        result: resultStr,
      });
    }

    currentInput = resultSteps;
  }

  finalText = 'Completed maximum tool steps for this turn. Check the preview and let me know if you want any further tweaks.';
  callbacks.onText(finalText, allSources);
  return { text: finalText, sources: allSources, filesChanged };
}

const PROOT_SYSTEM_INSTRUCTION = `You are a skilled autonomous software engineering agent connected directly to a real Linux shell and workspace on the user's Android phone.

Available tools (executed directly on the user's phone):
- list_files: inspect files inside the phone Linux workspace.
- read_file: read existing file contents before editing.
- write_file: create or overwrite a file.
- edit_file: replace an exact snippet inside an existing file.
- delete_file: remove a file or folder.
- run_command: execute REAL Linux bash commands directly on the phone (git, npm, node, python3, pip, curl, ls, cat, grep, pkg, etc.).
- check_preview: verify index.html exists in the workspace.
- web_search: free, no-API-key search across DuckDuckGo, MDN, StackOverflow, and GitHub.
- read_webpage: fetch and read readable text from a public http/https URL.

Workflow rules:
1. Always inspect existing files with list_files / read_file before modifying them.
2. You have full git, node, npm, python3, and bash access right on the user's phone, so run tests/builds/git commands directly when helpful.
3. Keep your final reply concise, friendly, and clear.`;

export interface AgentStepRequest {
  engine?: string;
  message?: string;
  history?: AgentHistoryMessage[];
  files?: string[];
  previousInteractionId?: string;
  toolResults?: Array<{ call_id: string; name: string; result: string }>;
}

export async function runAgentStep(req: AgentStepRequest): Promise<{
  done: boolean;
  interactionId?: string;
  text?: string;
  sources: WebSource[];
  functionCalls: Array<{ id: string; name: string; arguments: Record<string, unknown> }>;
}> {
  const ai = getAiClient();
  let input: unknown;

  if (req.previousInteractionId && Array.isArray(req.toolResults) && req.toolResults.length > 0) {
    input = req.toolResults.map((tr) => ({
      type: 'function_result',
      call_id: String(tr.call_id),
      name: String(tr.name),
      result: typeof tr.result === 'string' ? tr.result.slice(0, 32000) : JSON.stringify(tr.result),
    }));
  } else {
    const fileList = Array.isArray(req.files) ? req.files.slice(0, 200) : [];
    const recentHistory = (Array.isArray(req.history) ? req.history : [])
      .slice(-8)
      .map((m) => `${m.role === 'user' ? 'User' : 'Agent'}: ${String(m.content || '').slice(0, 1200)}`)
      .join('\n\n');
    const userMessage = String(req.message || '').trim();
    if (!userMessage) {
      throw new Error('Message is required for a new agent turn.');
    }
    input =
      (recentHistory ? `Recent conversation:\n${recentHistory}\n\n` : '') +
      `Current workspace files (${req.engine || 'Phone Linux'}): ${fileList.length > 0 ? fileList.join(', ') : '(empty)'}\n\n` +
      `User instruction:\n${userMessage}`;
  }

  const interaction = await ai.interactions.create({
    model: AGENT_MODEL,
    input: input as never,
    ...(req.previousInteractionId ? { previous_interaction_id: req.previousInteractionId } : {}),
    system_instruction: PROOT_SYSTEM_INSTRUCTION,
    tools: AGENT_TOOLS,
  });

  const sources = extractSources(interaction as unknown as { steps?: Array<Record<string, unknown>> });
  const steps = (interaction.steps ?? []) as Array<{
    type?: string;
    id?: string;
    name?: string;
    arguments?: Record<string, unknown>;
  }>;

  const functionCalls = steps
    .filter(
      (s): s is { type: 'function_call'; id: string; name: string; arguments: Record<string, unknown> } =>
        s.type === 'function_call' && typeof s.id === 'string' && typeof s.name === 'string'
    )
    .map((call) => ({
      id: call.id,
      name: call.name,
      arguments: call.arguments && typeof call.arguments === 'object' ? call.arguments : {},
    }));

  if (functionCalls.length === 0) {
    return {
      done: true,
      interactionId: interaction.id,
      text: interaction.output_text?.trim() || 'Done.',
      sources,
      functionCalls: [],
    };
  }

  return {
    done: false,
    interactionId: interaction.id,
    sources,
    functionCalls,
  };
}

