import { unzipSync, zipSync, Gunzip, Gzip, Zip, ZipDeflate } from 'fflate';
import type { JobResult } from '../types';
import { baseName } from '../detect';
import { throwIfAborted, type RunCtx } from '../run';
import {
  assertSafeName, zipDeclaredSize, checkLimits, checkActual, readTar, verifyZipEntries, crc32,
  ArchiveLimitError, type Entry
} from '../zip';

/* Archives stay local: fflate for ZIP/GZIP (MIT), and a small ustar reader for
   TAR so the format works without another megabyte of WebAssembly. RAR and 7z
   are not opened: the card says so, and offers what works for any file.

   Order matters for safety: the declared size is checked before inflating, so a
   decompression bomb never gets the chance to allocate. GZIP states no size that
   can be trusted, so it is unpacked in small steps and stopped at the limit. */

async function entriesOf(file: File, ext: string): Promise<Entry[]> {
  const buf = new Uint8Array(await file.arrayBuffer());

  if (ext === 'zip') {
    const declared = zipDeclaredSize(buf);
    if (declared.encrypted) throw new ArchiveLimitError('encrypted');
    // A ZIP64 archive reports -1 here; checkLimits treats that as "unknown" and
    // the post-inflate check catches it instead.
    if (declared.total >= 0) {
      checkLimits(declared.total, buf.length, declared.largest, declared.entries);
    }
    let files: Record<string, Uint8Array>;
    try {
      files = unzipSync(buf);
    } catch {
      throw new Error('archive_bad_zip');
    }
    verifyZipEntries(buf, files);
    const out: Entry[] = [];
    let total = 0;
    let largest = 0;
    for (const [name, data] of Object.entries(files)) {
      if (!data) continue;
      const safe = assertSafeName(name);
      total += data.length;
      if (data.length > largest) largest = data.length;
      out.push({ name: safe, size: data.length, data, dir: name.endsWith('/') });
    }
    checkActual(total, largest, buf.length, out.length);
    return out;
  }

  if (ext === 'tar') return readTar(buf);
  throw new Error(`list_unsupported:${ext}`);
}

/** Unpack a GZIP in steps, handing each piece to `out`. Files made of several parts (bgzip, `cat a.gz b.gz`,
    rotated logs) are read to the end, and every part is checked against the size and CRC-32 it carries, so a
    damaged or cut file is refused instead of giving half of the content. Returns the unpacked size. */
export function gunzip(buf: Uint8Array, out: (piece: Uint8Array) => void = () => {}): number {
  const STEP = 64 * 1024; // GZIP grows at most about 1000 times: one step is at most some 64 MB
  let total = 0;
  let part = 0;
  let crc = 0;
  const closePart = (end: number) => {
    const dv = new DataView(buf.buffer, buf.byteOffset + end - 8, 8);
    if (dv.getUint32(0, true) !== crc || dv.getUint32(4, true) !== part % 2 ** 32) throw new ArchiveLimitError('damaged');
    part = 0;
    crc = 0;
  };
  const gz = new Gunzip(piece => {
    total += piece.length;
    checkLimits(total, buf.length, total, 1);
    part += piece.length;
    crc = crc32(piece, crc);
    out(piece);
  });
  gz.onmember = closePart;
  try {
    for (let at = 0; at < buf.length; at += STEP) gz.push(buf.subarray(at, at + STEP), at + STEP >= buf.length);
    closePart(buf.length);
  } catch (e) {
    if (e instanceof ArchiveLimitError) throw e;
    throw new Error('archive_bad_zip');
  }
  return total;
}

/** what is inside photo.tar.gz, photo.tgz or notes.txt.gz */
function gunzippedName(name: string): string {
  return name.replace(/\.tgz$/i, '.tar').replace(/\.gz$/i, '') || 'file';
}

/** The file in pieces, so a big one is never in memory twice, with progress and a chance to stop between two. */
async function eachPiece(c: RunCtx, use: (piece: Uint8Array) => void): Promise<void> {
  const STEP = 4 * 1024 * 1024;
  for (let at = 0; at < c.file.size; at += STEP) {
    throwIfAborted(c.signal);
    use(new Uint8Array(await c.file.slice(at, at + STEP).arrayBuffer()));
    c.onProgress(0.05 + 0.9 * Math.min(1, (at + STEP) / c.file.size), 'compress');
  }
}

