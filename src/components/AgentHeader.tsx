import {
  Cloud,
  Download,
  FolderOpen,
  Loader2,
  MessageSquare,
  MonitorPlay,
  Pencil,
  PlugZap,
  Plus,
  Settings,
  Trash2,
} from 'lucide-react';
import { MobilePane, ProjectSummary } from '../types/agent';

interface AgentHeaderProps {
  projects: ProjectSummary[];
  activeProjectId: string;
  onSelectProject: (id: string) => void;
  onNewProject: () => void;
  onRenameProject: () => void;
  onDeleteProject: () => void;
  onDownloadZip: () => void;
  downloading: boolean;
  mobilePane: MobilePane;
  onMobilePaneChange: (pane: MobilePane) => void;
  openHandsConnected: boolean;
  prootConnected: boolean;
  localShellConnected: boolean;
  onOpenOpenHands: () => void;
  onOpenLinuxSettings: () => void;
  hasUpdate: boolean;
  onOpenSettings: () => void;
  cloudUserEmail?: string | null;
  cloudUserPhoto?: string | null;
  cloudSyncing?: boolean;
  onOpenCloudSync: () => void;
}

const MOBILE_TABS: { id: MobilePane; label: string; icon: typeof MessageSquare }[] = [
  { id: 'chat', label: 'Agent', icon: MessageSquare },
  { id: 'files', label: 'Files', icon: FolderOpen },
  { id: 'workspace', label: 'Preview', icon: MonitorPlay },
];

