/* How large a file this browser can take. The queue refuses a file that would not fit in memory before
   the work starts, and the card says up to which size it does work. */
import { isHash, NOT_OPENED } from './actions';
import type { ActionId, Detection } from './types';

const MB = 1024 * 1024;

/** A ZIP entry states its size in 32 bits; the ZIP64 form for more is not written here. */
export const ZIP_MAX = 0xffffffff;

/** Rough memory ceiling for this device, in MB. Chromium exposes deviceMemory;
    elsewhere assume 4 GB, which is the low end of what runs a modern browser. */
function deviceBudgetMb(): number {
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  const gb = typeof mem === 'number' && mem > 0 ? mem : 4;
  // leave room for the page, the worker and the encoded output; a decode peaks
  // around 4 bytes per pixel plus the source and the result
  return Math.max(128, Math.floor(gb * 1024 * 0.35));
}

/** Best-effort peak estimate, as MB needed per MB of file plus a fixed part. Deliberately pessimistic for
    images: 4 bytes per pixel for the bitmap and again for the canvas, plus the source and output. */
function memoryNeed(action: ActionId, det: Detection): [perMb: number, fixedMb: number] {
  if (packsAsIs(action, det)) return [2, 40]; // read in pieces: only the result is kept
  // without decoding we cannot know the pixel count; this is a reasonable
  // ceiling for compressed photos and generous for screenshots
  if (det.category === 'image') return [6, 40];
  if (det.category === 'pdf') return action === 'pdf:png' || action === 'pdf:jpeg' ? [8, 80] : [3, 20];
  // archives may expand; the zip guard also runs inside the engine
  if (det.category === 'archive') return [8, 40];
  return [3, 16];
}

/** GZIP, and ZIP for anything that is not an archive FileHop opens: the file goes in as it is. */
function packsAsIs(action: ActionId, det: Detection): boolean {
  return action === 'archive:gz' || (action === 'archive:zip' && (det.category !== 'archive' || NOT_OPENED.has(det.ext)));
}

/** The largest file this browser can take for this action, in bytes. A checksum reads the file in pieces
    and keeps nothing, so it has no limit. */
export function largestFile(action: ActionId, det: Detection): number {
  if (isHash(action) || action === 'none') return Infinity;
  const [perMb, fixedMb] = memoryNeed(action, det);
  const bytes = Math.floor(((deviceBudgetMb() - fixedMb) / perMb) * MB);
  return action === 'archive:zip' && packsAsIs(action, det) ? Math.min(bytes, ZIP_MAX) : bytes;
}
