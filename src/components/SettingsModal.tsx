import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  RefreshCw,
  Settings,
  Smartphone,
  Terminal,
  Trash2,
  Unplug,
  X,
} from 'lucide-react';
import { FormEvent, useState } from 'react';
import {
  AppSettings,
  UpdateCheckResult,
  formatBytes,
  getAppVersion,
  getNativeApkUpdater,
  normalizeGithubRepo,
  resolveApiUrl,
  validateBackendUrl,
  validateProotBridgeUrl,
} from '../lib/appConfig';
import { downloadProotInstallerScript } from '../lib/prootBridgeKit';
import { ProotConnection, probeProotBridge } from '../lib/prootClient';

export type SettingsTab = 'updates' | 'proot' | 'apk';

interface SettingsModalProps {
  open: boolean;
  initialTab?: SettingsTab;
  onClose: () => void;
  settings: AppSettings;
  onSaveSettings: (next: AppSettings) => void;
  prootConnection: ProotConnection | null;
  onConnectProot: (conn: ProotConnection) => void;
  onDisconnectProot: () => void;
  updateResult: UpdateCheckResult | null;
  onUpdateResult: (res: UpdateCheckResult | null) => void;
  onClearSavedHistory: () => void;
  onToast: (msg: string) => void;
}

export function SettingsModal({
  open,
  initialTab = 'updates',
  onClose,
  settings,
  onSaveSettings,
  prootConnection,
  onConnectProot,
  onDisconnectProot,
  updateResult,
  onUpdateResult,
  onClearSavedHistory,
  onToast,
}: SettingsModalProps) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [githubRepoInput, setGithubRepoInput] = useState(settings.githubRepo);
  const [backendUrlInput, setBackendUrlInput] = useState(settings.backendUrl);
  const [autoCheck, setAutoCheck] = useState(settings.autoCheckUpdates);
  const [generalError, setGeneralError] = useState<string | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [installingApk, setInstallingApk] = useState(false);
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);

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

  if (!open) return null;

  const currentVersion = getAppVersion();
  const isNativeApk = Boolean(getNativeApkUpdater());
  const installScriptOrigin = (
    settings.backendUrl || (typeof window !== 'undefined' ? window.location.origin : '')
  ).replace(/\/+$/, '');
  const oneLineInstallCmd = `curl -fsSL ${installScriptOrigin}/api/proot/install.sh | bash`;

  function handleSaveGeneral(e: FormEvent) {
    e.preventDefault();
    setGeneralError(null);

    const backendCheck = validateBackendUrl(backendUrlInput);
    if (!backendCheck.valid) {
      setGeneralError(backendCheck.reason ?? 'Invalid backend URL.');
      return;
    }

    let cleanedRepo = '';
    if (githubRepoInput.trim()) {
      const repoCheck = normalizeGithubRepo(githubRepoInput);
      if (!repoCheck.valid) {
        setGeneralError(repoCheck.reason ?? 'Invalid GitHub repository.');
        return;
      }
      cleanedRepo = repoCheck.repo;
      setGithubRepoInput(cleanedRepo);
    }

    onSaveSettings({
      ...settings,
      backendUrl: backendCheck.normalizedUrl,
      githubRepo: cleanedRepo,
      autoCheckUpdates: autoCheck,
    });
    setBackendUrlInput(backendCheck.normalizedUrl);
    onToast('Settings saved');
  }

  async function handleCheckUpdates() {
    setUpdateError(null);
    const repoCheck = normalizeGithubRepo(githubRepoInput);
    if (!repoCheck.valid) {
      setUpdateError(repoCheck.reason ?? 'Enter your GitHub repo (owner/repo) first.');
      return;
    }

    const backendCheck = validateBackendUrl(backendUrlInput);
    const base = backendCheck.valid ? backendCheck.normalizedUrl : settings.backendUrl;

    setCheckingUpdate(true);
    try {
      const url = resolveApiUrl(
        `/api/updates/check?repo=${encodeURIComponent(repoCheck.repo)}&currentVersion=${encodeURIComponent(currentVersion)}`,
        base
      );
      const res = await fetch(url);
      const data = (await res.json().catch(() => ({}))) as UpdateCheckResult & { error?: string };
      if (!res.ok) {
        setUpdateError(data.error || `Could not check updates (HTTP ${res.status}).`);
        return;
      }
      onUpdateResult(data);
      onSaveSettings({
        ...settings,
        githubRepo: repoCheck.repo,
        backendUrl: base,
        autoCheckUpdates: autoCheck,
      });
      setGithubRepoInput(repoCheck.repo);
      if (data.hasUpdate) {
        onToast(`Update available: v${data.latestVersion}`);
      } else {
        onToast(`You are on the latest version (v${currentVersion})`);
      }
    } catch {
      setUpdateError('Network error while checking GitHub Releases.');
    } finally {
      setCheckingUpdate(false);
    }
  }

  async function handleDownloadApk() {
    const asset = updateResult?.apkAsset;
    if (!asset) return;

    const nativeUpdater = getNativeApkUpdater();
    if (nativeUpdater) {
      setInstallingApk(true);
      setUpdateError(null);
      try {
        const result = await nativeUpdater.downloadAndInstall({
          url: asset.downloadUrl,
          fileName: asset.name,
        });
        if (result.needsPermission) {
          setUpdateError(
            result.message ||
              'Allow "Install unknown apps" for HandsMobile in Android Settings, then tap Download & Install again.'
          );
        } else {
          onToast(result.message || 'Downloading APK update — confirm the Android installer prompt.');
        }
      } catch (err) {
        setUpdateError(err instanceof Error ? err.message : 'Native APK updater failed.');
      } finally {
        setInstallingApk(false);
      }
      return;
    }

    // Browser fallback: trigger direct APK file download
    const link = document.createElement('a');
    link.href = asset.downloadUrl;
    link.download = asset.name;
    link.rel = 'noopener noreferrer';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    onToast(`Downloading ${asset.name}`);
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

  function handleDownloadProotScript() {
    try {
      downloadProotInstallerScript();
      onToast('Downloaded install-handsmobile-proot.sh');
    } catch {
      setProotError('Could not download the installer script.');
    }
  }

  async function handleCopyInstallCommand() {
    try {
      await navigator.clipboard.writeText(oneLineInstallCmd);
      setCopiedInstallCmd(true);
      onToast('Copied one-line Termux command');
      setTimeout(() => setCopiedInstallCmd(false), 2000);
    } catch {
      setProotError('Could not copy automatically — select the command text above and copy it.');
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
            { id: 'updates' as const, label: 'Updates', icon: RefreshCw },
            { id: 'proot' as const, label: 'PRoot', icon: Terminal },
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
                <div>
                  <p className="text-xs font-semibold text-[#0F172A]">
                    HandsMobile v{currentVersion}
                  </p>
                  <p className="text-[11px] text-[#64748B] mt-0.5">
                    {isNativeApk
                      ? 'Running as installed Android APK (direct updates supported)'
                      : 'Running in browser mode (downloads APK file to install)'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleCheckUpdates()}
                  disabled={checkingUpdate}
                  className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg cursor-pointer disabled:opacity-60 shrink-0 whitespace-nowrap"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${checkingUpdate ? 'animate-spin' : ''}`} aria-hidden="true" />
                  <span>{checkingUpdate ? 'Checking...' : 'Check updates'}</span>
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
                      : 'bg-[#F0FDF4] border-[#BBF7D0]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p
                        className={`text-xs font-semibold ${
                          updateResult.hasUpdate ? 'text-[#1E40AF]' : 'text-[#166534]'
                        }`}
                      >
                        {updateResult.hasUpdate
                          ? `New update ready: v${updateResult.latestVersion}`
                          : `Up to date (v${updateResult.latestVersion})`}
                      </p>
                      <p className="text-[11px] text-[#475569] mt-0.5">
                        {updateResult.releaseName}
                        {updateResult.publishedAt
                          ? ` · ${new Date(updateResult.publishedAt).toLocaleDateString()}`
                          : ''}
                      </p>
                    </div>
                    {updateResult.releaseUrl && (
                      <a
                        href={updateResult.releaseUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-[#1D4ED8] hover:underline shrink-0"
                      >
                        <span>Release</span>
                        <ExternalLink className="w-3 h-3" aria-hidden="true" />
                      </a>
                    )}
                  </div>

                  {updateResult.releaseNotes && (
                    <pre className="max-h-28 overflow-y-auto whitespace-pre-wrap text-[11px] font-mono bg-white/80 border border-[#E2E6EC] rounded-lg p-2.5 text-[#334155]">
                      {updateResult.releaseNotes}
                    </pre>
                  )}

                  {updateResult.hasUpdate && updateResult.apkAsset && (
                    <button
                      type="button"
                      onClick={() => void handleDownloadApk()}
                      disabled={installingApk}
                      className="w-full inline-flex items-center justify-center gap-2 h-10 px-4 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg cursor-pointer disabled:opacity-60"
                    >
                      <Download className="w-4 h-4" aria-hidden="true" />
                      <span>
                        {installingApk
                          ? 'Preparing installer...'
                          : isNativeApk
                            ? `Download & Install APK (${formatBytes(updateResult.apkAsset.size)})`
                            : `Download APK (${formatBytes(updateResult.apkAsset.size)})`}
                      </span>
                    </button>
                  )}

                  {updateResult.hasUpdate && !updateResult.apkAsset && (
                    <p className="text-[11px] text-[#B45309]">
                      This release has no APK file attached yet. Wait for the GitHub Actions APK build to finish.
                    </p>
                  )}
                </div>
              )}

              <form onSubmit={handleSaveGeneral} className="space-y-4">
                <div>
                  <label htmlFor="settings-github-repo" className="block text-xs font-medium text-[#334155] mb-1.5">
                    GitHub repository for APK auto-updates
                  </label>
                  <input
                    id="settings-github-repo"
                    type="text"
                    value={githubRepoInput}
                    onChange={(e) => setGithubRepoInput(e.target.value)}
                    placeholder="your-username/HandsMobile"
                    className="w-full h-10 px-3 text-sm font-mono bg-[#F6F7F9] border border-[#CBD2DC] rounded-lg text-[#0F172A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] focus-visible:bg-white"
                  />
                  <p className="mt-1 text-[11px] text-[#64748B]">
                    Checks public GitHub Releases for newer APK builds.
                  </p>
                </div>

                <div>
                  <label htmlFor="settings-backend-url" className="block text-xs font-medium text-[#334155] mb-1.5">
                    Hosted backend URL (for installed APK)
                  </label>
                  <input
                    id="settings-backend-url"
                    type="text"
                    value={backendUrlInput}
                    onChange={(e) => setBackendUrlInput(e.target.value)}
                    placeholder="Leave empty in browser, or https://your-app.run.app"
                    className="w-full h-10 px-3 text-sm font-mono bg-[#F6F7F9] border border-[#CBD2DC] rounded-lg text-[#0F172A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] focus-visible:bg-white"
                  />
                  <p className="mt-1 text-[11px] text-[#64748B]">
                    Keeps your Gemini API key safely on your server when running as an Android APK.
                  </p>
                </div>

                <label className="flex items-center gap-2.5 text-xs text-[#334155] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoCheck}
                    onChange={(e) => setAutoCheck(e.target.checked)}
                    className="w-4 h-4 accent-[#1D4ED8] rounded"
                  />
                  <span>Check for new APK updates automatically on launch</span>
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

          {tab === 'proot' && (
            <>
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
                      {prootConnection.info && (
                        <p className="text-[10px] font-mono text-[#166534]/80 mt-0.5 line-clamp-2">
                          {prootConnection.info}
                        </p>
                      )}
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
                <div>
                  <p className="text-xs font-semibold text-[#0F172A]">
                    One-command auto-setup & verify (no ZIP)
                  </p>
                  <p className="text-[11px] text-[#64748B] mt-0.5">
                    Installs Ubuntu PRoot, <span className="font-mono">git</span>, <span className="font-mono">node</span>,{' '}
                    <span className="font-mono">npm</span>, and <span className="font-mono">python3</span>, starts the bridge, and verifies it automatically.
                  </p>
                </div>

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

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-0.5">
                  <p className="text-[11px] text-[#475569]">
                    Or download the single script and run <span className="font-mono">bash install-handsmobile-proot.sh</span>:
                  </p>
                  <button
                    type="button"
                    onClick={handleDownloadProotScript}
                    className="inline-flex items-center justify-center gap-1.5 h-8 px-3 text-xs font-medium text-[#0F172A] bg-white hover:bg-[#F0F2F6] border border-[#CBD2DC] rounded-lg cursor-pointer shrink-0 whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Download .sh script</span>
                  </button>
                </div>
              </div>

              <form onSubmit={handleConnectProot} className="space-y-4">
                <div>
                  <label htmlFor="proot-bridge-url" className="block text-xs font-medium text-[#334155] mb-1.5">
                    Ubuntu PRoot bridge URL
                  </label>
                  <input
                    id="proot-bridge-url"
                    type="text"
                    value={prootUrlInput}
                    onChange={(e) => setProotUrlInput(e.target.value)}
                    placeholder="http://127.0.0.1:4141"
                    className="w-full h-10 px-3 text-sm font-mono bg-[#F6F7F9] border border-[#CBD2DC] rounded-lg text-[#0F172A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] focus-visible:bg-white"
                  />
                </div>

                <div>
                  <label htmlFor="proot-bridge-token" className="block text-xs font-medium text-[#334155] mb-1.5">
                    Pairing token (printed by Termux)
                  </label>
                  <input
                    id="proot-bridge-token"
                    type="password"
                    value={prootTokenInput}
                    onChange={(e) => setProotTokenInput(e.target.value)}
                    placeholder="Paste Bearer token"
                    autoComplete="off"
                    className="w-full h-10 px-3 text-sm font-mono bg-[#F6F7F9] border border-[#CBD2DC] rounded-lg text-[#0F172A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] focus-visible:bg-white"
                  />
                </div>

                <label className="flex items-center gap-2.5 text-xs text-[#334155] cursor-pointer">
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

                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={onClose}
                    className="h-9 px-3.5 text-xs font-medium text-[#475569] bg-[#F0F2F6] hover:bg-[#E2E6EC] rounded-lg cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={testingProot}
                    className="h-9 px-4 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg cursor-pointer disabled:opacity-60"
                  >
                    {testingProot ? 'Connecting...' : 'Connect PRoot'}
                  </button>
                </div>
              </form>

              <p className="text-[11px] text-[#64748B] leading-relaxed">
                Android 12+ tip: If Termux closes with <span className="font-mono">signal 9</span> during heavy builds, turn on
                <strong> Disable child process restrictions</strong> in Developer Options and set Termux battery mode to Unrestricted.
              </p>
            </>
          )}

          {tab === 'apk' && (
            <div className="space-y-4 text-xs text-[#334155] leading-relaxed">
              <div className="p-3.5 rounded-xl bg-[#F6F7F9] border border-[#E2E6EC] space-y-1.5">
                <p className="font-semibold text-[#0F172A]">Automatic APK builds via GitHub Actions</p>
                <p className="text-[#475569]">
                  This project includes <span className="font-mono">.github/workflows/build-android-apk.yml</span> and a native Android in-app updater template (<span className="font-mono">android-template/ApkUpdaterPlugin.java</span>).
                </p>
              </div>

              <div className="space-y-2">
                <p className="font-semibold text-[#0F172A]">1. Build your first installable APK</p>
                <p className="text-[#475569]">
                  Sync this project to your GitHub repository. GitHub Actions automatically builds the APK on every push to <span className="font-mono">main</span> and lets you download it from the <strong>Actions</strong> tab.
                </p>
              </div>

              <div className="space-y-2">
                <p className="font-semibold text-[#0F172A]">2. Publish an update directly to your installed APK</p>
                <p className="text-[#475569]">
                  Bump <span className="font-mono">version</span> in <span className="font-mono">package.json</span> (for example to <span className="font-mono">1.0.1</span>), then push a matching tag:
                </p>
                <pre className="p-2.5 rounded-lg bg-[#0F172A] text-[#F1F5F9] font-mono text-[11px] overflow-x-auto">{`git tag v1.0.1\ngit push origin v1.0.1`}</pre>
                <p className="text-[#475569]">
                  GitHub Actions publishes a Release with the new <span className="font-mono">.apk</span> attached. Your installed app detects it under <strong>Updates</strong> and lets you download and install it directly.
                </p>
              </div>

              <div className="space-y-1.5">
                <p className="font-semibold text-[#0F172A]">3. Optional release signing secrets</p>
                <p className="text-[#475569]">
                  Without secrets, Actions builds a ready-to-install debug APK. To publish signed release APKs that update smoothly over each other, add these repository secrets on GitHub:
                </p>
                <p className="font-mono text-[11px] text-[#0F172A] bg-[#F6F7F9] border border-[#E2E6EC] rounded-lg p-2.5">
                  ANDROID_KEYSTORE_BASE64, ANDROID_KEYSTORE_PASSWORD, ANDROID_KEY_ALIAS, ANDROID_KEY_PASSWORD
                </p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
