import type { ActionId, Detection, Job } from '../core/types';

/* Keep the list across a reload. The files you added are written to this browser's own
   storage (IndexedDB), never to a server, together with the target you picked. Results
   are not kept: they are made again with one click. The stored copy is replaced on every
   change and removed when the list is empty, when "Clear all files from this tab" runs,
   or when the setting is switched off.

   Every tab has a list of its own, so two open tabs never overwrite each other:
   - the list's id is in sessionStorage, which a reload and a reopened tab keep;
   - while the page is open it holds the Web Lock `filehop-list-<id>`, so other tabs see that
     the list has an owner (where the browser has no Web Locks, tabs ask each other instead);
   - a tab without an id takes over the most recent list that no open tab owns, which is how
     the list comes back after the tab was closed;
   - lists without an owner go after ORPHAN_DAYS, and only the newest ORPHANS_MAX stay. */

export interface SavedJob {
  name: string;
  file: Blob;
  det: Detection;
  action: ActionId;
  opts: Record<string, number | string>;
  /** the account it was added in (accountMark); gone from here once that account has signed out or another is in use */
  acct?: string;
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
    out.push({ name: j.name, file: j.file, det: { ...j.det }, action: j.action, opts: { ...j.opts }, ...(j.acct ? { acct: j.acct } : {}) });
  }
  return total > KEEP_MAX_BYTES ? [] : out;
}

/** Results that exist only in this tab: leaving the page would lose them. */
export function unsavedResults(jobs: Job[]): number {
  return jobs.filter(j => j.status === 'done' && j.result && !j.downloaded).length;
}

const DB = 'filehop';
const STORE = 'queue';
/** Up to 1.5.0 all tabs shared this one entry; it is taken over once (takeLegacy). */
const LEGACY = 'jobs';
const PREFIX = 'list:';
const TAB = 'filehop-list'; // sessionStorage: the id of this tab's list
const RELOAD_MS = 1500; // how long a reloading page may still hold its lock before the id counts as taken
const ASK_MS = 250; // without Web Locks: how long other tabs have to answer
export const ORPHAN_DAYS = 7;
export const ORPHANS_MAX = 5;

/** The database stays at version 1: a tab still running the previous release must be able to open it. */
interface Kept { at: number; jobs: SavedJob[] }

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Runs `fn` in one transaction and resolves with what it handed to `done` once everything is really
    written: a full disk shows up when the transaction ends, not when the single request does. */
async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore, done: (v: T) => void) => void): Promise<T | undefined> {
  const db = await open();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      let out: T | undefined;
      t.oncomplete = () => resolve(out);
      t.onabort = () => reject(t.error);
      fn(t.objectStore(STORE), v => { out = v; });
    });
  } finally {
    db.close();
  }
}

const put = (id: string, jobs: SavedJob[]) => tx('readwrite', s => { s.put({ at: Date.now(), jobs } satisfies Kept, PREFIX + id); });
const drop = (id: string) => tx('readwrite', s => { s.delete(PREFIX + id); });
const read = (id: string) => tx<Kept | undefined>('readonly', (s, done) => {
  const r = s.get(PREFIX + id);
  r.onsuccess = () => done(r.result as Kept | undefined);
});

/** Every stored list, the most recent first. */
async function lists(): Promise<{ id: string; at: number; bytes: number }[]> {
  const all = await tx<{ id: string; at: number; bytes: number }[]>('readonly', (s, done) => {
    const out: { id: string; at: number; bytes: number }[] = [];
    done(out);
    const r = s.openCursor();
    r.onsuccess = () => {
      const c = r.result;
      if (!c) return;
      if (typeof c.key === 'string' && c.key.startsWith(PREFIX)) {
        const v = c.value as Kept;
        out.push({ id: c.key.slice(PREFIX.length), at: Number(v?.at) || 0, bytes: (v?.jobs ?? []).reduce((n, j) => n + (j?.file?.size ?? 0), 0) });
      }
      c.continue();
    };
  });
  return (all ?? []).sort((a, b) => b.at - a.at);
}

