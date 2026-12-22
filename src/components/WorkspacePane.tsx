import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Check,
  Code2,
  ExternalLink,
  Eye,
  Loader2,
  Monitor,
  RefreshCw,
  Save,
  Search,
  Smartphone,
  Square,
  Terminal as TerminalIcon,
  Trash2,
  Wrench,
} from 'lucide-react';
import { FormEvent, useEffect, useState } from 'react';
import { resolveApiUrl } from '../lib/appConfig';
import { PreviewErrorEvent, TerminalEntry, WorkspaceTab } from '../types/agent';

type SearchSource = 'all' | 'web' | 'docs' | 'stackoverflow' | 'github';

interface SearchResultItem {
  title: string;
  url: string;
  snippet: string;
  source: 'DuckDuckGo' | 'MDN' | 'StackOverflow' | 'GitHub';
}

interface ReadPageData {
  url: string;
  finalUrl: string;
  title: string;
  text: string;
  truncated: boolean;
}

const SEARCH_SOURCES: Array<{ id: SearchSource; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'web', label: 'Web' },
  { id: 'docs', label: 'MDN' },
  { id: 'stackoverflow', label: 'StackOverflow' },
  { id: 'github', label: 'GitHub' },
];

function isSafeHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url.trim());
}

function getDisplayHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function isRasterImageFile(filePath: string | null): boolean {
  if (!filePath) return false;
  return /\.(png|jpe?g|gif|webp|ico|bmp)$/i.test(filePath);
}

interface WorkspacePaneProps {
  projectId: string;
  backendUrl?: string;
  previewUrlOverride?: string | null;
  activeTab: WorkspaceTab;
  onTabChange: (tab: WorkspaceTab) => void;
  previewVersion: number;
  onRefreshPreview: () => void;
  previewErrors: PreviewErrorEvent[];
  onClearPreviewErrors: () => void;
  onFixPreviewErrors: () => void;
  selectedFilePath: string | null;
  selectedFileContent: string;
  fileDirty: boolean;
  onFileContentChange: (value: string) => void;
  onSaveFile: () => Promise<void>;
  onDeleteFile: (path: string) => Promise<void>;
  savingFile: boolean;
  savedNotice: boolean;
  terminalEntries: TerminalEntry[];
  streamingTerminal?: { command: string; lines: Array<{ stream: 'stdout' | 'stderr'; text: string }> } | null;
  onRunCommand: (cmd: string) => Promise<void>;
  onCancelCommand?: () => void;
  runningCommand: boolean;
}

