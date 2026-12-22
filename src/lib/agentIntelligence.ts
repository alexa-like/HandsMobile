export type AgentPlanStatus = 'pending' | 'in_progress' | 'done' | 'failed';

export interface AgentPlanStep {
  title: string;
  status: AgentPlanStatus;
}

export interface ProjectMemory {
  stack?: string;
  buildCommand?: string;
  testCommand?: string;
  runCommand?: string;
  conventions: string[];
  notes: string[];
  updatedAt?: string;
}

export interface MultiEditOp {
  target: string;
  replacement: string;
}

export const FAST_AGENT_MODEL = 'gemini-3.5-flash-lite';
export const SMART_AGENT_MODEL = 'gemini-helium';

const ALLOWED_PLAN_STATUSES = new Set<AgentPlanStatus>([
  'pending',
  'in_progress',
  'done',
  'failed',
]);

export function normalizePlanSteps(raw: unknown): AgentPlanStep[] {
  if (!Array.isArray(raw)) return [];
  const out: AgentPlanStep[] = [];
  for (const item of raw) {
    if (out.length >= 12) break;
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const title = typeof obj.title === 'string' ? obj.title.trim().slice(0, 120) : '';
    if (!title) continue;
    const rawStatus = typeof obj.status === 'string' ? obj.status.trim().toLowerCase() : 'pending';
    const status: AgentPlanStatus = ALLOWED_PLAN_STATUSES.has(rawStatus as AgentPlanStatus)
      ? (rawStatus as AgentPlanStatus)
      : 'pending';
    out.push({ title, status });
  }
  return out;
}

export function createEmptyMemory(): ProjectMemory {
  return { conventions: [], notes: [] };
}

export function parseProjectMemory(raw: string | null | undefined): ProjectMemory {
  if (!raw || !raw.trim()) return createEmptyMemory();
  try {
    const parsed = JSON.parse(raw) as Partial<ProjectMemory>;
    return {
      stack: typeof parsed.stack === 'string' ? parsed.stack.slice(0, 240) : undefined,
      buildCommand:
        typeof parsed.buildCommand === 'string' ? parsed.buildCommand.slice(0, 160) : undefined,
      testCommand:
        typeof parsed.testCommand === 'string' ? parsed.testCommand.slice(0, 160) : undefined,
      runCommand:
        typeof parsed.runCommand === 'string' ? parsed.runCommand.slice(0, 160) : undefined,
      conventions: Array.isArray(parsed.conventions)
        ? parsed.conventions.filter((x): x is string => typeof x === 'string').slice(-20)
        : [],
      notes: Array.isArray(parsed.notes)
        ? parsed.notes.filter((x): x is string => typeof x === 'string').slice(-25)
        : [],
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : undefined,
    };
  } catch {
    return createEmptyMemory();
  }
}

export function mergeProjectMemory(
  existing: ProjectMemory,
  patch: Partial<ProjectMemory>
): ProjectMemory {
  const dedupeTrim = (arr: string[], max: number) => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of arr) {
      const cleaned = item.trim().slice(0, 240);
      if (!cleaned) continue;
      const key = cleaned.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(cleaned);
    }
    return out.slice(-max);
  };

  return {
    stack:
      typeof patch.stack === 'string' && patch.stack.trim()
        ? patch.stack.trim().slice(0, 240)
        : existing.stack,
    buildCommand:
      typeof patch.buildCommand === 'string' && patch.buildCommand.trim()
        ? patch.buildCommand.trim().slice(0, 160)
        : existing.buildCommand,
    testCommand:
      typeof patch.testCommand === 'string' && patch.testCommand.trim()
        ? patch.testCommand.trim().slice(0, 160)
        : existing.testCommand,
    runCommand:
      typeof patch.runCommand === 'string' && patch.runCommand.trim()
        ? patch.runCommand.trim().slice(0, 160)
        : existing.runCommand,
    conventions: dedupeTrim([...existing.conventions, ...(patch.conventions ?? [])], 20),
    notes: dedupeTrim([...existing.notes, ...(patch.notes ?? [])], 25),
    updatedAt: new Date().toISOString(),
  };
}

export function formatMemoryForPrompt(memory: ProjectMemory): string {
  const lines: string[] = [];
  if (memory.stack) lines.push(`Stack: ${memory.stack}`);
  if (memory.buildCommand) lines.push(`Build: ${memory.buildCommand}`);
  if (memory.testCommand) lines.push(`Test: ${memory.testCommand}`);
  if (memory.runCommand) lines.push(`Run: ${memory.runCommand}`);
  if (memory.conventions.length > 0) {
    lines.push(`Conventions:\n${memory.conventions.map((c) => `- ${c}`).join('\n')}`);
  }
  if (memory.notes.length > 0) {
    lines.push(`Notes:\n${memory.notes.map((n) => `- ${n}`).join('\n')}`);
  }
  return lines.join('\n');
}

