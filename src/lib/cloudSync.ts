import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import {
  MAX_SYNC_FILES_PER_PROJECT,
  MAX_SYNC_MESSAGES_PER_PROJECT,
  MAX_SYNC_MESSAGE_CHARS,
  computeSyncDelta,
  sanitizeCloudId,
  type SyncableFileInput,
} from './cloudSyncHelpers';
import { OperationType, db, handleFirestoreError } from './firebase';
import type { ChatMessage } from '../types/agent';

function requireDb(): Firestore {
  if (!db) {
    throw new Error('Cloud sync is not configured in this build.');
  }
  return db;
}

export interface CloudProjectRecord {
  id: string;
  ownerId: string;
  name: string;
  fileCount: number;
  updatedAtMs: number;
}

export interface SyncResultSummary {
  projectId: string;
  uploadedFiles: number;
  deletedFiles: number;
  skippedFiles: number;
  uploadedBytes: number;
  syncedMessages: number;
}

export interface PulledCloudProject {
  project: CloudProjectRecord;
  files: SyncableFileInput[];
  messages: Array<{
    role: 'user' | 'assistant';
    content: string;
    timestampLabel: string;
    order: number;
  }>;
}

const MANIFEST_PREFIX = 'hm_cloud_sync_manifest_v1:';
const MSG_COUNT_PREFIX = 'hm_cloud_sync_msg_count_v1:';

