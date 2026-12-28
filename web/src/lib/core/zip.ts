/* Reading ZIP and TAR by hand, with limits applied before anything is inflated.

   The important detail: `unzipSync` allocates the whole result, so a bomb would
   already have filled memory by the time we could measure it. The central
   directory states every entry's uncompressed size, so we read that first and
   refuse before inflating a single byte. */

export interface Entry {
  name: string;
  size: number;
  data?: Uint8Array;
  dir: boolean;
}

const MAX_TOTAL = 1024 * 1024 * 1024; // 1 GB inflated, for a browser tab
const MAX_ENTRY = 512 * 1024 * 1024;  // 512 MB for any single file
const MAX_RATIO = 250;                // beyond this, treat it as a bomb
const RATIO_FLOOR = 32 * 1024 * 1024; // …but only once it is big enough to matter

export class ArchiveLimitError extends Error {
  constructor(kind: 'too_big' | 'ratio' | 'bad_zip' | 'unsafe_path' | 'damaged' | 'encrypted') {
    super(`archive_${kind}`);
    this.name = 'ArchiveLimitError';
  }
}

/** Reject names that would write outside the archive (`../`, absolute paths). */
export function assertSafeName(name: string): string {
  const n = name.replace(/\\/g, '/');
  if (n.startsWith('/') || /^[a-zA-Z]:\//.test(n) || /(^|\/)\.\.(\/|$)/.test(n)) {
    throw new ArchiveLimitError('unsafe_path');
  }
  return n;
}

