import crypto from 'crypto';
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
import type { AgentFileChange, AgentPlanItem, AgentToolStep, BrowserScreenshotInfo, WebSource } from '../types/agent.ts';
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
import {
  buildCloudWorkspace,
  detectProjectStack,
  runWorkspaceDiagnostics,
} from './workspaceBuilder.ts';
import {
  inspectProjectInBrowser,
  normalizeInspectActions,
} from './browserInspector.ts';
import {
  callCloudflareWorkersAi,
  type AgentToolDeclaration,
  type ChatMessage,
} from './cloudflareAi.ts';

const MAX_TOOL_ROUNDS = 30;
const MEMORY_FILE_PATH = '.handsmobile/memory.json';
const MAX_STEP_SESSIONS = 200;
const STEP_SESSION_TTL_MS = 30 * 60 * 1000;

interface StoredStepSession {
  messages: ChatMessage[];
  updatedAt: number;
}

const stepSessions = new Map<string, StoredStepSession>();

function pruneStepSessions(): void {
  const now = Date.now();
  for (const [id, session] of stepSessions.entries()) {
    if (now - session.updatedAt > STEP_SESSION_TTL_MS) {
      stepSessions.delete(id);
    }
  }
  while (stepSessions.size > MAX_STEP_SESSIONS) {
    const oldestKey = stepSessions.keys().next().value;
    if (!oldestKey) break;
    stepSessions.delete(oldestKey);
  }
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
- write_file: create or overwrite any UTF-8 source or config file (TypeScript, React, Python, Node.js, CSS, HTML, JSON, YAML, TOML, Markdown, SVG, etc.).
- edit_file: replace one exact snippet inside an existing file.
- apply_edits: atomically apply multiple { target, replacement } edits to one file (preferred over rewriting whole files).
- move_file: rename or move a file or folder inside the workspace.
- delete_file: remove a file or folder from the workspace.
- build_project: compile & bundle web apps (React, Vue SFC, Preact, Solid, TypeScript, JSX, CSS, and any npm package via browser ESM) into dist/ using the built-in compiler. Returns exact errors with file and line numbers.
- check_diagnostics: run real syntax checks across ALL workspace files (JS/TS/TSX/JSX/Vue via esbuild, Python via py_compile, JSON, and inline HTML <script> tags).
- run_command: execute safe single commands inside the workspace (ls, cat, head, tail, wc, grep, find, mkdir, touch, rm, cp, mv, node, echo, pwd). Use "node --check <file>" or "node <script>" to test JS logic. No shell chaining (&&, |, ;).
- check_preview: build (when applicable), run diagnostics, and verify the preview entry (dist/, build/, out/, public/, index.html, or project overview card for backend/CLI projects).
- inspect_browser: open the live built preview inside a real headless Chromium browser at desktop (1280x800) AND mobile (390x844) viewports. Captures real screenshots shown to the user, checks blank-screen rendering, horizontal overflow (plus overflowing selectors), broken images, console errors, failed network requests, visible text/headings/controls, and can click buttons or fill inputs to verify interactivity!
- web_search: free web search across DuckDuckGo Web, MDN Web Docs, StackOverflow, and GitHub repositories.
- read_webpage: fetch and read readable text from a public http/https documentation or article URL.

Framework & stack selection (choose the genuinely BEST tool for EACH request):
- Never force one single framework for everything, and never dump a lazy unstyled single-file stub.
- Pick the best language, framework, and architecture for what the user actually asked:
  - Interactive dashboards, multi-view SaaS UIs, stateful apps: React + TypeScript, Vue 3 (SFC .vue or Composition API), Preact, or Solid — whichever fits the request cleanly.
  - 2D/3D games, visual simulations, physics, creative coding: TypeScript/JavaScript + HTML5 Canvas, Three.js, PixiJS, Phaser, or Matter.js.
  - Data visualization & charts: Chart.js, D3, or Recharts paired with the fitting UI layer.
  - Lightweight marketing pages, portfolios, landing sites, tiny focused widgets: clean modular HTML + modern CSS + JS/TS (or Astro-style clean markup).
  - APIs, automation, scrapers, data science, ML, CLI tools: Python (FastAPI/Flask/argparse + requirements.txt), Node.js/TypeScript (Express/Fastify + package.json), Go, or Rust — preview shows a verified project card with endpoints, run command, and syntax status.
- Universal Cloud Preview support:
  - The built-in esbuild compiler automatically bundles .tsx, .jsx, .ts, .vue, .css, and module scripts into dist/.
  - react, react-dom, and lucide-react bundle locally offline-first; any other npm web package (vue, preact, solid-js, three, chart.js, d3, alpinejs, lit, gsap, canvas-confetti, etc.) automatically resolves as a browser ES module via esm.sh so ANY JS framework previews live with zero install.
  - Every button, form, search, filter, tab, and state action must be genuinely wired and functional—no dead buttons or fake placeholders.

Autonomous workflow rules:
1. For multi-step builds, call update_plan FIRST with concrete milestones and update statuses as you work.
2. When editing existing code, inspect with list_files / search_text / file_outline / read_file_range first; prefer apply_edits for targeted edits.
3. Build modular, clean, well-styled, responsive files suited to the chosen framework (must look clean on both mobile 390px and desktop 1280px).
4. ALWAYS verify before finishing:
   - For web apps: call build_project (if bundled), check_preview, AND inspect_browser (viewport: "both") to actually see the live app on desktop & mobile. Click/fill key controls via inspect_browser actions when testing interactivity. Fix every blank screen, horizontal overflow, broken image, failed request, or console error and re-inspect until ok: true.
   - For Python/Node/Go/Rust/CLI projects: call check_diagnostics (and run_command "node <test>" when applicable); fix every error.
5. Save chosen stack, buildCommand, runCommand, and conventions with update_memory.
6. Keep your final reply concise and clear: name the stack you chose and why, what actually works, and confirm your desktop & mobile browser check results.`;

const AGENT_TOOLS: AgentToolDeclaration[] = [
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
    name: 'build_project',
    description:
      'Compile and bundle any web framework project (React, Vue, Preact, Solid, TypeScript, JSX, CSS) in Cloud mode, or run the build command in Phone Linux. Returns exact compiler errors with file and line numbers.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    type: 'function' as const,
    name: 'check_diagnostics',
    description:
      'Run syntax and compile diagnostics across workspace source files (JS, TS, TSX, JSX, JSON, Python, and inline HTML scripts).',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    type: 'function' as const,
    name: 'check_preview',
    description:
      'Build (if needed), run syntax diagnostics, and verify index.html or dist/index.html and local assets for web preview.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    type: 'function' as const,
    name: 'inspect_browser',
    description:
      'Open the live built project preview in a real headless Chromium browser at desktop (1280x800) and/or mobile (390x844) viewports. Captures real PNG screenshots shown to the user, reports visible text, headings, interactive elements, horizontal overflow, overflowing selectors, broken images, console errors, and failed requests, and can optionally click or fill controls to test interactivity.',
    parameters: {
      type: 'object',
      properties: {
        viewport: {
          type: 'string',
          enum: ['both', 'desktop', 'mobile'],
          description: 'Which viewport(s) to inspect. Default "both" (desktop 1280x800 and mobile 390x844).',
        },
        path: {
          type: 'string',
          description: 'Optional relative route/path inside the preview, e.g. "/" or "about.html".',
        },
        full_page: {
          type: 'boolean',
          description: 'Capture full scrollable page screenshot instead of visible viewport only.',
        },
        actions: {
          type: 'array',
          description: 'Optional interactive steps to run before auditing/screenshotting (max 6).',
          items: {
            type: 'object',
            properties: {
              type: { type: 'string', enum: ['click', 'fill', 'wait'] },
              selector: { type: 'string', description: 'CSS selector to click or fill.' },
              text: { type: 'string', description: 'Visible button text to click, or value to fill into input.' },
              ms: { type: 'number', description: 'Wait duration in ms (50-3000).' },
            },
            required: ['type'],
          },
        },
      },
    },
  },
  {
    type: 'function' as const,
    name: 'web_search',
    description:
      'Free web search across DuckDuckGo, MDN Web Docs, StackOverflow, and GitHub.',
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

const BUNDLED_STACKS = new Set(['react-ts', 'react-js', 'vue', 'preact', 'solid', 'typescript-web']);

async function checkPreviewIntegrity(workspaceDir: string): Promise<string> {
  const files = listWorkspaceFiles(workspaceDir);
  const paths = files.map((f) => f.path);
  const detected = detectProjectStack(paths);

  let buildInfo: { attempted: boolean; ok: boolean; errors: unknown[]; summary?: string } = {
    attempted: false,
    ok: true,
    errors: [],
  };

  if (BUNDLED_STACKS.has(detected.stack)) {
    const built = await buildCloudWorkspace(workspaceDir);
    buildInfo = {
      attempted: true,
      ok: built.ok,
      errors: built.errors,
      summary: built.summary,
    };
  }

  const diagnostics = await runWorkspaceDiagnostics(workspaceDir);
  const refreshedFiles = listWorkspaceFiles(workspaceDir);
  const pathSet = new Set(refreshedFiles.map((f) => f.path));
  const entry =
    ['dist/index.html', 'build/index.html', 'out/index.html', 'public/index.html', 'index.html'].find((c) =>
      pathSet.has(c)
    ) ?? null;

  if (!entry) {
    return JSON.stringify({
      ok: diagnostics.ok && buildInfo.ok,
      stack: detected.stack,
      previewMode: 'project-overview-card',
      note: 'Non-web or source-only project preview renders a live project card with detected stack, endpoints, run command, and syntax diagnostics.',
      build: buildInfo,
      diagnostics,
      files: Array.from(pathSet),
    });
  }

  const html = readWorkspaceFile(workspaceDir, entry);
  const refs: string[] = [];
  const missing: string[] = [];
  const entryDir = entry.includes('/') ? entry.slice(0, entry.lastIndexOf('/')) : '';

  const assetRegex = /(?:src|href)=["']([^"']+)["']/gi;
  let match: RegExpExecArray | null;
  while ((match = assetRegex.exec(html)) !== null) {
    const raw = match[1].trim();
    if (!raw || /^(https?:|data:|mailto:|tel:|#)/i.test(raw)) continue;
    const clean = raw.replace(/^\.\//, '').replace(/^\/+/, '').split('?')[0].split('#')[0];
    if (!clean) continue;
    refs.push(clean);
    const resolved = entryDir ? `${entryDir}/${clean}` : clean;
    if (!pathSet.has(clean) && !pathSet.has(resolved)) {
      missing.push(clean);
    }
  }

  return JSON.stringify({
    ok: missing.length === 0 && buildInfo.ok && diagnostics.ok,
    stack: detected.stack,
    entry,
    htmlBytes: Buffer.byteLength(html, 'utf-8'),
    referencedLocalAssets: refs,
    missingAssets: missing,
    build: buildInfo,
    diagnostics,
    allFiles: Array.from(pathSet),
  });
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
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
  previewErrors?: Array<{ message: string; source?: string; line?: number }>,
  serverPort = Number(process.env.PORT) || 3000
): Promise<{
  text: string;
  sources: WebSource[];
  filesChanged: boolean;
  modelUsed: string;
  changes: AgentFileChange[];
  hitMaxRounds: boolean;
}> {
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
  const messages: ChatMessage[] = [
    { role: 'system', content: SYSTEM_INSTRUCTION },
    { role: 'user', content: contextualPrompt },
  ];
  let filesChanged = false;
  let autoVerifyAttempts = 0;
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

    const aiRes = await callCloudflareWorkersAi({
      messages,
      tools: AGENT_TOOLS,
      preferredModel: modelForRound,
      maxTokens: reasoningMode === 'fast' ? 2048 : 4096,
      signal,
    });
    throwIfAborted(signal);

    lastModelUsed = aiRes.modelUsed;
    messages.push(aiRes.rawAssistantMessage);

    const functionCalls = aiRes.toolCalls;

    if (functionCalls.length === 0) {
      // Autonomous self-verification gate: before returning after edits, run real build/diagnostics
      // and feed any errors back to the agent to repair automatically (up to 2 passes).
      if (filesChanged && autoVerifyAttempts < 2 && round < MAX_TOOL_ROUNDS - 2) {
        const currentFiles = listWorkspaceFiles(workspaceDir).map((f) => f.path);
        const stackInfo = detectProjectStack(currentFiles);
        const diagnostics = await runWorkspaceDiagnostics(workspaceDir);
        const buildRes = BUNDLED_STACKS.has(stackInfo.stack)
          ? await buildCloudWorkspace(workspaceDir)
          : null;
        const allErrors = [
          ...diagnostics.errors,
          ...(buildRes && !buildRes.ok ? buildRes.errors : []),
        ];
        if (allErrors.length > 0) {
          autoVerifyAttempts += 1;
          stuckCount += 1;
          const formatted = allErrors
            .slice(0, 12)
            .map((e) => `- ${e.file}${e.line ? `:${e.line}` : ''}: ${e.message}`)
            .join('\n');
          messages.push({
            role: 'user',
            content: `Automated verification caught errors in your project before finishing. Fix all of them, then call build_project or check_diagnostics to verify:\n${formatted}`,
          });
          continue;
        }
        if (buildRes?.ok) {
          callbacks.onFilesChanged();
        }
      }

      finalText = aiRes.content.trim() || 'Done.';
      const changes = Array.from(changeMap.values());
      callbacks.onText(finalText, allSources, lastModelUsed, { changes, hitMaxRounds: false });
      return { text: finalText, sources: allSources, filesChanged, modelUsed: lastModelUsed, changes, hitMaxRounds: false };
    }

    const toolResultMessages: ChatMessage[] = [];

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
      let stepScreenshots: BrowserScreenshotInfo[] | undefined;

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
          case 'build_project': {
            const built = await buildCloudWorkspace(workspaceDir, { force: true });
            isError = !built.ok;
            if (built.ok) {
              filesChanged = true;
              callbacks.onFilesChanged();
            }
            resultStr = JSON.stringify(built);
            break;
          }
          case 'check_diagnostics': {
            const diag = await runWorkspaceDiagnostics(workspaceDir);
            isError = !diag.ok;
            resultStr = JSON.stringify(diag);
            break;
          }
          case 'check_preview': {
            resultStr = await checkPreviewIntegrity(workspaceDir);
            const parsed = JSON.parse(resultStr) as { ok?: boolean };
            isError = parsed.ok === false;
            callbacks.onFilesChanged();
            break;
          }
          case 'inspect_browser': {
            // Ensure bundled frameworks are compiled before opening live preview
            const currentPaths = listWorkspaceFiles(workspaceDir).map((f) => f.path);
            const stackInfo = detectProjectStack(currentPaths);
            if (BUNDLED_STACKS.has(stackInfo.stack)) {
              const built = await buildCloudWorkspace(workspaceDir);
              if (!built.ok) {
                isError = true;
                resultStr = JSON.stringify({
                  ok: false,
                  reason: 'Build failed before browser inspection. Fix these build errors first.',
                  build: built,
                });
                break;
              }
            }
            const rawVp = asString(args.viewport);
            const vp = rawVp === 'desktop' || rawVp === 'mobile' ? rawVp : 'both';
            const inspection = await inspectProjectInBrowser({
              projectId,
              port: serverPort,
              subPath: asString(args.path),
              viewport: vp,
              fullPage: Boolean(args.full_page),
              actions: normalizeInspectActions(args.actions),
            });
            stepScreenshots = inspection.screenshots.length > 0 ? inspection.screenshots : undefined;
            isError = !inspection.ok;
            // Send compact structured report to LLM while keeping full PNGs displayed in chat UI
            resultStr = JSON.stringify({
              ok: inspection.ok,
              summary: inspection.summary,
              path: inspection.path,
              durationMs: inspection.durationMs,
              browserAvailable: inspection.browserAvailable,
              viewports: inspection.viewports.map((v) => ({
                viewport: v.viewport,
                size: `${v.width}x${v.height}`,
                title: v.title,
                rootEmpty: v.rootEmpty,
                hasHorizontalOverflow: v.hasHorizontalOverflow,
                scrollWidth: v.scrollWidth,
                innerWidth: v.innerWidth,
                scrollHeight: v.scrollHeight,
                overflowingElements: v.overflowingElements,
                brokenImages: v.brokenImages,
                missingLabelsCount: v.missingLabelsCount,
                bodyBg: v.bodyBg,
                bodyColor: v.bodyColor,
                headings: v.headings,
                interactiveElements: v.interactiveElements.slice(0, 14),
                visibleText: v.visibleText.slice(0, 600),
                consoleErrors: v.consoleErrors,
                consoleWarnings: v.consoleWarnings,
                failedRequests: v.failedRequests,
                actionLog: v.actionLog,
                issues: v.issues,
              })),
            });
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
        ...(stepScreenshots ? { screenshots: stepScreenshots } : {}),
      });

      toolResultMessages.push({
        role: 'tool',
        tool_call_id: call.id,
        name: call.name,
        content: resultStr,
      });
    }

    messages.push(...toolResultMessages);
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
- build_project / check_diagnostics: run the project build command (e.g. npm run build) or type/syntax diagnostics (tsc --noEmit / python3 compileall).
- start_service / read_service_logs / stop_service / list_services: run and inspect managed background processes (like dev servers or APIs) directly on the phone.
- check_preview: verify index.html or dist/index.html exists for offline loopback live preview (web projects only).
- inspect_browser: inspect the rendered live preview across desktop (1280x800) and mobile (390x844) viewports, capture screenshots, check DOM metrics/overflow/broken images/console errors, and test clicks or inputs.
- web_search & read_webpage: free web search across DuckDuckGo, MDN, StackOverflow, and GitHub.

Framework & stack selection (choose the genuinely BEST tool for EACH request):
- Never force one single framework for everything, and never dump a lazy stub.
- Pick the best language, framework, and tooling for the actual goal:
  - Interactive web apps & dashboards: React + Vite, Vue 3, Svelte, Preact, or Solid — whichever fits best.
  - 2D/3D games & visuals: TypeScript + Canvas, Three.js, PixiJS, or Phaser.
  - Lightweight landing pages & widgets: clean semantic HTML + modern CSS + JS/TS.
  - REST APIs, automation, scrapers, data processing, CLI tools: Python (FastAPI/Flask/argparse), Node.js/TypeScript (Express/Fastify), Go, or Rust.
- Run installs and builds so web apps render cleanly in the offline loopback Preview tab (and keep dependencies ARM64-friendly on Android phones).

Autonomous workflow rules:
1. Call update_plan first on multi-step tasks and update statuses as you finish each step.
2. Search with search_text, inspect with file_outline and read_file_range before modifying code; prefer apply_edits for surgical multi-snippet changes.
3. Verify your work with real installs, check_diagnostics, build_project, tests, or background service + curl checks before replying "done".
4. Save key project conventions, chosen stack, and commands with update_memory.
5. Never run destructive system commands (rm -rf /, force-pushing, purging core packages) without clear user intent.
6. Keep your final reply concise, friendly, and clear—briefly state the stack you chose, what works, and how you verified it.`;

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
  pruneStepSessions();
  const sessionId =
    req.previousInteractionId && stepSessions.has(req.previousInteractionId)
      ? req.previousInteractionId
      : crypto.randomUUID();

  let messages: ChatMessage[];
  if (
    req.previousInteractionId &&
    stepSessions.has(req.previousInteractionId) &&
    Array.isArray(req.toolResults) &&
    req.toolResults.length > 0
  ) {
    messages = stepSessions.get(req.previousInteractionId)!.messages.slice();
    for (const tr of req.toolResults) {
      messages.push({
        role: 'tool',
        tool_call_id: String(tr.call_id),
        name: String(tr.name),
        content: typeof tr.result === 'string' ? tr.result.slice(0, 16000) : JSON.stringify(tr.result),
      });
    }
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
    const prompt =
      (memoryText ? `Persistent project memory:\n${memoryText}\n\n` : '') +
      (errorBlock ? `Active live preview errors (investigate and fix if relevant):\n${errorBlock}\n\n` : '') +
      (historySummary ? `Earlier conversation summary:\n${historySummary}\n\n` : '') +
      (recentHistory ? `Recent conversation:\n${recentHistory}\n\n` : '') +
      `Current workspace files (${req.engine || 'Phone Linux'}): ${fileList.length > 0 ? fileList.join(', ') : '(empty)'}\n\n` +
      `User instruction:\n${userMessage}`;
    messages = [
      { role: 'system', content: PROOT_SYSTEM_INSTRUCTION },
      { role: 'user', content: prompt },
    ];
  }

  const preferredModel = selectAgentModel({
    message: req.message,
    round: req.round,
    stuckCount: req.stuckCount,
    mode: req.reasoningMode,
  });

  const aiRes = await callCloudflareWorkersAi({
    messages,
    tools: [...AGENT_TOOLS, ...PHONE_LINUX_SERVICE_TOOLS],
    preferredModel,
    maxTokens: req.reasoningMode === 'fast' ? 2048 : 4096,
  });

  messages.push(aiRes.rawAssistantMessage);
  stepSessions.set(sessionId, { messages, updatedAt: Date.now() });

  if (aiRes.toolCalls.length === 0) {
    stepSessions.delete(sessionId);
    return {
      done: true,
      interactionId: sessionId,
      modelUsed: aiRes.modelUsed,
      text: aiRes.content.trim() || 'Done.',
      sources: [],
      functionCalls: [],
    };
  }

  return {
    done: false,
    interactionId: sessionId,
    modelUsed: aiRes.modelUsed,
    sources: [],
    functionCalls: aiRes.toolCalls,
  };
}

