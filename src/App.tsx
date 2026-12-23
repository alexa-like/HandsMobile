import JSZip from 'jszip';
import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { AgentChatPane } from './components/AgentChatPane';
import { AgentHeader } from './components/AgentHeader';
import { CloudSyncModal } from './components/CloudSyncModal';
import { useFirebaseAuth } from './components/FirebaseProvider';
import { FileSidebar } from './components/FileSidebar';
import { OpenHandsConnection, OpenHandsModal } from './components/OpenHandsModal';
import { SettingsModal, type SettingsTab } from './components/SettingsModal';
import { WorkspacePane } from './components/WorkspacePane';
import {
  pullProjectFromCloud,
  pushProjectDeltaToCloud,
  type CloudProjectRecord,
} from './lib/cloudSync';
import { formatBytesCompact, shouldSyncFile } from './lib/cloudSyncHelpers';
import {
  type ApkUpdateProgressEvent,
  AppSettings,
  type InstalledAppIdentity,
  UpdateCheckResult,
  evaluateGithubReleases,
  formatBytes,
  getBakedGithubRepo,
  getDefaultBackendUrl,
  getInstalledAppIdentity,
  getNativeApkUpdater,
  loadAppSettings,
  resolveApiUrl,
  saveAppSettings,
  subscribeApkUpdateProgress,
  type GithubReleaseRecord,
} from './lib/appConfig';
import {
  isNativeCapacitorEnvironment,
  probeBackendConnection,
} from './lib/backendConnection';
import {
  type LocalShellStatus,
  getLocalShellStatus,
  localShellCancelExec,
  localShellCaptureSnapshot,
  localShellCreateProject,
  localShellDeleteFile,
  localShellDeleteProject,
  localShellExec,
  localShellListFiles,
  localShellListProjects,
  localShellListSnapshots,
  localShellReadFile,
  localShellRenameProject,
  localShellRestoreSnapshot,
  localShellStartPreviewServer,
  localShellWriteBinaryFile,
  localShellWriteFile,
  runLocalShellAgentTurn,
  subscribeLocalShellExecOutput,
} from './lib/localShellClient';
import {
  ProotConnection,
  prootDeleteFile,
  prootExec,
  prootListFiles,
  prootReadFile,
  prootWriteFile,
  runProotAgentTurn,
} from './lib/prootClient';
import type {
  NormalizedOpenHandsConversation,
  NormalizedOpenHandsEvent,
} from './lib/openhandsProxy';
import {
  AgentFileChange,
  AgentPlanItem,
  AgentToolStep,
  AutonomyMode,
  ChatMessage,
  MobilePane,
  PendingCommandApproval,
  PreviewErrorEvent,
  ProjectSummary,
  TerminalEntry,
  WebSource,
  WorkspaceFileEntry,
  WorkspaceTab,
} from './types/agent';

const CHAT_STORAGE_KEY = 'handsmobile:chat-history:v1';
const TERMINAL_STORAGE_KEY = 'handsmobile:terminal-history:v1';

function loadStoredRecord<T>(key: string): Record<string, T[]> {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, T[]>)
      : {};
  } catch {
    return {};
  }
}

