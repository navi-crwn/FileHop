// Receives file bytes off the main thread and hashes them on the way, so memory stays flat
// however big the file is. Three places to put them, best first:
//   1. a file the person picked with the save dialog (File System Access, Chromium desktop):
//      written through createWritable(), which keeps the data in a temporary file and only
//      replaces the destination on close(), so a file that fails the check never appears;
//   2. the browser's private file system (OPFS), through a sync access handle;
//   3. a Blob in memory, capped at BLOB_LIMIT.
// Nothing is kept as "the file" until the page has compared the hash and size with what the
// sender announced and sent `commit`; `abort` throws the data away.
import { createSHA256 } from 'hash-wasm';
import { ACK_EVERY, BLOB_LIMIT } from './pure';

type Store = 'fs' | 'opfs' | 'blob';
let hasher: Awaited<ReturnType<typeof createSHA256>>;
let store: Store = 'blob';
let access: any = null; // FileSystemSyncAccessHandle (opfs)
let handle: any = null; // FileSystemFileHandle (opfs)
let writable: any = null; // FileSystemWritableFileStream (fs)
let dir: any = null;
let entry = '';
let parts: Uint8Array<ArrayBuffer>[] = [];
let got = 0; // bytes received (hashed)
let wrote = 0; // bytes written
let size = 0;
let chain: Promise<void> = Promise.resolve();
let failed = false;

const post = (m: Record<string, unknown>) => (self as unknown as Worker).postMessage(m);

// Files this page received earlier stay in the folder until the page is gone: their Save links point at
// them. Only leftovers of pages that are closed are removed. A page holds the Web Lock `filehop-send-<page>`
// while it is open (p2p.ts); without Web Locks, only entries older than a day are removed.
const DAY = 24 * 3600 * 1000;
async function sweep(d: any, page: string) {
  let held: Set<string> | null = null;
  try { held = new Set(((await (navigator as any).locks.query()).held ?? []).map((l: { name: string }) => l.name)); } catch { /* no Web Locks */ }
  for await (const [k, h] of d.entries() as AsyncIterable<[string, any]>) {
    const owner = /^p(\w+)-r/.exec(k)?.[1];
    if (owner === page) continue;
    if (owner && held) { if (held.has('filehop-send-' + owner)) continue; }
    else if (!held) {
      try { if (Date.now() - (await h.getFile()).lastModified < DAY) continue; } catch { continue; } // in use by another page
    }
    await d.removeEntry(k).catch(() => {}); // a file another page is still writing is locked and stays
  }
}

async function open(m: { id: string; size: number; store: string; page: string; handle?: unknown }) {
  size = m.size; got = 0; wrote = 0; reported = 0; parts = []; failed = false; chain = Promise.resolve();
  hasher = await createSHA256();
  if (m.handle && m.store !== 'opfs' && m.store !== 'blob') {
    try {
      writable = await (m.handle as any).createWritable();
      store = 'fs';
      return post({ t: 'ready', store });
    } catch { writable = null; /* fall through to the next tier */ }
  }
  const canOpfs = m.store !== 'blob' && !!navigator.storage?.getDirectory &&
    typeof (self as any).FileSystemFileHandle?.prototype?.createSyncAccessHandle === 'function';
  if (canOpfs) {
    try {
      const root = await navigator.storage.getDirectory();
      dir = await root.getDirectoryHandle('filehop-send', { create: true });
      await sweep(dir, m.page);
      entry = `p${m.page}-r${m.id}`;
      handle = await dir.getFileHandle(entry, { create: true });
      access = await handle.createSyncAccessHandle();
      access.truncate(0);
      store = 'opfs';
      return post({ t: 'ready', store });
    } catch {
      access = null;
      if (m.store === 'opfs') return post({ t: 'failed', why: 'storage' });
    }
  }
  if (size > BLOB_LIMIT) return post({ t: 'failed', why: 'too_big_for_memory' });
  store = 'blob';
  post({ t: 'ready', store });
}

// Progress for the page, at most ten times a second, but always once ACK_EVERY bytes were written since the
// last report. The sender stops after WINDOW unconfirmed bytes, and when a whole window is written within
// those 100 ms no later chunk comes to trigger a report: both sides would wait for each other for good.
let lastReport = 0;
let reported = 0;
function report(force = false) {
  const now = performance.now();
  if (force || now - lastReport > 100 || wrote - reported >= ACK_EVERY) {
    lastReport = now;
    reported = wrote;
    post({ t: 'written', n: wrote });
  }
}

function chunk(buf: ArrayBuffer) {
  if (failed) return;
  const u = new Uint8Array(buf);
  hasher.update(u);
  got += u.length;
  if (store === 'fs') {
    const at = got - u.length;
    chain = chain.then(async () => {
      if (failed) return;
      await writable.write({ type: 'write', position: at, data: u });
      wrote += u.length;
      report();
    }).catch(() => { failed = true; post({ t: 'failed', why: 'storage_full' }); });
    return;
  }
  try {
    if (access) access.write(u, { at: got - u.length });
    else parts.push(u);
  } catch {
    failed = true;
    return post({ t: 'failed', why: 'storage_full' });
  }
  wrote += u.length;
  report();
}

async function finish() {
  await chain;
  if (failed) return;
  if (access) access.flush();
  report(true);
  post({ t: 'done', n: got, sha256: hasher.digest('hex'), store });
}

/** The page found the file correct: make it the file. */
async function commit(name: string) {
  try {
    if (store === 'fs') {
      await writable.close(); // only now does the destination change
      writable = null;
      return post({ t: 'saved', store });
    }
    let file: File;
    if (access) {
      access.close();
      access = null;
      file = await handle.getFile(); // backed by the disk, not by memory
    } else {
      file = new File(parts, name, { type: 'application/octet-stream' });
      parts = [];
    }
    post({ t: 'saved', store, file });
  } catch {
    post({ t: 'failed', why: 'storage' });
  }
}

async function abort() {
  failed = true;
  try { await writable?.abort(); } catch { /* */ }
  writable = null;
  try { access?.close(); } catch { /* */ }
  access = null;
  parts = [];
  try { if (dir && entry) await dir.removeEntry(entry); } catch { /* */ }
  post({ t: 'aborted' });
}

self.onmessage = (e: MessageEvent) => {
  const m = e.data;
  if (m.t === 'open') void open(m);
  else if (m.t === 'chunk') chunk(m.buf);
  else if (m.t === 'finish') void finish();
  else if (m.t === 'commit') void commit(String(m.name ?? 'file'));
  else if (m.t === 'abort') void abort();
};