function readManifest(uid: string, projectId: string): Record<string, string> {
  try {
    const raw = localStorage.getItem(`${MANIFEST_PREFIX}${uid}:${projectId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function saveManifest(uid: string, projectId: string, manifest: Record<string, string>): void {
  try {
    localStorage.setItem(`${MANIFEST_PREFIX}${uid}:${projectId}`, JSON.stringify(manifest));
  } catch {
    // ignore storage quota errors
  }
}

function readSyncedMessageCount(uid: string, projectId: string): number {
  try {
    const n = Number(localStorage.getItem(`${MSG_COUNT_PREFIX}${uid}:${projectId}`) || '0');
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
}

function saveSyncedMessageCount(uid: string, projectId: string, count: number): void {
  try {
    localStorage.setItem(`${MSG_COUNT_PREFIX}${uid}:${projectId}`, String(Math.max(0, Math.floor(count))));
  } catch {
    // ignore storage quota errors
  }
}

export async function listCloudProjects(uid: string): Promise<CloudProjectRecord[]> {
  const firestore = requireDb();
  const pathStr = `users/${uid}/projects`;
  try {
    const q = query(
      collection(firestore, 'users', uid, 'projects'),
      where('ownerId', '==', uid),
      limit(50)
    );
    const snap = await getDocs(q);
    const records: CloudProjectRecord[] = snap.docs.map((d) => {
      const data = d.data() as Record<string, unknown>;
      const updatedTs = data.updatedAt as { toMillis?: () => number } | undefined;
      return {
        id: typeof data.id === 'string' ? data.id : d.id,
        ownerId: typeof data.ownerId === 'string' ? data.ownerId : uid,
        name: typeof data.name === 'string' ? data.name : 'Project',
        fileCount: typeof data.fileCount === 'number' ? data.fileCount : 0,
        updatedAtMs: typeof updatedTs?.toMillis === 'function' ? updatedTs.toMillis() : 0,
      };
    });
    return records.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, pathStr);
  }
}

async function ensureCloudProjectDoc(
  uid: string,
  cloudProjectId: string,
  name: string,
  fileCount: number
): Promise<void> {
  const firestore = requireDb();
  const pathStr = `users/${uid}/projects/${cloudProjectId}`;
  const ref = doc(firestore, 'users', uid, 'projects', cloudProjectId);
  const safeName = (name.trim() || 'Untitled App').slice(0, 60);
  const boundedCount = Math.max(0, Math.min(500, Math.floor(fileCount)));

  try {
    const existing = await getDoc(ref);
    if (!existing.exists()) {
      await setDoc(ref, {
        id: cloudProjectId,
        ownerId: uid,
        name: safeName,
        fileCount: boundedCount,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        name: safeName,
        fileCount: boundedCount,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, pathStr);
  }
}

/**
 * Uploads ONLY changed source files (delta sync) and skips unchanged files + heavy dirs
 * (node_modules, dist, .venv, binaries) to minimize mobile data and Firestore quota usage.
 */
export async function pushProjectDeltaToCloud(params: {
  uid: string;
  projectId: string;
  projectName: string;
  files: SyncableFileInput[];
  messages?: ChatMessage[];
  forceFull?: boolean;
}): Promise<SyncResultSummary> {
  const firestore = requireDb();
  const cloudProjectId = sanitizeCloudId(params.projectId, 'proj');
  const prevManifest = params.forceFull ? {} : readManifest(params.uid, cloudProjectId);
  const delta = computeSyncDelta(params.files, prevManifest);
  const sourceFileCount = Object.keys(delta.nextManifest).length;

  await ensureCloudProjectDoc(params.uid, cloudProjectId, params.projectName, sourceFileCount);

  const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];
  for (const item of delta.toUpload) {
    const ref = doc(firestore, 'users', params.uid, 'projects', cloudProjectId, 'files', item.docId);
    ops.push((batch) =>
      batch.set(ref, {
        ownerId: params.uid,
        projectId: cloudProjectId,
        path: item.path,
        content: item.content,
        hash: item.hash,
        size: item.size,
        updatedAt: serverTimestamp(),
      })
    );
  }

  for (const del of delta.toDelete) {
    const ref = doc(firestore, 'users', params.uid, 'projects', cloudProjectId, 'files', del.docId);
    ops.push((batch) => batch.delete(ref));
  }

  // Commit in chunks safely below Firestore's 500-operation batch cap
  for (let i = 0; i < ops.length; i += 250) {
    const batch = writeBatch(firestore);
    for (const fn of ops.slice(i, i + 250)) {
      fn(batch);
    }
    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `users/${params.uid}/projects/${cloudProjectId}/files`);
    }
  }

  saveManifest(params.uid, cloudProjectId, delta.nextManifest);

  // Sync only new compact chat messages (never re-uploading old turns)
  let syncedMessages = 0;
  if (Array.isArray(params.messages) && params.messages.length > 0) {
    const boundedMsgs = params.messages.slice(-MAX_SYNC_MESSAGES_PER_PROJECT);
    const alreadySynced = params.forceFull ? 0 : readSyncedMessageCount(params.uid, cloudProjectId);
    if (boundedMsgs.length > alreadySynced) {
      const msgBatch = writeBatch(firestore);
      for (let i = alreadySynced; i < boundedMsgs.length; i += 1) {
        const msg = boundedMsgs[i];
        const msgId = `m-${String(i).padStart(5, '0')}`;
        const ref = doc(firestore, 'users', params.uid, 'projects', cloudProjectId, 'messages', msgId);
        msgBatch.set(ref, {
          ownerId: params.uid,
          projectId: cloudProjectId,
          role: msg.role === 'user' ? 'user' : 'assistant',
          content: (msg.content || '').slice(0, MAX_SYNC_MESSAGE_CHARS),
          timestampLabel: (msg.timestamp || '').slice(0, 40),
          order: i,
          createdAt: serverTimestamp(),
        });
        syncedMessages += 1;
      }
      try {
        await msgBatch.commit();
        saveSyncedMessageCount(params.uid, cloudProjectId, boundedMsgs.length);
      } catch (err) {
        handleFirestoreError(
          err,
          OperationType.WRITE,
          `users/${params.uid}/projects/${cloudProjectId}/messages`
        );
      }
    }
  }

  return {
    projectId: cloudProjectId,
    uploadedFiles: delta.toUpload.length,
    deletedFiles: delta.toDelete.length,
    skippedFiles: delta.skippedCount,
    uploadedBytes: delta.uploadBytes,
    syncedMessages,
  };
}

export async function pullProjectFromCloud(
  uid: string,
  cloudProjectId: string
): Promise<PulledCloudProject> {
  const firestore = requireDb();
  const safeId = sanitizeCloudId(cloudProjectId, 'proj');
  const projPath = `users/${uid}/projects/${safeId}`;
  try {
    const projSnap = await getDoc(doc(firestore, 'users', uid, 'projects', safeId));
    if (!projSnap.exists()) {
      throw new Error('Cloud project not found.');
    }
    const pData = projSnap.data() as Record<string, unknown>;
    const updatedTs = pData.updatedAt as { toMillis?: () => number } | undefined;

    const filesQ = query(
      collection(firestore, 'users', uid, 'projects', safeId, 'files'),
      where('ownerId', '==', uid),
      limit(MAX_SYNC_FILES_PER_PROJECT)
    );
    const filesSnap = await getDocs(filesQ);
    const files: SyncableFileInput[] = [];
    const manifest: Record<string, string> = {};
    for (const d of filesSnap.docs) {
      const data = d.data() as Record<string, unknown>;
      const filePath = typeof data.path === 'string' ? data.path : '';
      const content = typeof data.content === 'string' ? data.content : '';
      const hash = typeof data.hash === 'string' ? data.hash : '';
      if (!filePath) continue;
      files.push({ path: filePath, content });
      if (hash) manifest[filePath] = hash;
    }

    const msgsQ = query(
      collection(firestore, 'users', uid, 'projects', safeId, 'messages'),
      where('ownerId', '==', uid),
      limit(MAX_SYNC_MESSAGES_PER_PROJECT)
    );
    const msgsSnap = await getDocs(msgsQ);
    const messages = msgsSnap.docs
      .map((d) => {
        const data = d.data() as Record<string, unknown>;
        return {
          role: (data.role === 'user' ? 'user' : 'assistant') as 'user' | 'assistant',
          content: typeof data.content === 'string' ? data.content : '',
          timestampLabel: typeof data.timestampLabel === 'string' ? data.timestampLabel : '',
          order: typeof data.order === 'number' ? data.order : 0,
        };
      })
      .sort((a, b) => a.order - b.order);

    saveManifest(uid, safeId, manifest);
    saveSyncedMessageCount(uid, safeId, messages.length);

    return {
      project: {
        id: safeId,
        ownerId: uid,
        name: typeof pData.name === 'string' ? pData.name : 'Cloud Project',
        fileCount: files.length,
        updatedAtMs: typeof updatedTs?.toMillis === 'function' ? updatedTs.toMillis() : 0,
      },
      files,
      messages,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, projPath);
  }
}

export async function deleteCloudProject(uid: string, cloudProjectId: string): Promise<void> {
  const firestore = requireDb();
  const safeId = sanitizeCloudId(cloudProjectId, 'proj');
  const projPath = `users/${uid}/projects/${safeId}`;
  try {
    const filesQ = query(
      collection(firestore, 'users', uid, 'projects', safeId, 'files'),
      where('ownerId', '==', uid),
      limit(MAX_SYNC_FILES_PER_PROJECT)
    );
    const msgsQ = query(
      collection(firestore, 'users', uid, 'projects', safeId, 'messages'),
      where('ownerId', '==', uid),
      limit(MAX_SYNC_MESSAGES_PER_PROJECT)
    );
    const [filesSnap, msgsSnap] = await Promise.all([getDocs(filesQ), getDocs(msgsQ)]);

    const batch = writeBatch(firestore);
    filesSnap.docs.forEach((d) => batch.delete(d.ref));
    msgsSnap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
    await deleteDoc(doc(firestore, 'users', uid, 'projects', safeId));

    try {
      localStorage.removeItem(`${MANIFEST_PREFIX}${uid}:${safeId}`);
      localStorage.removeItem(`${MSG_COUNT_PREFIX}${uid}:${safeId}`);
    } catch {
      // ignore
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, projPath);
  }
}
