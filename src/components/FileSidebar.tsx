import { FileCode, FilePlus, Image as ImageIcon, Loader2, Trash2, Upload } from 'lucide-react';
import { ChangeEvent, FormEvent, useRef, useState } from 'react';
import { WorkspaceFileEntry } from '../types/agent';

interface FileSidebarProps {
  files: WorkspaceFileEntry[];
  selectedPath: string | null;
  onSelectFile: (path: string) => void;
  onCreateFile: (path: string) => Promise<void>;
  onDeleteFile: (path: string) => Promise<void>;
  onUploadFiles: (fileList: FileList) => Promise<void>;
  uploading?: boolean;
}

function isImagePath(filePath: string): boolean {
  return /\.(png|jpe?g|gif|webp|ico|bmp|svg)$/i.test(filePath);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export function FileSidebar({
  files,
  selectedPath,
  onSelectFile,
  onCreateFile,
  onDeleteFile,
  onUploadFiles,
  uploading = false,
}: FileSidebarProps) {
  const [creating, setCreating] = useState(false);
  const [newPath, setNewPath] = useState('');
  const [error, setError] = useState<string | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  async function handleFileInputChange(e: ChangeEvent<HTMLInputElement>) {
    const selected = e.target.files;
    if (!selected || selected.length === 0) return;
    await onUploadFiles(selected);
    e.target.value = '';
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const cleaned = newPath.trim();
    if (!cleaned) return;
    setError(null);
    try {
      await onCreateFile(cleaned);
      setNewPath('');
      setCreating(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create file.');
    }
  }

  return (
    <aside className="flex flex-col h-full bg-white md:border-r border-[#E2E6EC] min-w-0">
      <div className="h-11 px-3 border-b border-[#E2E6EC] flex items-center justify-between gap-1 shrink-0">
        <span className="text-xs font-semibold text-[#0F172A] tabular-nums truncate">
          Files ({files.length})
        </span>
        <div className="flex items-center gap-0.5 shrink-0">
          <input
            ref={uploadInputRef}
            type="file"
            multiple
            onChange={(e) => void handleFileInputChange(e)}
            className="hidden"
            aria-hidden="true"
          />
          <button
            type="button"
            onClick={() => uploadInputRef.current?.click()}
            disabled={uploading}
            aria-label="Upload files or images"
            title="Upload files or images"
            className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded-md text-[#475569] hover:text-[#0F172A] hover:bg-[#F0F2F6] cursor-pointer disabled:opacity-50"
          >
            {uploading ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : (
              <Upload className="w-4 h-4" aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            onClick={() => {
              setCreating((prev) => !prev);
              setError(null);
            }}
            aria-label="New file"
            title="New file"
            className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded-md text-[#475569] hover:text-[#0F172A] hover:bg-[#F0F2F6] cursor-pointer"
          >
            <FilePlus className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {creating && (
        <form onSubmit={handleSubmit} className="p-2.5 border-b border-[#E2E6EC] space-y-2 bg-[#F6F7F9]">
          <label htmlFor="new-file-path" className="sr-only">
            New file path
          </label>
          <input
            id="new-file-path"
            type="text"
            value={newPath}
            onChange={(e) => setNewPath(e.target.value)}
            placeholder="notes.txt or src/util.js"
            autoFocus
            className="w-full h-8 px-2.5 text-xs font-mono bg-white border border-[#CBD2DC] rounded-md text-[#0F172A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8]"
          />
          {error && <p className="text-[11px] text-[#B91C1C]">{error}</p>}
          <div className="flex items-center gap-1.5">
            <button
              type="submit"
              className="flex-1 h-7 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md cursor-pointer"
            >
              Create
            </button>
            <button
              type="button"
              onClick={() => {
                setCreating(false);
                setNewPath('');
                setError(null);
              }}
              className="px-2.5 h-7 text-xs font-medium text-[#475569] bg-white border border-[#E2E6EC] rounded-md cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      <ul className="flex-1 overflow-y-auto divide-y divide-[#F6F7F9]">
        {files.length === 0 ? (
          <li className="px-3 py-6 text-xs text-[#64748B] text-center">
            Workspace is empty. Ask the agent to create files or add one above.
          </li>
        ) : (
          files.map((file) => {
            const active = selectedPath === file.path;
            return (
              <li
                key={file.path}
                className={`group flex items-center justify-between gap-1 px-2.5 py-2 min-h-[40px] transition-colors ${
                  active ? 'bg-[#EFF6FF]' : 'hover:bg-[#F6F7F9]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectFile(file.path)}
                  className="flex-1 min-w-0 flex items-center gap-2 text-left cursor-pointer"
                >
                  {isImagePath(file.path) ? (
                    <ImageIcon
                      className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-[#1D4ED8]' : 'text-[#64748B]'}`}
                      aria-hidden="true"
                    />
                  ) : (
                    <FileCode
                      className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-[#1D4ED8]' : 'text-[#64748B]'}`}
                      aria-hidden="true"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <p
                      className={`text-xs font-mono truncate ${
                        active ? 'text-[#1D4ED8] font-medium' : 'text-[#0F172A]'
                      }`}
                    >
                      {file.path}
                    </p>
                  </div>
                </button>
                <span className="text-[10px] font-mono tabular-nums text-[#94A3B8] shrink-0 group-hover:hidden">
                  {formatBytes(file.size)}
                </span>
                <button
                  type="button"
                  onClick={() => onDeleteFile(file.path)}
                  aria-label={`Delete ${file.path}`}
                  className="hidden group-hover:flex focus-visible:flex min-h-[26px] min-w-[26px] items-center justify-center rounded text-[#64748B] hover:text-[#B91C1C] hover:bg-[#FEE2E2] cursor-pointer shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </li>
            );
          })
        )}
      </ul>
    </aside>
  );
}
