export interface CheckpointOptions {
  solve: boolean;
  cover: boolean;
  merge: boolean;
  lang: 'vi' | 'en';
}

export interface CheckpointRecord {
  id: string;
  fileName: string;
  fileSize: number;
  lastModified: number;
  currentBlock: number;
  totalBlocks: number;
  content: string;
  options: CheckpointOptions;
  updatedAt: number;
}

const DB_NAME = 'pdfscan2word-db';
const DB_VERSION = 1;
const STORE_NAME = 'checkpoints';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB.'));
  });
}

export function makeCheckpointId(file: { name: string; size: number; lastModified: number }): string {
  return `${file.name}::${file.size}::${file.lastModified}`;
}

export async function saveCheckpoint(record: CheckpointRecord): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Failed to save checkpoint.'));
  });
  db.close();
}

export async function getCheckpoint(id: string): Promise<CheckpointRecord | null> {
  const db = await openDb();
  const res = await new Promise<CheckpointRecord | null>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(id);
    req.onsuccess = () => resolve((req.result as CheckpointRecord | undefined) ?? null);
    req.onerror = () => reject(req.error ?? new Error('Failed to read checkpoint.'));
  });
  db.close();
  return res;
}

export async function listCheckpoints(): Promise<CheckpointRecord[]> {
  const db = await openDb();
  const list = await new Promise<CheckpointRecord[]>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).getAll();
    req.onsuccess = () => resolve((req.result as CheckpointRecord[]) ?? []);
    req.onerror = () => reject(req.error ?? new Error('Failed to list checkpoints.'));
  });
  db.close();
  return list.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function deleteCheckpoint(id: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Failed to delete checkpoint.'));
  });
  db.close();
}
