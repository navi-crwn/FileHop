import type { ActionId, Detection, Job } from '../core/types';

/* Keep the list across a reload. The files you added are written to this browser's own
   storage (IndexedDB), never to a server, together with the target you picked. Results
   are not kept: they are made again with one click. The stored copy is replaced on every
   change and removed when the list is empty, when "Clear all files from this tab" runs,
   or when the setting is switched off. */

export interface SavedJob {
  name: string;
  file: Blob;
  det: Detection;
  action: ActionId;
  opts: Record<string, number | string>;
}

/** Above this the list is not kept: a reload should not fill the disk with copies. */
export const KEEP_MAX_BYTES = 500 * 1024 * 1024;

/** What is worth keeping from the list: every file with its chosen target. A file folded
    into a finished merge is kept as a merge member, so the merge can be made again. */
export function snapshotJobs(jobs: Job[]): SavedJob[] {
  let total = 0;
  const out: SavedJob[] = [];
  for (const j of jobs) {
    total += j.size;
    out.push({ name: j.name, file: j.file, det: { ...j.det }, action: j.action, opts: { ...j.opts } });
  }
  return total > KEEP_MAX_BYTES ? [] : out;
}

/** Results that exist only in this tab: leaving the page would lose them. */
export function unsavedResults(jobs: Job[]): number {
  return jobs.filter(j => j.status === 'done' && j.result && !j.downloaded).length;
}

const DB = 'filehop';
const STORE = 'queue';
const KEY = 'jobs';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = fn(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

export async function saveQueue(jobs: SavedJob[]): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  try {
    if (jobs.length === 0) await tx('readwrite', s => s.delete(KEY));
    else await tx('readwrite', s => s.put(jobs, KEY));
  } catch { /* private mode or storage full: the list simply is not kept */ }
}

export async function loadQueue(): Promise<SavedJob[]> {
  if (typeof indexedDB === 'undefined') return [];
  try {
    const v = await tx<SavedJob[] | undefined>('readonly', s => s.get(KEY) as IDBRequest<SavedJob[] | undefined>);
    return Array.isArray(v) ? v.filter(j => j && j.file instanceof Blob && typeof j.name === 'string') : [];
  } catch {
    return [];
  }
}

export function clearSavedQueue(): Promise<void> {
  return saveQueue([]);
}
