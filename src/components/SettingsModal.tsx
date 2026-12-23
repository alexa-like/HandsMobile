import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  Server,
  Settings,
  Smartphone,
  Terminal,
  Trash2,
  Unplug,
  X,
} from 'lucide-react';
import { FormEvent, useEffect, useState } from 'react';
import {
  type ApkUpdateProgressEvent,
  AppSettings,
  type InstalledAppIdentity,
  UpdateCheckResult,
  evaluateGithubReleases,
  formatBytes,
  getAppBuild,
  getAppVersion,
  getBakedGithubRepo,
  getInstalledAppIdentity,
  getNativeApkUpdater,
  resolveApiUrl,
  validateBackendUrl,
  validateProotBridgeUrl,
  type GithubReleaseRecord,
} from '../lib/appConfig';
import {
  DEFAULT_HOSTED_BACKEND_URLS,
  isNativeCapacitorEnvironment,
  parseBackendStatusPayload,
  type NormalizedBackendStatus,
} from '../lib/backendConnection';
import {
  getLocalShellStatus,
  setupLocalShellEnvironment,
  subscribeLocalShellSetupProgress,
  type LocalShellSetupEvent,
  type LocalShellStatus,
} from '../lib/localShellClient';
import { buildSingleFileProotInstaller } from '../lib/prootBridgeKit';
import { ProotConnection, probeProotBridge } from '../lib/prootClient';
import { classifyToolchainStatus } from '../lib/workspaceHelpers';

export type SettingsTab = 'updates' | 'linux' | 'apk';

interface SettingsModalProps {
  open: boolean;
  initialTab?: SettingsTab;
  onClose: () => void;
  settings: AppSettings;
  onSaveSettings: (next: AppSettings) => void;
  localShellStatus: LocalShellStatus | null;
  localShellActive: boolean;
  onLocalShellStatusChange: (status: LocalShellStatus) => void;
  onToggleLocalShellActive: (active: boolean) => void;
  prootConnection: ProotConnection | null;
  onConnectProot: (conn: ProotConnection) => void;
  onDisconnectProot: () => void;
  updateResult: UpdateCheckResult | null;
  onUpdateResult: (res: UpdateCheckResult | null) => void;
  installedIdentity: InstalledAppIdentity | null;
  onInstalledIdentityChange: (id: InstalledAppIdentity) => void;
  apkUpdateProgress: ApkUpdateProgressEvent | null;
  startingApkUpdate: boolean;
  onStartApkUpdate: () => Promise<void>;
  onCancelApkUpdate: () => Promise<void>;
  onReopenApkInstaller: () => Promise<void>;
  onClearSavedHistory: () => void;
  onToast: (msg: string) => void;
}

