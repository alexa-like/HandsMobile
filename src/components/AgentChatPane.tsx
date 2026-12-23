import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  ExternalLink,
  FileCode2,
  FileDiff,
  ListChecks,
  Loader2,
  Monitor,
  Play,
  Send,
  ShieldCheck,
  ShieldOff,
  Smartphone,
  Square,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import { FormEvent, KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import {
  AgentFileChange,
  AgentPlanItem,
  AgentToolStep,
  AutonomyMode,
  ChatMessage,
  PendingCommandApproval,
} from '../types/agent';
import { AgentMarkdown } from './AgentMarkdown';
import { formatElapsedTime, getRunningStatusLabel } from '../lib/agentTimer';

export type ReasoningMode = 'auto' | 'fast' | 'deep';

interface AgentChatPaneProps {
  messages: ChatMessage[];
  running: boolean;
  liveSteps: AgentToolStep[];
  livePlan?: AgentPlanItem[];
  workspaceFiles?: string[];
  reasoningMode?: ReasoningMode;
  onReasoningModeChange?: (mode: ReasoningMode) => void;
  autonomyMode?: AutonomyMode;
  onAutonomyModeChange?: (mode: AutonomyMode) => void;
  pendingApproval?: PendingCommandApproval | null;
  onApproveCommand?: () => void;
  onDenyCommand?: () => void;
  onSend: (prompt: string) => void;
  onStop: () => void;
  onClearChat: () => void;
  availableSnapshotIds: Set<string>;
  onUndoSnapshot: (snapshotId: string) => Promise<void>;
  undoingSnapshotId: string | null;
}

const STARTER_PROMPTS = [
  'Build a task tracker web app with filters and categories',
  'Create a REST API for managing bookmarks and tags',
  'Make a responsive personal portfolio website',
  'Write a CLI expense tracker that saves JSON reports',
];

const REASONING_OPTIONS: Array<{ value: ReasoningMode; label: string }> = [
  { value: 'auto', label: 'Auto' },
  { value: 'fast', label: 'Fast' },
  { value: 'deep', label: 'Deep' },
];

function summarizeToolArgs(step: AgentToolStep): string {
  const args = step.args || {};
  if (step.name === 'inspect_browser') {
    const vp = typeof args.viewport === 'string' ? args.viewport : 'both';
    const sub = typeof args.path === 'string' && args.path.trim() ? ` ${args.path.trim()}` : '';
    return `${vp === 'both' ? 'desktop + mobile' : vp}${sub}`;
  }
  if (typeof args.path === 'string') return args.path;
  if (typeof args.from === 'string' && typeof args.to === 'string') return `${args.from} → ${args.to}`;
  if (typeof args.command === 'string') return args.command;
  if (typeof args.name === 'string') return args.name;
  if (typeof args.query === 'string') return args.query;
  if (typeof args.url === 'string') return args.url;
  return '';
}

function isSafeHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url.trim());
}

function isSafeScreenshotUrl(url: string): boolean {
  const trimmed = url.trim();
  return (
    /^(?:https?:\/\/[^\s/]+)?\/api\/projects\/[a-zA-Z0-9_-]+\/screenshots\/[a-zA-Z0-9._-]+\.png$/i.test(
      trimmed
    ) || /^data:image\/png;base64,[A-Za-z0-9+/=]+$/i.test(trimmed)
  );
}

