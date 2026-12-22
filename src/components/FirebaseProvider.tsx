import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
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
    void testConnection();
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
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
      await signInWithPopup(auth, googleProvider);
      return true;
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        return false;
      }
      setAuthError(
        code === 'auth/popup-blocked'
          ? 'Sign-in popup was blocked. Allow popups for this site and try again.'
          : err instanceof Error
            ? err.message
            : 'Could not sign in with Google.'
      );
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