/** The one list the previous release kept becomes the list `id`. In one transaction, so only one tab gets it. */
const takeLegacy = (id: string) => tx<boolean>('readwrite', (s, done) => {
  const r = s.get(LEGACY);
  r.onsuccess = () => {
    if (r.result === undefined) return;
    if (Array.isArray(r.result) && r.result.length) {
      s.put({ at: Date.now(), jobs: r.result } satisfies Kept, PREFIX + id);
      done(true);
    }
    s.delete(LEGACY);
  };
});

/* ---------------------------------------------------------------- ownership */

type Release = () => void;
let mine = ''; // the list this tab owns
let release: Release | null = null;
let channel: BroadcastChannel | null = null; // only without Web Locks

/** Become the owner of a list, or null when an open tab already is. `wait`: give a page that is just being
    replaced by this one (a reload) that long to let go. */
async function own(id: string, wait = 0): Promise<Release | null> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks; // absent on plain http and in old browsers
  if (locks) {
    try {
      return await new Promise<Release | null>((resolve, reject) => {
        const stop = new AbortController();
        const timer = wait ? setTimeout(() => stop.abort(), wait) : undefined;
        locks.request('filehop-list-' + id, wait ? { signal: stop.signal } : { ifAvailable: true }, lock => {
          clearTimeout(timer);
          if (!lock) { resolve(null); return; }
          return new Promise<void>(let_go => resolve(() => let_go()));
        }).catch((e: Error) => (e?.name === 'AbortError' ? resolve(null) : reject(e)));
      });
    } catch { /* Web Locks refused here: ask instead */ }
  }
  return (await openElsewhere()).has(id) ? null : () => {};
}

/** Without Web Locks: the lists the other open tabs say they own. */
async function openElsewhere(): Promise<Set<string>> {
  const ids = new Set<string>();
  if (typeof BroadcastChannel === 'undefined') return ids;
  if (!channel) {
    channel = new BroadcastChannel('filehop-list');
    channel.addEventListener('message', e => { if (e.data === 'who' && mine) channel?.postMessage({ mine }); });
  }
  const hear = (e: MessageEvent) => { if (typeof e.data?.mine === 'string') ids.add(e.data.mine); };
  channel.addEventListener('message', hear);
  channel.postMessage('who');
  await new Promise(r => setTimeout(r, ASK_MS));
  channel.removeEventListener('message', hear);
  return ids;
}

function tabId(): string {
  try { return sessionStorage.getItem(TAB) ?? ''; } catch { return ''; }
}

function become(id: string, r: Release): void {
  mine = id;
  release = r;
  try { sessionStorage.setItem(TAB, id); } catch { /* storage blocked: the list is found again as one without an owner */ }
}

async function fresh(): Promise<void> {
  const id = Math.random().toString(36).slice(2, 12);
  become(id, (await own(id)) ?? (() => {}));
}

/** Lists nobody owns: past their time, past the newest few, or together past the size limit. */
async function sweep(all = false): Promise<void> {
  const old = Date.now() - ORPHAN_DAYS * 24 * 3600 * 1000;
  let n = 0, bytes = 0;
  for (const l of await lists()) {
    if (l.id === mine) continue;
    const r = await own(l.id); // held while it is deleted, so no tab can take it over in between
    if (!r) continue;
    n++;
    bytes += l.bytes;
    if (all || l.at < old || n > ORPHANS_MAX || bytes > KEEP_MAX_BYTES) await drop(l.id).catch(() => {});
    r();
  }
}

/* ---------------------------------------------------------------- for the page */

let queue: Promise<unknown> = Promise.resolve();
/** One storage job at a time, in the order they were asked for. */
function next<T>(fn: () => Promise<T>): Promise<T> {
  const p = queue.then(fn, fn);
  queue = p.catch(() => {});
  return p;
}

let stored = ''; // what the stored copy holds (signature); a progress tick must not write every file again
let last: SavedJob[] = [];
const fileNo = new WeakMap<Blob, number>();
let files = 0;
function signature(jobs: SavedJob[]): string {
  return JSON.stringify(jobs.map(j => {
    if (!fileNo.has(j.file)) fileNo.set(j.file, ++files);
    return [fileNo.get(j.file), j.name, j.action, j.opts, j.acct ?? ''];
  }));
}

