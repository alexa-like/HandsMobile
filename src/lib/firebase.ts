import { initializeApp } from 'firebase/app';
import { GoogleAuthProvider, getAuth, type Auth } from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  type Firestore,
} from 'firebase/firestore';
import { parseFirebaseWebConfig, type FirebaseWebConfig } from './firebaseConfig';

declare const __FIREBASE_CONFIG__: FirebaseWebConfig | null | undefined;

function readRuntimeFirebaseConfig(): FirebaseWebConfig | null {
  try {
    if (typeof __FIREBASE_CONFIG__ !== 'undefined' && __FIREBASE_CONFIG__) {
      const parsed = parseFirebaseWebConfig(__FIREBASE_CONFIG__);
      if (parsed) return parsed;
    }
  } catch {
    // Running outside Vite bundle
  }
  try {
    const envVal = (import.meta as unknown as { env?: Record<string, unknown> })?.env
      ?.VITE_FIREBASE_CONFIG;
    return parseFirebaseWebConfig(envVal);
  } catch {
    return null;
  }
}

const firebaseConfig = readRuntimeFirebaseConfig();
export const isFirebaseConfigured = Boolean(firebaseConfig);

function createFirestoreInstance(
  app: ReturnType<typeof initializeApp>,
  databaseId: string
): Firestore {
  try {
    // Offline IndexedDB cache makes repeat opens instant and saves mobile data
    return initializeFirestore(
      app,
      {
        localCache: persistentLocalCache({
          tabManager: persistentMultipleTabManager(),
        }),
      },
      databaseId
    );
  } catch {
    return getFirestore(app, databaseId);
  }
}

let initializedDb: Firestore | null = null;
let initializedAuth: Auth | null = null;
let initializedProvider: GoogleAuthProvider | null = null;

if (firebaseConfig) {
  const app = initializeApp(firebaseConfig);
  initializedDb = createFirestoreInstance(app, firebaseConfig.firestoreDatabaseId);
  initializedAuth = getAuth(app);
  initializedProvider = new GoogleAuthProvider();
  initializedProvider.setCustomParameters({ prompt: 'select_account' });
}

export const db: Firestore | null = initializedDb;
export const auth: Auth | null = initializedAuth;
export const googleProvider: GoogleAuthProvider | null = initializedProvider;

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const currentUser = auth?.currentUser;
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: currentUser?.uid,
      email: currentUser?.email,
      emailVerified: currentUser?.emailVerified,
      isAnonymous: currentUser?.isAnonymous,
      tenantId: currentUser?.tenantId,
      providerInfo:
        currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

let connectionTested = false;

export async function testConnection(): Promise<void> {
  if (connectionTested || !db) return;
  connectionTested = true;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
