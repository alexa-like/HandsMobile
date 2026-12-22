export type WorkspaceTab = 'preview' | 'code' | 'terminal' | 'search';
export type MobilePane = 'chat' | 'files' | 'workspace';

export interface ProjectSummary {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  fileCount: number;
}

export interface WorkspaceFileEntry {
  path: string;
  size: number;
  updatedAt: string;
}

export interface BrowserScreenshotInfo {
  viewport: 'desktop' | 'mobile';
  width: number;
  height: number;
  url: string;
  hasHorizontalOverflow?: boolean;
  issueCount?: number;
}

export interface AgentToolStep {
  id: string;
  name: string;
  args: Record<string, unknown>;
  result?: string;
  status: 'running' | 'done' | 'error';
  durationMs?: number;
  screenshots?: BrowserScreenshotInfo[];
}

export interface WebSource {
  url: string;
  title?: string;
}

export interface AgentPlanItem {
  title: string;
  status: 'pending' | 'in_progress' | 'done' | 'failed';
}

export type AutonomyMode = 'ask_risky' | 'full_auto';

export interface AgentFileChange {
  path: string;
  action: 'created' | 'modified' | 'deleted' | 'moved';
  added: number;
  removed: number;
  newPath?: string;
  preview?: string;
}

export interface PendingCommandApproval {
  id: string;
  command: string;
  reason: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  plan?: AgentPlanItem[];
  changes?: AgentFileChange[];
  toolSteps?: AgentToolStep[];
  sources?: WebSource[];
  timestamp: string;
  error?: boolean;
  cancelled?: boolean;
  hitMaxRounds?: boolean;
  snapshotId?: string;
  snapshotUndone?: boolean;
  modelUsed?: string;
}

export interface PreviewErrorEvent {
  id: string;
  message: string;
  source?: string;
  line?: number;
  column?: number;
  timestamp: string;
}

export interface TerminalEntry {
  id: string;
  command: string;
  stdout: string;
  stderr: string;
  exitCode: number;
  timestamp: string;
  source: 'agent' | 'user';
}
