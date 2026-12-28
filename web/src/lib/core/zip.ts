import { deflateSync, inflateSync } from 'fflate';
import { decodeText, encodingOf } from './decode';

/* Reading ZIP and TAR by hand, with limits applied before anything is inflated, and writing a ZIP.

   The important detail: inflating allocates the whole result, so a bomb would already have filled memory by the
   time we could measure it. The central directory states every entry's uncompressed size, so we read that first
   and refuse before inflating a single byte. A library's object of names would also lose what comes with a
   file (its date, its permissions, empty folders, links) and an entry called __proto__. */

export interface Entry {
  name: string;
  size: number;
  data?: Uint8Array;
  dir: boolean;
  modified?: Date;
  /** Unix permissions, such as 0o755 */
  mode?: number;
  /** a symbolic link: where it leads. Empty for what has no content to give, such as a device. */
  link?: string;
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

/** Refuse an archive whose declared expansion is beyond what one tab should hold. */
export function checkLimits(declaredTotal: number, compressed: number, largest: number, entries: number): void {
  if (entries > 100_000) throw new ArchiveLimitError('too_big');
  if (declaredTotal > MAX_TOTAL) throw new ArchiveLimitError('too_big');
  if (largest > MAX_ENTRY) throw new ArchiveLimitError('too_big');
  if (declaredTotal > RATIO_FLOOR && compressed > 0 && declaredTotal / compressed > MAX_RATIO) {
    throw new ArchiveLimitError('ratio');
  }
}

/* ---- ZIP ---- */

interface ZipRecord {
  name: Uint8Array; utf8: boolean; encrypted: boolean; method: number;
  crc: number; packed: number; size: number; at: number;
  time: number; date: number; os: number; attrs: number;
}

const viewOf = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.length);

/** The central directory: what the ZIP says about each of its entries. */
function zipRecords(buf: Uint8Array): ZipRecord[] {
  const dv = viewOf(buf);
  const u16 = (p: number) => dv.getUint16(p, true);
  const u32 = (p: number) => dv.getUint32(p, true);
  const u64 = (p: number) => u32(p) + u32(p + 4) * 2 ** 32;
  // the end record is within the last 22 bytes and a comment of at most 64 KB
  let end = buf.length - 22;
  while (end >= 0 && u32(end) !== 0x06054b50) end = end > buf.length - 65_557 ? end - 1 : -1;
  if (end < 0) throw new ArchiveLimitError('bad_zip');
  let count = u16(end + 10);
  let p = u32(end + 16);
  if ((count === 0xffff || p === 0xffffffff || u32(end + 12) === 0xffffffff) && end >= 20 && u32(end - 20) === 0x07064b50) {
    const big = u64(end - 12);
    if (big + 56 <= buf.length && u32(big) === 0x06064b50) {
      count = u64(big + 32);
      p = u64(big + 48);
    }
  }
  const out: ZipRecord[] = [];
  while (p + 46 <= end && u32(p) === 0x02014b50) {
    const flags = u16(p + 8);
    const nameEnd = p + 46 + u16(p + 28);
    const next = nameEnd + u16(p + 30) + u16(p + 32);
    if (next > end) throw new ArchiveLimitError('bad_zip');
    const r: ZipRecord = {
      name: buf.subarray(p + 46, nameEnd), utf8: !!(flags & 0x800), encrypted: !!(flags & 1), method: u16(p + 10),
      time: u16(p + 12), date: u16(p + 14), crc: u32(p + 16), packed: u32(p + 20), size: u32(p + 24), at: u32(p + 42),
      os: buf[p + 5], attrs: u32(p + 38)
    };
    for (let x = nameEnd; x + 4 <= nameEnd + u16(p + 30); x += 4 + u16(x + 2)) {
      if (u16(x) !== 1) continue; // ZIP64: the numbers that did not fit, in this order, and only those
      let q = x + 4;
      for (const k of ['size', 'packed', 'at'] as const) if (r[k] === 0xffffffff && q + 8 <= next) { r[k] = u64(q); q += 8; }
    }
    out.push(r);
    p = next;
  }
  // more than the record says is normal: old programs count only to 65,535 and start again
  if (out.length < count) throw new ArchiveLimitError('bad_zip');
  return out;
}

