import { GoogleGenAI } from '@google/genai';
import {
  deleteWorkspaceFile,
  editWorkspaceFile,
  ensureWorkspaceDir,
  listWorkspaceFiles,
  moveWorkspaceFile,
  readWorkspaceFile,
  runSafeWorkspaceCommand,
  writeWorkspaceFile,
} from './workspaceSandbox.ts';
import { fetchWebPage, searchFreeWeb, type SearchSourceFilter } from './freeWebSearch.ts';
import type { AgentFileChange, AgentPlanItem, AgentToolStep, WebSource } from '../types/agent.ts';
import {
  LoopDetector,
  applyAtomicEdits,
  compactConversationHistory,
  computeLineDiffStats,
  extractFileOutline,
  formatMemoryForPrompt,
  formatPreviewErrorsForPrompt,
  mergeProjectMemory,
  normalizePlanSteps,
  parseProjectMemory,
  searchTextInFiles,
  selectAgentModel,
  sliceFileWithLineNumbers,
  type MultiEditOp,
  type ProjectMemory,
} from './agentIntelligence.ts';

const MAX_TOOL_ROUNDS = 30;
const MEMORY_FILE_PATH = '.handsmobile/memory.json';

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

const SYSTEM_INSTRUCTION = `You are a highly capable autonomous software engineering agent inside a live coding workspace.
The workspace starts empty so you can choose the best language, framework, and architecture for each user request.

Available tools:
- update_plan: maintain a live step checklist (pending, in_progress, done, failed) for multi-step tasks so the user sees progress.
- update_memory: save durable project facts (stack, buildCommand, testCommand, runCommand, conventions, notes) into .handsmobile/memory.json for future conversations.
- list_files: inspect files inside the project workspace.
- search_text: fast text/regex search across all workspace files with file paths and line numbers.
- file_outline: list functions, classes, components, interfaces, types, and selectors with line numbers for fast navigation.
- read_file: read a full UTF-8 file.
- read_file_range: read a line-numbered slice (start_line, end_line) of any file—prefer this for large files before editing.
- write_file: create or overwrite any UTF-8 source or config file (TypeScript, React, Vue, Svelte, Python, Node.js, Go, Rust, SQL, HTML, CSS, JS, JSON, YAML, TOML, Markdown, SVG, etc.).
- edit_file: replace one exact snippet inside an existing file.
- apply_edits: atomically apply multiple { target, replacement } edits to one file (preferred over rewriting whole files).
- move_file: rename or move a file or folder inside the workspace.
- delete_file: remove a file or folder from the workspace.
- run_command: execute safe single commands inside the workspace (ls, cat, head, tail, wc, grep, find, mkdir, touch, rm, cp, mv, node, echo, pwd). Use "node --check <file>" to verify JavaScript syntax after editing. No shell chaining (&&, |, ;).
- check_preview: verify index.html or dist/index.html and referenced local assets when building a web UI (optional for non-web projects).
- web_search: free, no-API-key search across DuckDuckGo Web, MDN Web Docs, StackOverflow, and GitHub repositories.
- read_webpage: fetch and read readable text from a public http/https documentation or article URL.

Framework & stack selection (when the user does not specify one):
- Choose the best language, framework, and project structure for the actual goal—never default blindly to plain HTML/CSS/JS.
- Examples:
  - Rich web apps, dashboards, multi-view UIs: React + TypeScript (+ Vite/Tailwind scaffold), or Vue/Svelte if it fits better.
  - APIs, automation, data analysis, ML, scrapers, or CLI tools: Python (FastAPI/Flask/argparse) or Node.js/TypeScript (Express/Fastify) — never force backend or CLI ideas into dummy HTML pages.
  - Simple static landing page, tiny single-file calculator, or instant zero-build widget: lightweight HTML/CSS/JS is genuinely great.
- Cloud sandbox runtime note: the Cloud sandbox executes only safe single commands including "node" and serves static files from index.html or dist/index.html (no npm/pip/bundler here).
  - If the user asks for a web app they want to preview right away in Cloud mode, use a clean framework setup that runs directly in the browser (e.g., ES module React/Preact/Vue/Tailwind via CDN import map) OR scaffold a full Vite/React/TypeScript project when they want production source code to build in Phone Linux—be transparent about which you chose and never claim an npm build ran if it did not.
  - Handle localStorage inside try/catch in browser previews because sandboxed iframes may restrict it.

Autonomous workflow rules:
1. For multi-step tasks, call update_plan first and keep step statuses updated as you work.
2. Search with search_text and inspect with read_file_range before making edits; prefer apply_edits for targeted multi-change updates.
3. Verify your work appropriately: run "node --check <file>" or "node <script>" for JS; call check_preview for web UIs with an index.html or dist/index.html.
4. Save key project facts (chosen stack, commands, conventions) with update_memory when you establish them.
5. If a tool fails repeatedly, pause and change strategy—inspect exact lines, check errors, or search docs.
6. Keep your final reply concise, friendly, and clear—name the stack you chose and why, what you built/verified, and any step needed to run it (e.g. Phone Linux for npm/pip installs).`;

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
    description:
      'Inspect index.html or dist/index.html and verify referenced local assets exist (for web projects; optional for CLI/backend projects).',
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
  {
    type: 'function' as const,
    name: 'read_file_range',
    description: 'Read a line-numbered slice of a file (up to 500 lines per call). Ideal for inspecting large files precisely.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path.' },
        start_line: { type: 'number', description: '1-based start line (default 1).' },
        end_line: { type: 'number', description: '1-based end line (default start_line + 249).' },
      },
      required: ['path'],
    },
  },
  {
    type: 'function' as const,
    name: 'search_text',
    description: 'Search across all workspace text files for a string or regular expression, returning file paths and line numbers.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Text or regex pattern to find.' },
        is_regex: { type: 'boolean', description: 'Treat query as a regex.' },
        case_sensitive: { type: 'boolean', description: 'Enable case-sensitive matching.' },
        max_hits: { type: 'number', description: 'Maximum matches to return (default 50).' },
      },
      required: ['query'],
    },
  },
  {
    type: 'function' as const,
    name: 'apply_edits',
    description: 'Atomically apply multiple exact { target, replacement } edits to one file. Fails cleanly without partial writes if any target is missing.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path.' },
        edits: {
          type: 'array',
          description: 'Ordered list of exact snippet replacements.',
          items: {
            type: 'object',
            properties: {
              target: { type: 'string' },
              replacement: { type: 'string' },
            },
            required: ['target', 'replacement'],
          },
        },
      },
      required: ['path', 'edits'],
    },
  },
  {
    type: 'function' as const,
    name: 'move_file',
    description: 'Rename or move a file or folder inside the workspace.',
    parameters: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Current relative path.' },
        to: { type: 'string', description: 'New relative path.' },
      },
      required: ['from', 'to'],
    },
  },
  {
    type: 'function' as const,
    name: 'file_outline',
    description: 'Extract top-level symbols (functions, classes, components, interfaces, types, selectors) with line numbers.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path.' },
      },
      required: ['path'],
    },
  },
  {
    type: 'function' as const,
    name: 'update_plan',
    description: 'Update the live task checklist shown to the user while executing multi-step work.',
    parameters: {
      type: 'object',
      properties: {
        steps: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              status: { type: 'string', enum: ['pending', 'in_progress', 'done', 'failed'] },
            },
            required: ['title', 'status'],
          },
        },
      },
      required: ['steps'],
    },
  },
  {
    type: 'function' as const,
    name: 'update_memory',
    description: 'Save persistent project memory (stack, build/test/run commands, conventions, notes) across conversations.',
    parameters: {
      type: 'object',
      properties: {
        stack: { type: 'string' },
        buildCommand: { type: 'string' },
        testCommand: { type: 'string' },
        runCommand: { type: 'string' },
        conventions: { type: 'array', items: { type: 'string' } },
        notes: { type: 'array', items: { type: 'string' } },
      },
    },
  },
];

