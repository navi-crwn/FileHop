/* How many pictures a file holds. A scan can be a TIFF of many pages, and GIF, WebP, PNG and AVIF can be animations.
   A picture format keeps one of them, and the card has to say so. */

const viewOf = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.length);
const at = (b: Uint8Array, text: string, p: number) => [...text].every((c, i) => b[p + i] === c.charCodeAt(0));

/** The pages of a TIFF by their place in the file. Small copies of a page, for a preview, are not pages. */
export function tiffPages(b: Uint8Array): number[] {
  const pages: number[] = [];
  const le = b[0] === 0x49;
  const dv = viewOf(b);
  if (b.length < 8 || dv.getUint16(2, le) !== 42) return pages;
  const seen = new Set<number>();
  for (let ifd = dv.getUint32(4, le), n = 0; ifd && ifd + 6 <= b.length && !seen.has(ifd); n++) {
    seen.add(ifd);
    const tags = dv.getUint16(ifd, le);
    const end = ifd + 2 + tags * 12;
    if (end + 4 > b.length) break;
    let picture = false;
    let kind = 0;
    for (let t = ifd + 2; t < end; t += 12) {
      const tag = dv.getUint16(t, le);
      if (tag === 256) picture = true; // it has a width
      if (tag === 254) kind = dv.getUint32(t + 8, le); // 1: a smaller copy, 4: a mask
    }
    if (picture && !(kind & 5)) pages.push(n);
    ifd = dv.getUint32(end, le);
  }
  return pages;
}

function gifFrames(b: Uint8Array): number {
  const table = (flags: number) => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);
  let p = 13 + table(b[10]);
  let n = 0;
  while (p < b.length && b[p] !== 0x3b) {
    if (b[p] === 0x2c) {
      n++;
      p += 11 + table(b[p + 9]);
    } else if (b[p] === 0x21) p += 2;
    else break;
    while (p < b.length && b[p]) p += b[p] + 1; // blocks of data, up to an empty one
    p++;
  }
  return n;
}

function webpFrames(b: Uint8Array): number {
  const dv = viewOf(b);
  let n = 0;
  for (let p = 12; p + 8 <= b.length; p += 8 + Math.ceil(dv.getUint32(p + 4, true) / 2) * 2) if (at(b, 'ANMF', p)) n++;
  return n;
}

function pngFrames(b: Uint8Array): number {
  const dv = viewOf(b);
  for (let p = 8; p + 12 <= b.length && !at(b, 'IDAT', p + 4); p += 12 + dv.getUint32(p, false)) {
    if (at(b, 'acTL', p + 4)) return dv.getUint32(p + 8, false);
  }
  return 1;
}

/** AVIF and HEIC sequences are films without sound: a list in them says how many pictures the first track has. */
function sequenceFrames(b: Uint8Array): number {
  if (!['avis', 'msf1', 'hevc', 'hevx'].some(brand => at(b, brand, 8))) return 1;
  for (let p = 16; p + 16 <= b.length; p++) if (b[p] === 0x73 && at(b, 'stsz', p)) return viewOf(b).getUint32(p + 12, false);
  return 1;
}

const MANY = ['image/tiff', 'image/gif', 'image/webp', 'image/png', 'image/avif', 'image/heic'];

/** How many pictures are in the file: 1 for one, and for a format that has no more. */
export async function picturesIn(file: File, mime: string): Promise<number> {
  return MANY.includes(mime) ? countPictures(new Uint8Array(await file.arrayBuffer()), mime) : 1;
}

export function countPictures(b: Uint8Array, mime: string): number {
  try {
    const n = mime === 'image/tiff' ? tiffPages(b).length
      : mime === 'image/gif' ? gifFrames(b)
        : mime === 'image/webp' ? webpFrames(b)
          : mime === 'image/png' ? pngFrames(b)
            : mime === 'image/avif' || mime === 'image/heic' ? sequenceFrames(b) : 1;
    return Math.max(1, n);
  } catch {
    return 1; // cut short: the decoder will say so
  }
}