/** What a ZIP says it will expand to, before anything is inflated. */
export function zipDeclaredSize(buf: Uint8Array): { entries: number; total: number; largest: number; encrypted: boolean } {
  const records = zipRecords(buf);
  return {
    entries: records.length,
    total: records.reduce((n, r) => n + r.size, 0),
    largest: records.reduce((n, r) => Math.max(n, r.size), 0),
    encrypted: records.some(r => r.encrypted)
  };
}

/** The upper half of the code page of the first PCs, in which Windows still writes names that fit in it. */
const CP437 = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0';

/** Names that do not say that they are UTF-8 are read as UTF-8 when they are, and otherwise all in the encoding
    they look like together. */
function namesOf(records: ZipRecord[]): string[] {
  const names = records.map(r => {
    try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(r.name); } catch { return null; }
  });
  const old = records.filter((_, i) => names[i] === null);
  if (!old.length) return names as string[];
  const all = new Uint8Array(old.reduce((n, r) => n + r.name.length + 1, 0));
  let at = 0;
  for (const r of old) { all.set(r.name, at); at += r.name.length + 1; }
  const encoding = encodingOf(all);
  return names.map((n, i) => n ?? (encoding === 'windows-1252' && records[i].os !== 3
    ? Array.from(records[i].name, b => (b < 128 ? String.fromCharCode(b) : CP437[b - 128])).join('')
    : new TextDecoder(encoding).decode(records[i].name)));
}

const S_IFMT = 0xf000;
const S_IFLNK = 0xa000;

/** Every entry of a ZIP, unpacked and checked against the size and CRC-32 the ZIP states for it. A mismatch
    refuses the whole archive: a header that lies about the size would otherwise give a file cut short. */
export function readZip(buf: Uint8Array): Entry[] {
  const records = zipRecords(buf);
  if (records.some(r => r.encrypted)) throw new ArchiveLimitError('encrypted');
  const { total, largest } = zipDeclaredSize(buf);
  checkLimits(total, buf.length, largest, records.length);
  const dv = viewOf(buf);
  const names = namesOf(records);
  const out = new Map<string, Entry>(); // a name that comes twice: the later entry counts, as in other programs
  records.forEach((r, i) => {
    const name = assertSafeName(names[i]);
    const unix = r.os === 3 ? r.attrs >>> 16 : 0;
    const e: Entry = {
      name, size: r.size, dir: name.endsWith('/'),
      modified: new Date((r.date >> 9) + 1980, ((r.date >> 5) & 15) - 1, r.date & 31, r.time >> 11, (r.time >> 5) & 63, (r.time & 31) * 2),
      mode: unix & 0o777 || undefined
    };
    if (!e.dir) {
      if (r.at + 30 > buf.length || dv.getUint32(r.at, true) !== 0x04034b50) throw new ArchiveLimitError('bad_zip');
      const from = r.at + 30 + dv.getUint16(r.at + 26, true) + dv.getUint16(r.at + 28, true);
      const packed = buf.subarray(from, from + r.packed);
      if (packed.length !== r.packed) throw new ArchiveLimitError('damaged');
      if (r.method !== 0 && r.method !== 8) throw new ArchiveLimitError('bad_zip');
      let data: Uint8Array;
      try {
        data = r.method === 0 ? packed : inflateSync(packed, { out: new Uint8Array(r.size) });
      } catch {
        throw new ArchiveLimitError('damaged');
      }
      if (data.length !== r.size || crc32(data) !== r.crc) throw new ArchiveLimitError('damaged');
      if ((unix & S_IFMT) === S_IFLNK) Object.assign(e, { link: decodeText(data).text, size: 0, mode: undefined });
      else e.data = data;
    }
    out.set(name, e);
  });
  return [...out.values()];
}

/** The path a name stands for, or null when it leaves the archive. */
function pathOf(name: string): string | null {
  const parts: string[] = [];
  for (const s of name.split('/')) {
    if (s === '..') { if (!parts.pop()) return null; }
    else if (s && s !== '.') parts.push(s);
  }
  return parts.join('/');
}

/** A ZIP made here holds no links, which not every system can open: a link to a file in the archive becomes a copy
    of that file. What leads elsewhere, or has no content at all, is left out and counted, so the card can say so. */