export function WorkspacePane({
  projectId,
  backendUrl,
  previewUrlOverride,
  activeTab,
  onTabChange,
  previewVersion,
  onRefreshPreview,
  previewErrors,
  onClearPreviewErrors,
  onFixPreviewErrors,
  selectedFilePath,
  selectedFileContent,
  fileDirty,
  onFileContentChange,
  onSaveFile,
  onDeleteFile,
  savingFile,
  savedNotice,
  terminalEntries,
  streamingTerminal,
  onRunCommand,
  onCancelCommand,
  runningCommand,
}: WorkspacePaneProps) {
  const [deviceMode, setDeviceMode] = useState<'desktop' | 'mobile'>('desktop');
  const [errorsExpanded, setErrorsExpanded] = useState(false);
  const [cmdInput, setCmdInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchSource, setSearchSource] = useState<SearchSource>('all');
  const [searchResults, setSearchResults] = useState<SearchResultItem[]>([]);
  const [searchProviders, setSearchProviders] = useState<string[]>([]);
  const [searchWarnings, setSearchWarnings] = useState<string[]>([]);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [readingUrl, setReadingUrl] = useState<string | null>(null);
  const [readPage, setReadPage] = useState<ReadPageData | null>(null);

  useEffect(() => {
    if (activeTab === 'terminal') {
      const container = document.getElementById('terminal-scroll-end');
      container?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [terminalEntries, streamingTerminal, activeTab]);

  async function handleCommandSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = cmdInput.trim();
    if (!trimmed || runningCommand) return;
    setCmdInput('');
    await onRunCommand(trimmed);
  }

  async function handleSearchSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = searchQuery.trim();
    if (!trimmed || searching) return;

    setSearching(true);
    setSearchError(null);
    setReadPage(null);
    setHasSearched(true);

    try {
      const res = await fetch(resolveApiUrl('/api/search', backendUrl), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: trimmed, source: searchSource }),
      });
      const data = await res.json();
      if (!res.ok) {
        setSearchResults([]);
        setSearchProviders([]);
        setSearchWarnings([]);
        setSearchError(typeof data?.error === 'string' ? data.error : 'Search failed.');
        return;
      }
      setSearchResults(Array.isArray(data.results) ? data.results : []);
      setSearchProviders(Array.isArray(data.providersUsed) ? data.providersUsed : []);
      setSearchWarnings(Array.isArray(data.warnings) ? data.warnings : []);
    } catch (err) {
      setSearchResults([]);
      setSearchError(err instanceof Error ? err.message : 'Network error while searching.');
    } finally {
      setSearching(false);
    }
  }

  async function handleReadPage(url: string) {
    if (!isSafeHttpUrl(url) || readingUrl) return;
    setReadingUrl(url);
    setSearchError(null);
    try {
      const res = await fetch(resolveApiUrl('/api/read-url', backendUrl), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      });
      const data = await res.json();
      if (!res.ok) {
        setSearchError(typeof data?.error === 'string' ? data.error : 'Could not read webpage.');
        return;
      }
      setReadPage(data as ReadPageData);
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Failed to load webpage.');
    } finally {
      setReadingUrl(null);
    }
  }

  const previewUrl = previewUrlOverride
    ? `${previewUrlOverride.replace(/\/+$/, '')}/?v=${previewVersion}`
    : projectId
      ? resolveApiUrl(`/preview/${encodeURIComponent(projectId)}/?v=${previewVersion}`, backendUrl)
      : '';

  return (
    <section className="flex flex-col h-full bg-[#F6F7F9] min-w-0">
      {/* Segmented Toolbar */}
      <div className="h-11 px-3 bg-white border-b border-[#E2E6EC] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1 p-0.5 bg-[#F0F2F6] rounded-lg overflow-x-auto max-w-full">
          {(
            [
              { id: 'preview', label: 'Preview', icon: Eye },
              { id: 'code', label: 'Code', icon: Code2 },
              { id: 'terminal', label: 'Terminal', icon: TerminalIcon },
              { id: 'search', label: 'Search', icon: Search },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onTabChange(tab.id)}
                className={`inline-flex items-center gap-1.5 h-8 px-2.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-white text-[#0F172A] shadow-sm'
                    : 'text-[#64748B] hover:text-[#0F172A]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {activeTab === 'preview' && (
            <>
              <button
                type="button"
                onClick={() => setDeviceMode('desktop')}
                aria-label="Desktop preview size"
                aria-pressed={deviceMode === 'desktop'}
                className={`min-h-[32px] min-w-[32px] flex items-center justify-center rounded-md cursor-pointer ${
                  deviceMode === 'desktop'
                    ? 'bg-[#EFF6FF] text-[#1D4ED8]'
                    : 'text-[#64748B] hover:bg-[#F0F2F6]'
                }`}
              >
                <Monitor className="w-4 h-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setDeviceMode('mobile')}
                aria-label="Mobile preview size"
                aria-pressed={deviceMode === 'mobile'}
                className={`min-h-[32px] min-w-[32px] flex items-center justify-center rounded-md cursor-pointer ${
                  deviceMode === 'mobile'
                    ? 'bg-[#EFF6FF] text-[#1D4ED8]'
                    : 'text-[#64748B] hover:bg-[#F0F2F6]'
                }`}
              >
                <Smartphone className="w-4 h-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={onRefreshPreview}
                aria-label="Reload preview"
                className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded-md text-[#64748B] hover:text-[#0F172A] hover:bg-[#F0F2F6] cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" aria-hidden="true" />
              </button>
            </>
          )}

          {activeTab === 'code' && selectedFilePath && (
            <>
              {!isRasterImageFile(selectedFilePath) && (
                <button
                  type="button"
                  onClick={onSaveFile}
                  disabled={savingFile || !fileDirty}
                  className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                {savedNotice ? (
                  <>
                    <Check className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Saved</span>
                  </>
                ) : (
                  <>
                    <Save className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{savingFile ? 'Saving...' : 'Save'}</span>
                  </>
                )}
                </button>
              )}
              <button
                type="button"
                onClick={() => onDeleteFile(selectedFilePath)}
                aria-label={`Delete ${selectedFilePath}`}
                className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded-md text-[#64748B] hover:text-[#B91C1C] hover:bg-[#FEE2E2] cursor-pointer"
              >
                <Trash2 className="w-4 h-4" aria-hidden="true" />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 min-h-0 flex flex-col">
        {activeTab === 'preview' && (
          <div className="flex-1 min-h-0 flex flex-col">
            {previewErrors.length > 0 && (
              <div className="bg-[#FEF2F2] border-b border-[#FECACA] px-3 py-2 shrink-0">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => setErrorsExpanded((prev) => !prev)}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-[#B91C1C] cursor-pointer text-left min-w-0"
                  >
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span className="truncate">
                      {previewErrors.length} preview error{previewErrors.length === 1 ? '' : 's'} detected
                    </span>
                  </button>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={onFixPreviewErrors}
                      className="inline-flex items-center gap-1 h-7 px-2.5 text-[11px] font-medium text-white bg-[#B91C1C] hover:bg-[#991B1B] rounded-md cursor-pointer"
                    >
                      <Wrench className="w-3 h-3" aria-hidden="true" />
                      <span>Fix with agent</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setErrorsExpanded(false);
                        onClearPreviewErrors();
                      }}
                      className="h-7 px-2 text-[11px] font-medium text-[#7F1D1D] hover:bg-[#FEE2E2] rounded-md cursor-pointer"
                    >
                      Clear
                    </button>
                  </div>
                </div>
                {errorsExpanded && (
                  <ul className="mt-2 max-h-36 overflow-y-auto space-y-1 text-[11px] font-mono text-[#7F1D1D]">
                    {previewErrors.map((err) => (
                      <li key={err.id} className="bg-white/80 border border-[#FECACA] rounded px-2 py-1 break-words">
                        <span>{err.message}</span>
                        {(err.line || err.source) && (
                          <span className="block text-[10px] text-[#991B1B] mt-0.5">
                            {err.source ? `${err.source} ` : ''}
                            {err.line ? `(line ${err.line}${err.column ? `:${err.column}` : ''})` : ''}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            <div className="flex-1 min-h-0 p-3 md:p-4 flex items-center justify-center overflow-auto">
              <div
                className={`bg-white border border-[#E2E6EC] rounded-xl overflow-hidden shadow-sm transition-all h-full min-h-[360px] ${
                  deviceMode === 'mobile' ? 'w-[375px] max-w-full' : 'w-full'
                }`}
              >
                {previewUrl ? (
                  <iframe
                    title="Live app preview"
                    src={previewUrl}
                    sandbox="allow-scripts allow-forms allow-modals"
                    className="w-full h-full border-0 bg-white"
                  />
                ) : (
                  <div className="h-full flex items-center justify-center text-sm text-[#64748B]">
                    No project loaded yet.
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {activeTab === 'code' && (
          <div className="flex-1 min-h-0 flex flex-col bg-[#0F172A]">
            {selectedFilePath ? (
              <>
                <div className="px-4 py-2 bg-[#1E293B] border-b border-[#334155] flex items-center justify-between gap-2 text-xs font-mono text-[#CBD5E1]">
                  <span className="truncate">{selectedFilePath}</span>
                  {!isRasterImageFile(selectedFilePath) && fileDirty && (
                    <span className="text-[#FBBF24] shrink-0">Unsaved changes</span>
                  )}
                </div>
                {isRasterImageFile(selectedFilePath) && projectId ? (
                  <div className="flex-1 flex flex-col items-center justify-center p-6 gap-3 bg-[#0F172A]">
                    <img
                      src={resolveApiUrl(
                        `/preview/${encodeURIComponent(projectId)}/${selectedFilePath
                          .split('/')
                          .map(encodeURIComponent)
                          .join('/')}?v=${previewVersion}`,
                        backendUrl
                      )}
                      alt={selectedFilePath}
                      className="max-w-full max-h-[380px] rounded-lg border border-[#334155] bg-white object-contain"
                    />
                    <p className="text-xs font-mono text-[#94A3B8]">
                      Image asset · reference as <span className="text-white">{selectedFilePath}</span>
                    </p>
                  </div>
                ) : (
                  <>
                    <label htmlFor="workspace-code-editor" className="sr-only">
                      File editor for {selectedFilePath}
                    </label>
                    <textarea
                      id="workspace-code-editor"
                      value={selectedFileContent}
                      onChange={(e) => onFileContentChange(e.target.value)}
                      spellCheck={false}
                      className="flex-1 w-full p-4 bg-[#0F172A] text-[#E2E8F0] font-mono text-[13px] leading-relaxed resize-none focus:outline-none"
                    />
                  </>
                )}
              </>
            ) : (
              <div className="flex-1 flex items-center justify-center text-sm text-[#94A3B8] p-6 text-center">
                Select a file from the Files sidebar to view or edit its code.
              </div>
            )}
          </div>
        )}

        {activeTab === 'terminal' && (
          <div className="flex-1 min-h-0 flex flex-col bg-[#0F172A] text-[#E2E8F0]">
            <div className="flex-1 overflow-y-auto p-4 space-y-4 font-mono text-xs">
              {terminalEntries.length === 0 && !streamingTerminal ? (
                <p className="text-[#94A3B8]">
                  Commands run by the agent or by you appear here. Try{' '}
                  <span className="text-white">ls</span>,{' '}
                  <span className="text-white">node --check app.js</span>, or{' '}
                  <span className="text-white">cat index.html</span>.
                </p>
              ) : (
                <>
                  {terminalEntries.map((entry) => (
                    <div key={entry.id} className="space-y-1">
                      <div className="flex items-center gap-2 text-[#93C5FD]">
                        <span>{entry.source === 'agent' ? 'agent $' : '$'}</span>
                        <span className="text-white break-all">{entry.command}</span>
                      </div>
                      {entry.stdout && (
                        <pre className="whitespace-pre-wrap break-words text-[#E2E8F0] pl-4">
                          {entry.stdout}
                        </pre>
                      )}
                      {entry.stderr && (
                        <pre className="whitespace-pre-wrap break-words text-[#FCA5A5] pl-4">
                          {entry.stderr}
                        </pre>
                      )}
                      {entry.exitCode !== 0 && (
                        <p className="text-[11px] text-[#FCA5A5] pl-4 tabular-nums">
                          Exit code {entry.exitCode}
                        </p>
                      )}
                    </div>
                  ))}
                  {streamingTerminal && (
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 text-[#93C5FD]">
                        <Loader2 className="w-3 h-3 animate-spin shrink-0" aria-hidden="true" />
                        <span>$</span>
                        <span className="text-white break-all">{streamingTerminal.command}</span>
                      </div>
                      {streamingTerminal.lines.map((line, i) => (
                        <pre
                          key={i}
                          className={`whitespace-pre-wrap break-words pl-4 ${
                            line.stream === 'stderr' ? 'text-[#FCA5A5]' : 'text-[#CBD5E1]'
                          }`}
                        >
                          {line.text}
                        </pre>
                      ))}
                    </div>
                  )}
                </>
              )}
              <div id="terminal-scroll-end" />
            </div>

            <form
              onSubmit={handleCommandSubmit}
              className="p-3 border-t border-[#1E293B] flex items-center gap-2 bg-[#0B1120]"
            >
              <span className="font-mono text-xs text-[#93C5FD] shrink-0">$</span>
              <label htmlFor="terminal-cmd-input" className="sr-only">
                Run sandbox command
              </label>
              <input
                id="terminal-cmd-input"
                type="text"
                value={cmdInput}
                onChange={(e) => setCmdInput(e.target.value)}
                disabled={runningCommand}
                placeholder="ls, cat index.html, node --check app.js, rm old.txt"
                className="flex-1 h-9 px-2.5 text-xs font-mono bg-[#1E293B] border border-[#334155] rounded-md text-white placeholder:text-[#64748B] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8]"
              />
              {runningCommand && onCancelCommand ? (
                <button
                  type="button"
                  onClick={onCancelCommand}
                  className="inline-flex items-center gap-1 h-9 px-3 text-xs font-medium text-white bg-[#B91C1C] hover:bg-[#991B1B] rounded-md cursor-pointer whitespace-nowrap"
                >
                  <Square className="w-3 h-3 fill-current" aria-hidden="true" />
                  <span>Stop</span>
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={runningCommand || !cmdInput.trim()}
                  className="h-9 px-3 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  {runningCommand ? 'Running...' : 'Run'}
                </button>
              )}
            </form>
          </div>
        )}

        {activeTab === 'search' && (
          <div className="flex-1 min-h-0 flex flex-col bg-white">
            <form onSubmit={handleSearchSubmit} className="p-3 border-b border-[#E2E6EC] space-y-2.5 shrink-0">
              <div className="flex items-center gap-2">
                <label htmlFor="free-web-search-input" className="sr-only">
                  Search the web, MDN, StackOverflow, or GitHub
                </label>
                <input
                  id="free-web-search-input"
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  disabled={searching}
                  placeholder="Search docs, code errors, repos, or the web..."
                  className="flex-1 min-w-0 h-9 px-3 text-sm bg-[#F6F7F9] border border-[#CBD2DC] rounded-lg text-[#0F172A] placeholder:text-[#64748B] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] focus-visible:bg-white"
                />
                <button
                  type="submit"
                  disabled={searching || !searchQuery.trim()}
                  className="inline-flex items-center justify-center gap-1.5 h-9 px-3.5 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  {searching ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      <span>Searching</span>
                    </>
                  ) : (
                    <>
                      <Search className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Search</span>
                    </>
                  )}
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1">
                  {SEARCH_SOURCES.map((src) => {
                    const active = searchSource === src.id;
                    return (
                      <button
                        key={src.id}
                        type="button"
                        onClick={() => setSearchSource(src.id)}
                        aria-pressed={active}
                        className={`h-7 px-2.5 text-xs font-medium rounded-md border transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#EFF6FF] text-[#1D4ED8] border-[#BFDBFE]'
                            : 'bg-white text-[#475569] border-[#E2E6EC] hover:bg-[#F6F7F9]'
                        }`}
                      >
                        {src.label}
                      </button>
                    );
                  })}
                </div>
                <span className="text-[11px] text-[#64748B]">Free search · no API key needed</span>
              </div>
            </form>

            <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3 bg-[#F6F7F9]">
              {searchError && (
                <div className="p-3 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#B91C1C]">
                  {searchError}
                </div>
              )}

              {readPage ? (
                <div className="bg-white border border-[#E2E6EC] rounded-xl overflow-hidden flex flex-col">
                  <div className="px-3.5 py-2.5 border-b border-[#E2E6EC] flex items-center justify-between gap-2 bg-[#F8FAFC]">
                    <button
                      type="button"
                      onClick={() => setReadPage(null)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-[#1D4ED8] hover:underline cursor-pointer shrink-0"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Back to results</span>
                    </button>
                    {isSafeHttpUrl(readPage.finalUrl) && (
                      <a
                        href={readPage.finalUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-xs text-[#475569] hover:text-[#0F172A] truncate"
                      >
                        <span className="truncate">{getDisplayHost(readPage.finalUrl)}</span>
                        <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
                      </a>
                    )}
                  </div>
                  <div className="p-4 space-y-3">
                    {readPage.title && (
                      <h2 className="font-display text-base font-bold text-[#0F172A]">
                        {readPage.title}
                      </h2>
                    )}
                    <pre className="whitespace-pre-wrap break-words font-sans text-[13px] leading-relaxed text-[#334155]">
                      {readPage.text || 'No readable text found on this page.'}
                    </pre>
                  </div>
                </div>
              ) : !hasSearched ? (
                <div className="py-10 px-4 text-center space-y-2">
                  <Search className="w-6 h-6 text-[#94A3B8] mx-auto" aria-hidden="true" />
                  <p className="text-sm font-medium text-[#0F172A]">
                    Search DuckDuckGo, MDN, StackOverflow &amp; GitHub
                  </p>
                  <p className="text-xs text-[#64748B] max-w-sm mx-auto">
                    Your coding agent uses these same free sources automatically when researching APIs or debugging errors—no API key required.
                  </p>
                </div>
              ) : searching ? (
                <div className="py-10 flex items-center justify-center gap-2 text-xs text-[#475569]">
                  <Loader2 className="w-4 h-4 animate-spin text-[#1D4ED8]" aria-hidden="true" />
                  <span>Searching free web sources...</span>
                </div>
              ) : searchResults.length === 0 ? (
                <div className="p-4 bg-white border border-[#E2E6EC] rounded-xl text-xs text-[#475569] space-y-1">
                  <p className="font-medium text-[#0F172A]">No results found.</p>
                  {searchWarnings.length > 0 && (
                    <p className="text-[#64748B]">{searchWarnings.join(' · ')}</p>
                  )}
                </div>
              ) : (
                <>
                  {searchProviders.length > 0 && (
                    <p className="text-[11px] text-[#64748B]">
                      Showing {searchResults.length} results from {searchProviders.join(', ')}.
                    </p>
                  )}
                  <div className="space-y-2.5">
                    {searchResults
                      .filter((item) => isSafeHttpUrl(item.url))
                      .map((item) => (
                        <article
                          key={item.url}
                          className="p-3.5 bg-white border border-[#E2E6EC] rounded-xl space-y-1.5"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <a
                              href={item.url}
                              target="_blank"
                              rel="noreferrer"
                              className="text-sm font-semibold text-[#1D4ED8] hover:underline leading-snug break-words"
                            >
                              {item.title}
                            </a>
                            <span className="text-[10px] font-medium text-[#475569] bg-[#F0F2F6] px-1.5 py-0.5 rounded shrink-0">
                              {item.source}
                            </span>
                          </div>
                          <p className="text-[11px] font-mono text-[#64748B] truncate">
                            {getDisplayHost(item.url)}
                          </p>
                          {item.snippet && (
                            <p className="text-xs leading-relaxed text-[#334155]">
                              {item.snippet}
                            </p>
                          )}
                          <div className="pt-1 flex items-center gap-3">
                            <button
                              type="button"
                              onClick={() => handleReadPage(item.url)}
                              disabled={readingUrl === item.url}
                              className="inline-flex items-center gap-1 text-xs font-medium text-[#0F172A] hover:text-[#1D4ED8] cursor-pointer disabled:opacity-50"
                            >
                              {readingUrl === item.url ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                              ) : (
                                <BookOpen className="w-3.5 h-3.5" aria-hidden="true" />
                              )}
                              <span>{readingUrl === item.url ? 'Reading...' : 'Read page'}</span>
                            </button>
                            <a
                              href={item.url}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-xs text-[#64748B] hover:text-[#0F172A]"
                            >
                              <span>Open</span>
                              <ExternalLink className="w-3 h-3" aria-hidden="true" />
                            </a>
                          </div>
                        </article>
                      ))}
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
