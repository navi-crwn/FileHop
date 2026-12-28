import type { Note } from './types';

/* The bytes of a text file as text. Most files are UTF-8 and need nothing more. An older one (a CSV that Excel
   saved as "CSV", a page from 2005) says nothing about its encoding, or says it in the file. Read as UTF-8 its
   letters would turn into �, so the encoding it names is used, or the one its bytes look like, and the card
   says which one it was. */

export interface Decoded { text: string; note: Note[] }

const NAMES: Record<string, string> = {
  'windows-1252': 'Windows-1252', 'windows-1251': 'Windows-1251', shift_jis: 'Shift_JIS', gb18030: 'GB18030', 'koi8-r': 'KOI8-R', ibm866: 'CP866'
};

/** The text, or null when the bytes are not in this encoding. */
function strict(encoding: string, bytes: Uint8Array): string | null {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** The encoding an HTML page or an XML file names for itself. */
function declared(bytes: Uint8Array): string | null {
  const head = new TextDecoder('windows-1252').decode(bytes.subarray(0, 1024));
  const name = /<meta\b[^>]*charset\s*=\s*["']?\s*([\w-]+)/i.exec(head)?.[1] ?? /^\s*<\?xml[^>]*encoding\s*=\s*["']([\w-]+)/i.exec(head)?.[1];
  if (!name) return null;
  try {
    const { encoding } = new TextDecoder(name);
    return /^utf-/.test(encoding) ? null : encoding; // it would have been read as UTF-8 already
  } catch {
    return null;
  }
}

/** The encoding the bytes above 7F look like. Accents in a Western text stand alone or inside a word of plain
    letters (Größe); the letters of a Russian, Japanese or Chinese text stand together, each language in its own
    range of bytes. */
export function encodingOf(bytes: Uint8Array): string {
  const row = new Array<number>(16).fill(0); // how many bytes are 8x, 9x, … Fx
  const letter = (b: number) => (b | 32) >= 97 && (b | 32) <= 122;
  let high = 0;
  let western = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] < 0x80) continue;
    const from = i;
    for (; bytes[i] >= 0x80; i++) row[bytes[i] >> 4]++;
    const run = i - from;
    high += run;
    if (run === 1 || (run <= 3 && (letter(bytes[from - 1]) || letter(bytes[i])))) western += run;
  }
  const share = (...rows: number[]) => rows.reduce((n, r) => n + row[r], 0) / high;
  const apart = western / high > 0.5;

  const japanese = share(8, 9) > 0.2 ? strict('shift_jis', bytes) : null;
  if (japanese) {
    const letters = japanese.match(/[^\x00-\x7f]/g)?.length ?? 0;
    const kana = japanese.match(/[\u3001-\u30ff\uff66-\uff9f]/g)?.length ?? 0;
    if (kana / letters > 0.2 || (!apart && share(8, 9) > 0.3)) return 'shift_jis';
  }
  if (apart) return 'windows-1252';
  if (share(0xa, 0xe) > 0.7 && share(0xa) > 0.2) return 'ibm866';
  if (share(0xa, 0xb) > 0.1 && strict('gb18030', bytes) !== null) return 'gb18030';
  if (share(0xc, 0xd) > 0.6) return 'koi8-r';
  return share(0xc, 0xd, 0xe, 0xf) > 0.7 ? 'windows-1251' : 'windows-1252';
}

export function decodeText(bytes: Uint8Array): Decoded {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(bytes), note: [] };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(bytes), note: [] };
  const utf8 = strict('utf-8', bytes);
  if (utf8 !== null) return { text: utf8, note: [] };

  // UTF-8 with a few broken bytes, such as a log cut in the middle of a letter, is still UTF-8
  const loose = new TextDecoder().decode(bytes);
  const broken = loose.match(/\ufffd/g)?.length ?? 0;
  const whole = (loose.match(/[^\x00-\x7f]/g)?.length ?? 0) - broken;
  if (whole > broken * 4) return { text: loose, note: [{ key: 'note.unreadable', vars: { n: broken } }] };

  const encoding = declared(bytes) ?? encodingOf(bytes);
  return { text: new TextDecoder(encoding).decode(bytes), note: [{ key: 'note.encoding', vars: { name: NAMES[encoding] ?? encoding } }] };
}

export const textOf = async (file: File): Promise<Decoded> => decodeText(new Uint8Array(await file.arrayBuffer()));