export function followLinks(entries: Entry[]): { entries: Entry[]; left: number } {
  const at = new Map(entries.map(e => [pathOf(e.name), e]));
  const file = (e: Entry | undefined, hops = 0): Entry | undefined => {
    if (e?.link === undefined) return e?.data ? e : undefined;
    if (!e.link || e.link.startsWith('/') || hops > 40) return undefined;
    const path = pathOf(e.name.replace(/[^/]*$/, '') + e.link);
    return path === null ? undefined : file(at.get(path), hops + 1);
  };
  const out: Entry[] = [];
  let left = 0;
  let total = 0;
  for (const e of entries) {
    const real = e.dir ? e : file(e);
    if (!real) { left++; continue; }
    total += real.size;
    if (total > MAX_TOTAL) throw new ArchiveLimitError('too_big');
    out.push({ ...real, name: e.name });
  }
  return { entries: out, left };
}

/** A new ZIP of files and folders, with their dates and permissions. Sizes stand in front of each file, which every
    program can read. */
export function writeZip(entries: Entry[]): Blob {
  const files = [...new Map(entries.map(e => [e.name, e])).values()];
  const parts: BlobPart[] = [];
  const directory: Uint8Array[] = [];
  let at = 0;
  const put = (b: Uint8Array, to: { push(b: any): unknown } = parts) => { to.push(b); return b.length; };
  for (const e of files) {
    const name = new TextEncoder().encode(e.name);
    const data = e.data ?? new Uint8Array(0);
    const small = data.length ? deflateSync(data, { level: 6 }) : data;
    const body = small.length < data.length ? small : data;
    const earliest = new Date(1980, 0, 1);
    let d = e.modified && !Number.isNaN(e.modified.getTime()) ? e.modified : earliest;
    if (d.getFullYear() < 1980) d = earliest;
    if (d.getFullYear() > 2107) d = new Date(2107, 11, 31, 23, 59, 58);
    // what the local header and the directory have in common, from "version needed" to the length of the extra field
    const common = new Uint8Array(26);
    const c = viewOf(common);
    c.setUint16(0, 20, true);
    c.setUint16(2, /[^\x00-\x7f]/.test(e.name) ? 0x800 : 0, true);
    c.setUint16(4, body === data ? 0 : 8, true);
    c.setUint16(6, (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), true);
    c.setUint16(8, ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(), true);
    c.setUint32(10, crc32(data), true);
    c.setUint32(14, body.length, true);
    c.setUint32(18, data.length, true);
    c.setUint16(22, name.length, true);
    const record = new Uint8Array(46);
    const r = viewOf(record);
    r.setUint32(0, 0x02014b50, true);
    r.setUint16(4, 20 | (e.mode === undefined ? 0 : 3 << 8), true); // 3: the permissions below are those of Unix
    record.set(common, 6);
    r.setUint32(38, ((e.mode === undefined ? 0 : ((e.dir ? 0x4000 : 0x8000) | e.mode) << 16) | (e.dir ? 0x10 : 0)) >>> 0, true);
    r.setUint32(42, at, true);
    put(record, directory);
    put(name, directory);
    at += put(new Uint8Array([0x50, 0x4b, 3, 4])) + put(common) + put(name) + put(body);
  }
  const start = at;
  for (const b of directory) at += put(b);
  const count = files.length;
  if (count >= 0xffff) { // more than the old end record can count
    const big = new Uint8Array(76);
    const b = viewOf(big);
    b.setUint32(0, 0x06064b50, true);
    b.setUint32(4, 44, true);
    b.setUint16(12, 45, true);
    b.setUint16(14, 45, true);
    b.setUint32(24, count, true);
    b.setUint32(32, count, true);
    b.setUint32(40, at - start, true);
    b.setUint32(48, start, true);
    b.setUint32(56, 0x07064b50, true);
    b.setUint32(64, at, true);
    b.setUint32(72, 1, true);
    put(big);
  }
  const end = new Uint8Array(22);
  const v = viewOf(end);
  v.setUint32(0, 0x06054b50, true);
  v.setUint16(8, Math.min(count, 0xffff), true);
  v.setUint16(10, Math.min(count, 0xffff), true);
  v.setUint32(12, at - start, true);
  v.setUint32(16, start, true);
  put(end);
  return new Blob(parts, { type: 'application/zip' });
}

/* ---- TAR ---- */

/** The records of a pax header, "27 path=some/long/name\n". */
function readPax(data: Uint8Array): Map<string, string> {
  const dec = new TextDecoder();
  const out = new Map<string, string>();
  let p = 0;
  while (p < data.length) {
    const space = data.indexOf(0x20, p);
    const len = space < 0 ? 0 : parseInt(dec.decode(data.subarray(p, space)), 10);
    if (!(len > 0)) break;
    const record = dec.decode(data.subarray(space + 1, p + len - 1));
    const eq = record.indexOf('=');
    if (eq > 0) out.set(record.slice(0, eq), record.slice(eq + 1));
    p += len;
  }
  return out;
}