export function sliceFileWithLineNumbers(
  content: string,
  startLine = 1,
  endLine = 250
): { text: string; startLine: number; endLine: number; totalLines: number; truncated: boolean } {
  const lines = content.split(/\r?\n/);
  const totalLines = lines.length;
  const safeStart = Math.max(1, Math.min(totalLines || 1, Math.floor(startLine || 1)));
  const requestedEnd = Math.max(safeStart, Math.floor(endLine || safeStart + 249));
  const cappedEnd = Math.min(totalLines, Math.min(requestedEnd, safeStart + 499));
  const numbered: string[] = [];
  for (let i = safeStart; i <= cappedEnd; i += 1) {
    numbered.push(`${i}: ${lines[i - 1] ?? ''}`);
  }
  return {
    text: numbered.join('\n'),
    startLine: safeStart,
    endLine: cappedEnd,
    totalLines,
    truncated: cappedEnd < totalLines,
  };
}

export function applyAtomicEdits(
  original: string,
  edits: MultiEditOp[]
):
  | { ok: true; content: string; appliedCount: number }
  | { ok: false; failedIndex: number; error: string } {
  if (!Array.isArray(edits) || edits.length === 0) {
    return { ok: false, failedIndex: 0, error: 'Provide at least one edit operation.' };
  }

  let current = original;
  for (let i = 0; i < edits.length; i += 1) {
    const op = edits[i];
    if (!op || typeof op.target !== 'string' || !op.target) {
      return {
        ok: false,
        failedIndex: i,
        error: `Edit #${i + 1} has an empty target snippet.`,
      };
    }
    const replacement = typeof op.replacement === 'string' ? op.replacement : '';
    const idx = current.indexOf(op.target);
    if (idx === -1) {
      return {
        ok: false,
        failedIndex: i,
        error: `Edit #${i + 1} target snippet was not found. Use read_file_range to copy exact text and retry.`,
      };
    }
    current = current.slice(0, idx) + replacement + current.slice(idx + op.target.length);
  }

  return { ok: true, content: current, appliedCount: edits.length };
}

export interface SearchHit {
  path: string;
  line: number;
  text: string;
}

export function searchTextInFiles(
  files: Array<{ path: string; content: string }>,
  query: string,
  options?: { isRegex?: boolean; caseSensitive?: boolean; maxHits?: number }
): { hits: SearchHit[]; truncated: boolean } {
  const maxHits = Math.max(1, Math.min(200, options?.maxHits ?? 50));
  const trimmed = query.trim();
  if (!trimmed) return { hits: [], truncated: false };

  let matcher: (line: string) => boolean;
  if (options?.isRegex) {
    const flags = options.caseSensitive ? '' : 'i';
    const regex = new RegExp(trimmed, flags);
    matcher = (line) => regex.test(line);
  } else if (options?.caseSensitive) {
    matcher = (line) => line.includes(trimmed);
  } else {
    const lower = trimmed.toLowerCase();
    matcher = (line) => line.toLowerCase().includes(lower);
  }

  const hits: SearchHit[] = [];
  for (const file of files) {
    const lines = file.content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      if (matcher(lines[i])) {
        hits.push({
          path: file.path,
          line: i + 1,
          text: lines[i].slice(0, 240),
        });
        if (hits.length >= maxHits) {
          return { hits, truncated: true };
        }
      }
    }
  }
  return { hits, truncated: false };
}

export class LoopDetector {
  private readonly counts = new Map<string, number>();
  private readonly threshold: number;

  constructor(threshold = 3) {
    this.threshold = Math.max(2, threshold);
  }

  record(toolName: string, args: Record<string, unknown>, isError: boolean, resultSnippet: string): {
    stuck: boolean;
    repeats: number;
    hint: string | null;
  } {
    if (!isError) {
      return { stuck: false, repeats: 0, hint: null };
    }
    const sig = `${toolName}:${JSON.stringify(args).slice(0, 200)}:${resultSnippet.slice(0, 120)}`;
    const next = (this.counts.get(sig) ?? 0) + 1;
    this.counts.set(sig, next);
    if (next >= this.threshold) {
      return {
        stuck: true,
        repeats: next,
        hint: `You have hit the same failing tool call (${toolName}) ${next} times. Change strategy: inspect the file with read_file_range, search with search_text, check logs, or explain the blocker to the user.`,
      };
    }
    return { stuck: false, repeats: next, hint: null };
  }
}

export interface FileOutlineSymbol {
  line: number;
  kind: 'function' | 'class' | 'interface' | 'type' | 'export' | 'component' | 'selector' | 'def';
  name: string;
}

