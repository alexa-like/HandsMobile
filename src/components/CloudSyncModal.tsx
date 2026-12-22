import {
  Cloud,
  CloudDownload,
  CloudUpload,
  Loader2,
  LogOut,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useFirebaseAuth } from './FirebaseProvider';
import {
  deleteCloudProject,
  listCloudProjects,
  type CloudProjectRecord,
} from '../lib/cloudSync';
import { formatBytesCompact } from '../lib/cloudSyncHelpers';

interface CloudSyncModalProps {
  open: boolean;
  onClose: () => void;
  activeProjectName: string;
  activeFileCount: number;
  autoSyncEnabled: boolean;
  onToggleAutoSync: (enabled: boolean) => void;
  syncing: boolean;
  lastSyncSummary: string | null;
  onSyncActiveProject: () => Promise<void>;
  onOpenCloudProject: (cloudProject: CloudProjectRecord) => Promise<void>;
  onToast: (msg: string) => void;
}

export function CloudSyncModal({
  open,
  onClose,
  activeProjectName,
  activeFileCount,
  autoSyncEnabled,
  onToggleAutoSync,
  syncing,
  lastSyncSummary,
  onSyncActiveProject,
  onOpenCloudProject,
  onToast,
}: CloudSyncModalProps) {
  const {
    cloudConfigured,
    user,
    authBusy,
    authError,
    signInWithGoogle,
    signOutUser,
    clearAuthError,
  } = useFirebaseAuth();
  const [cloudProjects, setCloudProjects] = useState<CloudProjectRecord[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [pullingId, setPullingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const loadProjects = async () => {
    if (!user) return;
    setLoadingList(true);
    try {
      const list = await listCloudProjects(user.uid);
      setCloudProjects(list);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not load cloud projects.');
    } finally {
      setLoadingList(false);
    }
  };

  useEffect(() => {
    if (open && user) {
      void loadProjects();
    }
    if (!open) {
      clearAuthError();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, user?.uid]);

  if (!open) return null;

  const handleSyncClick = async () => {
    await onSyncActiveProject();
    await loadProjects();
  };

  const handleOpen = async (proj: CloudProjectRecord) => {
    setPullingId(proj.id);
    try {
      await onOpenCloudProject(proj);
      onClose();
    } finally {
      setPullingId(null);
    }
  };

  const handleDelete = async (proj: CloudProjectRecord) => {
    if (!user) return;
    setDeletingId(proj.id);
    try {
      await deleteCloudProject(user.uid, proj.id);
      setCloudProjects((prev) => prev.filter((p) => p.id !== proj.id));
      onToast(`Removed "${proj.name}" from cloud.`);
    } catch {
      onToast('Could not remove cloud project.');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Account and cloud sync"
      className="fixed inset-0 z-50 bg-[#0F172A]/60 backdrop-blur-[2px] p-4 flex items-center justify-center"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md max-h-[88vh] bg-white border border-[#E2E6EC] rounded-2xl shadow-xl overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3.5 border-b border-[#E2E6EC] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Cloud className="w-4 h-4 text-[#1D4ED8]" aria-hidden="true" />
            <h2 className="font-display text-sm font-bold text-[#0F172A]">
              Cloud Sync & Account
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close cloud sync modal"
            className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#F6F7F9] cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4">
          {authError && (
            <div className="p-3 rounded-lg border border-[#FECACA] bg-[#FEF2F2] text-xs text-[#B91C1C]">
              {authError}
            </div>
          )}

          {!user ? (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <p className="text-sm font-semibold text-[#0F172A]">
                  Continue your projects on any device
                </p>
                <p className="text-xs leading-relaxed text-[#475569]">
                  Sign in once to save only your source code and chats to the cloud. Heavy folders like{' '}
                  <span className="font-mono">node_modules</span> and build outputs are skipped, and unchanged files are cached locally to save mobile data.
                </p>
              </div>
              {!cloudConfigured && (
                <div className="p-3 rounded-lg border border-[#FDE68A] bg-[#FFFBEB] text-xs text-[#92400E] leading-relaxed">
                  Cloud Sync config is not included in this build. To enable it in GitHub APK builds, add{' '}
                  <span className="font-mono">VITE_FIREBASE_CONFIG</span> as a repository secret or commit{' '}
                  <span className="font-mono">firebase-applet-config.json</span>.
                </div>
              )}
              <button
                type="button"
                disabled={authBusy || !cloudConfigured}
                onClick={() => void signInWithGoogle()}
                className="w-full h-10 inline-flex items-center justify-center gap-2 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-sm font-medium transition-colors cursor-pointer disabled:opacity-50"
              >
                {authBusy ? (
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Cloud className="w-4 h-4" aria-hidden="true" />
                )}
                <span>{authBusy ? 'Signing in...' : 'Continue with Google'}</span>
              </button>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[#F6F7F9] border border-[#E2E6EC]">
                <div className="flex items-center gap-2.5 min-w-0">
                  {user.photoURL ? (
                    <img
                      src={user.photoURL}
                      alt=""
                      className="w-8 h-8 rounded-full border border-[#E2E6EC] shrink-0"
                    />
                  ) : (
                    <div className="w-8 h-8 rounded-full bg-[#DBEAFE] text-[#1D4ED8] flex items-center justify-center text-xs font-bold shrink-0">
                      {(user.displayName || user.email || 'U')[0].toUpperCase()}
                    </div>
                  )}
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[#0F172A] truncate">
                      {user.displayName || 'Signed in'}
                    </p>
                    <p className="text-[11px] text-[#64748B] truncate">{user.email}</p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={authBusy}
                  onClick={() => void signOutUser()}
                  className="h-8 px-2.5 inline-flex items-center gap-1 rounded-lg border border-[#E2E6EC] bg-white hover:bg-[#FEE2E2] hover:text-[#B91C1C] hover:border-[#FECACA] text-xs font-medium text-[#475569] shrink-0 cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Sign out</span>
                </button>
              </div>

              <div className="p-3.5 rounded-xl border border-[#DBEAFE] bg-[#F8FAFF] space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[#0F172A] truncate">
                      Current: {activeProjectName || 'Workspace'}
                    </p>
                    <p className="text-[11px] text-[#475569]">
                      {activeFileCount} file{activeFileCount === 1 ? '' : 's'} · source-only delta sync
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={syncing || !activeProjectName}
                    onClick={() => void handleSyncClick()}
                    className="h-8 px-3 inline-flex items-center gap-1.5 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-xs font-medium shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    {syncing ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <CloudUpload className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    <span>{syncing ? 'Syncing...' : 'Save now'}</span>
                  </button>
                </div>

                {lastSyncSummary && (
                  <p className="text-[11px] text-[#15803D]">{lastSyncSummary}</p>
                )}

                <label className="flex items-center justify-between gap-2 pt-1 border-t border-[#DBEAFE] text-xs text-[#334155] cursor-pointer">
                  <span>Auto-sync changed files after agent turns</span>
                  <input
                    type="checkbox"
                    checked={autoSyncEnabled}
                    onChange={(e) => onToggleAutoSync(e.target.checked)}
                    className="h-4 w-4 accent-[#1D4ED8] cursor-pointer"
                  />
                </label>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-[#0F172A]">
                    Your cloud projects ({cloudProjects.length})
                  </h3>
                  <button
                    type="button"
                    disabled={loadingList}
                    onClick={() => void loadProjects()}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-[#1D4ED8] hover:underline cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`w-3 h-3 ${loadingList ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                    <span>Refresh</span>
                  </button>
                </div>

                {loadingList && cloudProjects.length === 0 ? (
                  <div className="py-6 flex items-center justify-center text-xs text-[#64748B] gap-2">
                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                    <span>Loading saved projects...</span>
                  </div>
                ) : cloudProjects.length === 0 ? (
                  <p className="py-4 text-center text-xs text-[#64748B] border border-dashed border-[#CBD5E1] rounded-xl">
                    No cloud projects yet. Tap &ldquo;Save now&rdquo; above to back up your current project.
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {cloudProjects.map((proj) => (
                      <li
                        key={proj.id}
                        className="p-3 rounded-xl border border-[#E2E6EC] bg-white flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-[#0F172A] truncate">
                            {proj.name}
                          </p>
                          <p className="text-[11px] text-[#64748B]">
                            {proj.fileCount} source file{proj.fileCount === 1 ? '' : 's'}
                            {proj.updatedAtMs > 0
                              ? ` · ${new Date(proj.updatedAtMs).toLocaleDateString()}`
                              : ''}
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={pullingId === proj.id}
                            onClick={() => void handleOpen(proj)}
                            className="h-8 px-2.5 inline-flex items-center gap-1 rounded-lg border border-[#DBEAFE] bg-[#EFF6FF] hover:bg-[#DBEAFE] text-[#1D4ED8] text-xs font-medium cursor-pointer disabled:opacity-50"
                          >
                            {pullingId === proj.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                            ) : (
                              <CloudDownload className="w-3.5 h-3.5" aria-hidden="true" />
                            )}
                            <span>{pullingId === proj.id ? 'Opening...' : 'Open'}</span>
                          </button>
                          <button
                            type="button"
                            disabled={deletingId === proj.id}
                            onClick={() => void handleDelete(proj)}
                            aria-label={`Remove ${proj.name} from cloud`}
                            className="h-8 w-8 inline-flex items-center justify-center rounded-lg border border-[#E2E6EC] text-[#64748B] hover:text-[#B91C1C] hover:bg-[#FEE2E2] hover:border-[#FECACA] cursor-pointer disabled:opacity-50"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <p className="text-[11px] text-[#64748B] leading-relaxed">
                Tip: Unchanged files are cached on your device, so reopening or syncing edits usually transfers only a few {formatBytesCompact(1024).replace('1.0 ', '')}.
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
