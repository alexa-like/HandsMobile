export interface FirebaseWebConfig {
  projectId: string;
  appId: string;
  apiKey: string;
  authDomain: string;
  firestoreDatabaseId: string;
  storageBucket?: string;
  messagingSenderId?: string;
  measurementId?: string;
  oAuthClientId?: string;
  recaptchaSiteKey?: string;
}

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function parseFirebaseWebConfig(raw: unknown): FirebaseWebConfig | null {
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }

  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return null;
  }

  const record = obj as Record<string, unknown>;
  const projectId = asTrimmedString(record.projectId);
  const apiKey = asTrimmedString(record.apiKey);
  const firestoreDatabaseId = asTrimmedString(record.firestoreDatabaseId);
  const appId = asTrimmedString(record.appId);
  const authDomain = asTrimmedString(record.authDomain);

  if (!projectId || !apiKey || !firestoreDatabaseId) {
    return null;
  }

  return {
    projectId,
    appId,
    apiKey,
    authDomain: authDomain || `${projectId}.firebaseapp.com`,
    firestoreDatabaseId,
    ...(asTrimmedString(record.storageBucket)
      ? { storageBucket: asTrimmedString(record.storageBucket) }
      : {}),
    ...(asTrimmedString(record.messagingSenderId)
      ? { messagingSenderId: asTrimmedString(record.messagingSenderId) }
      : {}),
    ...(asTrimmedString(record.measurementId)
      ? { measurementId: asTrimmedString(record.measurementId) }
      : {}),
    ...(asTrimmedString(record.oAuthClientId)
      ? { oAuthClientId: asTrimmedString(record.oAuthClientId) }
      : {}),
    ...(asTrimmedString(record.recaptchaSiteKey)
      ? { recaptchaSiteKey: asTrimmedString(record.recaptchaSiteKey) }
      : {}),
  };
}

export function resolveBuildFirebaseConfig(options: {
  fileText?: string | null;
  envJson?: string | null;
}): FirebaseWebConfig | null {
  return (
    parseFirebaseWebConfig(options.fileText) ??
    parseFirebaseWebConfig(options.envJson) ??
    null
  );
}