const tarText = (b: Uint8Array) => { const end = b.indexOf(0); return decodeText(end < 0 ? b : b.subarray(0, end)).text; };

/** A number of a TAR header: octal digits, or for what does not fit in them the plain bytes with the top bit set. */
function tarNumber(b: Uint8Array): number {
  if (b[0] & 0x80) return b.subarray(1).reduce((n, x) => n * 256 + x, b[0] & 0x7f);
  return parseInt(tarText(b).trim(), 8) || 0;
}

/** Every header carries the sum of its own bytes, counted with spaces in the place of the sum. */
function tarSumFits(h: Uint8Array): boolean {
  let sum = 8 * 32;
  let signed = sum; // some old programs added them up as signed
  for (let i = 0; i < 512; i++) if (i < 148 || i > 155) { sum += h[i]; signed += (h[i] << 24) >> 24; }
  const stated = tarNumber(h.subarray(148, 156));
  return stated === sum || stated === signed;
}

/** ustar reader: fixed 512-byte headers, size in octal, two zero blocks to end. What does not fit in a header comes
    in an entry of its own before the file: GNU tar writes the types L (name) and K (where a link leads), macOS, git
    and Python write a pax header (x). */
export function readTar(buf: Uint8Array): Entry[] {
  const out: Entry[] = [];
  const files = new Map<string | null, Entry>();
  let off = 0;
  let total = 0;
  let next = new Map<string, string>();

  while (off < buf.length) {
    const header = buf.subarray(off, off + 512);
    if (header.every(b => b === 0)) break;
    // a damaged or cut file: handing out what is left of it as if it were whole would be a broken result
    if (header.length < 512 || !tarSumFits(header)) throw new ArchiveLimitError('damaged');
    const type = String.fromCharCode(header[156] || 48);
    const meta = 'LKxg'.includes(type);
    const size = !meta && next.has('size') ? Number(next.get('size')) || 0 : tarNumber(header.subarray(124, 136));
    if (size > MAX_ENTRY) throw new ArchiveLimitError('too_big');
    const data = buf.subarray(off + 512, off + 512 + size);
    if (data.length < size) throw new ArchiveLimitError('damaged');
    off += 512 + Math.ceil(size / 512) * 512;
    if (meta) {
      if (type === 'L') next.set('path', tarText(data));
      if (type === 'K') next.set('linkpath', tarText(data));
      if (type === 'x') next = new Map([...next, ...readPax(data)]);
      continue; // g is a note for the whole archive
    }
    const own = next;
    next = new Map();
    if (type === 'V') continue; // the label of a tape

    const prefix = new TextDecoder().decode(header.subarray(257, 263)) === 'ustar\0' ? tarText(header.subarray(345, 500)) : '';
    const plain = tarText(header.subarray(0, 100));
    const name = assertSafeName(own.get('path') ?? (prefix ? `${prefix}/${plain}` : plain));
    if (!name) continue;
    const linkTo = own.get('linkpath') ?? tarText(header.subarray(157, 257));
    const dir = type === '5' || type === 'D' || name.endsWith('/');
    const e: Entry = {
      name: dir && !name.endsWith('/') ? `${name}/` : name, size: 0, dir,
      modified: new Date((Number(own.get('mtime')) || tarNumber(header.subarray(136, 148))) * 1000),
      mode: tarNumber(header.subarray(100, 108)) & 0o777 || undefined
    };
    if (!dir) {
      // a hard link has no bytes of its own: it is a second name for a file that came before
      const same = type === '1' ? files.get(pathOf(linkTo)) : undefined;
      const sparse = type === 'S' || [...own.keys()].some(k => k.startsWith('GNU.sparse.')); // stored without its gaps
      if (type === '2') Object.assign(e, { link: linkTo, mode: undefined });
      else if (same) Object.assign(e, { data: same.data, size: same.size, link: same.link });
      else if ('1346M'.includes(type) || sparse) e.link = '';
      else Object.assign(e, { data, size });
      total += e.size;
      if (total > MAX_TOTAL) throw new ArchiveLimitError('too_big');
      files.set(pathOf(name), e);
    }
    out.push(e);
  }
  return out;
}