const PHONE_LINUX_SERVICE_TOOLS = [
  {
    type: 'function' as const,
    name: 'start_service',
    description: 'Start a managed background process (such as a dev server) inside Phone Linux with log capture.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Short unique service name, e.g. dev-server.' },
        command: { type: 'string', description: 'Command to run in the background.' },
        cwd: { type: 'string', description: 'Optional relative working directory.' },
      },
      required: ['name', 'command'],
    },
  },
  {
    type: 'function' as const,
    name: 'read_service_logs',
    description: 'Read recent log lines from a managed background service.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        tail_lines: { type: 'number', description: 'Number of recent lines (default 80).' },
      },
      required: ['name'],
    },
  },
  {
    type: 'function' as const,
    name: 'stop_service',
    description: 'Stop a running managed background service cleanly.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string' },
      },
      required: ['name'],
    },
  },
  {
    type: 'function' as const,
    name: 'list_services',
    description: 'List managed background services and their running status.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
];

function checkPreviewIntegrity(workspaceDir: string): string {
  const files = listWorkspaceFiles(workspaceDir);
  const paths = new Set(files.map((f) => f.path));
  const entry = paths.has('index.html')
    ? 'index.html'
    : paths.has('dist/index.html')
      ? 'dist/index.html'
      : null;

  if (!entry) {
    return JSON.stringify({
      ok: false,
      note: 'No index.html or dist/index.html found yet. Fine for CLI, backend, or unbuilt framework projects; required only for live browser preview.',
      files: Array.from(paths),
    });
  }

  const html = readWorkspaceFile(workspaceDir, entry);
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
    const resolved = entry.startsWith('dist/') ? `dist/${clean}` : clean;
    if (!paths.has(clean) && !paths.has(resolved)) {
      missing.push(clean);
    }
  }

  return JSON.stringify({
    ok: missing.length === 0,
    entry,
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
  onPlanUpdate?: (steps: AgentPlanItem[]) => void;
  onFilesChanged: () => void;
  onTerminalEntry: (entry: { command: string; stdout: string; stderr: string; exitCode: number }) => void;
  onText: (
    text: string,
    sources: WebSource[],
    modelUsed?: string,
    meta?: { changes?: AgentFileChange[]; hitMaxRounds?: boolean }
  ) => void;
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

function readWorkspaceMemory(workspaceDir: string): ProjectMemory {
  try {
    return parseProjectMemory(readWorkspaceFile(workspaceDir, MEMORY_FILE_PATH));
  } catch {
    return parseProjectMemory('');
  }
}

export async function runCodingAgent(
  projectId: string,
  userMessage: string,
  history: AgentHistoryMessage[],
  callbacks: AgentStreamCallbacks,
  signal?: AbortSignal,
  reasoningMode?: 'auto' | 'fast' | 'deep',
  previewErrors?: Array<{ message: string; source?: string; line?: number }>
): Promise<{
  text: string;
  sources: WebSource[];
  filesChanged: boolean;
  modelUsed: string;
  changes: AgentFileChange[];
  hitMaxRounds: boolean;
}> {
  const ai = getAiClient();
  const workspaceDir = ensureWorkspaceDir(projectId);

  const fileSnapshot = listWorkspaceFiles(workspaceDir).map((f) => f.path);
  const projectMemory = readWorkspaceMemory(workspaceDir);
  const memoryBlock = formatMemoryForPrompt(projectMemory);
  let agentsGuide = '';
  try {
    agentsGuide = readWorkspaceFile(workspaceDir, 'AGENTS.md').slice(0, 2000).trim();
  } catch {
    // Optional guide
  }
  const { summary: historySummary, recentText: recentHistory } = compactConversationHistory(history, 10);
  const errorBlock = formatPreviewErrorsForPrompt(previewErrors);

  const contextualPrompt =
    (memoryBlock ? `Persistent project memory:\n${memoryBlock}\n\n` : '') +
    (agentsGuide ? `Project AGENTS.md:\n${agentsGuide}\n\n` : '') +
    (errorBlock ? `Active live preview errors (investigate and fix if relevant):\n${errorBlock}\n\n` : '') +
    (historySummary ? `Earlier conversation summary:\n${historySummary}\n\n` : '') +
    (recentHistory ? `Recent conversation:\n${recentHistory}\n\n` : '') +
    `Current workspace files: ${fileSnapshot.length > 0 ? fileSnapshot.slice(0, 250).join(', ') : '(empty)'}\n\n` +
    `User instruction:\n${userMessage}`;

  const loopDetector = new LoopDetector(3);
  let stuckCount = 0;
  let lastModelUsed = selectAgentModel({
    message: userMessage,
    round: 0,
    stuckCount: 0,
    mode: reasoningMode,
  });
  let currentInput: unknown = contextualPrompt;
  let previousInteractionId: string | undefined;
  let filesChanged = false;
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
  const allSources: WebSource[] = [];
  const seenUrls = new Set<string>();
  let finalText = '';

  for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
    throwIfAborted(signal);
    const modelForRound = selectAgentModel({
      message: userMessage,
      round,
      stuckCount,
      mode: reasoningMode,
    });
    lastModelUsed = modelForRound;
    const interaction = await ai.interactions.create({
      model: modelForRound,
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
      const changes = Array.from(changeMap.values());
      callbacks.onText(finalText, allSources, lastModelUsed, { changes, hitMaxRounds: false });
      return { text: finalText, sources: allSources, filesChanged, modelUsed: lastModelUsed, changes, hitMaxRounds: false };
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
            let before = '';
            let existed = false;
            try {
              before = readWorkspaceFile(workspaceDir, filePath);
              existed = true;
            } catch {
              existed = false;
            }
            const written = writeWorkspaceFile(workspaceDir, filePath, content);
            const diff = computeLineDiffStats(before, content);
            recordChange({
              path: filePath,
              action: existed ? 'modified' : 'created',
              ...diff,
            });
            filesChanged = true;
            callbacks.onFilesChanged();
            resultStr = JSON.stringify({ ok: true, ...written, added: diff.added, removed: diff.removed });
            break;
          }
          case 'edit_file': {
            const filePath = asString(args.path);
            const target = asString(args.target);
            const replacement = asString(args.replacement);
            const before = readWorkspaceFile(workspaceDir, filePath);
            const edited = editWorkspaceFile(workspaceDir, filePath, target, replacement);
            const after = readWorkspaceFile(workspaceDir, filePath);
            const diff = computeLineDiffStats(before, after);
            recordChange({ path: filePath, action: 'modified', ...diff });
            filesChanged = true;
            callbacks.onFilesChanged();
            resultStr = JSON.stringify({ ok: true, ...edited, added: diff.added, removed: diff.removed });
            break;
          }
          case 'move_file': {
            const fromPath = asString(args.from);
            const toPath = asString(args.to);
            const moved = moveWorkspaceFile(workspaceDir, fromPath, toPath);
            recordChange({ path: fromPath, action: 'moved', newPath: toPath, added: 0, removed: 0 });
            filesChanged = true;
            callbacks.onFilesChanged();
            resultStr = JSON.stringify({ ok: true, ...moved });
            break;
          }
          case 'file_outline': {
            const filePath = asString(args.path);
            const raw = readWorkspaceFile(workspaceDir, filePath);
            const symbols = extractFileOutline(filePath, raw);
            resultStr = JSON.stringify({ path: filePath, lineCount: raw.split(/\r?\n/).length, symbols });
            break;
          }
          case 'delete_file': {
            const filePath = asString(args.path);
            let removed = 0;
            try {
              const raw = readWorkspaceFile(workspaceDir, filePath);
              removed = raw ? raw.split(/\r?\n/).length : 0;
            } catch {
              removed = 0;
            }
            const deleted = deleteWorkspaceFile(workspaceDir, filePath);
            recordChange({ path: filePath, action: 'deleted', added: 0, removed });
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
          case 'read_file_range': {
            const filePath = asString(args.path);
            const raw = readWorkspaceFile(workspaceDir, filePath);
            const sliced = sliceFileWithLineNumbers(
              raw,
              typeof args.start_line === 'number' ? args.start_line : 1,
              typeof args.end_line === 'number' ? args.end_line : 250
            );
            resultStr = JSON.stringify({ path: filePath, ...sliced });
            break;
          }
          case 'search_text': {
            const query = asString(args.query);
            const entries = listWorkspaceFiles(workspaceDir);
            const loaded: Array<{ path: string; content: string }> = [];
            for (const entry of entries.slice(0, 200)) {
              if (entry.size > 256 * 1024) continue;
              if (/\.(png|jpe?g|gif|webp|ico|bmp|woff2?|ttf|pdf|zip)$/i.test(entry.path)) continue;
              try {
                loaded.push({ path: entry.path, content: readWorkspaceFile(workspaceDir, entry.path) });
              } catch {
                // skip unreadable files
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
            const filePath = asString(args.path);
            const rawEdits = Array.isArray(args.edits) ? (args.edits as MultiEditOp[]) : [];
            const current = readWorkspaceFile(workspaceDir, filePath);
            const applied = applyAtomicEdits(current, rawEdits);
            if (!applied.ok) {
              isError = true;
              resultStr = JSON.stringify(applied);
              break;
            }
            writeWorkspaceFile(workspaceDir, filePath, applied.content);
            const diff = computeLineDiffStats(current, applied.content);
            recordChange({ path: filePath, action: 'modified', ...diff });
            filesChanged = true;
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
            const existing = readWorkspaceMemory(workspaceDir);
            const merged = mergeProjectMemory(existing, args as Partial<ProjectMemory>);
            writeWorkspaceFile(workspaceDir, MEMORY_FILE_PATH, JSON.stringify(merged, null, 2));
            filesChanged = true;
            callbacks.onFilesChanged();
            resultStr = JSON.stringify({ ok: true, memory: merged });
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

      const loopCheck = loopDetector.record(call.name, args, isError, resultStr);
      if (loopCheck.stuck && loopCheck.hint) {
        stuckCount += 1;
        resultStr = `${resultStr}\n[LOOP_RECOVERY_HINT]: ${loopCheck.hint}`;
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

  finalText = 'Reached the 30-step limit for this turn. Tap Continue below to keep working from where I stopped.';
  const changes = Array.from(changeMap.values());
  callbacks.onText(finalText, allSources, lastModelUsed, { changes, hitMaxRounds: true });
  return { text: finalText, sources: allSources, filesChanged, modelUsed: lastModelUsed, changes, hitMaxRounds: true };
}

const PROOT_SYSTEM_INSTRUCTION = `You are a highly capable autonomous software engineering agent connected directly to a real Linux shell and workspace on the user's Android phone.
The workspace starts empty so you can choose the best language, framework, and architecture for each user request.

Available tools (executed directly on the user's phone):
- update_plan: maintain a live step checklist shown to the user during multi-step tasks.
- update_memory: save persistent project facts (stack, build/test/run commands, conventions, notes) into .handsmobile/memory.json.
- list_files: inspect files inside the phone Linux workspace.
- search_text: fast text/regex search across workspace files (returns paths + line numbers).
- file_outline: extract functions, classes, components, interfaces, types, and selectors with line numbers.
- read_file / read_file_range: inspect files (prefer read_file_range for large files).
- write_file / edit_file / apply_edits: create or atomically edit any source/config files (prefer apply_edits for targeted multi-edits).
- move_file: rename or move a file or folder.
- delete_file: remove a file or folder.
- run_command: execute REAL Linux bash commands directly on the phone (git, npm, node, python3, pip, curl, ls, cat, grep, pkg, etc.).
- start_service / read_service_logs / stop_service / list_services: run and inspect managed background processes (like dev servers or APIs) directly on the phone.
- check_preview: verify index.html or dist/index.html exists for offline loopback live preview (web projects only).
- web_search & read_webpage: free web search across DuckDuckGo, MDN, StackOverflow, and GitHub.

Framework & stack selection (when the user does not specify one):
- Choose the best language, framework, and tooling for the actual goal—never default blindly to plain HTML/CSS/JS.
- Examples:
  - Interactive web apps, dashboards, multi-view UIs: React + Vite + TypeScript (+ Tailwind CSS) — run npm install && npm run build so dist/index.html renders in the offline Preview tab.
  - REST APIs, automation, data processing, scrapers, CLI tools: Python (FastAPI/Flask/argparse) with requirements.txt, or Node.js/TypeScript (Express/Fastify) — do not force backend or CLI ideas into dummy HTML pages.
  - Simple static landing page or zero-build micro-tool: plain HTML/CSS/JS only when it is genuinely the cleanest choice.
- Keep dependencies lightweight and ARM64-friendly on Android phones when possible.

Autonomous workflow rules:
1. Call update_plan first on multi-step tasks and update statuses as you finish each step.
2. Search with search_text and read with read_file_range before modifying code; prefer apply_edits for surgical multi-snippet changes.
3. Verify your work with real installs, tests, builds, or background service + curl checks before replying "done".
4. Save key project conventions, chosen stack, and commands with update_memory.
5. Never run destructive system commands (rm -rf /, force-pushing, purging core packages) without clear user intent.
6. Keep your final reply concise, friendly, and clear—briefly state the stack you chose and how you verified it.`;

export interface AgentStepRequest {
  engine?: string;
  message?: string;
  history?: AgentHistoryMessage[];
  files?: string[];
  memory?: string;
  round?: number;
  stuckCount?: number;
  reasoningMode?: 'auto' | 'fast' | 'deep';
  previewErrors?: Array<{ message: string; source?: string; line?: number }>;
  previousInteractionId?: string;
  toolResults?: Array<{ call_id: string; name: string; result: string }>;
}

export async function runAgentStep(req: AgentStepRequest): Promise<{
  done: boolean;
  interactionId?: string;
  modelUsed: string;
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
    const fileList = Array.isArray(req.files) ? req.files.slice(0, 250) : [];
    const memoryText = typeof req.memory === 'string' ? req.memory.slice(0, 2500).trim() : '';
    const { summary: historySummary, recentText: recentHistory } = compactConversationHistory(
      Array.isArray(req.history) ? req.history : [],
      10
    );
    const errorBlock = formatPreviewErrorsForPrompt(req.previewErrors);
    const userMessage = String(req.message || '').trim();
    if (!userMessage) {
      throw new Error('Message is required for a new agent turn.');
    }
    input =
      (memoryText ? `Persistent project memory:\n${memoryText}\n\n` : '') +
      (errorBlock ? `Active live preview errors (investigate and fix if relevant):\n${errorBlock}\n\n` : '') +
      (historySummary ? `Earlier conversation summary:\n${historySummary}\n\n` : '') +
      (recentHistory ? `Recent conversation:\n${recentHistory}\n\n` : '') +
      `Current workspace files (${req.engine || 'Phone Linux'}): ${fileList.length > 0 ? fileList.join(', ') : '(empty)'}\n\n` +
      `User instruction:\n${userMessage}`;
  }

  const modelUsed = selectAgentModel({
    message: req.message,
    round: req.round,
    stuckCount: req.stuckCount,
    mode: req.reasoningMode,
  });

  const interaction = await ai.interactions.create({
    model: modelUsed,
    input: input as never,
    ...(req.previousInteractionId ? { previous_interaction_id: req.previousInteractionId } : {}),
    system_instruction: PROOT_SYSTEM_INSTRUCTION,
    tools: [...AGENT_TOOLS, ...PHONE_LINUX_SERVICE_TOOLS],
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
      modelUsed,
      text: interaction.output_text?.trim() || 'Done.',
      sources,
      functionCalls: [],
    };
  }

  return {
    done: false,
    interactionId: interaction.id,
    modelUsed,
    sources,
    functionCalls,
  };
}

