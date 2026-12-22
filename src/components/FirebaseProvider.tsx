import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import {
  GoogleAuthProvider,
  getRedirectResult,
  onAuthStateChanged,
  signInWithCredential,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type User,
} from 'firebase/auth';
import { doc, getDoc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import {
  OperationType,
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  isFirebaseConfigured,
  testConnection,
} from '../lib/firebase';
import {
  buildApkAuthStartUrl,
  formatFirebaseAuthErrorMessage,
  generateApkAuthState,
  pickApkAuthBackendCandidates,
} from '../lib/apkAuth';
import { getDefaultBackendUrl, loadAppSettings } from '../lib/appConfig';

interface NativeAuthBridge {
  startGoogleAuth?: (options: { url: string; state: string }) => Promise<{
    idToken?: string;
    accessToken?: string;
    error?: string;
  }>;
  consumePendingResult?: () => Promise<{
    pending?: boolean;
    idToken?: string;
    accessToken?: string;
  }>;
  cancelGoogleAuth?: () => Promise<{ cancelled?: boolean }>;
}

function getNativeAuthBridge(): NativeAuthBridge | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    Capacitor?: {
      isNativePlatform?: () => boolean;
      Plugins?: {
        NativeAuth?: NativeAuthBridge;
      };
    };
  };
  if (win.Capacitor?.isNativePlatform?.() && win.Capacitor.Plugins?.NativeAuth) {
    return win.Capacitor.Plugins.NativeAuth;
  }
  return null;
}

async function resolveWorkingApkAuthRelay(candidates: string[]): Promise<string | null> {
  for (const origin of candidates) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(`${origin}/api/backend/status`, {
        signal: controller.signal,
      });
      if (!res.ok) continue;
      const data = (await res.json()) as { apkAuthSupported?: boolean };
      if (data?.apkAuthSupported) {
        return origin;
      }
    } catch {
      // try next candidate
    } finally {
      window.clearTimeout(timer);
    }
  }
  return null;
}

interface FirebaseContextValue {
  cloudConfigured: boolean;
  authReady: boolean;
  user: User | null;
  authBusy: boolean;
  authError: string | null;
  signInWithGoogle: () => Promise<boolean>;
  signOutUser: () => Promise<void>;
  clearAuthError: () => void;
}

const FirebaseContext = createContext<FirebaseContextValue | null>(null);

async function ensureUserProfile(user: User): Promise<void> {
  if (!db || !user.emailVerified) return;
  const userPath = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  try {
    const snap = await getDoc(ref);
    const optionalFields: Record<string, string> = {};
    if (user.displayName) optionalFields.displayName = user.displayName.slice(0, 120);
    if (user.email) optionalFields.email = user.email.slice(0, 200);
    if (user.photoURL) optionalFields.photoURL = user.photoURL.slice(0, 500);

    if (!snap.exists()) {
      await setDoc(ref, {
        uid: user.uid,
        ...optionalFields,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        ...optionalFields,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    // Log structured context without blocking the UI shell
    try {
      handleFirestoreError(err, OperationType.WRITE, userPath);
    } catch {
      // handled cleanly by logging
    }
  }
}

export function FirebaseProvider({ children }: { children: ReactNode }) {
  const [authReady, setAuthReady] = useState(!isFirebaseConfigured);
  const [user, setUser] = useState<User | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    if (!isFirebaseConfigured || !auth) {
      setAuthReady(true);
      setUser(null);
      return;
    }
    const firebaseAuth = auth;
    void testConnection();
    const nativeAuth = getNativeAuthBridge();
    if (nativeAuth?.consumePendingResult) {
      void nativeAuth
        .consumePendingResult()
        .then(async (res) => {
          if (res?.pending && (res.idToken || res.accessToken)) {
            const cred = GoogleAuthProvider.credential(
              res.idToken || null,
              res.accessToken || null
            );
            await signInWithCredential(firebaseAuth, cred);
          }
        })
        .catch((err) => {
          setAuthError(formatFirebaseAuthErrorMessage(err, window.location.hostname));
        });
    } else {
      void getRedirectResult(firebaseAuth).catch(() => null);
    }

    const unsubscribe = onAuthStateChanged(firebaseAuth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (nextUser) {
        void ensureUserProfile(nextUser);
      }
    });
    return unsubscribe;
  }, []);

  const signInWithGoogle = async (): Promise<boolean> => {
    if (!auth || !googleProvider) {
      setAuthError('Cloud Sync is not configured in this build.');
      return false;
    }
    setAuthBusy(true);
    setAuthError(null);
    try {
      const nativeAuth = getNativeAuthBridge();
      if (nativeAuth?.startGoogleAuth) {
        const settings = loadAppSettings();
        const candidates = pickApkAuthBackendCandidates({
          configuredBackendUrl: settings.backendUrl,
          bakedBackendUrl: getDefaultBackendUrl(),
        });
        const relayOrigin = await resolveWorkingApkAuthRelay(candidates);
        if (!relayOrigin) {
          setAuthError(
            `APK Google Sign-In needs the updated HandsMobile backend (${candidates[0] || 'https://handsmobile.ai.studio'}). Publish/update your backend or set an updated Backend URL in Settings.`
          );
          return false;
        }
        const state = generateApkAuthState();
        const authUrl = buildApkAuthStartUrl(relayOrigin, state);
        const result = await nativeAuth.startGoogleAuth({ url: authUrl, state });
        if (!result?.idToken && !result?.accessToken) {
          setAuthError('Google Sign-In did not return a valid credential.');
          return false;
        }
        const cred = GoogleAuthProvider.credential(
          result.idToken || null,
          result.accessToken || null
        );
        await signInWithCredential(auth, cred);
        return true;
      }

      await signInWithPopup(auth, googleProvider);
      return true;
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        return false;
      }
      if (
        (code === 'auth/popup-blocked' ||
          code === 'auth/operation-not-supported-in-this-environment') &&
        !getNativeAuthBridge() &&
        typeof window !== 'undefined' &&
        window.self === window.top
      ) {
        try {
          await signInWithRedirect(auth, googleProvider);
          return true;
        } catch (redirErr) {
          setAuthError(formatFirebaseAuthErrorMessage(redirErr, window.location.hostname));
          return false;
        }
      }
      setAuthError(formatFirebaseAuthErrorMessage(err, window.location.hostname));
      return false;
    } finally {
      setAuthBusy(false);
    }
  };

  const signOutUser = async (): Promise<void> => {
    if (!auth) return;
    setAuthBusy(true);
    setAuthError(null);
    try {
      await signOut(auth);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Could not sign out.');
    } finally {
      setAuthBusy(false);
    }
  };

  return (
    <FirebaseContext.Provider
      value={{
        cloudConfigured: isFirebaseConfigured,
        authReady,
        user,
        authBusy,
        authError,
        signInWithGoogle,
        signOutUser,
        clearAuthError: () => setAuthError(null),
      }}
    >
      {children}
    </FirebaseContext.Provider>
  );
}

export function useFirebaseAuth(): FirebaseContextValue {
  const ctx = useContext(FirebaseContext);
  if (!ctx) {
    throw new Error('useFirebaseAuth must be used inside FirebaseProvider.');
  }
  return ctx;
}