function saveStoredRecord<T>(key: string, record: Record<string, T[]>, maxPerProject = 50): void {
  try {
    const trimmed: Record<string, T[]> = {};
    for (const [k, list] of Object.entries(record)) {
      trimmed[k] = list.slice(-maxPerProject);
    }
    window.localStorage.setItem(key, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota or restricted mode errors
  }
}

function isRasterImageFile(filePath: string): boolean {
  return /\.(png|jpe?g|gif|webp|ico|bmp)$/i.test(filePath);
}

function nowLabel(): string {
  return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function makeId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function mapOpenHandsEventsToChatAndTerminal(events: NormalizedOpenHandsEvent[]): {
  messages: ChatMessage[];
  terminal: TerminalEntry[];
} {
  const messages: ChatMessage[] = [];
  const terminal: TerminalEntry[] = [];
  let pendingTools: AgentToolStep[] = [];

  for (const evt of events) {
    const time = evt.timestamp
      ? new Date(evt.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : nowLabel();

    if (evt.command || evt.stdout) {
      terminal.push({
        id: evt.id,
        command: evt.command ?? evt.kind,
        stdout: evt.stdout ?? '',
        stderr: evt.stderr ?? '',
        exitCode: evt.exitCode ?? 0,
        timestamp: time,
        source: 'agent',
      });
    }

    if (evt.source === 'user') {
      if (pendingTools.length > 0) {
        messages.push({
          id: `${evt.id}-tools`,
          role: 'assistant',
          content: 'Completed actions.',
          toolSteps: pendingTools,
          timestamp: time,
        });
        pendingTools = [];
      }
      messages.push({
        id: evt.id,
        role: 'user',
        content: evt.message,
        timestamp: time,
      });
    } else if (evt.source === 'tool') {
      pendingTools.push({
        id: evt.id,
        name: evt.kind,
        args: {
          ...(evt.path ? { path: evt.path } : {}),
          ...(evt.command ? { command: evt.command } : {}),
        },
        result: evt.stdout ?? evt.message,
        status: evt.exitCode && evt.exitCode !== 0 ? 'error' : 'done',
      });
    } else if (evt.source === 'agent') {
      messages.push({
        id: evt.id,
        role: 'assistant',
        content: evt.message,
        toolSteps: pendingTools.length > 0 ? pendingTools : undefined,
        timestamp: time,
      });
      pendingTools = [];
    }
  }

  if (pendingTools.length > 0) {
    messages.push({
      id: 'pending-openhands-tools',
      role: 'assistant',
      content: 'OpenHands executed the steps above.',
      toolSteps: pendingTools,
      timestamp: nowLabel(),
    });
  }

  return { messages, terminal };
}

export default function App() {
  const [openHands, setOpenHands] = useState<OpenHandsConnection | null>(null);
  const [showOpenHandsModal, setShowOpenHandsModal] = useState(false);

  const [appSettings, setAppSettings] = useState<AppSettings>(() => loadAppSettings());
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>('updates');
  const [localShellStatus, setLocalShellStatus] = useState<LocalShellStatus | null>(null);
  const [localShellActive, setLocalShellActive] = useState(false);
  const [prootConnection, setProotConnection] = useState<ProotConnection | null>(null);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
  const [apkUpdateProgress, setApkUpdateProgress] = useState<ApkUpdateProgressEvent | null>(null);
  const [startingApkUpdate, setStartingApkUpdate] = useState(false);
  const [updateBannerDismissed, setUpdateBannerDismissed] = useState(false);
  const [installedIdentity, setInstalledIdentity] = useState<InstalledAppIdentity | null>(null);

  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [activeProjectId, setActiveProjectId] = useState('');
  const [files, setFiles] = useState<WorkspaceFileEntry[]>([]);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [editorContent, setEditorContent] = useState('');
  const [savedContent, setSavedContent] = useState('');
  const [savingFile, setSavingFile] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  const [workspaceTab, setWorkspaceTab] = useState<WorkspaceTab>('preview');
  const [mobilePane, setMobilePane] = useState<MobilePane>('chat');
  const [previewVersion, setPreviewVersion] = useState(1);

  const [messagesByProject, setMessagesByProject] = useState<Record<string, ChatMessage[]>>(() =>
    loadStoredRecord<ChatMessage>(CHAT_STORAGE_KEY)
  );
  const [terminalByProject, setTerminalByProject] = useState<Record<string, TerminalEntry[]>>(() =>
    loadStoredRecord<TerminalEntry>(TERMINAL_STORAGE_KEY)
  );
  const [agentRunning, setAgentRunning] = useState(false);
  const [liveSteps, setLiveSteps] = useState<AgentToolStep[]>([]);
  const [livePlan, setLivePlan] = useState<AgentPlanItem[]>([]);
  const [reasoningMode, setReasoningMode] = useState<'auto' | 'fast' | 'deep'>('auto');
  const [autonomyMode, setAutonomyMode] = useState<AutonomyMode>(() => {
    try {
      return window.localStorage.getItem('handsmobile.autonomyMode') === 'full_auto'
        ? 'full_auto'
        : 'ask_risky';
    } catch {
      return 'ask_risky';
    }
  });
  const [pendingApproval, setPendingApproval] = useState<PendingCommandApproval | null>(null);
  const approvalResolverRef = useRef<((approved: boolean) => void) | null>(null);
  const [runningCommand, setRunningCommand] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [uploadingFiles, setUploadingFiles] = useState(false);

  const [previewErrors, setPreviewErrors] = useState<PreviewErrorEvent[]>([]);
  const [localPreviewUrl, setLocalPreviewUrl] = useState<string | null>(null);
  const [streamingTerminal, setStreamingTerminal] = useState<{
    runId: string;
    command: string;
    lines: Array<{ stream: 'stdout' | 'stderr'; text: string }>;
  } | null>(null);
  const activeExecRunIdRef = useRef<string | null>(null);
  const [snapshotIdsByProject, setSnapshotIdsByProject] = useState<Record<string, string[]>>({});
  const [undoingSnapshotId, setUndoingSnapshotId] = useState<string | null>(null);
  const agentAbortRef = useRef<AbortController | null>(null);

  const { user: cloudUser } = useFirebaseAuth();
  const [showCloudModal, setShowCloudModal] = useState(false);
  const [cloudSyncing, setCloudSyncing] = useState(false);
  const [lastCloudSyncSummary, setLastCloudSyncSummary] = useState<string | null>(null);
  const [autoCloudSync, setAutoCloudSync] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('handsmobile.autoCloudSync') !== 'false';
    } catch {
      return true;
    }
  });
  const wasAgentRunningRef = useRef(false);

  const [showNewProjectModal, setShowNewProjectModal] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [showRenameModal, setShowRenameModal] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 3200);
  }, []);

  const loadFiles = useCallback(
    async (projectId: string) => {
      if (localShellActive) {
        try {
          const list = await localShellListFiles(projectId || undefined);
          setFiles(list);
        } catch {
          showToast('Unable to list files from Phone Linux workspace.');
        }
        return;
      }
      if (prootConnection) {
        try {
          const list = await prootListFiles(prootConnection);
          setFiles(list);
        } catch {
          showToast('Unable to list files from Ubuntu PRoot.');
        }
        return;
      }
      if (!projectId) return;
      if (openHands) {
        const res = await fetch(resolveApiUrl('/api/openhands/conversations/files', appSettings.backendUrl), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...openHands, conversationId: projectId }),
        });
        if (!res.ok) return;
        const data = (await res.json()) as { files: WorkspaceFileEntry[] };
        setFiles(data.files ?? []);
        return;
      }
      const isNativeWithoutBackend = Boolean(getNativeApkUpdater()) && !appSettings.backendUrl;
      if (isNativeWithoutBackend) return;
      const res = await fetch(
        resolveApiUrl(`/api/projects/${encodeURIComponent(projectId)}/files`, appSettings.backendUrl)
      );
      if (!res.ok || !res.headers.get('content-type')?.includes('application/json')) return;
      const data = (await res.json()) as { files: WorkspaceFileEntry[] };
      setFiles(data.files ?? []);
    },
    [localShellActive, openHands, prootConnection, appSettings.backendUrl, showToast]
  );

  const loadFileContent = useCallback(
    async (projectId: string, filePath: string) => {
      if (localShellActive) {
        try {
          if (isRasterImageFile(filePath)) {
            setSelectedPath(filePath);
            setEditorContent('');
            setSavedContent('');
            return;
          }
          const data = await localShellReadFile(filePath, projectId || undefined);
          setSelectedPath(data.path);
          setEditorContent(data.content);
          setSavedContent(data.content);
        } catch {
          showToast('Unable to read file from Phone Linux workspace.');
        }
        return;
      }
      if (prootConnection) {
        try {
          const data = await prootReadFile(prootConnection, filePath);
          setSelectedPath(data.path);
          setEditorContent(data.content);
          setSavedContent(data.content);
        } catch {
          showToast('Unable to read file from Ubuntu PRoot.');
        }
        return;
      }
      if (openHands) {
        const res = await fetch(resolveApiUrl('/api/openhands/conversations/file', appSettings.backendUrl), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...openHands, conversationId: projectId, path: filePath }),
        });
        if (!res.ok) {
          showToast('Unable to read file from OpenHands.');
          return;
        }
        const data = (await res.json()) as { path: string; content: string };
        setSelectedPath(data.path);
        setEditorContent(data.content);
        setSavedContent(data.content);
        return;
      }
      if (isRasterImageFile(filePath)) {
        setSelectedPath(filePath);
        setEditorContent('');
        setSavedContent('');
        return;
      }
      const res = await fetch(
        resolveApiUrl(
          `/api/projects/${encodeURIComponent(projectId)}/file?path=${encodeURIComponent(filePath)}`,
          appSettings.backendUrl
        )
      );
      if (!res.ok) {
        setSelectedPath(null);
        setEditorContent('');
        setSavedContent('');
        return;
      }
      const data = (await res.json()) as { path: string; content: string };
      setSelectedPath(data.path);
      setEditorContent(data.content);
      setSavedContent(data.content);
    },
    [localShellActive, openHands, prootConnection, appSettings.backendUrl, showToast]
  );

  const loadSnapshots = useCallback(
    async (projectId: string) => {
      if (!projectId || openHands) return;
      if (localShellActive) {
        const ids = await localShellListSnapshots(projectId);
        setSnapshotIdsByProject((prev) => ({ ...prev, [projectId]: ids }));
        return;
      }
      const res = await fetch(
        resolveApiUrl(`/api/projects/${encodeURIComponent(projectId)}/snapshots`, appSettings.backendUrl)
      );
      if (!res.ok) return;
      const data = (await res.json()) as { snapshots?: Array<{ id: string }> };
      setSnapshotIdsByProject((prev) => ({
        ...prev,
        [projectId]: (data.snapshots ?? []).map((s) => s.id),
      }));
    },
    [localShellActive, openHands, appSettings.backendUrl]
  );

  const loadOpenHandsEvents = useCallback(
    async (conn: OpenHandsConnection, conversationId: string) => {
      const res = await fetch(
        resolveApiUrl('/api/openhands/conversations/events', appSettings.backendUrl),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...conn, conversationId }),
        }
      );
      if (!res.ok) return;
      const data = (await res.json()) as { events: NormalizedOpenHandsEvent[] };
      const mapped = mapOpenHandsEventsToChatAndTerminal(data.events ?? []);
      setMessagesByProject((prev) => ({ ...prev, [conversationId]: mapped.messages }));
      setTerminalByProject((prev) => ({ ...prev, [conversationId]: mapped.terminal }));
    },
    [appSettings.backendUrl]
  );

  const loadProjects = useCallback(
    async (connOverride?: OpenHandsConnection | null, backendOverride?: string) => {
      const activeConn = connOverride !== undefined ? connOverride : openHands;
      const activeBackend = backendOverride !== undefined ? backendOverride : appSettings.backendUrl;
      if (activeConn) {
        const res = await fetch(resolveApiUrl('/api/openhands/conversations/list', activeBackend), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(activeConn),
        });
        if (!res.ok) {
          showToast('Could not list OpenHands sessions.');
          return;
        }
        const data = (await res.json()) as { conversations: NormalizedOpenHandsConversation[] };
        const mapped: ProjectSummary[] = (data.conversations ?? []).map((c) => ({
          id: c.id,
          name: c.title,
          createdAt: c.updatedAt,
          updatedAt: c.updatedAt,
          fileCount: 0,
        }));
        setProjects(mapped);
        const firstId = mapped[0]?.id ?? '';
        setActiveProjectId(firstId);
        if (firstId) {
          await loadOpenHandsEvents(activeConn, firstId);
        }
        return;
      }

      if (getNativeApkUpdater() && !activeBackend) {
        return;
      }

      const res = await fetch(resolveApiUrl('/api/projects', activeBackend));
      if (!res.ok || !res.headers.get('content-type')?.includes('application/json')) return;
      const data = (await res.json()) as { projects: ProjectSummary[] };
      const list = data.projects ?? [];
      setProjects(list);
      const firstId = list[0]?.id ?? '';
      setActiveProjectId(firstId);
      if (firstId) {
        await loadFiles(firstId);
      }
    },
    [openHands, appSettings.backendUrl, loadOpenHandsEvents, loadFiles, showToast]
  );

  useEffect(() => {
    void loadProjects(null);
    void getInstalledAppIdentity().then(setInstalledIdentity);
    void getLocalShellStatus().then(async (status) => {
      setLocalShellStatus(status);
      if (status.isNative && status.ready) {
        setLocalShellActive(true);
        setWorkspaceTab('preview');
        try {
          const list = await localShellListProjects();
          if (list.length > 0) {
            setProjects(list);
            setActiveProjectId(list[0].id);
            const server = await localShellStartPreviewServer(list[0].id);
            if (server?.url) setLocalPreviewUrl(server.url);
            const filesList = await localShellListFiles(list[0].id);
            setFiles(filesList);
          } else {
            const filesList = await localShellListFiles();
            setFiles(filesList);
          }
        } catch {
          void localShellListFiles().then(setFiles).catch(() => {});
        }
      }
    });
    // Initial boot load
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!localShellActive) {
      setLocalPreviewUrl(null);
      return;
    }
    let cancelled = false;
    void localShellStartPreviewServer(activeProjectId || undefined)
      .then((info) => {
        if (!cancelled && info?.url) {
          setLocalPreviewUrl(info.url);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [localShellActive, activeProjectId]);

  useEffect(() => {
    let cleanup: (() => Promise<void> | void) | undefined;
    void subscribeLocalShellExecOutput((evt) => {
      setStreamingTerminal((prev) => {
        if (!prev || prev.runId !== evt.runId) return prev;
        return {
          ...prev,
          lines: [...prev.lines.slice(-200), { stream: evt.stream, text: evt.chunk }],
        };
      });
    }).then((unsub) => {
      cleanup = unsub;
    });
    return () => {
      if (cleanup) void cleanup();
    };
  }, []);

  useEffect(() => {
    let cleanup: (() => Promise<void> | void) | undefined;
    void subscribeApkUpdateProgress((evt) => {
      setApkUpdateProgress(evt);
      setUpdateBannerDismissed(false);
      if (evt.stage === 'installing') {
        showToast('Update verified — confirm the Android installer prompt.');
      } else if (evt.stage === 'cancelled') {
        showToast('Update download cancelled.');
      }
    }).then((unsub) => {
      cleanup = unsub;
    });
    return () => {
      if (cleanup) void cleanup();
    };
  }, [showToast]);

  // Non-blocking backend handshake: automatically connects APK to hosted backend,
  // adapts to backend protocol/runtimeConfig changes without rebuilding the APK,
  // and stays backward-compatible with older websites.
  useEffect(() => {
    let cancelled = false;

    async function syncBackendHandshake() {
      const isNative = isNativeCapacitorEnvironment();
      const probe = await probeBackendConnection({
        configuredBackendUrl: appSettings.backendUrl,
        bakedBackendUrl: getDefaultBackendUrl(),
        isNative,
      });
      if (cancelled || !probe.reachable || !probe.status) return;

      const recommended = probe.status.runtimeConfig.recommendedBackendUrl;
      if (isNative) {
        const nextUrl =
          recommended && !appSettings.backendUrl.trim()
            ? recommended
            : probe.usedFallbackOrigin && probe.resolvedBackendUrl
              ? probe.resolvedBackendUrl
              : '';
        if (nextUrl && nextUrl !== appSettings.backendUrl) {
          setAppSettings((prev) => {
            if (prev.backendUrl.trim() && !probe.usedFallbackOrigin) return prev;
            const updated = { ...prev, backendUrl: nextUrl };
            saveAppSettings(updated);
            return updated;
          });
        }
      }
    }

    void syncBackendHandshake();
    return () => {
      cancelled = true;
    };
    // Run on launch and whenever explicit backendUrl setting changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appSettings.backendUrl]);

  // Optional silent auto-check for new APK builds on launch
  useEffect(() => {
    if (!appSettings.autoCheckUpdates) return;
    let cancelled = false;

    async function checkBuilds() {
      const currentId = await getInstalledAppIdentity();
      if (!cancelled) {
        setInstalledIdentity(currentId);
      }
      const repo = getBakedGithubRepo() || appSettings.githubRepo;
      const params = new URLSearchParams({
        currentVersion: currentId.version,
        currentBuild: String(currentId.build || 0),
        currentCommit: currentId.commit || '',
      });
      if (repo) params.set('repo', repo);

      try {
        const url = resolveApiUrl(`/api/updates/check?${params.toString()}`, appSettings.backendUrl);
        const res = await fetch(url);
        if (res.ok && res.headers.get('content-type')?.includes('application/json')) {
          const data = (await res.json()) as UpdateCheckResult;
          if (!cancelled && data && typeof data.hasUpdate === 'boolean') {
            setUpdateResult(data);
            if (data.hasUpdate) {
              setUpdateBannerDismissed(false);
            }
            return;
          }
        }
      } catch {
        // Fallback directly to GitHub Releases if repo is baked into APK
      }

      if (repo) {
        try {
          const ghRes = await fetch(
            `https://api.github.com/repos/${repo}/releases?per_page=10`,
            { headers: { Accept: 'application/vnd.github+json' } }
          );
          if (ghRes.ok) {
            const releases = (await ghRes.json()) as GithubReleaseRecord[];
            const evaluated = evaluateGithubReleases({
              repo,
              releases: Array.isArray(releases) ? releases : [],
              currentVersion: currentId.version,
              currentBuild: currentId.build,
              currentCommit: currentId.commit,
            });
            if (!cancelled) {
              setUpdateResult(evaluated);
              if (evaluated.hasUpdate) {
                setUpdateBannerDismissed(false);
              }
            }
          }
        } catch {
          // Ignore offline errors during silent background check
        }
      }
    }

    void checkBuilds();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appSettings.autoCheckUpdates, appSettings.githubRepo, appSettings.backendUrl]);

  // Persist chat & terminal history across browser refreshes (only for local workspace mode)
  useEffect(() => {
    if (!openHands) {
      saveStoredRecord(CHAT_STORAGE_KEY, messagesByProject, 60);
    }
  }, [messagesByProject, openHands]);

  useEffect(() => {
    if (!openHands) {
      saveStoredRecord(TERMINAL_STORAGE_KEY, terminalByProject, 80);
    }
  }, [terminalByProject, openHands]);

  // Listen for runtime error events sent from the sandboxed preview iframe
  useEffect(() => {
    function handlePreviewMessage(event: MessageEvent) {
      if (openHands || !activeProjectId) return;
      const data = event.data as Record<string, unknown> | null;
      if (!data || data.type !== 'handsmobile-preview-error') return;
      if (data.projectId !== activeProjectId) return;
      const message = typeof data.message === 'string' ? data.message.trim().slice(0, 1200) : '';
      if (!message) return;

      const entry: PreviewErrorEvent = {
        id: makeId(),
        message,
        source: typeof data.source === 'string' ? data.source.slice(0, 300) : undefined,
        line: typeof data.line === 'number' && data.line > 0 ? data.line : undefined,
        column: typeof data.column === 'number' && data.column > 0 ? data.column : undefined,
        timestamp: nowLabel(),
      };

      setPreviewErrors((prev) => {
        if (prev.some((e) => e.message === entry.message && e.line === entry.line)) {
          return prev;
        }
        return [...prev.slice(-19), entry];
      });
    }

    window.addEventListener('message', handlePreviewMessage);
    return () => window.removeEventListener('message', handlePreviewMessage);
  }, [activeProjectId, openHands]);

  useEffect(() => {
    setPreviewErrors([]);
  }, [previewVersion, activeProjectId]);

  useEffect(() => {
    if (!activeProjectId) {
      setFiles([]);
      setSelectedPath(null);
      setEditorContent('');
      setSavedContent('');
      return;
    }
    setSelectedPath(null);
    setEditorContent('');
    setSavedContent('');
    void loadFiles(activeProjectId);
    if (openHands) {
      void loadOpenHandsEvents(openHands, activeProjectId);
    } else {
      void loadSnapshots(activeProjectId);
      setPreviewVersion((v) => v + 1);
    }
  }, [activeProjectId, openHands, loadFiles, loadOpenHandsEvents, loadSnapshots]);

  // Poll active OpenHands session events while connected
  useEffect(() => {
    if (!openHands || !activeProjectId) return;
    const timer = setInterval(() => {
      void loadOpenHandsEvents(openHands, activeProjectId);
      void loadFiles(activeProjectId);
    }, 5000);
    return () => clearInterval(timer);
  }, [openHands, activeProjectId, loadOpenHandsEvents, loadFiles]);

  async function handleSelectFile(filePath: string) {
    if (!activeProjectId && !localShellActive && !prootConnection) return;
    await loadFileContent(activeProjectId, filePath);
    setWorkspaceTab('code');
    setMobilePane('workspace');
  }

  async function handleCreateFile(filePath: string) {
    if (localShellActive) {
      const written = await localShellWriteFile(filePath, '', activeProjectId || undefined);
      await loadFiles(activeProjectId);
      await loadFileContent(activeProjectId, written.path);
      setWorkspaceTab('code');
      setPreviewVersion((v) => v + 1);
      return;
    }
    if (prootConnection) {
      const written = await prootWriteFile(prootConnection, filePath, '');
      await loadFiles(activeProjectId);
      await loadFileContent(activeProjectId, written.path);
      setWorkspaceTab('code');
      return;
    }
    if (openHands) {
      showToast('Ask the OpenHands agent to create files in its container.');
      return;
    }
    if (!activeProjectId) return;
    const res = await fetch(
      resolveApiUrl(`/api/projects/${encodeURIComponent(activeProjectId)}/file`, appSettings.backendUrl),
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: filePath, content: '' }),
      }
    );
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Failed to create file.');
    }
    await loadFiles(activeProjectId);
    await loadFileContent(activeProjectId, data.path);
    setWorkspaceTab('code');
    setPreviewVersion((v) => v + 1);
  }

  async function handleSaveFile() {
    if (localShellActive && selectedPath) {
      setSavingFile(true);
      try {
        await localShellWriteFile(selectedPath, editorContent, activeProjectId || undefined);
        setSavedContent(editorContent);
        setSavedNotice(true);
        setTimeout(() => setSavedNotice(false), 1800);
        await loadFiles(activeProjectId);
        setPreviewVersion((v) => v + 1);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Failed to save file.');
      } finally {
        setSavingFile(false);
      }
      return;
    }
    if (prootConnection && selectedPath) {
      setSavingFile(true);
      try {
        await prootWriteFile(prootConnection, selectedPath, editorContent);
        setSavedContent(editorContent);
        setSavedNotice(true);
        setTimeout(() => setSavedNotice(false), 1800);
        await loadFiles(activeProjectId);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Failed to save file.');
      } finally {
        setSavingFile(false);
      }
      return;
    }
    if (openHands) {
      showToast('File edits in OpenHands mode are performed via the agent prompt.');
      return;
    }
    if (!activeProjectId || !selectedPath) return;
    setSavingFile(true);
    try {
      const res = await fetch(
        resolveApiUrl(`/api/projects/${encodeURIComponent(activeProjectId)}/file`, appSettings.backendUrl),
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: selectedPath, content: editorContent }),
        }
      );
      if (!res.ok) {
        const data = await res.json();
        showToast(data.error || 'Failed to save file.');
        return;
      }
      setSavedContent(editorContent);
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 1800);
      await loadFiles(activeProjectId);
      setPreviewVersion((v) => v + 1);
    } finally {
      setSavingFile(false);
    }
  }

  async function handleDeleteFile(filePath: string) {
    if (localShellActive) {
      try {
        await localShellDeleteFile(filePath, activeProjectId || undefined);
        if (selectedPath === filePath) {
          setSelectedPath(null);
          setEditorContent('');
          setSavedContent('');
        }
        await loadFiles(activeProjectId);
        setPreviewVersion((v) => v + 1);
        showToast(`Deleted ${filePath}`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Failed to delete file.');
      }
      return;
    }
    if (prootConnection) {
      try {
        await prootDeleteFile(prootConnection, filePath);
        if (selectedPath === filePath) {
          setSelectedPath(null);
          setEditorContent('');
          setSavedContent('');
        }
        await loadFiles(activeProjectId);
        showToast(`Deleted ${filePath}`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Failed to delete file.');
      }
      return;
    }
    if (openHands) {
      void handleSendPrompt(`Delete the file ${filePath} from the workspace.`);
      return;
    }
    if (!activeProjectId) return;
    const res = await fetch(
      resolveApiUrl(
        `/api/projects/${encodeURIComponent(activeProjectId)}/file?path=${encodeURIComponent(filePath)}`,
        appSettings.backendUrl
      ),
      { method: 'DELETE' }
    );
    if (!res.ok) {
      const data = await res.json();
      showToast(data.error || 'Failed to delete file.');
      return;
    }
    if (selectedPath === filePath) {
      setSelectedPath(null);
      setEditorContent('');
      setSavedContent('');
    }
    await loadFiles(activeProjectId);
    setPreviewVersion((v) => v + 1);
    showToast(`Deleted ${filePath}`);
  }

  async function handleUploadFiles(fileList: FileList) {
    if (openHands) {
      showToast('File upload is only available in built-in workspace mode.');
      return;
    }
    if (!activeProjectId) return;
    const selected = Array.from(fileList).slice(0, 20);
    if (selected.length === 0) return;

    setUploadingFiles(true);
    try {
      const payload: Array<{ path: string; contentBase64: string }> = [];
      for (const file of selected) {
        if (file.size > 5 * 1024 * 1024) {
          showToast(`${file.name} exceeds the 5 MB upload limit.`);
          return;
        }
        const buffer = await file.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        let binary = '';
        for (let i = 0; i < bytes.byteLength; i += 0x8000) {
          binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        }
        const isImg = isRasterImageFile(file.name);
        const safeName = file.name.replace(/[/\\]+/g, '_');
        payload.push({
          path: isImg ? `assets/${safeName}` : safeName,
          contentBase64: btoa(binary),
        });
      }

      if (localShellActive) {
        for (const item of payload) {
          await localShellWriteBinaryFile(item.path, item.contentBase64, activeProjectId || undefined);
        }
        await loadFiles(activeProjectId);
        setPreviewVersion((v) => v + 1);
        showToast(`Uploaded ${payload.length} file${payload.length === 1 ? '' : 's'} to Phone Linux`);
        return;
      }

      const res = await fetch(
        resolveApiUrl(`/api/projects/${encodeURIComponent(activeProjectId)}/upload`, appSettings.backendUrl),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ files: payload }),
        }
      );
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || 'Upload failed.');
        return;
      }
      await loadFiles(activeProjectId);
      setPreviewVersion((v) => v + 1);
      showToast(`Uploaded ${payload.length} file${payload.length === 1 ? '' : 's'}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to upload files.');
    } finally {
      setUploadingFiles(false);
    }
  }

  async function handleCancelCommand() {
    const runId = activeExecRunIdRef.current;
    if (runId && localShellActive) {
      await localShellCancelExec(runId).catch(() => {});
      showToast('Stopping command...');
    }
  }

  async function handleRunCommand(command: string) {
    if (localShellActive) {
      const targetKey = activeProjectId || 'starter-app';
      const runId = makeId();
      activeExecRunIdRef.current = runId;
      setRunningCommand(true);
      setStreamingTerminal({ runId, command, lines: [] });
      try {
        const result = await localShellExec(command, undefined, {
          projectId: activeProjectId || undefined,
          runId,
        });
        const entry: TerminalEntry = {
          id: makeId(),
          command,
          stdout: result.stdout,
          stderr: result.stderr,
          exitCode: result.exitCode,
          timestamp: nowLabel(),
          source: 'user',
        };
        setTerminalByProject((prev) => ({
          ...prev,
          [targetKey]: [...(prev[targetKey] ?? []), entry],
        }));
        await loadFiles(activeProjectId);
        setPreviewVersion((v) => v + 1);
      } catch (err) {
        const entry: TerminalEntry = {
          id: makeId(),
          command,
          stdout: '',
          stderr: err instanceof Error ? err.message : 'Phone Linux command failed.',
          exitCode: 1,
          timestamp: nowLabel(),
          source: 'user',
        };
        setTerminalByProject((prev) => ({
          ...prev,
          [targetKey]: [...(prev[targetKey] ?? []), entry],
        }));
      } finally {
        activeExecRunIdRef.current = null;
        setStreamingTerminal(null);
        setRunningCommand(false);
      }
      return;
    }
    if (prootConnection) {
      const targetKey = activeProjectId || 'proot';
      setRunningCommand(true);
      try {
        const result = await prootExec(prootConnection, command);
        const entry: TerminalEntry = {
          id: makeId(),
          command,
          stdout: result.stdout,
          stderr: result.stderr,
          exitCode: result.exitCode,
          timestamp: nowLabel(),
          source: 'user',
        };
        setTerminalByProject((prev) => ({
          ...prev,
          [targetKey]: [...(prev[targetKey] ?? []), entry],
        }));
        await loadFiles(activeProjectId);
      } finally {
        setRunningCommand(false);
      }
      return;
    }
    if (openHands) {
      void handleSendPrompt(`Run this command in the terminal and share the output: ${command}`);
      return;
    }
    if (!activeProjectId) return;
    setRunningCommand(true);
    try {
      const res = await fetch(
        resolveApiUrl(`/api/projects/${encodeURIComponent(activeProjectId)}/terminal`, appSettings.backendUrl),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ command }),
        }
      );
      const data = await res.json();
      const entry: TerminalEntry = {
        id: makeId(),
        command,
        stdout: data.stdout ?? '',
        stderr: data.stderr ?? (data.error || ''),
        exitCode: typeof data.exitCode === 'number' ? data.exitCode : res.ok ? 0 : 1,
        timestamp: nowLabel(),
        source: 'user',
      };
      setTerminalByProject((prev) => ({
        ...prev,
        [activeProjectId]: [...(prev[activeProjectId] ?? []), entry],
      }));
      await loadFiles(activeProjectId);
      setPreviewVersion((v) => v + 1);
    } finally {
      setRunningCommand(false);
    }
  }

  async function handleCreateProject(e: FormEvent) {
    e.preventDefault();
    const name = newProjectName.trim() || 'New App';

    if (openHands) {
      const res = await fetch(
        resolveApiUrl('/api/openhands/conversations', appSettings.backendUrl),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...openHands, initialMessage: name }),
        }
      );
      if (!res.ok) {
        showToast('Failed to start OpenHands session.');
        return;
      }
      const data = (await res.json()) as { conversation?: NormalizedOpenHandsConversation };
      if (data.conversation) {
        const summary: ProjectSummary = {
          id: data.conversation.id,
          name: data.conversation.title,
          createdAt: data.conversation.updatedAt,
          updatedAt: data.conversation.updatedAt,
          fileCount: 0,
        };
        setProjects((prev) => [summary, ...prev]);
        setActiveProjectId(summary.id);
      }
      setNewProjectName('');
      setShowNewProjectModal(false);
      showToast('Started new OpenHands session');
      return;
    }

    if (localShellActive) {
      try {
        const created = await localShellCreateProject(name);
        setProjects((prev) => [created, ...prev]);
        setActiveProjectId(created.id);
        setNewProjectName('');
        setShowNewProjectModal(false);
        setWorkspaceTab('preview');
        showToast(`Created ${created.name}`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Unable to create Phone Linux project.');
      }
      return;
    }

    const res = await fetch(resolveApiUrl('/api/projects', appSettings.backendUrl), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    if (!res.ok) {
      showToast('Unable to create project.');
      return;
    }
    const data = (await res.json()) as { project: ProjectSummary };
    setProjects((prev) => [data.project, ...prev]);
    setActiveProjectId(data.project.id);
    setNewProjectName('');
    setShowNewProjectModal(false);
    setWorkspaceTab('preview');
    showToast(`Created ${data.project.name}`);
  }

  async function handleRenameProject(e: FormEvent) {
    e.preventDefault();
    if (!activeProjectId || openHands) return;
    const trimmed = renameValue.trim();
    if (!trimmed) return;

    if (localShellActive) {
      try {
        const renamed = await localShellRenameProject(activeProjectId, trimmed);
        setProjects((prev) => prev.map((p) => (p.id === renamed.id ? renamed : p)));
        setShowRenameModal(false);
        showToast(`Renamed to ${renamed.name}`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Unable to rename project.');
      }
      return;
    }

    const res = await fetch(
      resolveApiUrl(`/api/projects/${encodeURIComponent(activeProjectId)}`, appSettings.backendUrl),
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: trimmed }),
      }
    );
    const data = (await res.json()) as { project?: ProjectSummary; error?: string };
    if (!res.ok || !data.project) {
      showToast(data.error || 'Unable to rename project.');
      return;
    }
    setProjects((prev) => prev.map((p) => (p.id === data.project!.id ? data.project! : p)));
    setShowRenameModal(false);
    showToast(`Renamed to ${data.project.name}`);
  }

  async function handleConfirmDeleteProject() {
    if (!activeProjectId || openHands || projects.length <= 1) return;
    const deletedId = activeProjectId;
    const deletedName = projects.find((p) => p.id === deletedId)?.name || 'project';
    if (localShellActive) {
      try {
        await localShellDeleteProject(deletedId);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Unable to delete project.');
        return;
      }
    } else {
      const res = await fetch(
        resolveApiUrl(`/api/projects/${encodeURIComponent(deletedId)}`, appSettings.backendUrl),
        { method: 'DELETE' }
      );
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        showToast(data.error || 'Unable to delete project.');
        return;
      }
    }
    const remaining = projects.filter((p) => p.id !== deletedId);
    setProjects(remaining);
    setMessagesByProject((prev) => {
      const next = { ...prev };
      delete next[deletedId];
      return next;
    });
    setTerminalByProject((prev) => {
      const next = { ...prev };
      delete next[deletedId];
      return next;
    });
    setSelectedPath(null);
    setEditorContent('');
    setSavedContent('');
    setPreviewErrors([]);
    setActiveProjectId(remaining[0]?.id ?? '');
    setShowDeleteModal(false);
    showToast(`Deleted ${deletedName}`);
  }

  async function handleDownloadZip() {
    if (!activeProjectId && !localShellActive && !prootConnection) return;
    setDownloading(true);
    try {
      const zip = new JSZip();
      const project = projects.find((p) => p.id === activeProjectId);
      const slug = localShellActive
        ? 'phone-linux-workspace'
        : (project?.name || activeProjectId)
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '') || 'project';

      for (const file of files) {
        if (localShellActive) {
          try {
            const data = await localShellReadFile(file.path, activeProjectId || undefined);
            zip.file(`${slug}/${file.path}`, data.content);
          } catch {
            // Skip unreadable binary files over 2MB text limit
          }
        } else if (prootConnection) {
          try {
            const data = await prootReadFile(prootConnection, file.path);
            zip.file(`${slug}/${file.path}`, data.content);
          } catch {
            // Skip unreadable files
          }
        } else if (openHands) {
          const res = await fetch(
            resolveApiUrl('/api/openhands/conversations/file', appSettings.backendUrl),
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ ...openHands, conversationId: activeProjectId, path: file.path }),
            }
          );
          if (res.ok) {
            const data = (await res.json()) as { content: string };
            zip.file(`${slug}/${file.path}`, data.content);
          }
        } else if (isRasterImageFile(file.path)) {
          const encoded = file.path.split('/').map(encodeURIComponent).join('/');
          const res = await fetch(
            resolveApiUrl(`/preview/${encodeURIComponent(activeProjectId)}/${encoded}`, appSettings.backendUrl)
          );
          if (res.ok) {
            const blobData = await res.blob();
            zip.file(`${slug}/${file.path}`, blobData);
          }
        } else {
          const res = await fetch(
            resolveApiUrl(
              `/api/projects/${encodeURIComponent(activeProjectId)}/file?path=${encodeURIComponent(file.path)}`,
              appSettings.backendUrl
            )
          );
          if (res.ok) {
            const data = (await res.json()) as { content: string };
            zip.file(`${slug}/${file.path}`, data.content);
          }
        }
      }

      const blob = await zip.generateAsync({ type: 'blob' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${slug}.zip`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast(`Exported ${slug}.zip (${files.length} files)`);
    } finally {
      setDownloading(false);
    }
  }

  async function handleSendPrompt(promptText: string) {
    if (agentRunning) return;

    // Built-in Phone Linux Engine mode (direct Android Termux runtime inside ai.handsmb)
    if (localShellActive) {
      const targetKey = activeProjectId || 'phone-linux';
      const priorMessages = messagesByProject[targetKey] ?? [];
      setMessagesByProject((prev) => ({
        ...prev,
        [targetKey]: [
          ...(prev[targetKey] ?? []),
          { id: makeId(), role: 'user', content: promptText, timestamp: nowLabel() },
        ],
      }));
      setAgentRunning(true);
      setLiveSteps([]);
      setLivePlan([]);

      const collectedSteps: AgentToolStep[] = [];
      let latestPlan: AgentPlanItem[] = [];
      const controller = new AbortController();
      agentAbortRef.current = controller;

      try {
        const snapshotId = await localShellCaptureSnapshot(
          activeProjectId || undefined,
          promptText.slice(0, 60)
        );
        if (snapshotId) {
          setSnapshotIdsByProject((prev) => ({
            ...prev,
            [targetKey]: [...(prev[targetKey] ?? []), snapshotId],
          }));
        }

        const result = await runLocalShellAgentTurn({
          projectId: activeProjectId || undefined,
          arch: localShellStatus?.arch,
          backendUrl: appSettings.backendUrl,
          message: promptText,
          history: priorMessages.map((m) => ({ role: m.role, content: m.content })),
          reasoningMode,
          autonomyMode,
          previewErrors: previewErrors.map((e) => ({
            message: e.message,
            source: e.source,
            line: e.line,
          })),
          signal: controller.signal,
          callbacks: {
            onToolStart: (step) => {
              collectedSteps.push(step);
              setLiveSteps([...collectedSteps]);
            },
            onToolFinish: (finished) => {
              const idx = collectedSteps.findIndex((s) => s.id === finished.id);
              if (idx !== -1) collectedSteps[idx] = finished;
              else collectedSteps.push(finished);
              setLiveSteps([...collectedSteps]);
            },
            onPlanUpdate: (steps) => {
              latestPlan = steps;
              setLivePlan(steps);
            },
            onFilesChanged: () => {
              void loadFiles(targetKey);
              setPreviewVersion((v) => v + 1);
            },
            onTerminalEntry: (entry) => {
              setTerminalByProject((prev) => ({
                ...prev,
                [targetKey]: [
                  ...(prev[targetKey] ?? []),
                  { id: makeId(), ...entry, timestamp: nowLabel(), source: 'agent' },
                ],
              }));
            },
            onRequestApproval: (req) =>
              new Promise<boolean>((resolve) => {
                approvalResolverRef.current = resolve;
                setPendingApproval({ id: makeId(), command: req.command, reason: req.reason });
              }),
          },
        });

        setMessagesByProject((prev) => ({
          ...prev,
          [targetKey]: [
            ...(prev[targetKey] ?? []),
            {
              id: makeId(),
              role: 'assistant',
              content: result.text,
              toolSteps: [...collectedSteps],
              plan: latestPlan.length > 0 ? latestPlan : undefined,
              changes: result.changes.length > 0 ? result.changes : undefined,
              hitMaxRounds: result.hitMaxRounds || undefined,
              modelUsed: result.modelUsed,
              sources: result.sources,
              snapshotId: snapshotId ?? undefined,
              timestamp: nowLabel(),
            },
          ],
        }));
        await loadFiles(targetKey);
        setPreviewVersion((v) => v + 1);
      } catch (err) {
        const cancelled = err instanceof Error && err.name === 'AbortError';
        setMessagesByProject((prev) => ({
          ...prev,
          [targetKey]: [
            ...(prev[targetKey] ?? []),
            {
              id: makeId(),
              role: 'assistant',
              content: cancelled
                ? 'Stopped before finishing.'
                : err instanceof Error
                  ? err.message
                  : 'Phone Linux agent error.',
              toolSteps: [...collectedSteps],
              plan: latestPlan.length > 0 ? latestPlan : undefined,
              timestamp: nowLabel(),
              cancelled,
              error: !cancelled,
            },
          ],
        }));
      } finally {
        agentAbortRef.current = null;
        setAgentRunning(false);
        setLiveSteps([]);
        setLivePlan([]);
      }
      return;
    }

    // Local Ubuntu PRoot Engine mode (phone executes git/npm/python3/bash via Termux bridge)
    if (prootConnection) {
      const targetKey = activeProjectId || 'proot';
      const priorMessages = messagesByProject[targetKey] ?? [];
      setMessagesByProject((prev) => ({
        ...prev,
        [targetKey]: [
          ...(prev[targetKey] ?? []),
          { id: makeId(), role: 'user', content: promptText, timestamp: nowLabel() },
        ],
      }));
      setAgentRunning(true);
      setLiveSteps([]);

      const collectedSteps: AgentToolStep[] = [];
      const controller = new AbortController();
      agentAbortRef.current = controller;

      try {
        const result = await runProotAgentTurn({
          conn: prootConnection,
          backendUrl: appSettings.backendUrl,
          message: promptText,
          history: priorMessages.map((m) => ({ role: m.role, content: m.content })),
          signal: controller.signal,
          callbacks: {
            onToolStart: (step) => {
              collectedSteps.push(step);
              setLiveSteps([...collectedSteps]);
            },
            onToolFinish: (finished) => {
              const idx = collectedSteps.findIndex((s) => s.id === finished.id);
              if (idx !== -1) collectedSteps[idx] = finished;
              else collectedSteps.push(finished);
              setLiveSteps([...collectedSteps]);
            },
            onFilesChanged: () => {
              void loadFiles(targetKey);
            },
            onTerminalEntry: (entry) => {
              setTerminalByProject((prev) => ({
                ...prev,
                [targetKey]: [
                  ...(prev[targetKey] ?? []),
                  { id: makeId(), ...entry, timestamp: nowLabel(), source: 'agent' },
                ],
              }));
            },
          },
        });

        setMessagesByProject((prev) => ({
          ...prev,
          [targetKey]: [
            ...(prev[targetKey] ?? []),
            {
              id: makeId(),
              role: 'assistant',
              content: result.text,
              toolSteps: [...collectedSteps],
              sources: result.sources,
              timestamp: nowLabel(),
            },
          ],
        }));
        await loadFiles(targetKey);
      } catch (err) {
        const cancelled = err instanceof Error && err.name === 'AbortError';
        setMessagesByProject((prev) => ({
          ...prev,
          [targetKey]: [
            ...(prev[targetKey] ?? []),
            {
              id: makeId(),
              role: 'assistant',
              content: cancelled
                ? 'Stopped before finishing.'
                : err instanceof Error
                  ? err.message
                  : 'Ubuntu PRoot agent error.',
              toolSteps: [...collectedSteps],
              timestamp: nowLabel(),
              cancelled,
              error: !cancelled,
            },
          ],
        }));
      } finally {
        agentAbortRef.current = null;
        setAgentRunning(false);
        setLiveSteps([]);
      }
      return;
    }

    // Live OpenHands backend operator flow
    if (openHands) {
      setAgentRunning(true);
      try {
        let targetId = activeProjectId;
        if (!targetId) {
          const createRes = await fetch(
            resolveApiUrl('/api/openhands/conversations', appSettings.backendUrl),
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ ...openHands, initialMessage: promptText }),
            }
          );
          const createData = (await createRes.json()) as {
            conversation?: NormalizedOpenHandsConversation;
            error?: string;
          };
          if (!createRes.ok || !createData.conversation) {
            showToast(createData.error || 'OpenHands could not start session.');
            return;
          }
          targetId = createData.conversation.id;
          setProjects((prev) => [
            {
              id: targetId,
              name: createData.conversation?.title ?? promptText.slice(0, 32),
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
              fileCount: 0,
            },
            ...prev,
          ]);
          setActiveProjectId(targetId);
        } else {
          const sendRes = await fetch(
            resolveApiUrl('/api/openhands/conversations/message', appSettings.backendUrl),
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ ...openHands, conversationId: targetId, message: promptText }),
            }
          );
          if (!sendRes.ok) {
            const errData = (await sendRes.json().catch(() => ({}))) as { error?: string };
            showToast(errData.error || 'OpenHands rejected message.');
            return;
          }
        }
        await loadOpenHandsEvents(openHands, targetId);
        await loadFiles(targetId);
      } finally {
        setAgentRunning(false);
      }
      return;
    }

    // Built-in zero-setup workspace flow
    let projectId = activeProjectId;
    if (!projectId) {
      try {
        const initRes = await fetch(resolveApiUrl('/api/projects', appSettings.backendUrl), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Mobile Workspace' }),
        });
        if (initRes.ok) {
          const initData = (await initRes.json()) as { project?: ProjectSummary };
          if (initData.project) {
            projectId = initData.project.id;
            setProjects((prev) => [initData.project!, ...prev]);
            setActiveProjectId(projectId);
          }
        }
      } catch {
        // Handled cleanly below
      }
    }

    const messageProjectKey = projectId || 'default';
    const priorMessages = messagesByProject[messageProjectKey] ?? [];

    const userMsg: ChatMessage = {
      id: makeId(),
      role: 'user',
      content: promptText,
      timestamp: nowLabel(),
    };

    setMessagesByProject((prev) => ({
      ...prev,
      [messageProjectKey]: [...(prev[messageProjectKey] ?? []), userMsg],
    }));

    if (!projectId) {
      const offlineMsg =
        'Could not reach the AI workspace server. If you are running the standalone Android APK, open Settings → Updates & AI to set your Deployed AI Studio Backend URL, or connect Ubuntu PRoot in Settings → PRoot.';
      setMessagesByProject((prev) => ({
        ...prev,
        [messageProjectKey]: [
          ...(prev[messageProjectKey] ?? []),
          {
            id: makeId(),
            role: 'assistant',
            content: offlineMsg,
            timestamp: nowLabel(),
            error: true,
          },
        ],
      }));
      showToast('Workspace server unreachable.');
      return;
    }

    setAgentRunning(true);
    setLiveSteps([]);
    setLivePlan([]);

    const collectedSteps: AgentToolStep[] = [];
    let latestPlan: AgentPlanItem[] = [];
    let finalChanges: AgentFileChange[] = [];
    let finalHitMaxRounds = false;
    let finalText = '';
    let finalSources: WebSource[] = [];
    let finalModelUsed: string | undefined;
    let failedError: string | null = null;
    let createdSnapshotId: string | undefined;
    let wasCancelled = false;

    const controller = new AbortController();
    agentAbortRef.current = controller;

    try {
      const response = await fetch(resolveApiUrl('/api/agent/run', appSettings.backendUrl), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          projectId,
          message: promptText,
          history: priorMessages.map((m) => ({ role: m.role, content: m.content })),
          reasoningMode,
          previewErrors: previewErrors.map((e) => ({
            message: e.message,
            source: e.source,
            line: e.line,
          })),
        }),
      });

      if (!response.ok || !response.body) {
        const errData = await response.json().catch(() => ({ error: 'Request failed.' }));
        throw new Error(errData.error || 'Agent request failed.');
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const chunks = buffer.split('\n\n');
        buffer = chunks.pop() ?? '';

        for (const chunk of chunks) {
          let eventName = 'message';
          let dataLine = '';
          for (const line of chunk.split('\n')) {
            if (line.startsWith('event:')) eventName = line.slice(6).trim();
            if (line.startsWith('data:')) dataLine += line.slice(5).trim();
          }
          if (!dataLine) continue;

          const payload = JSON.parse(dataLine) as Record<string, unknown>;

          if (eventName === 'tool_start') {
            const step = payload as unknown as AgentToolStep;
            collectedSteps.push(step);
            setLiveSteps([...collectedSteps]);
          } else if (eventName === 'tool_finish') {
            const finished = payload as unknown as AgentToolStep;
            const idx = collectedSteps.findIndex((s) => s.id === finished.id);
            if (idx !== -1) {
              collectedSteps[idx] = finished;
            } else {
              collectedSteps.push(finished);
            }
            setLiveSteps([...collectedSteps]);
          } else if (eventName === 'files_changed') {
            await loadFiles(projectId);
            setPreviewVersion((v) => v + 1);
          } else if (eventName === 'terminal_entry') {
            const entry = payload as {
              command: string;
              stdout: string;
              stderr: string;
              exitCode: number;
            };
            setTerminalByProject((prev) => ({
              ...prev,
              [projectId]: [
                ...(prev[projectId] ?? []),
                {
                  id: makeId(),
                  ...entry,
                  timestamp: nowLabel(),
                  source: 'agent',
                },
              ],
            }));
          } else if (eventName === 'plan_update') {
            if (Array.isArray(payload.steps)) {
              latestPlan = payload.steps as AgentPlanItem[];
              setLivePlan(latestPlan);
            }
          } else if (eventName === 'assistant_message') {
            finalText = typeof payload.text === 'string' ? payload.text : '';
            finalSources = Array.isArray(payload.sources) ? (payload.sources as WebSource[]) : [];
            finalModelUsed = typeof payload.modelUsed === 'string' ? payload.modelUsed : undefined;
            finalChanges = Array.isArray(payload.changes) ? (payload.changes as AgentFileChange[]) : [];
            finalHitMaxRounds = Boolean(payload.hitMaxRounds);
          } else if (eventName === 'snapshot_created') {
            if (typeof payload.snapshotId === 'string') {
              createdSnapshotId = payload.snapshotId;
            }
          } else if (eventName === 'agent_cancelled') {
            wasCancelled = true;
          } else if (eventName === 'agent_error') {
            failedError = typeof payload.error === 'string' ? payload.error : 'Agent error.';
          }
        }
      }

      if (wasCancelled) {
        setMessagesByProject((prev) => ({
          ...prev,
          [projectId]: [
            ...(prev[projectId] ?? []),
            {
              id: makeId(),
              role: 'assistant',
              content: 'Stopped before finishing.',
              toolSteps: [...collectedSteps],
              timestamp: nowLabel(),
              cancelled: true,
            },
          ],
        }));
      } else if (failedError) {
        const errText = failedError;
        setMessagesByProject((prev) => ({
          ...prev,
          [projectId]: [
            ...(prev[projectId] ?? []),
            {
              id: makeId(),
              role: 'assistant',
              content: errText,
              toolSteps: [...collectedSteps],
              timestamp: nowLabel(),
              error: true,
            },
          ],
        }));
      } else {
        setMessagesByProject((prev) => ({
          ...prev,
          [projectId]: [
            ...(prev[projectId] ?? []),
            {
              id: makeId(),
              role: 'assistant',
              content: finalText || 'Done.',
              toolSteps: [...collectedSteps],
              plan: latestPlan.length > 0 ? latestPlan : undefined,
              changes: finalChanges.length > 0 ? finalChanges : undefined,
              hitMaxRounds: finalHitMaxRounds || undefined,
              modelUsed: finalModelUsed,
              sources: finalSources,
              timestamp: nowLabel(),
              snapshotId: createdSnapshotId,
            },
          ],
        }));
      }

      await loadFiles(projectId);
      await loadSnapshots(projectId);
      if (selectedPath) {
        await loadFileContent(projectId, selectedPath);
      }
      setPreviewVersion((v) => v + 1);
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        setMessagesByProject((prev) => ({
          ...prev,
          [projectId]: [
            ...(prev[projectId] ?? []),
            {
              id: makeId(),
              role: 'assistant',
              content: 'Stopped before finishing.',
              toolSteps: [...collectedSteps],
              timestamp: nowLabel(),
              cancelled: true,
            },
          ],
        }));
        await loadFiles(projectId);
        await loadSnapshots(projectId);
      } else {
        const msg = err instanceof Error ? err.message : 'Unable to reach agent backend.';
        setMessagesByProject((prev) => ({
          ...prev,
          [projectId]: [
            ...(prev[projectId] ?? []),
            {
              id: makeId(),
              role: 'assistant',
              content: msg,
              toolSteps: [...collectedSteps],
              timestamp: nowLabel(),
              error: true,
            },
          ],
        }));
      }
    } finally {
      agentAbortRef.current = null;
      setAgentRunning(false);
      setLiveSteps([]);
      setLivePlan([]);
    }
  }

  function handleStopAgent() {
    agentAbortRef.current?.abort();
  }

  const handleSyncActiveProjectToCloud = useCallback(
    async (notify = false) => {
      if (!cloudUser || !activeProjectId || openHands) return;
      const projMeta = projects.find((p) => p.id === activeProjectId);
      const projectName = projMeta?.name ?? 'Workspace';
      setCloudSyncing(true);
      try {
        const candidateFiles = files.filter((f) => shouldSyncFile(f.path, f.size));
        const loaded: Array<{ path: string; content: string }> = [];
        for (const f of candidateFiles.slice(0, 120)) {
          try {
            let content = '';
            if (localShellActive) {
              const fileRes = await localShellReadFile(f.path, activeProjectId);
              content = fileRes.content;
            } else if (prootConnection) {
              const fileRes = await prootReadFile(prootConnection, f.path);
              content = fileRes.content;
            } else {
              const res = await fetch(
                resolveApiUrl(
                  `/api/projects/${encodeURIComponent(activeProjectId)}/file?path=${encodeURIComponent(f.path)}`,
                  appSettings.backendUrl
                )
              );
              if (!res.ok) continue;
              const data = (await res.json()) as { content?: string };
              content = typeof data.content === 'string' ? data.content : '';
            }
            loaded.push({ path: f.path, content });
          } catch {
            // skip unreadable file
          }
        }
        const summary = await pushProjectDeltaToCloud({
          uid: cloudUser.uid,
          projectId: activeProjectId,
          projectName,
          files: loaded,
          messages: messagesByProject[activeProjectId] ?? [],
        });
        const label =
          summary.uploadedFiles === 0 && summary.deletedFiles === 0 && summary.syncedMessages === 0
            ? `Up to date · 0 B sent (${summary.skippedFiles} cached)`
            : `Synced ${summary.uploadedFiles} file${summary.uploadedFiles === 1 ? '' : 's'} (${formatBytesCompact(summary.uploadedBytes)}) · skipped ${summary.skippedFiles} unchanged`;
        setLastCloudSyncSummary(label);
        if (notify) showToast(label);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Cloud sync failed.';
        setLastCloudSyncSummary(null);
        if (notify) showToast(msg.length > 140 ? 'Cloud sync failed. Check sign-in status.' : msg);
      } finally {
        setCloudSyncing(false);
      }
    },
    [
      cloudUser,
      activeProjectId,
      openHands,
      projects,
      files,
      localShellActive,
      prootConnection,
      appSettings.backendUrl,
      messagesByProject,
      showToast,
    ]
  );

  const handleOpenCloudProject = useCallback(
    async (cloudProject: CloudProjectRecord) => {
      if (!cloudUser) return;
      try {
        const pulled = await pullProjectFromCloud(cloudUser.uid, cloudProject.id);
        let targetId = '';
        if (localShellActive) {
          const created = await localShellCreateProject(pulled.project.name);
          targetId = created.id;
          for (const f of pulled.files) {
            await localShellWriteFile(f.path, f.content, targetId);
          }
          const list = await localShellListProjects();
          setProjects(list);
        } else if (prootConnection) {
          for (const f of pulled.files) {
            await prootWriteFile(prootConnection, f.path, f.content);
          }
          targetId = activeProjectId;
        } else {
          const createRes = await fetch(resolveApiUrl('/api/projects', appSettings.backendUrl), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: pulled.project.name }),
          });
          if (!createRes.ok) throw new Error('Could not create local workspace.');
          const created = (await createRes.json()) as { project: ProjectSummary };
          targetId = created.project.id;
          for (const f of pulled.files) {
            await fetch(
              resolveApiUrl(
                `/api/projects/${encodeURIComponent(targetId)}/file`,
                appSettings.backendUrl
              ),
              {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ path: f.path, content: f.content }),
              }
            );
          }
          await loadProjects(null);
          setActiveProjectId(targetId);
        }

        if (pulled.messages.length > 0 && targetId) {
          setMessagesByProject((prev) => ({
            ...prev,
            [targetId]: pulled.messages.map((m, idx) => ({
              id: `cloud-${idx}-${makeId()}`,
              role: m.role,
              content: m.content,
              timestamp: m.timestampLabel || nowLabel(),
            })),
          }));
        }
        if (targetId) {
          setActiveProjectId(targetId);
          setSelectedPath(null);
          setPreviewErrors([]);
          await loadFiles(targetId);
          setPreviewVersion((v) => v + 1);
        }
        showToast(`Opened "${pulled.project.name}" (${pulled.files.length} source files)`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Could not open cloud project.');
      }
    },
    [
      cloudUser,
      localShellActive,
      prootConnection,
      activeProjectId,
      appSettings.backendUrl,
      loadProjects,
      loadFiles,
      showToast,
    ]
  );

  // Auto-sync only changed source files once an agent turn finishes
  useEffect(() => {
    if (wasAgentRunningRef.current && !agentRunning && cloudUser && autoCloudSync && !openHands) {
      const timer = window.setTimeout(() => {
        void handleSyncActiveProjectToCloud(false);
      }, 1200);
      wasAgentRunningRef.current = agentRunning;
      return () => window.clearTimeout(timer);
    }
    wasAgentRunningRef.current = agentRunning;
  }, [agentRunning, cloudUser, autoCloudSync, openHands, handleSyncActiveProjectToCloud]);

  async function handleUndoSnapshot(snapshotId: string) {
    if (!activeProjectId || openHands) return;
    setUndoingSnapshotId(snapshotId);
    try {
      if (localShellActive) {
        await localShellRestoreSnapshot(snapshotId, activeProjectId);
        setMessagesByProject((prev) => ({
          ...prev,
          [activeProjectId]: (prev[activeProjectId] ?? []).map((m) =>
            m.snapshotId === snapshotId ? { ...m, snapshotUndone: true } : m
          ),
        }));
        await loadFiles(activeProjectId);
        await loadSnapshots(activeProjectId);
        if (selectedPath) {
          await loadFileContent(activeProjectId, selectedPath);
        }
        setPreviewVersion((v) => v + 1);
        showToast('Restored Phone Linux snapshot');
        return;
      }
      const res = await fetch(
        resolveApiUrl(`/api/projects/${encodeURIComponent(activeProjectId)}/undo`, appSettings.backendUrl),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ snapshotId }),
        }
      );
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || 'Could not undo changes.');
        return;
      }
      setMessagesByProject((prev) => ({
        ...prev,
        [activeProjectId]: (prev[activeProjectId] ?? []).map((m) =>
          m.snapshotId === snapshotId ? { ...m, snapshotUndone: true } : m
        ),
      }));
      await loadFiles(activeProjectId);
      await loadSnapshots(activeProjectId);
      if (selectedPath) {
        await loadFileContent(activeProjectId, selectedPath);
      }
      setPreviewVersion((v) => v + 1);
      showToast('Restored workspace snapshot');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not undo changes.');
    } finally {
      setUndoingSnapshotId(null);
    }
  }

  function handleFixPreviewErrors() {
    if (previewErrors.length === 0 || agentRunning) return;
    const summary = previewErrors
      .map((err) => `- ${err.message}${err.line ? ` (line ${err.line})` : ''}`)
      .join('\n');
    const prompt = `Fix these runtime errors from the live preview:\n${summary}`;
    setMobilePane('chat');
    void handleSendPrompt(prompt);
  }

  async function handleStartApkUpdate() {
    const asset = updateResult?.apkAsset;
    if (!asset) return;

    const nativeUpdater = getNativeApkUpdater();
    if (nativeUpdater) {
      setUpdateBannerDismissed(false);
      setStartingApkUpdate(true);
      setApkUpdateProgress({
        stage: 'downloading',
        progress: 0,
        downloadedBytes: 0,
        totalBytes: asset.size || 0,
        speedBytesPerSec: 0,
        fileName: asset.name,
        message: 'Starting in-app APK download...',
      });

      try {
        const result = await nativeUpdater.downloadAndInstall({
          url: asset.downloadUrl,
          fileName: asset.name,
          expectedSize: asset.size || 0,
        });
        if (result.needsPermission) {
          setApkUpdateProgress({
            stage: 'permission',
            progress: 0,
            downloadedBytes: 0,
            totalBytes: asset.size || 0,
            speedBytesPerSec: 0,
            fileName: asset.name,
            message:
              result.message ||
              'Enable "Allow from this source" in Android Settings, then return or tap Update again.',
          });
        }
      } catch (err) {
        setApkUpdateProgress({
          stage: 'error',
          progress: 0,
          downloadedBytes: 0,
          totalBytes: asset.size || 0,
          speedBytesPerSec: 0,
          fileName: asset.name,
          message: err instanceof Error ? err.message : 'Native APK updater failed.',
        });
      } finally {
        setStartingApkUpdate(false);
      }
      return;
    }

    const link = document.createElement('a');
    link.href = asset.downloadUrl;
    link.download = asset.name;
    link.rel = 'noopener noreferrer';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    showToast(`Downloading ${asset.name}`);
  }

  async function handleCancelApkUpdate() {
    const nativeUpdater = getNativeApkUpdater();
    if (nativeUpdater?.cancelDownload) {
      await nativeUpdater.cancelDownload().catch(() => {});
    }
  }

  async function handleReopenApkInstaller() {
    const nativeUpdater = getNativeApkUpdater();
    if (!nativeUpdater?.openDownloadedInstaller) {
      await handleStartApkUpdate();
      return;
    }
    try {
      const res = await nativeUpdater.openDownloadedInstaller();
      if (res.needsPermission) {
        showToast(res.message || 'Enable Install unknown apps for HandsMobile first.');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not open installer — try downloading again.');
      await handleStartApkUpdate();
    }
  }

  const activeStateKey = activeProjectId || (localShellActive ? 'phone-linux' : 'proot');
  const messages = messagesByProject[activeStateKey] ?? [];
  const terminalEntries = terminalByProject[activeStateKey] ?? [];
  const availableSnapshotIds = new Set(snapshotIdsByProject[activeProjectId] ?? []);
  const isNativeApk = Boolean(getNativeApkUpdater());
  const isUpdateProgressSticky =
    apkUpdateProgress?.stage === 'downloading' ||
    apkUpdateProgress?.stage === 'verifying' ||
    apkUpdateProgress?.stage === 'ready' ||
    apkUpdateProgress?.stage === 'installing' ||
    apkUpdateProgress?.stage === 'permission' ||
    apkUpdateProgress?.stage === 'error';
  const showUpdateBanner =
    isNativeApk &&
    !updateBannerDismissed &&
    ((Boolean(updateResult?.hasUpdate) && Boolean(updateResult?.apkAsset)) || Boolean(isUpdateProgressSticky));

  return (
    <div className="h-screen flex flex-col bg-[#F6F7F9] text-[#0F172A] overflow-hidden">
      <AgentHeader
        projects={projects}
        activeProjectId={activeProjectId}
        onSelectProject={(nextId) => {
          setSelectedPath(null);
          setEditorContent('');
          setSavedContent('');
          setPreviewErrors([]);
          setActiveProjectId(nextId);
        }}
        onNewProject={() => setShowNewProjectModal(true)}
        onRenameProject={() => {
          const current = projects.find((p) => p.id === activeProjectId);
          setRenameValue(current?.name ?? '');
          setShowRenameModal(true);
        }}
        onDeleteProject={() => setShowDeleteModal(true)}
        onDownloadZip={handleDownloadZip}
        downloading={downloading}
        mobilePane={mobilePane}
        onMobilePaneChange={setMobilePane}
        openHandsConnected={Boolean(openHands)}
        prootConnected={Boolean(prootConnection)}
        localShellConnected={localShellActive}
        onOpenOpenHands={() => setShowOpenHandsModal(true)}
        onOpenLinuxSettings={() => {
          setSettingsInitialTab('linux');
          setShowSettingsModal(true);
        }}
        hasUpdate={Boolean(updateResult?.hasUpdate)}
        onOpenSettings={() => {
          setSettingsInitialTab('updates');
          setShowSettingsModal(true);
        }}
        cloudUserEmail={cloudUser?.email ?? null}
        cloudUserPhoto={cloudUser?.photoURL ?? null}
        cloudSyncing={cloudSyncing}
        onOpenCloudSync={() => setShowCloudModal(true)}
      />

      {showUpdateBanner && (
        <div
          role="status"
          className={`shrink-0 border-b px-3 md:px-5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs ${
            apkUpdateProgress?.stage === 'error'
              ? 'bg-[#FEF2F2] border-[#FECACA] text-[#B91C1C]'
              : apkUpdateProgress?.stage === 'ready' || apkUpdateProgress?.stage === 'installing'
                ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#166534]'
                : 'bg-[#EFF6FF] border-[#BFDBFE] text-[#1E40AF]'
          }`}
        >
          <div className="flex-1 min-w-0 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold truncate">
                {apkUpdateProgress && apkUpdateProgress.stage !== 'cancelled'
                  ? apkUpdateProgress.message
                  : updateResult?.latestBuild
                    ? `New update ready: Build #${updateResult.latestBuild} (v${updateResult.latestVersion})`
                    : `New update ready: v${updateResult?.latestVersion ?? ''}`}
              </span>
              {apkUpdateProgress?.stage === 'downloading' && (
                <span className="font-mono text-[11px] shrink-0 tabular-nums">
                  {apkUpdateProgress.progress}%
                  {apkUpdateProgress.totalBytes > 0
                    ? ` (${formatBytes(apkUpdateProgress.downloadedBytes)} / ${formatBytes(apkUpdateProgress.totalBytes)})`
                    : ` (${formatBytes(apkUpdateProgress.downloadedBytes)})`}
                </span>
              )}
            </div>
            {apkUpdateProgress?.stage === 'downloading' && (
              <div className="w-full h-1.5 rounded-full bg-white/80 overflow-hidden">
                <div
                  className="h-full bg-[#1D4ED8] transition-all duration-150"
                  style={{ width: `${Math.max(4, Math.min(100, apkUpdateProgress.progress))}%` }}
                />
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {apkUpdateProgress?.stage === 'downloading' ? (
              <button
                type="button"
                onClick={() => void handleCancelApkUpdate()}
                className="h-7 px-2.5 text-[11px] font-medium bg-white border border-[#BFDBFE] text-[#1E40AF] rounded-md cursor-pointer"
              >
                Cancel
              </button>
            ) : apkUpdateProgress?.stage === 'ready' || apkUpdateProgress?.stage === 'installing' ? (
              <button
                type="button"
                onClick={() => void handleReopenApkInstaller()}
                className="h-7 px-2.5 text-[11px] font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-md cursor-pointer"
              >
                Install now
              </button>
            ) : apkUpdateProgress?.stage === 'verifying' ? null : (
              <button
                type="button"
                onClick={() => void handleStartApkUpdate()}
                disabled={startingApkUpdate}
                className="h-7 px-2.5 text-[11px] font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md cursor-pointer disabled:opacity-60"
              >
                {apkUpdateProgress?.stage === 'error' ? 'Retry' : 'Update now'}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setSettingsInitialTab('updates');
                setShowSettingsModal(true);
              }}
              className="h-7 px-2 text-[11px] font-medium underline cursor-pointer"
            >
              Details
            </button>
            {apkUpdateProgress?.stage !== 'downloading' && apkUpdateProgress?.stage !== 'verifying' && (
              <button
                type="button"
                onClick={() => setUpdateBannerDismissed(true)}
                aria-label="Dismiss update banner"
                className="h-7 w-7 flex items-center justify-center rounded-md hover:bg-black/5 cursor-pointer"
              >
                ×
              </button>
            )}
          </div>
        </div>
      )}

      {toast && (
        <div
          role="status"
          className="fixed bottom-20 md:bottom-5 right-4 z-50 px-4 py-2.5 text-xs font-medium text-white bg-[#0F172A] rounded-lg shadow-lg"
        >
          {toast}
        </div>
      )}

      {/* Desktop 3-pane IDE / Mobile 1-pane switched by bottom tabs */}
      <main className="flex-1 min-h-0 pb-16 md:pb-0 grid grid-cols-1 md:grid-cols-[210px_minmax(340px,420px)_1fr]">
        <div className={`${mobilePane === 'files' ? 'flex' : 'hidden'} md:flex flex-col min-h-0`}>
          <FileSidebar
            files={files}
            selectedPath={selectedPath}
            onSelectFile={handleSelectFile}
            onCreateFile={handleCreateFile}
            onDeleteFile={handleDeleteFile}
            onUploadFiles={handleUploadFiles}
            uploading={uploadingFiles}
          />
        </div>

        <div className={`${mobilePane === 'chat' ? 'flex' : 'hidden'} md:flex flex-col min-h-0`}>
          <AgentChatPane
            messages={messages}
            running={agentRunning}
            liveSteps={liveSteps}
            livePlan={livePlan}
            workspaceFiles={files.map((f) => f.path)}
            reasoningMode={reasoningMode}
            onReasoningModeChange={setReasoningMode}
            autonomyMode={autonomyMode}
            onAutonomyModeChange={(next) => {
              setAutonomyMode(next);
              try {
                window.localStorage.setItem('handsmobile.autonomyMode', next);
              } catch {
                // Ignore storage quota errors
              }
            }}
            pendingApproval={pendingApproval}
            onApproveCommand={() => {
              approvalResolverRef.current?.(true);
              approvalResolverRef.current = null;
              setPendingApproval(null);
            }}
            onDenyCommand={() => {
              approvalResolverRef.current?.(false);
              approvalResolverRef.current = null;
              setPendingApproval(null);
            }}
            onSend={handleSendPrompt}
            onStop={() => {
              approvalResolverRef.current?.(false);
              approvalResolverRef.current = null;
              setPendingApproval(null);
              handleStopAgent();
            }}
            onClearChat={() =>
              setMessagesByProject((prev) => ({ ...prev, [activeStateKey]: [] }))
            }
            availableSnapshotIds={availableSnapshotIds}
            onUndoSnapshot={handleUndoSnapshot}
            undoingSnapshotId={undoingSnapshotId}
          />
        </div>

        <div className={`${mobilePane === 'workspace' ? 'flex' : 'hidden'} md:flex flex-col min-h-0`}>
          <WorkspacePane
            projectId={openHands ? '' : activeProjectId}
            backendUrl={appSettings.backendUrl}
            previewUrlOverride={localShellActive ? localPreviewUrl : null}
            activeTab={workspaceTab}
            onTabChange={setWorkspaceTab}
            previewVersion={previewVersion}
            onRefreshPreview={() => {
              setPreviewErrors([]);
              setPreviewVersion((v) => v + 1);
              if (localShellActive) {
                void localShellStartPreviewServer(activeProjectId || undefined)
                  .then((info) => {
                    if (info?.url) setLocalPreviewUrl(info.url);
                  })
                  .catch(() => {});
              } else if (openHands && activeProjectId) {
                void loadOpenHandsEvents(openHands, activeProjectId);
                void loadFiles(activeProjectId);
              }
            }}
            previewErrors={previewErrors}
            onClearPreviewErrors={() => setPreviewErrors([])}
            onFixPreviewErrors={handleFixPreviewErrors}
            selectedFilePath={selectedPath}
            selectedFileContent={editorContent}
            fileDirty={!openHands && editorContent !== savedContent}
            onFileContentChange={setEditorContent}
            onSaveFile={handleSaveFile}
            onDeleteFile={handleDeleteFile}
            savingFile={savingFile}
            savedNotice={savedNotice}
            terminalEntries={terminalEntries}
            streamingTerminal={streamingTerminal}
            onRunCommand={handleRunCommand}
            onCancelCommand={handleCancelCommand}
            runningCommand={runningCommand}
          />
        </div>
      </main>

      <OpenHandsModal
        open={showOpenHandsModal}
        backendUrl={appSettings.backendUrl}
        onClose={() => setShowOpenHandsModal(false)}
        connection={openHands}
        onConnect={(conn) => {
          setLocalShellActive(false);
          setProotConnection(null);
          setOpenHands(conn);
          setWorkspaceTab('terminal');
          void loadProjects(conn);
          showToast(`Connected to OpenHands (${conn.apiMode} API)`);
        }}
        onDisconnect={() => {
          setOpenHands(null);
          setWorkspaceTab('preview');
          void loadProjects(null);
          showToast('Switched back to built-in workspace');
        }}
      />

      <CloudSyncModal
        open={showCloudModal}
        onClose={() => setShowCloudModal(false)}
        activeProjectName={projects.find((p) => p.id === activeProjectId)?.name ?? ''}
        activeFileCount={files.filter((f) => shouldSyncFile(f.path, f.size)).length}
        autoSyncEnabled={autoCloudSync}
        onToggleAutoSync={(enabled) => {
          setAutoCloudSync(enabled);
          try {
            window.localStorage.setItem('handsmobile.autoCloudSync', enabled ? 'true' : 'false');
          } catch {
            // ignore
          }
        }}
        syncing={cloudSyncing}
        lastSyncSummary={lastCloudSyncSummary}
        onSyncActiveProject={() => handleSyncActiveProjectToCloud(true)}
        onOpenCloudProject={handleOpenCloudProject}
        onToast={showToast}
      />

      <SettingsModal
        open={showSettingsModal}
        initialTab={settingsInitialTab}
        onClose={() => setShowSettingsModal(false)}
        settings={appSettings}
        onSaveSettings={(next) => {
          const backendChanged = next.backendUrl !== appSettings.backendUrl;
          setAppSettings(next);
          saveAppSettings(next);
          if (backendChanged) {
            void loadProjects(null, next.backendUrl);
          }
        }}
        localShellStatus={localShellStatus}
        localShellActive={localShellActive}
        onLocalShellStatusChange={setLocalShellStatus}
        onToggleLocalShellActive={(active) => {
          setLocalShellActive(active);
          if (active) {
            setOpenHands(null);
            setProotConnection(null);
            setWorkspaceTab('preview');
            void localShellListProjects()
              .then((list) => {
                if (list.length > 0) {
                  setProjects(list);
                  setActiveProjectId(list[0].id);
                  void loadFiles(list[0].id);
                }
              })
              .catch(() => {});
          } else {
            setLocalPreviewUrl(null);
            setWorkspaceTab('preview');
            void loadProjects(null);
          }
        }}
        prootConnection={prootConnection}
        onConnectProot={(conn) => {
          setLocalShellActive(false);
          setOpenHands(null);
          setProotConnection(conn);
          setWorkspaceTab('terminal');
          void loadFiles(activeProjectId);
          showToast(`Connected to Ubuntu PRoot (${conn.engine})`);
        }}
        onDisconnectProot={() => {
          setProotConnection(null);
          setWorkspaceTab('preview');
          void loadFiles(activeProjectId);
          showToast('Switched back to built-in workspace');
        }}
        updateResult={updateResult}
        onUpdateResult={setUpdateResult}
        installedIdentity={installedIdentity}
        onInstalledIdentityChange={setInstalledIdentity}
        apkUpdateProgress={apkUpdateProgress}
        startingApkUpdate={startingApkUpdate}
        onStartApkUpdate={handleStartApkUpdate}
        onCancelApkUpdate={handleCancelApkUpdate}
        onReopenApkInstaller={handleReopenApkInstaller}
        onClearSavedHistory={() => {
          setMessagesByProject({});
          setTerminalByProject({});
          try {
            window.localStorage.removeItem(CHAT_STORAGE_KEY);
            window.localStorage.removeItem(TERMINAL_STORAGE_KEY);
          } catch {
            // ignore
          }
        }}
        onToast={showToast}
      />

      {showNewProjectModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="new-project-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
        >
          <form
            onSubmit={handleCreateProject}
            className="w-full max-w-sm bg-white border border-[#E2E6EC] rounded-2xl p-5 space-y-4 shadow-xl"
          >
            <h2 id="new-project-title" className="font-display text-base font-bold text-[#0F172A]">
              {openHands ? 'Start OpenHands session' : 'Create new project'}
            </h2>
            <div>
              <label htmlFor="new-project-name" className="block text-xs font-medium text-[#475569] mb-1.5">
                {openHands ? 'Initial task or session name' : 'Project name'}
              </label>
              <input
                id="new-project-name"
                type="text"
                value={newProjectName}
                onChange={(e) => setNewProjectName(e.target.value)}
                placeholder="Todo App, Portfolio, Game..."
                autoFocus
                className="w-full h-10 px-3 text-sm bg-[#F6F7F9] border border-[#CBD2DC] rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] focus-visible:bg-white"
              />
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setShowNewProjectModal(false);
                  setNewProjectName('');
                }}
                className="h-9 px-3.5 text-xs font-medium text-[#475569] bg-[#F0F2F6] hover:bg-[#E2E6EC] rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="h-9 px-4 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg cursor-pointer"
              >
                {openHands ? 'Start Session' : 'Create Project'}
              </button>
            </div>
          </form>
        </div>
      )}

      {showRenameModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="rename-project-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
        >
          <form
            onSubmit={handleRenameProject}
            className="w-full max-w-sm bg-white border border-[#E2E6EC] rounded-2xl p-5 space-y-4 shadow-xl"
          >
            <h2 id="rename-project-title" className="font-display text-base font-bold text-[#0F172A]">
              Rename project
            </h2>
            <div>
              <label htmlFor="rename-project-input" className="block text-xs font-medium text-[#475569] mb-1.5">
                New project name
              </label>
              <input
                id="rename-project-input"
                type="text"
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                maxLength={60}
                autoFocus
                className="w-full h-10 px-3 text-sm bg-[#F6F7F9] border border-[#CBD2DC] rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] focus-visible:bg-white"
              />
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowRenameModal(false)}
                className="h-9 px-3.5 text-xs font-medium text-[#475569] bg-[#F0F2F6] hover:bg-[#E2E6EC] rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!renameValue.trim()}
                className="h-9 px-4 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg cursor-pointer disabled:opacity-50"
              >
                Save name
              </button>
            </div>
          </form>
        </div>
      )}

      {showDeleteModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-project-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
        >
          <div className="w-full max-w-sm bg-white border border-[#E2E6EC] rounded-2xl p-5 space-y-4 shadow-xl">
            <h2 id="delete-project-title" className="font-display text-base font-bold text-[#0F172A]">
              Delete project?
            </h2>
            <p className="text-xs leading-relaxed text-[#475569]">
              This will permanently remove{' '}
              <span className="font-semibold text-[#0F172A]">
                {projects.find((p) => p.id === activeProjectId)?.name || 'this project'}
              </span>{' '}
              and its files from the temporary workspace.
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowDeleteModal(false)}
                className="h-9 px-3.5 text-xs font-medium text-[#475569] bg-[#F0F2F6] hover:bg-[#E2E6EC] rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDeleteProject()}
                className="h-9 px-4 text-xs font-medium text-white bg-[#B91C1C] hover:bg-[#991B1B] rounded-lg cursor-pointer"
              >
                Delete project
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