/** The list this tab starts with: its own after a reload, else the most recent one no open tab owns. */
export function loadQueue(): Promise<SavedJob[]> {
  return next(async () => {
    if (typeof indexedDB === 'undefined') return [];
    try {
      const id = tabId();
      const r = id ? await own(id, RELOAD_MS) : null; // null with an id: this tab is a copy of one that is open
      if (r) become(id, r);
      else {
        await fresh();
        if (!(await takeLegacy(mine))) {
          for (const l of await lists()) {
            const free = l.id === mine ? null : await own(l.id);
            if (!free) continue;
            release?.();
            become(l.id, free);
            break;
          }
        }
      }
      const v = await read(mine);
      void next(() => sweep()).catch(() => {});
      return Array.isArray(v?.jobs) ? v.jobs.filter(j => j && j.file instanceof Blob && typeof j.name === 'string') : [];
    } catch {
      return [];
    }
  });
}

/** Keep this list, or remove it when it is empty. False when it could not be kept (private window, disk full). */
export function saveQueue(jobs: SavedJob[]): Promise<boolean> {
  last = jobs;
  return next(async () => {
    if (typeof indexedDB === 'undefined') return false;
    const sig = signature(jobs);
    if (sig === stored) return true;
    try {
      if (!mine) {
        const id = tabId();
        const r = id ? await own(id) : null;
        if (r) become(id, r);
        else if (jobs.length) await fresh();
        else return true;
      }
      if (jobs.length === 0) await drop(mine);
      else {
        try { await put(mine, jobs); } catch {
          await sweep(true); // no room: the lists nobody owns go first
          await put(mine, jobs);
        }
      }
      stored = sig;
      return true;
    } catch {
      stored = '';
      if (mine) await drop(mine).catch(() => {}); // an older copy would bring back a list that is no longer true
      return false;
    }
  });
}

/** The setting is off: nothing stays, of this tab or any other. */
export function forgetLists(): Promise<void> {
  last = [];
  return next(async () => {
    stored = '';
    if (typeof indexedDB === 'undefined') return;
    try { await tx('readwrite', s => { s.clear(); }); } catch { /* nothing was kept here */ }
  });
}

/** May a file be shown and kept while `now` is in use (an accountMark, or false for a guest)? */
export const fileOf = (now: string | false) => (j: { acct?: string | false }): boolean => !j.acct || j.acct === now;

/** What a guest added stays, and what the account in use added; the rest goes, in this tab's list and in those no
    open tab owns. A list of another open tab is that tab's to clean: it asks who is signed in as well. */
export function forgetAccountFiles(now: string | false): Promise<void> {
  return next(async () => {
    if (typeof indexedDB === 'undefined') return;
    try {
      for (const { id } of await lists()) {
        const others = (v?: Kept) => (v?.jobs ?? []).some(j => j && !fileOf(now)(j));
        if (!others(await read(id).catch(() => undefined))) continue; // not held for nothing: a new tab may want this list
        const free = id === mine ? () => {} : await own(id);
        if (!free) continue;
        const v = await read(id).catch(() => undefined);
        const left = (v?.jobs ?? []).filter(j => j && fileOf(now)(j));
        if (v && left.length < v.jobs.length) {
          if (left.length) await tx('readwrite', s => { s.put({ at: v.at, jobs: left } satisfies Kept, PREFIX + id); });
          else await drop(id);
          if (id === mine) stored = '';
        }
        free();
      }
    } catch { /* nothing was kept here */ }
  });
}

/** On a page that shows no list (/send): keep the list this tab already has, so no other tab takes it over. */
export function holdList(): Promise<void> {
  return next(async () => {
    const id = tabId();
    const r = id && !mine ? await own(id, RELOAD_MS).catch(() => null) : null;
    if (r) become(id, r);
  });
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  // A page that holds a lock cannot go into the back/forward cache, so it lets go when it is left. Coming back
  // from that cache it takes the list again, or a new one if another tab took it over, and writes what it shows.
  window.addEventListener('pagehide', () => { release?.(); release = null; });
  window.addEventListener('pageshow', e => {
    if (!e.persisted || !mine) return;
    void next(async () => {
      const r = await own(mine).catch(() => null);
      if (r) release = r; else await fresh();
      stored = '';
    });
    if (last.length) void saveQueue(last);
  });
}