export function AgentHeader({
  projects,
  activeProjectId,
  onSelectProject,
  onNewProject,
  onRenameProject,
  onDeleteProject,
  onDownloadZip,
  downloading,
  mobilePane,
  onMobilePaneChange,
  openHandsConnected,
  prootConnected,
  localShellConnected,
  onOpenOpenHands,
  onOpenLinuxSettings,
  hasUpdate,
  onOpenSettings,
  cloudUserEmail,
  cloudUserPhoto,
  cloudSyncing,
  onOpenCloudSync,
}: AgentHeaderProps) {
  return (
    <>
      <header className="h-[52px] md:h-14 shrink-0 bg-white border-b border-[#E2E6EC] px-2.5 md:px-5 flex items-center justify-between gap-2 md:gap-6">
        <span className="font-display text-[15px] md:text-lg font-bold tracking-tight text-[#0F172A] whitespace-nowrap shrink-0">
          HandsMobile
        </span>

        <div className="flex items-center gap-1.5 md:gap-2 min-w-0 flex-1">
          <label htmlFor="project-select" className="sr-only">
            Active project
          </label>
          <select
            id="project-select"
            value={activeProjectId}
            onChange={(e) => onSelectProject(e.target.value)}
            className="h-9 min-w-0 w-full max-w-[96px] sm:max-w-[165px] md:max-w-[200px] px-2 text-xs md:text-sm font-medium text-[#0F172A] bg-[#F6F7F9] border border-[#E2E6EC] rounded-lg truncate focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] cursor-pointer"
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          {!openHandsConnected && !prootConnected && !localShellConnected && activeProjectId && (
            <>
              <button
                type="button"
                onClick={onRenameProject}
                aria-label="Rename project"
                title="Rename project"
                className="hidden sm:inline-flex items-center justify-center h-9 w-9 text-[#475569] hover:text-[#0F172A] bg-[#F6F7F9] hover:bg-[#E2E6EC] border border-[#E2E6EC] rounded-lg transition-colors shrink-0 cursor-pointer"
              >
                <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={onDeleteProject}
                disabled={projects.length <= 1}
                aria-label="Delete project"
                title={projects.length <= 1 ? 'Keep at least one project' : 'Delete project'}
                className="hidden sm:inline-flex items-center justify-center h-9 w-9 text-[#475569] hover:text-[#B91C1C] bg-[#F6F7F9] hover:bg-[#FEE2E2] border border-[#E2E6EC] hover:border-[#FECACA] rounded-lg transition-colors shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={onNewProject}
            aria-label="Create new project"
            className="inline-flex items-center justify-center gap-1.5 h-9 px-2 md:px-3 text-xs font-medium text-[#0F172A] bg-[#F6F7F9] hover:bg-[#E2E6EC] border border-[#E2E6EC] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span className="hidden lg:inline">New Project</span>
          </button>
          <button
            type="button"
            onClick={onOpenOpenHands}
            aria-label="Configure OpenHands backend"
            className={`hidden sm:inline-flex items-center justify-center gap-1.5 h-9 px-2.5 md:px-3 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              openHandsConnected
                ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#166534]'
                : 'bg-[#F6F7F9] border-[#E2E6EC] text-[#0F172A] hover:bg-[#E2E6EC]'
            }`}
          >
            <PlugZap className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>
              {openHandsConnected ? 'OpenHands live' : 'OpenHands'}
            </span>
          </button>
          {localShellConnected && (
            <button
              type="button"
              onClick={onOpenLinuxSettings}
              aria-label="Phone Linux terminal active"
              className="hidden sm:inline-flex items-center justify-center gap-1.5 h-9 px-2.5 text-xs font-medium rounded-lg border bg-[#F0FDF4] border-[#BBF7D0] text-[#166534] whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span>Phone Linux</span>
            </button>
          )}
          {prootConnected && !localShellConnected && (
            <button
              type="button"
              onClick={onOpenLinuxSettings}
              aria-label="Ubuntu PRoot connected"
              className="hidden sm:inline-flex items-center justify-center gap-1.5 h-9 px-2.5 text-xs font-medium rounded-lg border bg-[#F0FDF4] border-[#BBF7D0] text-[#166534] whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span>PRoot live</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenCloudSync}
            aria-label={cloudUserEmail ? `Cloud sync account (${cloudUserEmail})` : 'Sign in for cloud sync'}
            title={cloudUserEmail ? `Synced account: ${cloudUserEmail}` : 'Sign in to sync projects across devices'}
            className={`inline-flex items-center justify-center gap-1.5 h-9 px-2.5 text-xs font-medium rounded-lg border transition-colors shrink-0 cursor-pointer ${
              cloudUserEmail
                ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#166534] hover:bg-[#DCFCE7]'
                : 'bg-[#F6F7F9] border-[#E2E6EC] text-[#334155] hover:bg-[#E2E6EC] hover:text-[#0F172A]'
            }`}
          >
            {cloudSyncing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
            ) : cloudUserPhoto ? (
              <img
                src={cloudUserPhoto}
                alt=""
                className="w-4 h-4 rounded-full border border-[#BBF7D0] shrink-0"
              />
            ) : (
              <Cloud className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            )}
            <span className="hidden md:inline">
              {cloudSyncing ? 'Syncing' : cloudUserEmail ? 'Synced' : 'Sign in'}
            </span>
          </button>
          <button
            type="button"
            onClick={onOpenSettings}
            aria-label={hasUpdate ? 'Open settings (update available)' : 'Open settings and updates'}
            title={hasUpdate ? 'Update available — open Settings' : 'Settings, Phone Linux & Updates'}
            className="relative inline-flex items-center justify-center h-9 w-9 text-[#334155] hover:text-[#0F172A] bg-[#F6F7F9] hover:bg-[#E2E6EC] border border-[#E2E6EC] rounded-lg transition-colors shrink-0 cursor-pointer"
          >
            <Settings className="w-4 h-4" aria-hidden="true" />
            {hasUpdate && (
              <span
                aria-hidden="true"
                className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[#1D4ED8] ring-2 ring-white"
              />
            )}
          </button>
          <button
            type="button"
            onClick={onDownloadZip}
            disabled={downloading || !activeProjectId}
            className="inline-flex items-center justify-center gap-1.5 h-9 px-3 md:px-4 text-xs md:text-sm font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <Download className="w-4 h-4" aria-hidden="true" />
            <span className="hidden sm:inline">{downloading ? 'Exporting...' : 'Download ZIP'}</span>
          </button>
        </div>
      </header>

      <nav
        aria-label="Mobile workspace navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 h-16 bg-white/95 backdrop-blur-md border-t border-[#E2E6EC] grid grid-cols-3 items-center"
      >
        {MOBILE_TABS.map((tab) => {
          const Icon = tab.icon;
          const active = mobilePane === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onMobilePaneChange(tab.id)}
              aria-current={active ? 'page' : undefined}
              className={`h-full flex flex-col items-center justify-center gap-1 text-[11px] font-medium cursor-pointer transition-colors ${
                active ? 'text-[#1D4ED8]' : 'text-[#64748B]'
              }`}
            >
              <Icon className="w-5 h-5" aria-hidden="true" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </nav>
    </>
  );
}
