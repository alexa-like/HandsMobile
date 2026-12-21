import { AlertCircle, CheckCircle2, Download, PlugZap, Unplug, X } from 'lucide-react';
import { FormEvent, useState } from 'react';
import { resolveApiUrl } from '../lib/appConfig';
import { downloadOpenHandsDockerKit } from '../lib/openhandsDockerKit';
import { OpenHandsApiMode, validatePublicOpenHandsUrl } from '../lib/openhandsProxy';

export interface OpenHandsConnection {
  baseUrl: string;
  token: string;
  apiMode: OpenHandsApiMode;
}

interface OpenHandsModalProps {
  open: boolean;
  backendUrl?: string;
  onClose: () => void;
  connection: OpenHandsConnection | null;
  onConnect: (conn: OpenHandsConnection) => void;
  onDisconnect: () => void;
}

export function OpenHandsModal({
  open,
  backendUrl,
  onClose,
  connection,
  onConnect,
  onDisconnect,
}: OpenHandsModalProps) {
  const [urlInput, setUrlInput] = useState(connection?.baseUrl ?? '');
  const [tokenInput, setTokenInput] = useState(connection?.token ?? '');
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  if (!open) return null;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setStatusMessage(null);

    const check = validatePublicOpenHandsUrl(urlInput);
    if (!check.valid) {
      setError(check.reason ?? 'Enter a valid public HTTPS OpenHands URL.');
      return;
    }

    setTesting(true);
    try {
      const res = await fetch(resolveApiUrl('/api/openhands/probe', backendUrl), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseUrl: check.normalizedUrl, token: tokenInput }),
      });
      const data = (await res.json()) as {
        reachable?: boolean;
        apiMode?: OpenHandsApiMode;
        message?: string;
        url?: string;
      };

      if (!data.reachable) {
        setError(data.message ?? 'Could not connect to that OpenHands server.');
        return;
      }

      const mode: OpenHandsApiMode = data.apiMode === 'v1' ? 'v1' : 'legacy';
      setStatusMessage(data.message ?? `Connected via OpenHands ${mode} API.`);
      onConnect({
        baseUrl: data.url ?? check.normalizedUrl,
        token: tokenInput.trim(),
        apiMode: mode,
      });
      onClose();
    } catch {
      setError('Network error while checking your OpenHands server.');
    } finally {
      setTesting(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="openhands-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
    >
      <div className="w-full max-w-lg bg-white border border-[#E2E6EC] rounded-2xl shadow-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E2E6EC] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <PlugZap className="w-4 h-4 text-[#1D4ED8]" aria-hidden="true" />
            <h2 id="openhands-modal-title" className="font-display text-base font-bold text-[#0F172A]">
              OpenHands Agent Backend
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close OpenHands settings"
            className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded-md text-[#64748B] hover:text-[#0F172A] hover:bg-[#F0F2F6] cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div className="p-5 space-y-5">
          {connection && (
            <div className="p-3.5 rounded-xl bg-[#F0FDF4] border border-[#BBF7D0] flex items-center justify-between gap-3">
              <div className="min-w-0 flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 text-[#15803D] mt-0.5 shrink-0" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-[#166534]">
                    Connected ({connection.apiMode} API)
                  </p>
                  <p className="text-xs font-mono text-[#15803D] truncate">{connection.baseUrl}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  onDisconnect();
                  setStatusMessage(null);
                  setError(null);
                  onClose();
                }}
                className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-[#B91C1C] bg-white border border-[#FECACA] hover:bg-[#FEF2F2] rounded-lg cursor-pointer shrink-0 whitespace-nowrap"
              >
                <Unplug className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Disconnect</span>
              </button>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="oh-server-url"
                className="block text-xs font-medium text-[#334155] mb-1.5"
              >
                OpenHands server URL (public HTTPS)
              </label>
              <input
                id="oh-server-url"
                type="text"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="https://your-tunnel.trycloudflare.com"
                className="w-full h-10 px-3 text-sm font-mono bg-[#F6F7F9] border border-[#CBD2DC] rounded-lg text-[#0F172A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] focus-visible:bg-white"
              />
            </div>

            <div>
              <label
                htmlFor="oh-server-token"
                className="block text-xs font-medium text-[#334155] mb-1.5"
              >
                Access token (optional — only if your server requires auth)
              </label>
              <input
                id="oh-server-token"
                type="password"
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder="Bearer token"
                autoComplete="off"
                className="w-full h-10 px-3 text-sm bg-[#F6F7F9] border border-[#CBD2DC] rounded-lg text-[#0F172A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] focus-visible:bg-white"
              />
              <p className="mt-1 text-[11px] text-[#64748B]">
                Kept in browser memory only and forwarded per request — never stored on disk.
              </p>
            </div>

            {error && (
              <div role="alert" className="flex items-start gap-2 text-xs text-[#B91C1C]">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{error}</span>
              </div>
            )}

            {statusMessage && (
              <div role="status" className="flex items-start gap-2 text-xs text-[#15803D]">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{statusMessage}</span>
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
                disabled={testing}
                className="h-9 px-4 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg cursor-pointer disabled:opacity-60"
              >
                {testing ? 'Connecting...' : 'Connect OpenHands'}
              </button>
            </div>
          </form>

          <div className="border-t border-[#E2E6EC] pt-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <p className="text-xs font-semibold text-[#0F172A]">Need a free OpenHands server?</p>
              <p className="text-[11px] text-[#64748B] mt-0.5">
                Download the Docker Compose kit — no OpenHands API key needed.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void downloadOpenHandsDockerKit()}
              className="inline-flex items-center justify-center gap-1.5 h-9 px-3.5 text-xs font-medium text-[#0F172A] bg-[#F6F7F9] hover:bg-[#E2E6EC] border border-[#CBD2DC] rounded-lg cursor-pointer whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Docker Setup ZIP</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
