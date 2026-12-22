import { Cloud, ExternalLink, Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  GoogleAuthProvider,
  getRedirectResult,
  signInWithPopup,
  signInWithRedirect,
} from 'firebase/auth';
import { auth, googleProvider, isFirebaseConfigured } from '../lib/firebase';
import {
  buildApkAuthCallbackUrl,
  formatFirebaseAuthErrorMessage,
  isValidApkAuthState,
} from '../lib/apkAuth';

export function ApkAuthBridgeView() {
  const [stateToken] = useState(() => {
    try {
      return new URLSearchParams(window.location.search).get('state')?.trim() || '';
    } catch {
      return '';
    }
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [callbackUrl, setCallbackUrl] = useState<string | null>(null);

  const forwardCredential = (idToken?: string | null, accessToken?: string | null) => {
    if (!idToken && !accessToken) {
      setError('Google did not return a sign-in token. Please try again.');
      return;
    }
    const nextUrl = buildApkAuthCallbackUrl({
      state: stateToken,
      idToken,
      accessToken,
    });
    setCallbackUrl(nextUrl);
    window.location.replace(nextUrl);
  };

  useEffect(() => {
    if (!auth || !isFirebaseConfigured || !isValidApkAuthState(stateToken)) return;
    let active = true;
    void getRedirectResult(auth)
      .then((result) => {
        if (!active || !result) return;
        const cred = GoogleAuthProvider.credentialFromResult(result);
        forwardCredential(cred?.idToken, cred?.accessToken);
      })
      .catch((err) => {
        if (!active) return;
        setError(formatFirebaseAuthErrorMessage(err, window.location.hostname));
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleContinue = async () => {
    if (!auth || !googleProvider) {
      setError('Firebase Auth is not configured on this server.');
      return;
    }
    if (!isValidApkAuthState(stateToken)) {
      setError('Missing or invalid Android app auth session. Return to HandsMobile and tap Sign in again.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await signInWithPopup(auth, googleProvider);
      const cred = GoogleAuthProvider.credentialFromResult(result);
      forwardCredential(cred?.idToken, cred?.accessToken);
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') {
        try {
          await signInWithRedirect(auth, googleProvider);
          return;
        } catch (redirErr) {
          setError(formatFirebaseAuthErrorMessage(redirErr, window.location.hostname));
        }
      } else if (code !== 'auth/popup-closed-by-user' && code !== 'auth/cancelled-popup-request') {
        setError(formatFirebaseAuthErrorMessage(err, window.location.hostname));
      }
    } finally {
      setBusy(false);
    }
  };

  const validState = isValidApkAuthState(stateToken);

  return (
    <div className="min-h-screen bg-[#F6F7F9] text-[#0F172A] p-4 flex items-center justify-center">
      <main className="w-full max-w-md bg-white border border-[#E2E6EC] rounded-2xl shadow-lg p-6 space-y-4">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-[#EFF6FF] border border-[#DBEAFE] flex items-center justify-center text-[#1D4ED8]">
            <Cloud className="w-5 h-5" aria-hidden="true" />
          </div>
          <div>
            <h1 className="font-display text-base font-bold text-[#0F172A]">
              HandsMobile Cloud Sync
            </h1>
            <p className="text-xs text-[#64748B]">Sign in via Chrome to return to the Android app</p>
          </div>
        </div>

        {!isFirebaseConfigured ? (
          <div className="p-3 rounded-lg border border-[#FECACA] bg-[#FEF2F2] text-xs text-[#B91C1C]">
            Firebase config is missing on this server.
          </div>
        ) : !validState ? (
          <div className="p-3 rounded-lg border border-[#FDE68A] bg-[#FFFBEB] text-xs text-[#92400E] leading-relaxed">
            Invalid or missing app sign-in session. Go back to the HandsMobile Android app and tap Sign in again.
          </div>
        ) : callbackUrl ? (
          <div className="space-y-3">
            <div className="p-3 rounded-lg border border-[#BBF7D0] bg-[#F0FDF4] text-xs text-[#166534]">
              Google Sign-In succeeded. Returning you to HandsMobile...
            </div>
            <a
              href={callbackUrl}
              className="w-full h-10 inline-flex items-center justify-center gap-2 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-sm font-medium transition-colors"
            >
              <ExternalLink className="w-4 h-4" aria-hidden="true" />
              <span>Open HandsMobile</span>
            </a>
          </div>
        ) : (
          <>
            {error && (
              <div className="p-3 rounded-lg border border-[#FECACA] bg-[#FEF2F2] text-xs text-[#B91C1C] leading-relaxed">
                {error}
              </div>
            )}
            <p className="text-xs text-[#475569] leading-relaxed">
              Google requires system Chrome authentication for Android apps. Tap below to pick your Google account and return to HandsMobile automatically.
            </p>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleContinue()}
              className="w-full h-10 inline-flex items-center justify-center gap-2 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-sm font-medium transition-colors cursor-pointer disabled:opacity-50"
            >
              {busy ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <Cloud className="w-4 h-4" aria-hidden="true" />
              )}
              <span>{busy ? 'Opening Google Sign-In...' : 'Continue with Google'}</span>
            </button>
          </>
        )}
      </main>
    </div>
  );
}