export function extractFileOutline(filePath: string, content: string, maxSymbols = 80): FileOutlineSymbol[] {
  const ext = filePath.toLowerCase().split('.').pop() || '';
  const lines = content.split(/\r?\n/);
  const symbols: FileOutlineSymbol[] = [];

  for (let i = 0; i < lines.length && symbols.length < maxSymbols; i += 1) {
    const line = lines[i];
    const lineNo = i + 1;
    let m: RegExpMatchArray | null = null;

    if (ext === 'py') {
      if ((m = line.match(/^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/))) {
        symbols.push({ line: lineNo, kind: 'def', name: m[1] });
      } else if ((m = line.match(/^\s*class\s+([A-Za-z_]\w*)/))) {
        symbols.push({ line: lineNo, kind: 'class', name: m[1] });
      }
    } else if (ext === 'go') {
      if ((m = line.match(/^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*\(/))) {
        symbols.push({ line: lineNo, kind: 'function', name: m[1] });
      } else if ((m = line.match(/^type\s+([A-Za-z_]\w*)/))) {
        symbols.push({ line: lineNo, kind: 'type', name: m[1] });
      }
    } else if (ext === 'rs') {
      if ((m = line.match(/^\s*(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/))) {
        symbols.push({ line: lineNo, kind: 'function', name: m[1] });
      } else if ((m = line.match(/^\s*(?:pub\s+)?(?:struct|enum|trait)\s+([A-Za-z_]\w*)/))) {
        symbols.push({ line: lineNo, kind: 'type', name: m[1] });
      }
    } else if (ext === 'css' || ext === 'scss') {
      if ((m = line.match(/^([.#@][A-Za-z0-9_-][^{]{0,50})\{/))) {
        symbols.push({ line: lineNo, kind: 'selector', name: m[1].trim() });
      }
    } else {
      // JS / TS / JSX / TSX / Vue / Svelte / Java
      if ((m = line.match(/^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/))) {
        const isComponent = /^[A-Z]/.test(m[1]) && (ext === 'tsx' || ext === 'jsx');
        symbols.push({ line: lineNo, kind: isComponent ? 'component' : 'function', name: m[1] });
      } else if ((m = line.match(/^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/))) {
        symbols.push({ line: lineNo, kind: 'class', name: m[1] });
      } else if ((m = line.match(/^\s*(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/))) {
        symbols.push({ line: lineNo, kind: 'interface', name: m[1] });
      } else if ((m = line.match(/^\s*(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*=/))) {
        symbols.push({ line: lineNo, kind: 'type', name: m[1] });
      } else if ((m = line.match(/^\s*export\s+(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=/))) {
        symbols.push({ line: lineNo, kind: 'export', name: m[1] });
      } else if ((m = line.match(/^\s*(?:public|private|protected)\s+(?:static\s+)?[A-Za-z0-9_<>,[\]]+\s+([A-Za-z_]\w*)\s*\(/))) {
        symbols.push({ line: lineNo, kind: 'function', name: m[1] });
      }
    }
  }
  return symbols;
}

export function computeLineDiffStats(
  before: string,
  after: string,
  maxPreviewLines = 14
): { added: number; removed: number; preview: string } {
  const a = before ? before.split(/\r?\n/) : [];
  const b = after ? after.split(/\r?\n/) : [];

  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix += 1;
  }

  let aEnd = a.length - 1;
  let bEnd = b.length - 1;
  while (aEnd >= prefix && bEnd >= prefix && a[aEnd] === b[bEnd]) {
    aEnd -= 1;
    bEnd -= 1;
  }

  const removedLines = a.slice(prefix, aEnd + 1);
  const addedLines = b.slice(prefix, bEnd + 1);

  const previewParts: string[] = [];
  if (removedLines.length > 0 || addedLines.length > 0) {
    previewParts.push(`@@ line ${prefix + 1} @@`);
    for (const line of removedLines.slice(0, Math.ceil(maxPreviewLines / 2))) {
      previewParts.push(`- ${line.slice(0, 120)}`);
    }
    for (const line of addedLines.slice(0, Math.floor(maxPreviewLines / 2))) {
      previewParts.push(`+ ${line.slice(0, 120)}`);
    }
  }

  return {
    added: addedLines.length,
    removed: removedLines.length,
    preview: previewParts.join('\n'),
  };
}

export function compactConversationHistory(
  history: Array<{ role: 'user' | 'assistant'; content: string }>,
  keepRecent = 10
): { summary: string; recentText: string } {
  if (history.length <= keepRecent) {
    const recentText = history
      .map((m) => `${m.role === 'user' ? 'User' : 'Agent'}: ${String(m.content || '').slice(0, 1400)}`)
      .join('\n\n');
    return { summary: '', recentText };
  }

  const older = history.slice(0, history.length - keepRecent);
  const recent = history.slice(-keepRecent);

  const summaryLines: string[] = [];
  for (const msg of older.slice(-16)) {
    const snippet = String(msg.content || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 140);
    if (!snippet) continue;
    summaryLines.push(`- ${msg.role === 'user' ? 'User' : 'Agent'}: ${snippet}`);
  }

  const recentText = recent
    .map((m) => `${m.role === 'user' ? 'User' : 'Agent'}: ${String(m.content || '').slice(0, 1400)}`)
    .join('\n\n');

  return {
    summary: summaryLines.join('\n'),
    recentText,
  };
}

export function formatPreviewErrorsForPrompt(
  errors: Array<{ message: string; source?: string; line?: number }> | undefined
): string {
  if (!Array.isArray(errors) || errors.length === 0) return '';
  return errors
    .slice(0, 6)
    .map((e, i) => {
      const loc = [e.source, typeof e.line === 'number' ? `line ${e.line}` : '']
        .filter(Boolean)
        .join(':');
      return `${i + 1}. ${String(e.message || '').slice(0, 240)}${loc ? ` (${loc})` : ''}`;
    })
    .join('\n');
}

const HARD_BLOCK_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /\brm\s+(-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r)\s+(\/\*?|\/|~\/?|\*|\$HOME\/?)(?=\s|$|[;|&])/,
    reason: 'Recursive forced deletion outside a specific subfolder',
  },
  { pattern: /\b(mkfs|dd\s+if=|chmod\s+-R\s+777\s+\/)/, reason: 'Potentially destructive system-level command' },
  { pattern: /\b(apt|apt-get|pkg)\s+(remove|purge)\s+(bash|coreutils|dpkg|apt|libc)\b/, reason: 'Removing core Linux runtime packages can break Phone Linux' },
];

const APPROVAL_REQUIRED_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\bgit\s+push\b[^\n]*(--force|-f)\b/, reason: 'Force-pushing overwrites remote Git history' },
  { pattern: /\bgit\s+reset\s+--hard\b/, reason: 'Hard reset discards uncommitted local changes' },
  { pattern: /\bgit\s+clean\s+-[a-zA-Z]*f[a-zA-Z]*d/, reason: 'Force-clean deletes untracked files and folders' },
  { pattern: /\brm\s+(-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r)\s+\S+/, reason: 'Recursively force-deletes files or folders' },
  { pattern: /\b(npm|yarn|pnpm|pip3?)\s+uninstall\b/, reason: 'Uninstalls project packages' },
  { pattern: /\b(apt|apt-get|pkg)\s+(remove|purge)\b/, reason: 'Removes installed Linux packages' },
];

export function evaluateCommandApproval(
  command: string,
  autonomyMode: 'ask_risky' | 'full_auto' = 'ask_risky'
): { decision: 'allow' | 'ask' | 'block'; reason: string | null } {
  const trimmed = command.trim();
  for (const rule of HARD_BLOCK_PATTERNS) {
    if (rule.pattern.test(trimmed)) {
      return { decision: 'block', reason: rule.reason };
    }
  }
  if (autonomyMode === 'ask_risky') {
    for (const rule of APPROVAL_REQUIRED_PATTERNS) {
      if (rule.pattern.test(trimmed)) {
        return { decision: 'ask', reason: rule.reason };
      }
    }
  }
  return { decision: 'allow', reason: null };
}

export function assessCommandRisk(command: string): { dangerous: boolean; reason: string | null } {
  const check = evaluateCommandApproval(command, 'ask_risky');
  return {
    dangerous: check.decision !== 'allow',
    reason: check.reason,
  };
}

function resolveDeepModel(): string {
  const envOverride =
    typeof process !== 'undefined' && process.env
      ? process.env.HANDSMOBILE_DEEP_MODEL?.trim()
      : undefined;
  return envOverride || SMART_AGENT_MODEL;
}

export function selectAgentModel(params: {
  message?: string;
  round?: number;
  stuckCount?: number;
  mode?: 'auto' | 'fast' | 'deep';
}): string {
  if (params.mode === 'fast') return FAST_AGENT_MODEL;
  const deepModel = resolveDeepModel();
  if (params.mode === 'deep') return deepModel;

  if ((params.stuckCount ?? 0) > 0 || (params.round ?? 0) >= 6) {
    return deepModel;
  }

  const msg = (params.message || '').toLowerCase();
  const complexSignals =
    msg.length > 260 ||
    /\b(architect|refactor|debug|root cause|audit|migrate|security|full[- ]?stack|multi[- ]?file|optimize|fix all|end[- ]?to[- ]?end|test suite)\b/.test(
      msg
    );

  return complexSignals ? deepModel : FAST_AGENT_MODEL;
}