/** A ZIP with one file in it, written while the content comes in. */
async function zipOne(name: string, fill: (put: (piece: Uint8Array) => void) => void | Promise<void>): Promise<Blob> {
  const parts: BlobPart[] = [];
  const zip = new Zip((err, piece) => {
    if (err) throw err;
    parts.push(piece as unknown as BlobPart);
  });
  const entry = new ZipDeflate(name, { level: 6 });
  zip.add(entry);
  await fill(piece => entry.push(piece));
  entry.push(new Uint8Array(0), true);
  zip.end();
  return new Blob(parts, { type: 'application/zip' });
}

// a ZIP entry states its size in 32 bits; the ZIP64 form for more is not written here
const ZIP_MAX = 0xffffffff;

/** Run something that may throw ArchiveLimitError, mapping it to an i18n key. */
function mapArchiveError(e: unknown): never {
  const msg = (e as Error)?.message ?? '';
  if (msg.startsWith('archive_')) throw new Error(msg);
  throw e;
}

export async function runArchive(ctx: RunCtx): Promise<JobResult> {
  const { file, det, action, onProgress, signal } = ctx;
  const stem = baseName(file.name);

  try {
    return await runArchiveInner(ctx);
  } catch (e) {
    mapArchiveError(e);
  }

  async function runArchiveInner(c: RunCtx): Promise<JobResult> {
    if (action === 'archive:gz') {
      const parts: BlobPart[] = [];
      const gz = new Gzip({ level: 6 }, piece => { parts.push(piece as unknown as BlobPart); });
      await eachPiece(c, piece => gz.push(piece));
      gz.push(new Uint8Array(0), true);
      const blob = new Blob(parts, { type: 'application/gzip' });
      return { blob, name: `${file.name}.gz`, size: blob.size, saving: 0 };
    }

    if (action === 'archive:list') {
      onProgress(0.2, 'read');
      let entries: Entry[];
      if (det.ext === 'gz') {
        const size = gunzip(new Uint8Array(await file.arrayBuffer()));
        entries = [{ name: gunzippedName(file.name), size, dir: false }];
      } else {
        entries = await entriesOf(file, det.ext);
      }
      const listing = entries.map(e => ({ name: e.name, size: e.size, dir: e.dir || undefined }));
      const totalBytes = entries.reduce((a, e) => a + e.size, 0);
      const json = new TextEncoder().encode(JSON.stringify({
        file: file.name,
        format: det.ext,
        count: entries.length,
        uncompressedBytes: totalBytes,
        entries: listing
      }, null, 2));
      onProgress(0.95, 'write');
      return {
        blob: new Blob([json as unknown as BlobPart], { type: 'application/json' }),
        name: `${stem}-listing.json`,
        size: json.length,
        saving: 0,
        listing,
        note: `${entries.length} entries`
      };
    }

    // archive:zip. A ZIP or TAR is repacked into a clean ZIP; what is inside a GZIP, or any other file
    // exactly as it is, goes into a ZIP of its own.
    if (det.ext !== 'zip' && det.ext !== 'tar') {
      let blob: Blob;
      if (det.ext === 'gz') {
        const buf = new Uint8Array(await file.arrayBuffer());
        blob = await zipOne(gunzippedName(file.name), put => { gunzip(buf, put); });
      } else {
        if (file.size > ZIP_MAX) throw new Error('out_of_memory');
        blob = await zipOne(file.name, put => eachPiece(c, put));
      }
      return { blob, name: `${stem}.zip`, size: blob.size, saving: 0 };
    }

    onProgress(0.15, 'read');
    const entries = await entriesOf(file, det.ext);
    throwIfAborted(signal);
    onProgress(0.6, 'pack');

    const tree: Record<string, Uint8Array> = {};
    for (const e of entries) {
      if (e.dir || !e.data) continue;
      tree[e.name] = e.data;
    }
    const zipped = zipSync(tree, { level: 6 });
    onProgress(0.95, 'write');
    return {
      blob: new Blob([zipped as unknown as BlobPart], { type: 'application/zip' }),
      // a repack keeps the files but is a new archive: do not overwrite the source name
      name: `${stem}-repacked.zip`,
      size: zipped.length,
      saving: 0,
      listing: entries.map(e => ({ name: e.name, size: e.size, dir: e.dir || undefined })),
      note: `${Object.keys(tree).length} files`
    };
  }
}
