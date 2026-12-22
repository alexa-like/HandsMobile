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

const DANGEROUS_COMMAND_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /\brm\s+(-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r)\s+(\/\*?|\/|~\/?|\*|\$HOME\/?)(?=\s|$|[;|&])/,
    reason: 'Recursive forced deletion outside a specific subfolder',
  },
  { pattern: /\bgit\s+push\b[^\n]*(--force|-f)\b/, reason: 'Force-pushing overwrites remote Git history' },
  { pattern: /\bgit\s+reset\s+--hard\b/, reason: 'Hard reset discards uncommitted local changes' },
  { pattern: /\bgit\s+clean\s+-[a-zA-Z]*f[a-zA-Z]*d/, reason: 'Force-clean deletes untracked files and folders' },
  { pattern: /\b(mkfs|dd\s+if=|chmod\s+-R\s+777\s+\/)/, reason: 'Potentially destructive system-level command' },
  { pattern: /\b(apt|apt-get|pkg)\s+(remove|purge)\s+(bash|coreutils|dpkg|apt|libc)\b/, reason: 'Removing core Linux runtime packages can break Phone Linux' },
];

export function assessCommandRisk(command: string): { dangerous: boolean; reason: string | null } {
  const trimmed = command.trim();
  for (const rule of DANGEROUS_COMMAND_PATTERNS) {
    if (rule.pattern.test(trimmed)) {
      return { dangerous: true, reason: rule.reason };
    }
  }
  return { dangerous: false, reason: null };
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