/** What a ZIP says it will expand to, read from the end-of-central-directory. */
export function zipDeclaredSize(buf: Uint8Array): { entries: number; total: number; largest: number; encrypted?: boolean } {
  // scan backwards for the EOCD signature 0x06054b50, within the last 64 KB + 22
  const maxScan = Math.min(buf.length, 65_557);
  for (let i = buf.length - 22; i >= buf.length - maxScan && i >= 0; i--) {
    if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 0x05 && buf[i + 3] === 0x06) {
      const dv = new DataView(buf.buffer, buf.byteOffset + i, 22);
      const entries = dv.getUint16(10, true);
      const cdOffset = dv.getUint32(16, true);
      const cdSize = dv.getUint32(12, true);
      if (cdOffset === 0xffffffff || cdSize === 0xffffffff) {
        // ZIP64: sizes live in an extra field we do not parse. Fall back to a
        // bounded inflate that we then verify, rather than trusting the header.
        return { entries, total: -1, largest: -1 };
      }
      let total = 0;
      let largest = 0;
      let encrypted = false;
      let p = cdOffset;
      for (let n = 0; n < entries; n++) {
        if (p + 46 > buf.length) break;
        if (!(buf[p] === 0x50 && buf[p + 1] === 0x4b && buf[p + 2] === 0x01 && buf[p + 3] === 0x02)) break;
        const cv = new DataView(buf.buffer, buf.byteOffset + p, 46);
        if (cv.getUint16(8, true) & 1) encrypted = true; // this entry needs a password
        const uncompressed = cv.getUint32(24, true);
        total += uncompressed;
        if (uncompressed > largest) largest = uncompressed;
        const nameLen = cv.getUint16(28, true);
        const extraLen = cv.getUint16(30, true);
        const commentLen = cv.getUint16(32, true);
        p += 46 + nameLen + extraLen + commentLen;
      }
      return { entries, total, largest, encrypted };
    }
  }
  throw new ArchiveLimitError('bad_zip');
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** CRC-32 as ZIP and GZIP store it; `before` is the result for the bytes that came first. */
export function crc32(data: Uint8Array, before = 0): number {
  let c = before ^ 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Check every inflated entry against the size and CRC-32 its central directory states. `unzipSync` allocates
    the size a header declares and silently cuts the data there, so a header that lies about the size gave a
    truncated file that was then repacked and reported "Done". A mismatch refuses the whole archive. Names that
    cannot be matched (non-UTF-8 names) and ZIP64 entries are left to the other checks. */
export function verifyZipEntries(buf: Uint8Array, files: Record<string, Uint8Array>): void {
  const maxScan = Math.min(buf.length, 65_557);
  for (let i = buf.length - 22; i >= buf.length - maxScan && i >= 0; i--) {
    if (!(buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 0x05 && buf[i + 3] === 0x06)) continue;
    const dv = new DataView(buf.buffer, buf.byteOffset + i, 22);
    const entries = dv.getUint16(10, true);
    const cdOffset = dv.getUint32(16, true);
    if (cdOffset === 0xffffffff) return;
    const dec = new TextDecoder();
    const stated = new Map<string, { size: number; crc: number }>(); // a name that comes twice: the later entry counts
    let p = cdOffset;
    for (let n = 0; n < entries; n++) {
      if (p + 46 > buf.length) break;
      if (!(buf[p] === 0x50 && buf[p + 1] === 0x4b && buf[p + 2] === 0x01 && buf[p + 3] === 0x02)) break;
      const cv = new DataView(buf.buffer, buf.byteOffset + p, 46);
      const crc = cv.getUint32(16, true);
      const size = cv.getUint32(24, true);
      const nameLen = cv.getUint16(28, true);
      const extraLen = cv.getUint16(30, true);
      const commentLen = cv.getUint16(32, true);
      stated.set(dec.decode(buf.subarray(p + 46, p + 46 + nameLen)), { size, crc });
      p += 46 + nameLen + extraLen + commentLen;
    }
    for (const [name, { size, crc }] of stated) {
      const data = files[name];
      if (data && size !== 0xffffffff && (data.length !== size || crc32(data) !== crc)) {
        throw new ArchiveLimitError('damaged');
      }
    }
    return;
  }
}

/** Refuse an archive whose declared expansion is beyond what one tab should hold. */
export function checkLimits(declaredTotal: number, compressed: number, largest: number, entries: number): void {
  if (entries > 100_000) throw new ArchiveLimitError('too_big');
  if (declaredTotal > MAX_TOTAL) throw new ArchiveLimitError('too_big');
  if (largest > MAX_ENTRY) throw new ArchiveLimitError('too_big');
  if (declaredTotal > RATIO_FLOOR && compressed > 0 && declaredTotal / compressed > MAX_RATIO) {
    throw new ArchiveLimitError('ratio');
  }
}

/** After inflating, verify the guess was not wrong (a lying header). */
export function checkActual(total: number, largest: number, compressed: number, entries: number): void {
  checkLimits(total, compressed, largest, entries);
}

/** The records of a pax header, "27 path=some/long/name\n": the two that change how the next entry reads. */
function readPax(data: Uint8Array): { path?: string; size?: number } {
  const dec = new TextDecoder();
  const out: { path?: string; size?: number } = {};
  let p = 0;
  while (p < data.length) {
    const space = data.indexOf(0x20, p);
    const len = space < 0 ? 0 : parseInt(dec.decode(data.subarray(p, space)), 10);
    if (!(len > 0)) break;
    const [key, ...value] = dec.decode(data.subarray(space + 1, p + len - 1)).split('=');
    if (key === 'path') out.path = value.join('=');
    if (key === 'size') out.size = parseInt(value.join('='), 10) || 0;
    p += len;
  }
  return out;
}

/** ustar reader: fixed 512-byte headers, size in octal, two zero blocks to end. Names over 100 characters come
    in an entry of their own before the file: GNU tar writes type L, macOS, git and Python write a pax header (x). */
export function readTar(buf: Uint8Array): Entry[] {
  const out: Entry[] = [];
  const dec = new TextDecoder();
  const text = (b: Uint8Array) => dec.decode(b).replace(/\0[\s\S]*$/, '');
  let off = 0;
  let total = 0;
  let next: { path?: string; size?: number } = {};

  while (off + 512 <= buf.length) {
    const header = buf.subarray(off, off + 512);
    if (header.every(b => b === 0)) break;
    const rawName = text(header.subarray(0, 100));
    if (!rawName && !next.path) break;
    const type = String.fromCharCode(header[156] || 48);
    const meta = 'LKxg'.includes(type);
    const size = (meta ? undefined : next.size) ?? (parseInt(text(header.subarray(124, 136)).trim(), 8) || 0);
    if (size > MAX_ENTRY) throw new ArchiveLimitError('too_big');
    const dataStart = off + 512;
    // a file cut short: handing out what is left of it as if it were whole would be a broken result
    const cut = dataStart + size > buf.length;
    const data = buf.subarray(dataStart, dataStart + size);
    off = dataStart + Math.ceil(size / 512) * 512;
    if (meta) {
      if (cut) throw new ArchiveLimitError('damaged');
      if (type === 'L') next.path = text(data);
      if (type === 'x') next = { ...next, ...readPax(data) };
      continue; // K is a long link target, g a note for the whole archive: neither is a file
    }

    const prefix = dec.decode(header.subarray(257, 263)) === 'ustar\0' ? text(header.subarray(345, 500)) : '';
    const name = assertSafeName(next.path ?? (prefix ? `${prefix}/${rawName}` : rawName));
    if (cut) throw new ArchiveLimitError('damaged');
    next = {};
    const isDir = type === '5' || name.endsWith('/');
    // a hard link has no bytes of its own: it is a second name for a file that came before
    const linked = type === '1' ? out.find(e => e.name === text(header.subarray(157, 257)))?.data : undefined;
    const bytes = linked ?? data;
    if (!isDir) {
      total += bytes.length;
      if (total > MAX_TOTAL) throw new ArchiveLimitError('too_big');
    }
    out.push({ name, size: isDir ? 0 : bytes.length, data: isDir ? undefined : bytes, dir: isDir });
  }
  return out;
}