function ChangesSummaryCard({ changes }: { changes: AgentFileChange[] }) {
  const [expanded, setExpanded] = useState(false);
  const totalAdded = changes.reduce((sum, c) => sum + c.added, 0);
  const totalRemoved = changes.reduce((sum, c) => sum + c.removed, 0);

  return (
    <div className="border border-[#E2E6EC] rounded-lg bg-[#F8FAFC] overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left text-xs hover:bg-[#F1F5F9] transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-2 min-w-0">
          <FileDiff className="w-3.5 h-3.5 text-[#475569] shrink-0" aria-hidden="true" />
          <span className="font-medium text-[#0F172A]">
            {changes.length} file{changes.length === 1 ? '' : 's'} changed
          </span>
          <span className="font-mono text-[10px] tabular-nums text-[#15803D]">+{totalAdded}</span>
          <span className="font-mono text-[10px] tabular-nums text-[#B91C1C]">-{totalRemoved}</span>
        </div>
        {expanded ? (
          <ChevronDown className="w-3.5 h-3.5 text-[#64748B] shrink-0" aria-hidden="true" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5 text-[#64748B] shrink-0" aria-hidden="true" />
        )}
      </button>

      {expanded && (
        <ul className="border-t border-[#E2E6EC] bg-white divide-y divide-[#F1F5F9]">
          {changes.map((c, idx) => (
            <li key={`${idx}-${c.path}-${c.action}`} className="px-3 py-2 space-y-1">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="font-mono text-[#0F172A] truncate">
                  {c.action === 'moved' && c.newPath ? `${c.path} → ${c.newPath}` : c.path}
                </span>
                <div className="flex items-center gap-1.5 shrink-0 font-mono text-[10px] tabular-nums">
                  <span className="text-[#64748B]">{c.action}</span>
                  {c.added > 0 && <span className="text-[#15803D]">+{c.added}</span>}
                  {c.removed > 0 && <span className="text-[#B91C1C]">-{c.removed}</span>}
                </div>
              </div>
              {c.preview && (
                <pre className="text-[10px] font-mono leading-relaxed whitespace-pre-wrap break-words bg-[#F8FAFC] border border-[#E2E6EC] rounded p-2 text-[#334155] max-h-32 overflow-auto">
                  {c.preview}
                </pre>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function PlanChecklistCard({
  steps,
  defaultExpanded,
}: {
  steps: AgentPlanItem[];
  defaultExpanded: boolean;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const doneCount = steps.filter((s) => s.status === 'done').length;

  return (
    <div className="border border-[#DBEAFE] rounded-lg bg-[#F8FAFF] overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left text-xs hover:bg-[#EFF6FF] transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-2 min-w-0">
          <ListChecks className="w-3.5 h-3.5 text-[#1D4ED8] shrink-0" aria-hidden="true" />
          <span className="font-medium text-[#0F172A]">Plan</span>
          <span className="font-mono text-[10px] tabular-nums text-[#475569]">
            {doneCount}/{steps.length}
          </span>
        </div>
        {expanded ? (
          <ChevronDown className="w-3.5 h-3.5 text-[#64748B] shrink-0" aria-hidden="true" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5 text-[#64748B] shrink-0" aria-hidden="true" />
        )}
      </button>

      {expanded && (
        <ul className="border-t border-[#DBEAFE] bg-white px-3 py-2 space-y-1.5">
          {steps.map((item, idx) => (
            <li key={`${idx}-${item.title}`} className="flex items-start gap-2 text-xs leading-snug">
              {item.status === 'done' ? (
                <CheckCircle2 className="w-3.5 h-3.5 text-[#15803D] shrink-0 mt-0.5" aria-hidden="true" />
              ) : item.status === 'in_progress' ? (
                <Loader2 className="w-3.5 h-3.5 text-[#1D4ED8] animate-spin shrink-0 mt-0.5" aria-hidden="true" />
              ) : (
                <Circle className="w-3.5 h-3.5 text-[#94A3B8] shrink-0 mt-0.5" aria-hidden="true" />
              )}
              <span
                className={
                  item.status === 'done'
                    ? 'text-[#64748B] line-through'
                    : item.status === 'in_progress'
                      ? 'text-[#0F172A] font-medium'
                      : 'text-[#334155]'
                }
              >
                {item.title}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ToolStepCard({ step }: { step: AgentToolStep }) {
  const [expanded, setExpanded] = useState(false);
  const [zoomedShot, setZoomedShot] = useState<{
    url: string;
    label: string;
  } | null>(null);
  const argLabel = summarizeToolArgs(step);
  const safeShots = (step.screenshots ?? []).filter((s) => isSafeScreenshotUrl(s.url));

  return (
    <div className="border border-[#E2E6EC] rounded-lg bg-[#F6F7F9] overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left text-xs hover:bg-[#F0F2F6] transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-2 min-w-0">
          {step.status === 'running' ? (
            <Loader2 className="w-3.5 h-3.5 text-[#1D4ED8] animate-spin shrink-0" aria-hidden="true" />
          ) : step.status === 'error' ? (
            <AlertCircle className="w-3.5 h-3.5 text-[#B91C1C] shrink-0" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="w-3.5 h-3.5 text-[#15803D] shrink-0" aria-hidden="true" />
          )}
          <span className="font-mono font-medium text-[#0F172A] shrink-0">{step.name}</span>
          {argLabel && (
            <span className="font-mono text-[#64748B] truncate">{argLabel}</span>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0 text-[#64748B]">
          {typeof step.durationMs === 'number' && (
            <span className="font-mono text-[10px] tabular-nums">{step.durationMs}ms</span>
          )}
          {expanded ? (
            <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
          )}
        </div>
      </button>

      {safeShots.length > 0 && (
        <div className="border-t border-[#E2E6EC] bg-white p-2.5 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {safeShots.map((shot) => {
            const label = `${shot.viewport === 'mobile' ? 'Mobile' : 'Desktop'} ${shot.width}×${shot.height}`;
            const hasIssues = Boolean(shot.issueCount && shot.issueCount > 0);
            return (
              <button
                key={`${shot.viewport}-${shot.url}`}
                type="button"
                onClick={() => setZoomedShot({ url: shot.url, label })}
                className="group text-left rounded-lg border border-[#E2E6EC] hover:border-[#93C5FD] bg-[#F8FAFC] overflow-hidden transition-colors cursor-pointer"
              >
                <div className="px-2 py-1.5 flex items-center justify-between gap-2 border-b border-[#E2E6EC] bg-white">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#0F172A]">
                    {shot.viewport === 'mobile' ? (
                      <Smartphone className="w-3 h-3 text-[#475569]" aria-hidden="true" />
                    ) : (
                      <Monitor className="w-3 h-3 text-[#475569]" aria-hidden="true" />
                    )}
                    {label}
                  </span>
                  <span
                    className={`text-[10px] font-medium ${
                      hasIssues ? 'text-[#B91C1C]' : 'text-[#15803D]'
                    }`}
                  >
                    {shot.hasHorizontalOverflow
                      ? 'Overflow'
                      : hasIssues
                        ? `${shot.issueCount} issue${shot.issueCount === 1 ? '' : 's'}`
                        : 'Clean'}
                  </span>
                </div>
                <div className="aspect-[16/10] bg-[#F1F5F9] overflow-hidden flex items-start justify-center">
                  <img
                    src={shot.url}
                    alt={`${label} live preview capture`}
                    loading="lazy"
                    className={`${
                      shot.viewport === 'mobile' ? 'h-full w-auto max-w-full object-contain' : 'w-full h-full object-cover object-top'
                    } group-hover:scale-[1.02] transition-transform`}
                  />
                </div>
              </button>
            );
          })}
        </div>
      )}

      {zoomedShot && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={zoomedShot.label}
          className="fixed inset-0 z-50 bg-[#0F172A]/80 p-4 flex items-center justify-center"
          onClick={() => setZoomedShot(null)}
        >
          <div
            className="max-w-5xl w-full max-h-[92vh] bg-white rounded-xl border border-[#E2E6EC] overflow-hidden flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-2.5 border-b border-[#E2E6EC] flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#0F172A]">{zoomedShot.label}</span>
              <button
                type="button"
                onClick={() => setZoomedShot(null)}
                aria-label="Close screenshot"
                className="h-7 w-7 inline-flex items-center justify-center rounded-md text-[#64748B] hover:text-[#0F172A] hover:bg-[#F1F5F9] cursor-pointer"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            <div className="flex-1 overflow-auto p-4 bg-[#F6F7F9] flex items-start justify-center">
              <img
                src={zoomedShot.url}
                alt={zoomedShot.label}
                className="max-w-full h-auto rounded-lg border border-[#E2E6EC] bg-white"
              />
            </div>
          </div>
        </div>
      )}

      {expanded && (
        <div className="border-t border-[#E2E6EC] bg-white p-2.5 space-y-2 text-[11px] font-mono">
          <div>
            <p className="text-[#64748B] font-sans mb-1">Arguments</p>
            <pre className="whitespace-pre-wrap break-words text-[#0F172A] bg-[#F6F7F9] rounded p-2 max-h-32 overflow-auto">
              {JSON.stringify(step.args, null, 2)}
            </pre>
          </div>
          {step.result && (
            <div>
              <p className="text-[#64748B] font-sans mb-1">Result</p>
              <pre className="whitespace-pre-wrap break-words text-[#334155] bg-[#F6F7F9] rounded p-2 max-h-40 overflow-auto">
                {step.result}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function AgentChatPane({
  messages,
  running,
  liveSteps,
  livePlan = [],
  workspaceFiles = [],
  reasoningMode = 'auto',
  onReasoningModeChange,
  autonomyMode = 'ask_risky',
  onAutonomyModeChange,
  pendingApproval,
  onApproveCommand,
  onDenyCommand,
  onSend,
  onStop,
  onClearChat,
  availableSnapshotIds,
  onUndoSnapshot,
  undoingSnapshotId,
}: AgentChatPaneProps) {
  const [input, setInput] = useState('');
  const [elapsedMs, setElapsedMs] = useState(0);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!running) {
      setElapsedMs(0);
      return;
    }
    const startedAt = Date.now();
    setElapsedMs(0);
    const intervalId = window.setInterval(() => {
      setElapsedMs(Date.now() - startedAt);
    }, 100);
    return () => {
      window.clearInterval(intervalId);
    };
  }, [running]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, liveSteps, livePlan, pendingApproval, running]);

  const mentionMatch = useMemo(() => {
    const match = input.match(/(?:^|\s)@([^\s@]*)$/);
    if (!match) return null;
    const query = match[1].toLowerCase();
    const candidates = workspaceFiles
      .filter((p) => !query || p.toLowerCase().includes(query))
      .slice(0, 6);
    if (candidates.length === 0) return null;
    return { token: `@${match[1]}`, candidates };
  }, [input, workspaceFiles]);

  function insertMention(filePath: string) {
    setInput((prev) => prev.replace(/@([^\s@]*)$/, `@${filePath} `));
    textareaRef.current?.focus();
  }

  function submit() {
    const trimmed = input.trim();
    if (!trimmed || running) return;
    setInput('');
    onSend(trimmed);
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    submit();
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  }

  return (
    <section className="flex flex-col h-full bg-white md:border-r border-[#E2E6EC] min-w-0">
      <div className="h-11 px-4 border-b border-[#E2E6EC] flex items-center justify-between gap-2 shrink-0">
        <span className="text-xs font-semibold text-[#0F172A]">Agent</span>
        <div className="flex items-center gap-1.5">
          {onReasoningModeChange && (
            <div
              role="group"
              aria-label="Reasoning mode"
              className="inline-flex items-center border border-[#E2E6EC] rounded-md bg-[#F6F7F9] p-0.5"
            >
              {REASONING_OPTIONS.map((opt) => {
                const active = reasoningMode === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={running}
                    onClick={() => onReasoningModeChange(opt.value)}
                    aria-pressed={active}
                    className={`px-2 py-0.5 text-[10px] font-medium rounded transition-colors cursor-pointer disabled:opacity-50 ${
                      active
                        ? 'bg-white text-[#0F172A] shadow-xs'
                        : 'text-[#64748B] hover:text-[#0F172A]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          )}
          {onAutonomyModeChange && (
            <button
              type="button"
              disabled={running}
              onClick={() =>
                onAutonomyModeChange(autonomyMode === 'ask_risky' ? 'full_auto' : 'ask_risky')
              }
              title={
                autonomyMode === 'ask_risky'
                  ? 'Safety on: asks before risky shell commands (tap for full auto)'
                  : 'Full auto: runs risky commands without asking (catastrophic commands stay blocked)'
              }
              aria-label={
                autonomyMode === 'ask_risky'
                  ? 'Switch to full auto mode'
                  : 'Switch to ask before risky commands'
              }
              className={`h-6 w-6 inline-flex items-center justify-center rounded-md border transition-colors cursor-pointer disabled:opacity-50 ${
                autonomyMode === 'ask_risky'
                  ? 'border-[#DBEAFE] bg-[#EFF6FF] text-[#1D4ED8]'
                  : 'border-[#FDE68A] bg-[#FFFBEB] text-[#B45309]'
              }`}
            >
              {autonomyMode === 'ask_risky' ? (
                <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <ShieldOff className="w-3.5 h-3.5" aria-hidden="true" />
              )}
            </button>
          )}
          {messages.length > 0 && (
            <button
              type="button"
              onClick={onClearChat}
              disabled={running}
              aria-label="Clear conversation"
              className="inline-flex items-center gap-1 text-xs text-[#64748B] hover:text-[#0F172A] cursor-pointer disabled:opacity-50 ml-0.5"
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        {messages.length === 0 && !running && (
          <div className="space-y-4 pt-2">
            <div>
              <h1 className="font-display text-lg font-bold text-[#0F172A]">
                What should I build?
              </h1>
              <p className="mt-1 text-xs leading-relaxed text-[#475569]">
                I pick the best stack for your goal, edit code atomically, verify builds, and inspect what I built live on both desktop and mobile in a real browser. Type <span className="font-mono">@</span> to mention a file.
              </p>
            </div>

            <div className="space-y-2">
              {STARTER_PROMPTS.map((starter) => (
                <button
                  key={starter}
                  type="button"
                  onClick={() => onSend(starter)}
                  className="w-full text-left px-3.5 py-2.5 text-xs font-medium text-[#0F172A] bg-[#F6F7F9] hover:bg-[#EFF6FF] hover:text-[#1D4ED8] border border-[#E2E6EC] hover:border-[#BFDBFE] rounded-lg transition-colors cursor-pointer"
                >
                  {starter}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((msg) => (
          <div key={msg.id} className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-[#475569]">
                {msg.role === 'user' ? 'You' : 'Agent'}
              </span>
              <span className="text-[10px] font-mono tabular-nums text-[#94A3B8]">
                {msg.timestamp}
              </span>
            </div>

            {msg.plan && msg.plan.length > 0 && (
              <PlanChecklistCard steps={msg.plan} defaultExpanded={false} />
            )}

            {msg.toolSteps && msg.toolSteps.length > 0 && (
              <div className="space-y-1.5">
                {msg.toolSteps.map((step) => (
                  <ToolStepCard key={step.id} step={step} />
                ))}
              </div>
            )}

            {msg.changes && msg.changes.length > 0 && (
              <ChangesSummaryCard changes={msg.changes} />
            )}

            <div
              className={`text-sm leading-relaxed break-words rounded-xl px-3.5 py-2.5 ${
                msg.role === 'user'
                  ? 'bg-[#EFF6FF] text-[#0F172A] border border-[#DBEAFE] whitespace-pre-wrap'
                  : msg.error
                    ? 'bg-[#FEF2F2] text-[#B91C1C] border border-[#FECACA] whitespace-pre-wrap'
                    : msg.cancelled
                      ? 'bg-[#F8FAFC] text-[#475569] border border-[#CBD5E1] italic'
                      : 'bg-[#F6F7F9] text-[#0F172A] border border-[#E2E6EC]'
              }`}
            >
              {msg.role === 'assistant' && !msg.error && !msg.cancelled ? (
                <AgentMarkdown content={msg.content} />
              ) : (
                msg.content
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              {msg.hitMaxRounds && !running && (
                <button
                  type="button"
                  onClick={() =>
                    onSend('Continue where you left off and finish the remaining plan steps.')
                  }
                  className="inline-flex items-center gap-1.5 h-7 px-2.5 text-[11px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md transition-colors cursor-pointer"
                >
                  <Play className="w-3 h-3 fill-current" aria-hidden="true" />
                  <span>Continue</span>
                </button>
              )}

              {msg.snapshotId && !msg.snapshotUndone && availableSnapshotIds.has(msg.snapshotId) && (
                <button
                  type="button"
                  onClick={() => void onUndoSnapshot(msg.snapshotId!)}
                  disabled={running || undoingSnapshotId === msg.snapshotId}
                  className="inline-flex items-center gap-1.5 h-7 px-2.5 text-[11px] font-medium text-[#475569] bg-white hover:bg-[#FEF2F2] hover:text-[#B91C1C] border border-[#E2E6EC] hover:border-[#FECACA] rounded-md transition-colors cursor-pointer disabled:opacity-50"
                >
                  <Undo2 className="w-3 h-3" aria-hidden="true" />
                  <span>
                    {undoingSnapshotId === msg.snapshotId ? 'Restoring...' : 'Undo these changes'}
                  </span>
                </button>
              )}
            </div>

            {msg.snapshotUndone && (
              <p className="text-[11px] text-[#64748B]">Changes undone.</p>
            )}

            {msg.sources && msg.sources.some((s) => isSafeHttpUrl(s.url)) && (
              <div className="flex flex-wrap gap-x-3 gap-y-1 pt-0.5">
                {msg.sources
                  .filter((src) => isSafeHttpUrl(src.url))
                  .map((src) => (
                    <a
                      key={src.url}
                      href={src.url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] text-[#1D4ED8] hover:underline"
                    >
                      <ExternalLink className="w-3 h-3" aria-hidden="true" />
                      <span className="truncate max-w-[180px]">{src.title || src.url}</span>
                    </a>
                  ))}
              </div>
            )}
          </div>
        ))}

        {running && (
          <div className="space-y-2">
            <div
              role="status"
              aria-live="polite"
              data-testid="agent-running-indicator"
              className="relative overflow-hidden rounded-xl border border-[#BFDBFE] bg-[#EFF6FF]/75 px-3.5 py-2.5 shadow-[0_0_18px_rgba(29,78,216,0.12)]"
            >
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 bg-gradient-to-r from-transparent via-white/75 to-transparent agent-glow-sweep"
              />
              <div className="relative flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="relative inline-flex items-center justify-center w-4 h-4 shrink-0" aria-hidden="true">
                    <span className="absolute inset-0 rounded-full bg-[#3B82F6]/35 agent-beacon-halo" />
                    <span className="relative w-2 h-2 rounded-full bg-[#1D4ED8] shadow-[0_0_10px_rgba(29,78,216,0.85)] agent-beacon-core" />
                  </span>
                  <span className="text-xs font-medium text-[#1E3A8A] truncate">
                    {getRunningStatusLabel(liveSteps)}
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0 text-xs">
                  {liveSteps.length > 0 && (
                    <>
                      <span className="text-[11px] font-medium text-[#475569] tabular-nums">
                        {liveSteps.length} {liveSteps.length === 1 ? 'step' : 'steps'}
                      </span>
                      <span className="text-[#94A3B8]" aria-hidden="true">·</span>
                    </>
                  )}
                  <time
                    data-testid="agent-elapsed-timer"
                    aria-label="Elapsed time"
                    className="font-mono text-xs font-semibold text-[#1D4ED8] tabular-nums"
                  >
                    {formatElapsedTime(elapsedMs)}
                  </time>
                </div>
              </div>
            </div>
            {livePlan.length > 0 && (
              <PlanChecklistCard steps={livePlan} defaultExpanded={true} />
            )}
            {pendingApproval && (
              <div
                role="alertdialog"
                aria-label="Approve risky command"
                className="border border-[#FCD34D] bg-[#FFFBEB] rounded-lg p-3 space-y-2"
              >
                <div className="flex items-start gap-2">
                  <ShieldCheck className="w-4 h-4 text-[#B45309] shrink-0 mt-0.5" aria-hidden="true" />
                  <div className="min-w-0 space-y-1">
                    <p className="text-xs font-semibold text-[#92400E]">Approval needed</p>
                    <p className="text-[11px] text-[#78350F]">{pendingApproval.reason}</p>
                    <pre className="text-[11px] font-mono bg-white border border-[#FDE68A] rounded px-2 py-1.5 text-[#0F172A] overflow-x-auto">
                      {pendingApproval.command}
                    </pre>
                  </div>
                </div>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={onDenyCommand}
                    className="h-8 px-3 text-xs font-medium text-[#475569] bg-white hover:bg-[#F8FAFC] border border-[#CBD5E1] rounded-md cursor-pointer"
                  >
                    Deny
                  </button>
                  <button
                    type="button"
                    onClick={onApproveCommand}
                    className="h-8 px-3 text-xs font-medium text-white bg-[#B45309] hover:bg-[#92400E] rounded-md cursor-pointer"
                  >
                    Approve &amp; Run
                  </button>
                </div>
              </div>
            )}
            {liveSteps.length > 0 && (
              <div className="space-y-1.5">
                {liveSteps.map((step) => (
                  <ToolStepCard key={step.id} step={step} />
                ))}
              </div>
            )}
          </div>
        )}

        <div ref={bottomRef} />
      </div>

      <form onSubmit={handleSubmit} className="relative p-3 border-t border-[#E2E6EC] bg-white shrink-0">
        {mentionMatch && !running && (
          <div className="absolute left-3 right-3 bottom-full mb-1.5 bg-white border border-[#E2E6EC] rounded-lg shadow-lg overflow-hidden z-20">
            {mentionMatch.candidates.map((filePath) => (
              <button
                key={filePath}
                type="button"
                onClick={() => insertMention(filePath)}
                className="w-full px-3 py-2 text-left text-xs font-mono text-[#0F172A] hover:bg-[#EFF6FF] hover:text-[#1D4ED8] flex items-center gap-2 cursor-pointer"
              >
                <FileCode2 className="w-3.5 h-3.5 text-[#64748B] shrink-0" aria-hidden="true" />
                <span className="truncate">{filePath}</span>
              </button>
            ))}
          </div>
        )}
        <div className="flex items-end gap-2">
          <label htmlFor="agent-prompt" className="sr-only">
            Tell the agent what to build or change
          </label>
          <textarea
            ref={textareaRef}
            id="agent-prompt"
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={running}
            placeholder="Describe what to build, or type @ to attach a file..."
            className="flex-1 resize-none px-3 py-2 text-sm bg-[#F6F7F9] border border-[#CBD2DC] rounded-lg text-[#0F172A] placeholder:text-[#64748B] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] focus-visible:bg-white disabled:opacity-60"
          />
          {running ? (
            <button
              type="button"
              onClick={onStop}
              aria-label="Stop running agent"
              className="inline-flex items-center justify-center gap-1.5 min-h-[44px] min-w-[44px] px-3 text-xs font-medium text-white bg-[#B91C1C] hover:bg-[#991B1B] rounded-lg transition-colors cursor-pointer shrink-0"
            >
              <Square className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
              <span className="hidden sm:inline">Stop</span>
            </button>
          ) : (
            <button
              type="submit"
              disabled={!input.trim()}
              aria-label="Send instruction"
              className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] px-3.5 text-sm font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors cursor-pointer disabled:opacity-50 shrink-0"
            >
              <Send className="w-4 h-4" aria-hidden="true" />
            </button>
          )}
        </div>
      </form>
    </section>
  );
}