export function SettingsModal({
  open,
  initialTab = 'updates',
  onClose,
  settings,
  onSaveSettings,
  localShellStatus,
  localShellActive,
  onLocalShellStatusChange,
  onToggleLocalShellActive,
  prootConnection,
  onConnectProot,
  onDisconnectProot,
  updateResult,
  onUpdateResult,
  installedIdentity,
  onInstalledIdentityChange,
  apkUpdateProgress,
  startingApkUpdate,
  onStartApkUpdate,
  onCancelApkUpdate,
  onReopenApkInstaller,
  onClearSavedHistory,
  onToast,
}: SettingsModalProps) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [backendUrlInput, setBackendUrlInput] = useState(settings.backendUrl);
  const [autoCheck, setAutoCheck] = useState(settings.autoCheckUpdates);
  const [generalError, setGeneralError] = useState<string | null>(null);
  const [testingBackend, setTestingBackend] = useState(false);
  const [backendStatus, setBackendStatus] = useState<{
    ok: boolean;
    message: string;
    parsed?: NormalizedBackendStatus;
    pool?: NormalizedBackendStatus['cloudflarePool'];
  } | null>(null);

  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);

  const identity: InstalledAppIdentity = installedIdentity ?? {
    version: getAppVersion(),
    build: getAppBuild(),
    commit: '',
  };

  const [linuxInstalling, setLinuxInstalling] = useState(false);
  const [linuxRefreshBusy, setLinuxRefreshBusy] = useState(false);
  const [linuxSetupEvent, setLinuxSetupEvent] = useState<LocalShellSetupEvent | null>(null);
  const [linuxLogs, setLinuxLogs] = useState<string[]>([]);
  const [linuxError, setLinuxError] = useState<string | null>(null);

  const [prootUrlInput, setProotUrlInput] = useState(
    prootConnection?.baseUrl ?? settings.prootBridgeUrl
  );
  const [prootTokenInput, setProotTokenInput] = useState(
    prootConnection?.token ?? settings.savedProotToken
  );
  const [rememberToken, setRememberToken] = useState(settings.rememberProotToken);
  const [testingProot, setTestingProot] = useState(false);
  const [prootError, setProotError] = useState<string | null>(null);
  const [copiedInstallCmd, setCopiedInstallCmd] = useState(false);
  const [copiedFullScript, setCopiedFullScript] = useState(false);
  const [showScriptPreview, setShowScriptPreview] = useState(false);
  const [prootDownload, setProotDownload] = useState<{
    status: 'idle' | 'downloading' | 'done' | 'error';
    progress: number;
    bytes: number;
    message?: string;
  }>({ status: 'idle', progress: 0, bytes: 0 });

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setBackendUrlInput(settings.backendUrl);
    setAutoCheck(settings.autoCheckUpdates);
    void getInstalledAppIdentity().then(onInstalledIdentityChange);
    void getLocalShellStatus().then(onLocalShellStatusChange);

    const check = validateBackendUrl(settings.backendUrl);
    if (check.valid) {
      let cancelled = false;
      const target = resolveApiUrl('/api/backend/status', check.normalizedUrl);
      fetch(target)
        .then(async (res) => {
          const json = await res.json().catch(() => null);
          const parsed = parseBackendStatusPayload(json);
          if (cancelled || !res.ok || !parsed.ok) return;
          const count = parsed.cloudflarePool?.configuredCount ?? (parsed.cloudflareConfigured ? 1 : 0);
          const activeLabel = parsed.cloudflarePool?.activeLabel;
          const protoTag = parsed.legacyBackend ? 'Legacy compatible' : `API v${parsed.protocolVersion}`;
          setBackendStatus({
            ok: parsed.cloudflareConfigured,
            parsed,
            pool: parsed.cloudflarePool,
            message: parsed.cloudflareConfigured
              ? `Connected (${protoTag} · ${count} ${count === 1 ? 'account' : 'accounts'}${activeLabel ? ` · Active: ${activeLabel}` : ''}) — ${parsed.primaryModel}.`
              : `Reached backend (${protoTag}), but CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN are not configured on that server.`,
          });
        })
        .catch(() => {
          // Ignore silent background probe errors on modal open; manual Test shows explicit message
        });
      return () => {
        cancelled = true;
      };
    }
  }, [
    open,
    initialTab,
    settings.backendUrl,
    settings.autoCheckUpdates,
    onInstalledIdentityChange,
    onLocalShellStatusChange,
  ]);

  useEffect(() => {
    if (!open) return;
    let cleanup: (() => Promise<void> | void) | undefined;
    void subscribeLocalShellSetupProgress((evt) => {
      setLinuxSetupEvent(evt);
      if (evt.logLine) {
        const line = evt.logLine;
        setLinuxLogs((prev) => [...prev.slice(-120), line]);
      } else if (evt.message) {
        setLinuxLogs((prev) => [...prev.slice(-120), `[${evt.progress}%] ${evt.message}`]);
      }
    }).then((unsub) => {
      cleanup = unsub;
    });
    return () => {
      if (cleanup) void cleanup();
    };
  }, [open]);

  if (!open) return null;

  const isNativeApk = Boolean(getNativeApkUpdater());
  const bakedRepo = getBakedGithubRepo() || settings.githubRepo;
  const installScriptOrigin = (
    settings.backendUrl || (typeof window !== 'undefined' ? window.location.origin : '')
  ).replace(/\/+$/, '');
  const installScriptUrl = resolveApiUrl('/api/proot/install.sh?download=1', settings.backendUrl);
  const oneLineInstallCmd = `curl -fsSL ${installScriptOrigin}/api/proot/install.sh | bash`;

  async function handleTestBackend(rawUrl: string) {
    const check = validateBackendUrl(rawUrl);
    if (!check.valid) {
      setGeneralError(check.reason ?? 'Invalid backend URL.');
      setBackendStatus(null);
      return;
    }
    setGeneralError(null);
    setTestingBackend(true);
    try {
      const target = resolveApiUrl('/api/backend/status', check.normalizedUrl);
      const res = await fetch(target);
      const json = await res.json().catch(() => null);
      const parsed = parseBackendStatusPayload(json);
      if (!res.ok || !parsed.ok) {
        setBackendStatus({
          ok: false,
          message: `Backend returned HTTP ${res.status}. Make sure the backend server is running and reachable.`,
        });
        return;
      }
      const count = parsed.cloudflarePool?.configuredCount ?? (parsed.cloudflareConfigured ? 1 : 0);
      const activeLabel = parsed.cloudflarePool?.activeLabel;
      const protoTag = parsed.legacyBackend ? 'Legacy compatible' : `API v${parsed.protocolVersion}`;
      setBackendStatus({
        ok: parsed.cloudflareConfigured,
        parsed,
        pool: parsed.cloudflarePool,
        message: parsed.cloudflareConfigured
          ? `Connected (${protoTag} · ${count} ${count === 1 ? 'account' : 'accounts'}${activeLabel ? ` · Active: ${activeLabel}` : ''}) — ${parsed.primaryModel}.`
          : `Reached backend (${protoTag}), but CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN are not configured on that server.`,
      });
    } catch {
      setBackendStatus({
        ok: false,
        message: 'Could not reach that backend URL. Check that it starts with https:// and is deployed.',
      });
    } finally {
      setTestingBackend(false);
    }
  }

  function handleSaveGeneral(e: FormEvent) {
    e.preventDefault();
    setGeneralError(null);

    const backendCheck = validateBackendUrl(backendUrlInput);
    if (!backendCheck.valid) {
      setGeneralError(backendCheck.reason ?? 'Invalid backend URL.');
      return;
    }

    onSaveSettings({
      ...settings,
      backendUrl: backendCheck.normalizedUrl,
      autoCheckUpdates: autoCheck,
    });
    setBackendUrlInput(backendCheck.normalizedUrl);
    onToast('Settings saved');
    if (backendCheck.normalizedUrl) {
      void handleTestBackend(backendCheck.normalizedUrl);
    }
  }

  async function handleCheckUpdates() {
    setUpdateError(null);
    const backendCheck = validateBackendUrl(backendUrlInput);
    const base = backendCheck.valid ? backendCheck.normalizedUrl : settings.backendUrl;
    const currentId = await getInstalledAppIdentity();
    onInstalledIdentityChange(currentId);

    setCheckingUpdate(true);
    try {
      const params = new URLSearchParams({
        currentVersion: currentId.version,
        currentBuild: String(currentId.build || 0),
        currentCommit: currentId.commit || '',
      });
      if (bakedRepo) {
        params.set('repo', bakedRepo);
      }

      const shouldTryBackend = Boolean(base) || !isNativeApk;
      let backendErr: unknown = null;

      if (shouldTryBackend) {
        try {
          const url = resolveApiUrl(`/api/updates/check?${params.toString()}`, base);
          const res = await fetch(url);
          const isJson = res.headers.get('content-type')?.includes('application/json');
          const data = isJson
            ? ((await res.json().catch(() => ({}))) as UpdateCheckResult & { error?: string })
            : ({} as UpdateCheckResult & { error?: string });

          if (res.ok && isJson && data && typeof data.hasUpdate === 'boolean') {
            onUpdateResult(data);
            if (data.hasUpdate) {
              onToast(
                data.latestBuild > 0
                  ? `New build ready: Build #${data.latestBuild}`
                  : `Update ready: v${data.latestVersion}`
              );
            } else if (data.configured === false) {
              onToast('Build updater activates automatically in GitHub Actions APKs');
            } else {
              onToast(
                currentId.build > 0
                  ? `Up to date (Build #${currentId.build})`
                  : `Up to date (v${currentId.version})`
              );
            }
            return;
          }
          backendErr = new Error(data.error || `HTTP ${res.status}`);
        } catch (err) {
          backendErr = err;
        }
      }

      if (bakedRepo) {
        const ghRes = await fetch(
          `https://api.github.com/repos/${bakedRepo}/releases?per_page=10`,
          { headers: { Accept: 'application/vnd.github+json' } }
        );
        if (ghRes.ok) {
          const releases = (await ghRes.json()) as GithubReleaseRecord[];
          const evaluated = evaluateGithubReleases({
            repo: bakedRepo,
            releases: Array.isArray(releases) ? releases : [],
            currentVersion: currentId.version,
            currentBuild: currentId.build,
            currentCommit: currentId.commit,
          });
          onUpdateResult(evaluated);
          if (evaluated.hasUpdate) {
            onToast(
              evaluated.latestBuild > 0
                ? `New build ready: Build #${evaluated.latestBuild}`
                : `Update ready: v${evaluated.latestVersion}`
            );
          } else {
            onToast('Already on the latest build');
          }
          return;
        }
        throw new Error(`GitHub Releases returned HTTP ${ghRes.status}.`);
      }

      if (backendErr instanceof Error) {
        throw backendErr;
      }
      throw new Error('Could not check for new APK builds right now.');
    } catch (err) {
      setUpdateError(
        err instanceof Error ? err.message : 'Could not check for new APK builds right now.'
      );
    } finally {
      setCheckingUpdate(false);
    }
  }

  async function handleDownloadApk() {
    setUpdateError(null);
    await onStartApkUpdate();
  }

  async function handleConnectProot(e: FormEvent) {
    e.preventDefault();
    setProotError(null);

    const check = validateProotBridgeUrl(prootUrlInput);
    if (!check.valid) {
      setProotError(check.reason ?? 'Invalid PRoot bridge URL.');
      return;
    }
    if (!prootTokenInput.trim()) {
      setProotError('Paste the pairing token printed in Termux.');
      return;
    }

    setTestingProot(true);
    try {
      const result = await probeProotBridge(check.normalizedUrl, prootTokenInput);
      if (!result.ok || !result.connection) {
        setProotError(result.error ?? 'Could not connect to Ubuntu PRoot bridge.');
        return;
      }

      onSaveSettings({
        ...settings,
        prootBridgeUrl: check.normalizedUrl,
        rememberProotToken: rememberToken,
        savedProotToken: rememberToken ? prootTokenInput.trim() : '',
      });
      onConnectProot(result.connection);
      onClose();
    } finally {
      setTestingProot(false);
    }
  }

  async function handleDownloadProotScript() {
    setProotError(null);
    setProotDownload({ status: 'downloading', progress: 15, bytes: 0, message: 'Preparing installer...' });

    try {
      const res = await fetch(installScriptUrl);
      if (!res.ok) {
        throw new Error(`Server returned HTTP ${res.status}`);
      }

      const contentLength = Number(res.headers.get('content-length') || 0);
      let scriptText = '';

      if (res.body) {
        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        let received = 0;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            chunks.push(value);
            received += value.byteLength;
            const pct = contentLength > 0 ? Math.min(99, Math.round((received / contentLength) * 100)) : 75;
            setProotDownload({
              status: 'downloading',
              progress: pct,
              bytes: received,
              message: `Downloading install-handsmobile-proot.sh (${formatBytes(received)})...`,
            });
          }
        }

        const merged = new Uint8Array(received);
        let offset = 0;
        for (const chunk of chunks) {
          merged.set(chunk, offset);
          offset += chunk.byteLength;
        }
        scriptText = new TextDecoder().decode(merged);
      } else {
        scriptText = await res.text();
      }

      const finalBytes = new Blob([scriptText]).size;
      const blob = new Blob([scriptText], { type: 'text/x-shellscript;charset=utf-8' });
      const blobUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = 'install-handsmobile-proot.sh';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(blobUrl), 1500);

      setProotDownload({
        status: 'done',
        progress: 100,
        bytes: finalBytes,
        message: `Downloaded install-handsmobile-proot.sh (${formatBytes(finalBytes)})`,
      });
      onToast(`Downloaded install-handsmobile-proot.sh (${formatBytes(finalBytes)})`);
    } catch {
      try {
        const script = buildSingleFileProotInstaller();
        const blob = new Blob([script], { type: 'text/x-shellscript;charset=utf-8' });
        const blobUrl = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = blobUrl;
        link.download = 'install-handsmobile-proot.sh';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => URL.revokeObjectURL(blobUrl), 1500);

        setProotDownload({
          status: 'done',
          progress: 100,
          bytes: blob.size,
          message: `Downloaded install-handsmobile-proot.sh (${formatBytes(blob.size)})`,
        });
        onToast(`Downloaded install-handsmobile-proot.sh (${formatBytes(blob.size)})`);
      } catch (fallbackErr) {
        const msg = fallbackErr instanceof Error ? fallbackErr.message : 'Download failed.';
        setProotDownload({ status: 'error', progress: 0, bytes: 0, message: msg });
        setProotError(msg);
      }
    }
  }

  async function handleCopyInstallCommand() {
    try {
      await navigator.clipboard.writeText(oneLineInstallCmd);
      setCopiedInstallCmd(true);
      onToast('Copied one-line Termux command');
      setTimeout(() => setCopiedInstallCmd(false), 2000);
    } catch {
      setProotError('Clipboard access was blocked — tap "View script" or select the command manually.');
    }
  }

  async function handleCopyFullScript() {
    try {
      await navigator.clipboard.writeText(buildSingleFileProotInstaller());
      setCopiedFullScript(true);
      onToast('Copied full PRoot installer script');
      setTimeout(() => setCopiedFullScript(false), 2000);
    } catch {
      setShowScriptPreview(true);
      setProotError('Clipboard blocked — copy the script from the box below.');
    }
  }

  async function handleSetupLocalLinux(force = false) {
    setLinuxError(null);
    setLinuxLogs([]);
    setLinuxSetupEvent({
      stage: 'resolve',
      progress: 2,
      message: force ? 'Reinstalling built-in Phone Linux environment...' : 'Starting Phone Linux setup...',
    });
    setLinuxInstalling(true);
    try {
      const nextStatus = await setupLocalShellEnvironment(force);
      onLocalShellStatusChange(nextStatus);
      onToggleLocalShellActive(true);
      onToast('Built-in Phone Linux ready!');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Built-in Phone Linux installation failed.';
      setLinuxError(msg);
      setLinuxSetupEvent({ stage: 'error', progress: 0, message: msg });
    } finally {
      setLinuxInstalling(false);
    }
  }

  async function handleRefreshLocalLinuxStatus() {
    setLinuxRefreshBusy(true);
    try {
      const status = await getLocalShellStatus();
      onLocalShellStatusChange(status);
    } finally {
      setLinuxRefreshBusy(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-3 sm:p-4"
    >
      <div className="w-full max-w-xl max-h-[90vh] flex flex-col bg-white border border-[#E2E6EC] rounded-2xl shadow-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E2E6EC] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2">
            <Settings className="w-4 h-4 text-[#1D4ED8]" aria-hidden="true" />
            <h2 id="settings-modal-title" className="font-display text-base font-bold text-[#0F172A]">
              Settings & Updates
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded-md text-[#64748B] hover:text-[#0F172A] hover:bg-[#F0F2F6] cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div className="px-4 pt-3 border-b border-[#E2E6EC] grid grid-cols-3 gap-1 shrink-0">
          {[
            { id: 'updates' as const, label: 'Updates & AI', icon: RefreshCw },
            { id: 'linux' as const, label: 'Phone Linux', icon: Terminal },
            { id: 'apk' as const, label: 'APK Build', icon: Smartphone },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`inline-flex items-center justify-center gap-1.5 px-2 py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'border-[#1D4ED8] text-[#1D4ED8]'
                    : 'border-transparent text-[#64748B] hover:text-[#0F172A]'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        <div className="p-5 overflow-y-auto space-y-5 flex-1">
          {tab === 'updates' && (
            <>
              <div className="p-3.5 rounded-xl bg-[#F6F7F9] border border-[#E2E6EC] flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-[#0F172A]">
                    HandsMobile v{identity.version}
                    {identity.build > 0 ? ` · Build #${identity.build}` : ''}
                  </p>
                  <p className="text-[11px] text-[#64748B] mt-0.5 truncate">
                    {isNativeApk
                      ? `${identity.packageId || 'ai.handsmb'}${identity.signingSha256 ? ` · Key ${identity.signingSha256.slice(0, 8).toUpperCase()}` : ''}`
                      : 'Preview mode — APK builds install updates directly on Android'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleCheckUpdates()}
                  disabled={checkingUpdate}
                  className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg cursor-pointer disabled:opacity-60 shrink-0 whitespace-nowrap"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${checkingUpdate ? 'animate-spin' : ''}`} aria-hidden="true" />
                  <span>{checkingUpdate ? 'Checking...' : 'Check builds'}</span>
                </button>
              </div>

              {updateError && (
                <div role="alert" className="flex items-start gap-2 p-3 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#B91C1C]">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{updateError}</span>
                </div>
              )}

              {updateResult && (
                <div
                  className={`p-3.5 rounded-xl border space-y-2.5 ${
                    updateResult.hasUpdate
                      ? 'bg-[#EFF6FF] border-[#BFDBFE]'
                      : updateResult.configured === false
                        ? 'bg-[#F8FAFC] border-[#CBD5E1]'
                        : 'bg-[#F0FDF4] border-[#BBF7D0]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p
                        className={`text-xs font-semibold ${
                          updateResult.hasUpdate
                            ? 'text-[#1E40AF]'
                            : updateResult.configured === false
                              ? 'text-[#334155]'
                              : 'text-[#166534]'
                        }`}
                      >
                        {updateResult.hasUpdate
                          ? updateResult.latestBuild > 0
                            ? `New build ready: Build #${updateResult.latestBuild} (v${updateResult.latestVersion})`
                            : `New build ready: v${updateResult.latestVersion}`
                          : updateResult.configured === false
                            ? 'Ready once built via GitHub Actions'
                            : updateResult.latestBuild > 0
                              ? `Up to date (Build #${updateResult.latestBuild})`
                              : `Up to date (v${updateResult.latestVersion})`}
                      </p>
                      {(updateResult.releaseName || updateResult.message) && (
                        <p className="text-[11px] text-[#475569] mt-0.5">
                          {updateResult.releaseName || updateResult.message}
                          {updateResult.publishedAt
                            ? ` · ${new Date(updateResult.publishedAt).toLocaleDateString()}`
                            : ''}
                        </p>
                      )}
                    </div>
                    {updateResult.releaseUrl && (
                      <a
                        href={updateResult.releaseUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-[#1D4ED8] hover:underline shrink-0"
                      >
                        <span>Build</span>
                        <ExternalLink className="w-3 h-3" aria-hidden="true" />
                      </a>
                    )}
                  </div>

                  {updateResult.releaseNotes && (
                    <pre className="max-h-28 overflow-y-auto whitespace-pre-wrap text-[11px] font-mono bg-white/80 border border-[#E2E6EC] rounded-lg p-2.5 text-[#334155]">
                      {updateResult.releaseNotes}
                    </pre>
                  )}

                  {apkUpdateProgress && (
                    <div
                      role="status"
                      className={`p-3 rounded-lg border space-y-2 ${
                        apkUpdateProgress.stage === 'error'
                          ? 'bg-[#FEF2F2] border-[#FECACA] text-[#B91C1C]'
                          : apkUpdateProgress.stage === 'ready' || apkUpdateProgress.stage === 'installing'
                            ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#166534]'
                            : 'bg-white border-[#BFDBFE] text-[#1E40AF]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-semibold">{apkUpdateProgress.message}</span>
                        {(apkUpdateProgress.stage === 'downloading' ||
                          apkUpdateProgress.stage === 'verifying' ||
                          apkUpdateProgress.stage === 'ready' ||
                          apkUpdateProgress.stage === 'installing') && (
                          <span className="font-mono text-[11px] font-semibold tabular-nums shrink-0">
                            {apkUpdateProgress.progress}%
                          </span>
                        )}
                      </div>

                      {(apkUpdateProgress.stage === 'downloading' ||
                        apkUpdateProgress.stage === 'verifying' ||
                        apkUpdateProgress.stage === 'ready' ||
                        apkUpdateProgress.stage === 'installing') && (
                        <>
                          <div className="w-full h-2 rounded-full bg-[#E2E6EC] overflow-hidden">
                            <div
                              className={`h-full transition-all duration-150 ${
                                apkUpdateProgress.stage === 'ready' || apkUpdateProgress.stage === 'installing'
                                  ? 'bg-[#15803D]'
                                  : 'bg-[#1D4ED8]'
                              }`}
                              style={{ width: `${Math.max(4, Math.min(100, apkUpdateProgress.progress))}%` }}
                            />
                          </div>
                          <div className="flex items-center justify-between text-[11px] font-mono opacity-85">
                            <span>
                              {apkUpdateProgress.totalBytes > 0
                                ? `${formatBytes(apkUpdateProgress.downloadedBytes)} / ${formatBytes(apkUpdateProgress.totalBytes)}`
                                : formatBytes(apkUpdateProgress.downloadedBytes)}
                            </span>
                            {apkUpdateProgress.speedBytesPerSec > 0 && apkUpdateProgress.stage === 'downloading' && (
                              <span>{formatBytes(apkUpdateProgress.speedBytesPerSec)}/s</span>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  )}

                  {updateResult.hasUpdate && updateResult.apkAsset && (
                    <div className="flex flex-wrap items-center gap-2">
                      {apkUpdateProgress?.stage === 'downloading' ? (
                        <button
                          type="button"
                          onClick={() => void onCancelApkUpdate()}
                          className="w-full inline-flex items-center justify-center gap-2 h-10 px-4 text-xs font-semibold text-[#B91C1C] bg-white hover:bg-[#FEF2F2] border border-[#FECACA] rounded-lg cursor-pointer"
                        >
                          <X className="w-4 h-4" aria-hidden="true" />
                          <span>Cancel download</span>
                        </button>
                      ) : (apkUpdateProgress?.stage === 'ready' ||
                          apkUpdateProgress?.stage === 'installing' ||
                          identity.hasReadyInstaller) && isNativeApk ? (
                        <>
                          <button
                            type="button"
                            onClick={() => void onReopenApkInstaller()}
                            className="flex-1 min-w-[160px] inline-flex items-center justify-center gap-2 h-10 px-4 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-lg cursor-pointer"
                          >
                            <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                            <span>Install Downloaded APK</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDownloadApk()}
                            disabled={startingApkUpdate}
                            className="h-10 px-3 text-xs font-medium text-[#334155] bg-white hover:bg-[#F0F2F6] border border-[#CBD2DC] rounded-lg cursor-pointer disabled:opacity-60"
                          >
                            Redownload
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void handleDownloadApk()}
                          disabled={startingApkUpdate || apkUpdateProgress?.stage === 'verifying'}
                          className="w-full inline-flex items-center justify-center gap-2 h-10 px-4 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg cursor-pointer disabled:opacity-60"
                        >
                          {startingApkUpdate || apkUpdateProgress?.stage === 'verifying' ? (
                            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                          ) : (
                            <Download className="w-4 h-4" aria-hidden="true" />
                          )}
                          <span>
                            {apkUpdateProgress?.stage === 'verifying'
                              ? 'Verifying APK...'
                              : startingApkUpdate
                                ? 'Starting download...'
                                : isNativeApk
                                  ? `Download & Install APK (${formatBytes(updateResult.apkAsset.size)})`
                                  : `Download APK (${formatBytes(updateResult.apkAsset.size)})`}
                          </span>
                        </button>
                      )}
                    </div>
                  )}

                  {updateResult.hasUpdate && !updateResult.apkAsset && (
                    <p className="text-[11px] text-[#B45309]">
                      This build has no APK file attached yet. Wait a minute for GitHub Actions to finish uploading.
                    </p>
                  )}
                </div>
              )}

              <form onSubmit={handleSaveGeneral} className="space-y-4">
                <div>
                  <label htmlFor="settings-backend-url" className="flex items-center gap-1.5 text-xs font-medium text-[#334155] mb-1.5">
                    <Server className="w-3.5 h-3.5 text-[#1D4ED8]" aria-hidden="true" />
                    <span>Deployed Backend URL (for Cloudflare Workers AI in APK)</span>
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      id="settings-backend-url"
                      type="text"
                      value={backendUrlInput}
                      onChange={(e) => {
                        setBackendUrlInput(e.target.value);
                        setBackendStatus(null);
                      }}
                      placeholder={
                        isNativeCapacitorEnvironment()
                          ? DEFAULT_HOSTED_BACKEND_URLS[0]
                          : 'https://handsmobile.ai.studio'
                      }
                      className="flex-1 min-w-0 h-10 px-3 text-sm font-mono bg-[#F6F7F9] border border-[#CBD2DC] rounded-lg text-[#0F172A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] focus-visible:bg-white"
                    />
                    <button
                      type="button"
                      onClick={() => void handleTestBackend(backendUrlInput)}
                      disabled={testingBackend}
                      className="h-10 px-3 text-xs font-medium text-[#0F172A] bg-[#F0F2F6] hover:bg-[#E2E6EC] border border-[#CBD2DC] rounded-lg cursor-pointer shrink-0 disabled:opacity-60"
                    >
                      {testingBackend ? 'Testing...' : 'Test'}
                    </button>
                    {backendUrlInput.trim() &&
                      backendUrlInput.trim() !== DEFAULT_HOSTED_BACKEND_URLS[0] && (
                        <button
                          type="button"
                          onClick={() => {
                            const nextDefault = isNativeCapacitorEnvironment()
                              ? DEFAULT_HOSTED_BACKEND_URLS[0]
                              : '';
                            setBackendUrlInput(nextDefault);
                            setBackendStatus(null);
                            void handleTestBackend(nextDefault);
                          }}
                          className="h-10 px-2.5 text-xs font-medium text-[#475569] hover:text-[#0F172A] bg-white hover:bg-[#F6F7F9] border border-[#CBD2DC] rounded-lg cursor-pointer shrink-0"
                        >
                          Default
                        </button>
                      )}
                  </div>
                  <p className="mt-1 text-[11px] text-[#64748B]">
                    Backend updates (AI models, failover keys, prompts, search) apply live without rebuilding the APK, and new APK builds work independently without redeploying the website.
                  </p>
                  <p className="mt-1 text-[11px] text-[#64748B]">
                    Keep keys strictly in server Secrets: set <code className="font-mono text-[#0F172A]">CLOUDFLARE_ACCOUNT_ID</code> &amp; <code className="font-mono text-[#0F172A]">CLOUDFLARE_API_TOKEN</code> for Account 1, and add <code className="font-mono text-[#0F172A]">CLOUDFLARE_ACCOUNT_ID_2</code> &amp; <code className="font-mono text-[#0F172A]">CLOUDFLARE_API_TOKEN_2</code> to auto-switch when Account 1 quota finishes.
                  </p>
                  {backendStatus && (
                    <div
                      data-testid="backend-connection-status"
                      className={`mt-2 flex items-start gap-2 p-2.5 rounded-lg border text-xs ${
                        backendStatus.ok
                          ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#166534]'
                          : 'bg-[#FEF2F2] border-[#FECACA] text-[#B91C1C]'
                      }`}
                    >
                      {backendStatus.ok ? (
                        <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                      ) : (
                        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                      )}
                      <span>{backendStatus.message}</span>
                    </div>
                  )}
                  {backendStatus?.pool && (
                    <div
                      data-testid="cloudflare-pool-card"
                      className="mt-2.5 rounded-xl border border-[#E2E6EC] bg-[#F8FAFC] p-3 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="text-xs font-semibold text-[#0F172A]">
                          Cloudflare Workers AI Accounts
                        </span>
                        <span
                          className={`text-[11px] font-medium px-2 py-0.5 rounded-md border ${
                            backendStatus.pool.failoverReady
                              ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#166534]'
                              : 'bg-white border-[#CBD2DC] text-[#475569]'
                          }`}
                        >
                          {backendStatus.pool.failoverReady
                            ? `${backendStatus.pool.configuredCount} accounts · Auto-failover on`
                            : `${backendStatus.pool.configuredCount} configured · Add backup in Secrets`}
                        </span>
                      </div>

                      {backendStatus.pool.accounts.length > 0 ? (
                        <div className="space-y-1.5">
                          {backendStatus.pool.accounts.map((acc) => {
                            const cooldownMins = Math.max(1, Math.ceil(acc.cooldownRemainingSec / 60));
                            const badgeText =
                              acc.status === 'cooldown'
                                ? `Cooldown (${cooldownMins}m)`
                                : acc.status === 'incomplete'
                                  ? 'Incomplete'
                                  : acc.status === 'invalid'
                                    ? 'Invalid ID'
                                    : acc.active
                                      ? 'Active'
                                      : 'Standby';
                            const badgeStyle =
                              acc.status === 'cooldown' || acc.status === 'incomplete' || acc.status === 'invalid'
                                ? 'bg-[#FFFBEB] border-[#FDE68A] text-[#B45309]'
                                : acc.active
                                  ? 'bg-[#EFF6FF] border-[#BFDBFE] text-[#1D4ED8]'
                                  : 'bg-white border-[#CBD2DC] text-[#475569]';
                            return (
                              <div
                                key={`${acc.slot}-${acc.label}`}
                                className="flex items-center justify-between gap-2 rounded-lg bg-white border border-[#E2E6EC] px-2.5 py-1.5 text-xs"
                              >
                                <div className="min-w-0">
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <span className="font-medium text-[#0F172A]">{acc.label}</span>
                                    <span className="font-mono text-[11px] text-[#64748B]">{acc.accountHint}</span>
                                  </div>
                                  {acc.note && (
                                    <p className="text-[11px] text-[#B45309] truncate mt-0.5">{acc.note}</p>
                                  )}
                                </div>
                                <span className={`shrink-0 text-[11px] font-medium px-2 py-0.5 rounded-md border ${badgeStyle}`}>
                                  {badgeText}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <p className="text-[11px] text-[#64748B]">
                          No Cloudflare accounts configured yet on this server.
                        </p>
                      )}

                      {!backendStatus.pool.failoverReady && (
                        <p className="text-[11px] text-[#475569] leading-relaxed">
                          To add Account 2 without removing Account 1, set <code className="font-mono text-[#0F172A]">CLOUDFLARE_ACCOUNT_ID_2</code> and <code className="font-mono text-[#0F172A]">CLOUDFLARE_API_TOKEN_2</code> in Server Secrets and redeploy.
                        </p>
                      )}
                    </div>
                  )}
                </div>

                <label className="flex items-center gap-2.5 text-xs text-[#334155] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoCheck}
                    onChange={(e) => setAutoCheck(e.target.checked)}
                    className="w-4 h-4 accent-[#1D4ED8] rounded"
                  />
                  <span>Check for new APK builds automatically on launch</span>
                </label>

                {generalError && (
                  <div role="alert" className="flex items-start gap-2 text-xs text-[#B91C1C]">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{generalError}</span>
                  </div>
                )}

                <div className="flex items-center justify-end gap-2">
                  <button
                    type="submit"
                    className="h-9 px-4 text-xs font-medium text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-lg cursor-pointer"
                  >
                    Save settings
                  </button>
                </div>
              </form>

              <div className="border-t border-[#E2E6EC] pt-4 flex items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold text-[#0F172A]">Saved chat & terminal history</p>
                  <p className="text-[11px] text-[#64748B]">
                    Stored locally in this browser or APK only.
                  </p>
                </div>
                {!confirmClearHistory ? (
                  <button
                    type="button"
                    onClick={() => setConfirmClearHistory(true)}
                    className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-[#B91C1C] bg-[#FEF2F2] hover:bg-[#FEE2E2] border border-[#FECACA] rounded-lg cursor-pointer shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Clear</span>
                  </button>
                ) : (
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => setConfirmClearHistory(false)}
                      className="h-8 px-2.5 text-xs text-[#475569] bg-[#F0F2F6] rounded-lg cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onClearSavedHistory();
                        setConfirmClearHistory(false);
                        onToast('Cleared saved chat and terminal history');
                      }}
                      className="h-8 px-2.5 text-xs font-medium text-white bg-[#B91C1C] rounded-lg cursor-pointer"
                    >
                      Confirm
                    </button>
                  </div>
                )}
              </div>
            </>
          )}

          {tab === 'linux' && (
            <>
              <div className="p-4 rounded-xl bg-[#F6F7F9] border border-[#E2E6EC] space-y-3.5">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-xs font-semibold text-[#0F172A]">
                      Built-in Phone Linux Terminal (No Termux or PRoot)
                    </p>
                    <p className="text-[11px] text-[#64748B] mt-0.5 leading-relaxed">
                      Runs native <span className="font-mono">bash</span>, <span className="font-mono">git</span>,{' '}
                      <span className="font-mono">node</span>, <span className="font-mono">npm</span>,{' '}
                      <span className="font-mono">python3</span>, and <span className="font-mono">pkg</span> directly inside the HandsMobile APK.
                    </p>
                  </div>
                  {localShellStatus?.isNative && (
                    <button
                      type="button"
                      onClick={() => void handleRefreshLocalLinuxStatus()}
                      disabled={linuxRefreshBusy || linuxInstalling}
                      aria-label="Refresh Phone Linux status"
                      className="h-8 px-2.5 text-[11px] font-medium text-[#334155] bg-white hover:bg-[#F0F2F6] border border-[#CBD2DC] rounded-lg cursor-pointer disabled:opacity-50 shrink-0"
                    >
                      {linuxRefreshBusy ? 'Checking...' : 'Check'}
                    </button>
                  )}
                </div>

                {!localShellStatus?.isNative ? (
                  <div className="p-3 rounded-lg bg-white border border-[#E2E6EC] space-y-2 text-xs text-[#475569]">
                    <p className="font-medium text-[#0F172A]">
                      Available inside the Android APK
                    </p>
                    <p className="text-[11px] leading-relaxed">
                      You are currently viewing the web preview. Install the HandsMobile Android APK (built with{' '}
                      <span className="font-mono">ai.handsmb</span> &amp; <span className="font-mono">targetSdk 28</span>)
                      to download and run the built-in Linux toolchain right on your phone without PRoot or root.
                    </p>
                  </div>
                ) : (
                  <>
                    <div
                      className={`p-3 rounded-lg border flex flex-wrap items-center justify-between gap-2.5 ${
                        localShellStatus.ready
                          ? 'bg-[#F0FDF4] border-[#BBF7D0]'
                          : 'bg-white border-[#CBD2DC]'
                      }`}
                    >
                      <div className="min-w-0">
                        <p className={`text-xs font-semibold ${localShellStatus.ready ? 'text-[#166534]' : 'text-[#0F172A]'}`}>
                          {localShellStatus.ready
                            ? `Ready (${localShellStatus.arch} · targetSdk ${localShellStatus.targetSdk})`
                            : `Not installed yet (${localShellStatus.arch})`}
                        </p>
                        <p className="text-[11px] font-mono text-[#64748B] truncate mt-0.5">
                          {localShellStatus.workspaceDir}
                        </p>
                      </div>

                      {localShellStatus.ready && (
                        <button
                          type="button"
                          onClick={() => {
                            const next = !localShellActive;
                            onToggleLocalShellActive(next);
                            onToast(next ? 'Switched workspace to Phone Linux' : 'Switched to Cloud workspace');
                          }}
                          className={`h-8 px-3 text-xs font-semibold rounded-lg border cursor-pointer shrink-0 ${
                            localShellActive
                              ? 'bg-[#15803D] text-white border-[#15803D]'
                              : 'bg-white text-[#0F172A] border-[#CBD2DC] hover:bg-[#F0F2F6]'
                          }`}
                        >
                          {localShellActive ? 'Active Mode ✓' : 'Use Phone Linux'}
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                      {(
                        [
                          ['bash', localShellStatus.tools.bash],
                          ['git', localShellStatus.tools.git],
                          ['node', localShellStatus.tools.node],
                          ['npm', localShellStatus.tools.npm],
                          ['python3', localShellStatus.tools.python3],
                        ] as const
                      ).map(([toolName, ver]) => {
                        const ok = Boolean(ver);
                        return (
                          <div
                            key={toolName}
                            className={`px-2.5 py-2 rounded-lg border text-[11px] ${
                              ok
                                ? 'bg-white border-[#BBF7D0] text-[#166534]'
                                : 'bg-white border-[#E2E6EC] text-[#64748B]'
                            }`}
                          >
                            <div className="font-mono font-semibold flex items-center justify-between gap-1">
                              <span>{toolName}</span>
                              <span>{ok ? '✓' : '—'}</span>
                            </div>
                            <p className="font-mono text-[10px] truncate opacity-80 mt-0.5">
                              {ver || 'Not installed'}
                            </p>
                          </div>
                        );
                      })}
                    </div>

                    {localShellStatus.installed &&
                      (() => {
                        const assessment = classifyToolchainStatus(localShellStatus.tools);
                        if (!assessment.repairHint) return null;
                        return (
                          <div
                            role="status"
                            className="flex items-start gap-2 p-2.5 rounded-lg bg-[#FFFBEB] border border-[#FDE68A] text-[11px] text-[#92400E]"
                          >
                            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#D97706]" aria-hidden="true" />
                            <span>{assessment.repairHint}</span>
                          </div>
                        );
                      })()}

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleSetupLocalLinux(false)}
                        disabled={linuxInstalling}
                        className="inline-flex items-center justify-center gap-2 h-9 px-4 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg cursor-pointer disabled:opacity-60"
                      >
                        {linuxInstalling ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <Download className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                        <span>
                          {linuxInstalling
                            ? 'Installing Linux...'
                            : localShellStatus.ready
                              ? 'Verify / Update Packages'
                              : 'Install Built-in Linux (~110 MB)'}
                        </span>
                      </button>

                      {localShellStatus.installed && !linuxInstalling && (
                        <button
                          type="button"
                          onClick={() => void handleSetupLocalLinux(true)}
                          className="h-9 px-3 text-xs font-medium text-[#334155] bg-white hover:bg-[#F0F2F6] border border-[#CBD2DC] rounded-lg cursor-pointer"
                        >
                          Clean Reinstall
                        </button>
                      )}
                    </div>
                  </>
                )}

                {linuxSetupEvent && (
                  <div
                    role="status"
                    className={`p-3 rounded-lg border space-y-2 ${
                      linuxSetupEvent.stage === 'error'
                        ? 'bg-[#FEF2F2] border-[#FECACA]'
                        : linuxSetupEvent.stage === 'ready'
                          ? 'bg-[#F0FDF4] border-[#BBF7D0]'
                          : 'bg-[#EFF6FF] border-[#BFDBFE]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span
                        className={`font-semibold truncate ${
                          linuxSetupEvent.stage === 'error'
                            ? 'text-[#B91C1C]'
                            : linuxSetupEvent.stage === 'ready'
                              ? 'text-[#166534]'
                              : 'text-[#1E40AF]'
                        }`}
                      >
                        {linuxSetupEvent.message}
                      </span>
                      <span className="font-mono text-[11px] font-semibold tabular-nums shrink-0">
                        {linuxSetupEvent.progress}%
                      </span>
                    </div>
                    <div className="w-full h-2 rounded-full bg-white/80 border border-[#CBD2DC] overflow-hidden">
                      <div
                        className={`h-full transition-all duration-200 ${
                          linuxSetupEvent.stage === 'error'
                            ? 'bg-[#B91C1C]'
                            : linuxSetupEvent.stage === 'ready'
                              ? 'bg-[#15803D]'
                              : 'bg-[#1D4ED8]'
                        }`}
                        style={{ width: `${Math.max(0, Math.min(100, linuxSetupEvent.progress))}%` }}
                      />
                    </div>
                    {linuxLogs.length > 0 && (
                      <pre className="max-h-36 overflow-y-auto p-2.5 rounded-lg bg-[#0F172A] text-[#E2E8F0] font-mono text-[10px] leading-relaxed whitespace-pre-wrap break-all">
                        {linuxLogs.join('\n')}
                      </pre>
                    )}
                  </div>
                )}

                {linuxError && (
                  <div role="alert" className="flex items-start gap-2 text-xs text-[#B91C1C]">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{linuxError}</span>
                  </div>
                )}
              </div>

              <details className="rounded-xl border border-[#E2E6EC] bg-white p-3.5 space-y-3">
                <summary className="text-xs font-semibold text-[#334155] cursor-pointer select-none">
                  Advanced: External Termux Ubuntu PRoot Bridge (Optional)
                </summary>

                <div className="pt-3 space-y-4">
                  {prootConnection && (
                    <div className="p-3.5 rounded-xl bg-[#F0FDF4] border border-[#BBF7D0] flex items-center justify-between gap-3">
                      <div className="min-w-0 flex items-start gap-2">
                        <CheckCircle2 className="w-4 h-4 text-[#15803D] mt-0.5 shrink-0" aria-hidden="true" />
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-[#166534]">
                            Connected ({prootConnection.engine})
                          </p>
                          <p className="text-[11px] font-mono text-[#15803D] truncate">
                            {prootConnection.baseUrl}
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          onDisconnectProot();
                          setProotError(null);
                          onClose();
                        }}
                        className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-[#B91C1C] bg-white border border-[#FECACA] hover:bg-[#FEF2F2] rounded-lg cursor-pointer shrink-0"
                      >
                        <Unplug className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Disconnect</span>
                      </button>
                    </div>
                  )}

                  <div className="p-3.5 rounded-xl bg-[#F6F7F9] border border-[#E2E6EC] space-y-3">
                    <div className="flex items-stretch gap-2">
                      <pre className="flex-1 min-w-0 overflow-x-auto px-3 py-2 rounded-lg bg-[#0F172A] text-[#F1F5F9] font-mono text-[11px] leading-relaxed">
                        {oneLineInstallCmd}
                      </pre>
                      <button
                        type="button"
                        onClick={() => void handleCopyInstallCommand()}
                        aria-label="Copy Termux install command"
                        className="inline-flex items-center justify-center gap-1.5 px-3 text-xs font-medium text-[#0F172A] bg-white hover:bg-[#F0F2F6] border border-[#CBD2DC] rounded-lg cursor-pointer shrink-0"
                      >
                        {copiedInstallCmd ? (
                          <Check className="w-3.5 h-3.5 text-[#15803D]" aria-hidden="true" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                        <span className="hidden sm:inline">{copiedInstallCmd ? 'Copied' : 'Copy'}</span>
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                      <p className="text-[11px] text-[#475569]">
                        Or download the single script directly:
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleDownloadProotScript()}
                          disabled={prootDownload.status === 'downloading'}
                          className="inline-flex items-center justify-center gap-1.5 h-8 px-3 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg cursor-pointer shrink-0 whitespace-nowrap disabled:opacity-60"
                        >
                          {prootDownload.status === 'downloading' ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <Download className="w-3.5 h-3.5" aria-hidden="true" />
                          )}
                          <span>
                            {prootDownload.status === 'downloading'
                              ? `Downloading ${prootDownload.progress}%`
                              : prootDownload.status === 'done'
                                ? 'Download again'
                                : 'Download .sh script'}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleCopyFullScript()}
                          className="inline-flex items-center justify-center gap-1.5 h-8 px-2.5 text-xs font-medium text-[#0F172A] bg-white hover:bg-[#F0F2F6] border border-[#CBD2DC] rounded-lg cursor-pointer shrink-0 whitespace-nowrap"
                        >
                          {copiedFullScript ? (
                            <Check className="w-3.5 h-3.5 text-[#15803D]" aria-hidden="true" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                          )}
                          <span>{copiedFullScript ? 'Script copied' : 'Copy script'}</span>
                        </button>
                      </div>
                    </div>

                    {prootDownload.status !== 'idle' && (
                      <div
                        role="status"
                        className={`p-3 rounded-lg border space-y-2 ${
                          prootDownload.status === 'error'
                            ? 'bg-[#FEF2F2] border-[#FECACA]'
                            : prootDownload.status === 'done'
                              ? 'bg-[#F0FDF4] border-[#BBF7D0]'
                              : 'bg-[#EFF6FF] border-[#BFDBFE]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-semibold">{prootDownload.message}</span>
                          <span className="font-mono text-[11px] font-semibold tabular-nums">
                            {prootDownload.progress}%
                          </span>
                        </div>
                        <div className="w-full h-2 rounded-full bg-white/80 border border-[#CBD2DC] overflow-hidden">
                          <div
                            className="h-full bg-[#1D4ED8] transition-all duration-200"
                            style={{ width: `${prootDownload.progress}%` }}
                          />
                        </div>
                        {prootDownload.status === 'done' && (
                          <div className="flex flex-wrap items-center gap-3 text-[11px]">
                            <a
                              href={installScriptUrl}
                              download="install-handsmobile-proot.sh"
                              className="font-medium text-[#1D4ED8] hover:underline"
                            >
                              Direct download link
                            </a>
                            <button
                              type="button"
                              onClick={() => setShowScriptPreview((prev) => !prev)}
                              className="font-medium text-[#334155] hover:underline cursor-pointer"
                            >
                              {showScriptPreview ? 'Hide script' : 'View script'}
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {showScriptPreview && (
                      <pre className="max-h-40 overflow-auto p-2.5 rounded-lg bg-[#0F172A] text-[#E2E8F0] font-mono text-[10px] leading-relaxed">
                        {buildSingleFileProotInstaller()}
                      </pre>
                    )}
                  </div>

                  <form onSubmit={handleConnectProot} className="space-y-3">
                    <div>
                      <label htmlFor="proot-bridge-url" className="block text-xs font-medium text-[#334155] mb-1">
                        Ubuntu PRoot bridge URL
                      </label>
                      <input
                        id="proot-bridge-url"
                        type="text"
                        value={prootUrlInput}
                        onChange={(e) => setProotUrlInput(e.target.value)}
                        placeholder="http://127.0.0.1:4141"
                        className="w-full h-9 px-3 text-xs font-mono bg-[#F6F7F9] border border-[#CBD2DC] rounded-lg text-[#0F172A]"
                      />
                    </div>
                    <div>
                      <label htmlFor="proot-bridge-token" className="block text-xs font-medium text-[#334155] mb-1">
                        Pairing token (printed by Termux)
                      </label>
                      <input
                        id="proot-bridge-token"
                        type="password"
                        value={prootTokenInput}
                        onChange={(e) => setProotTokenInput(e.target.value)}
                        placeholder="Paste Bearer token"
                        autoComplete="off"
                        className="w-full h-9 px-3 text-xs font-mono bg-[#F6F7F9] border border-[#CBD2DC] rounded-lg text-[#0F172A]"
                      />
                    </div>
                    <label className="flex items-center gap-2 text-xs text-[#334155] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={rememberToken}
                        onChange={(e) => setRememberToken(e.target.checked)}
                        className="w-4 h-4 accent-[#1D4ED8] rounded"
                      />
                      <span>Remember pairing token on this device</span>
                    </label>
                    {prootError && (
                      <div role="alert" className="flex items-start gap-2 text-xs text-[#B91C1C]">
                        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                        <span>{prootError}</span>
                      </div>
                    )}
                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={testingProot}
                        className="h-9 px-4 text-xs font-medium text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-lg cursor-pointer disabled:opacity-60"
                      >
                        {testingProot ? 'Connecting...' : 'Connect PRoot'}
                      </button>
                    </div>
                  </form>
                </div>
              </details>
            </>
          )}

          {tab === 'apk' && (
            <div className="space-y-4 text-xs text-[#334155] leading-relaxed">
              <div className="p-3.5 rounded-xl bg-[#F6F7F9] border border-[#E2E6EC] space-y-1.5">
                <p className="font-semibold text-[#0F172A]">Consistent signing & automatic build updates</p>
                <p className="text-[#475569]">
                  Every push to <span className="font-mono">main</span> signs the APK with the same project debug keystore and publishes a fresh build to the rolling <span className="font-mono">latest</span> GitHub Release so updates install smoothly over the existing APK—no version bump or repo input needed.
                </p>
              </div>

              <div className="space-y-1.5">
                <p className="font-semibold text-[#0F172A]">1. Connect APK to your AI Studio backend</p>
                <p className="text-[#475569]">
                  Publish this app in AI Studio (Cloud Run) to start the backend website. Either paste that <span className="font-mono">https://...</span> URL once in <strong>Updates &amp; AI → Backend URL</strong>, or save it in your GitHub repository variable <span className="font-mono">HANDSMOBILE_BACKEND_URL</span> so every built APK has it built in automatically.
                </p>
              </div>

              <div className="space-y-1.5">
                <p className="font-semibold text-[#0F172A]">2. Built-in Phone Linux &amp; clean installs</p>
                <p className="text-[#475569]">
                  This build uses package ID <span className="font-mono">ai.handsmb</span> and <span className="font-mono">targetSdk 28</span> so Android can execute downloaded Linux binaries directly inside the app. If you had an earlier <span className="font-mono">com.handsmobile.app</span> build installed, you can remove that older copy once; all future <span className="font-mono">ai.handsmb</span> builds update smoothly in place.
                </p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
