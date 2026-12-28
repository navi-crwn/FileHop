import Papa from 'papaparse';
import YAML from 'yaml';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import type { JobResult } from '../types';
import { baseName } from '../detect';
import { textOf } from '../decode';
import type { RunCtx } from '../run';
import { zipDeclaredSize, checkLimits } from '../zip';

/* Tabular data: one in-memory table model, then out to whatever was asked.
   CSV/TSV through Papa Parse, JSON natively, YAML through `yaml`, Excel (.xlsx)
   through read-excel-file (MIT), loaded only when a spreadsheet is converted. */

type Cell = string | number | boolean | null;
interface Table {
  headers: string[];
  rows: Cell[][];
  /** plain data for JSON/YAML output, set when the source was structured */
  raw?: unknown;
}

function uniqHeaders(names: string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((n, i) => {
    const clean = (n ?? '').trim() || `column_${i + 1}`;
    const c = seen.get(clean) ?? 0;
    seen.set(clean, c + 1);
    return c === 0 ? clean : `${clean}_${c + 1}`;
  });
}

/** A CSV cell is a string, but "3" should become 3 when it converts both ways
    exactly: 007 and 1.50 stay text, 12345678901234567890 stays text too. */
function typedCell(raw: string): Cell {
  const t = raw.trim();
  if (t === '') return '';
  if (t === 'true') return true;
  if (t === 'false') return false;
  if (/^-?(0|[1-9]\d*)(\.\d+)?$/.test(t)) {
    const n = Number(t);
    if (String(n) === t && Number.isFinite(n)) return n;
  }
  return raw;
}

function csvTable(text: string, ext: string): Table {
  // Excel's own first line, "sep=;", names the separator and is no row
  const sep = /^"?sep=([^\r\n])"?\1*(?:\r\n?|\n|$)/i.exec(text);
  const body = sep ? text.slice(sep[0].length) : text;
  // the separator is guessed from the lines that hold something
  const delimiter = sep ? sep[1] : ext === 'tsv' ? '\t' : Papa.parse<string[]>(body, { preview: 10, skipEmptyLines: 'greedy' }).meta.delimiter;
  const res = Papa.parse<string[]>(body, { delimiter });
  // a quote that is never closed swallows the rest of the file into one cell: an error, not a table of one row
  const open = res.errors.find(e => e.code === 'MissingQuotes');
  if (open) throw new Error(`csv_parse:a quote is not closed (row ${(open.row ?? 0) + 1})`);
  // A row of empty cells is a row and stays. A line with nothing in it is one only in a table of one column, and
  // never at the end. Above the column names nothing counts.
  const lines = res.data;
  const nothing = (r: string[]) => r.every(c => !c.trim());
  while (lines.length && lines[lines.length - 1].length === 1 && nothing(lines[lines.length - 1])) lines.pop();
  const first = lines.findIndex(r => !nothing(r));
  const wide = widest(lines) > 1;
  const [head, ...rest] = first < 0 ? [] : lines.slice(first).filter(r => !(wide && r.length === 1 && nothing(r)));
  if (!head) throw new Error('csv_parse:nothing in it');
  // a row longer than the first one keeps its last cells, in columns named by their number
  const headers = uniqHeaders(Array.from({ length: widest([head, ...rest]) }, (_, i) => String(head[i] ?? '')));
  const rows = rest.map(r => {
    const out: Cell[] = [];
    for (let i = 0; i < headers.length; i++) out.push(typedCell(r[i] ?? ''));
    return out;
  });
  return { headers, rows };
}

/** The longest row. (Math.max(...rows) runs out of stack at some hundred thousand rows.) */
function widest(rows: unknown[][]): number {
  return rows.reduce((w, r) => Math.max(w, r?.length ?? 0), 0);
}

/** JSON as written. A whole number with more digits than a number here can hold (an ID such as
    12345678901234567890) becomes text; parsed as a number its last digits change. */
function parseJson(text: string): unknown {
  const value = JSON.parse(text); // judged as it was written, so a mistake is reported where it is
  if (!/\d{16}/.test(text)) return value;
  return JSON.parse(text.replace(/"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g,
    m => (/^-?\d{16,}$/.test(m) && !Number.isSafeInteger(Number(m)) ? `"${m}"` : m)));
}

/** The same for YAML, which reads whole numbers as BigInt when asked to. */
function plainNumbers(v: unknown): unknown {
  if (typeof v === 'bigint') return Number.isSafeInteger(Number(v)) ? Number(v) : String(v);
  if (Array.isArray(v)) return v.map(plainNumbers);
  if (v && typeof v === 'object' && !(v instanceof Date)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plainNumbers(x)]));
  return v;
}

/** Everything in a YAML file. Several documents (Kubernetes files, for example) become a list with one item
    each; a document with nothing in it is left out. "<<" takes over the keys of the block it points to. */
function parseYaml(text: string): unknown {
  const docs = YAML.parseAllDocuments(text, { intAsBigInt: true, merge: true });
  for (const d of docs) if (d.errors.length) throw d.errors[0];
  const empty = (c: unknown) => c === null || (YAML.isScalar(c) && c.value === null && !c.source);
  const full = docs.filter(d => !empty(d.contents)).map(d => plainNumbers(d.toJS()));
  return docs.length > 1 ? full : full[0] ?? null;
}

/** YAML 1.1 readers (PyYAML, Ruby, many tools) take NO, yes, off and 12:30 for false, true, false and 750, and
    stumble over a tab or a lone "=". Such texts get quotes, so every reader sees a text. */
function toYaml(value: unknown): string {
  const doc = new YAML.Document(value, { compat: 'yaml-1.1' });
  YAML.visit(doc, {
    Scalar(_, node) {
      if (typeof node.value === 'string' && /^=$|[\t\x85\u2028\u2029]/.test(node.value)) node.type = 'QUOTE_DOUBLE';
    }
  });
  return doc.toString({ lineWidth: 0 });
}

function structuredToTable(value: unknown): Table {
  // array of objects → union of keys, in first-seen order
  if (Array.isArray(value)) {
    // One kind of row makes a table. A list that mixes kinds gets one column that holds each value whole,
    // because the values that do not fit the first kind would be lost.
    const isRow = (v: unknown) => typeof v === 'object' && v !== null && !Array.isArray(v);
    if (value.some(isRow) && value.every(v => isRow(v) || v === null)) {
      const keys: string[] = [];
      for (const row of value) {
        if (row && typeof row === 'object') {
          for (const k of Object.keys(row as Record<string, unknown>)) {
            if (!keys.includes(k)) keys.push(k);
          }
        }
      }
      const headers = uniqHeaders(keys);
      const rows = value.map(row => keys.map(k => flattenCell((row as Record<string, unknown>)?.[k])));
      return { headers, rows, raw: value };
    }
    if (value.length && value.every(Array.isArray)) {
      const arrs = value as unknown[][];
      const width = widest(arrs);
      const headers = Array.from({ length: width }, (_, i) => `column_${i + 1}`);
      return { headers, rows: arrs.map(a => headers.map((_, i) => flattenCell(a[i]))), raw: value };
    }
    return { headers: ['value'], rows: value.map(v => [flattenCell(v)]), raw: value };
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    // { items: [...] } is a very common API shape; unwrap it when it is the only array
    const keys = Object.keys(obj);
    if (keys.length === 1 && Array.isArray(obj[keys[0]])) return structuredToTable(obj[keys[0]]);
    return { headers: keys, rows: [keys.map(k => flattenCell(obj[k]))], raw: value };
  }
  return { headers: ['value'], rows: [[flattenCell(value)]], raw: value };
}

function flattenCell(v: unknown): Cell {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v;
  return JSON.stringify(v);
}

/* A cell that starts with = + - @ (or a tab/CR) gets a leading ' so Excel and Sheets show it as text instead of
   running it (=HYPERLINK(...) in someone's JSON is not a live link in the CSV). A plus or minus followed by
   nothing but digits and the signs people write numbers with is a value: -50000, +62 812-3456, -3.5%, 1.2e-7,
   a lone dash. It can name no function and no cell, so it stays exactly as it was. */
const FORMULA = /^(?![+-](?:[\d\s.,()%:/$€£¥₹-]|\de[+-]?\d)*$)[=+\-@\t\r]/i;

function toCsv(table: Table, delim: string): string {
  return Papa.unparse(
    { fields: table.headers, data: table.rows.map(r => r.map(c => (c === null ? '' : String(c)))) },
    { delimiter: delim, newline: '\n', escapeFormulae: FORMULA }
  ) + '\n';
}

function fromRaw(raw: unknown, headers: string[], rows: Cell[]): Record<string, Cell> {
  void raw;
  const o: Record<string, Cell> = Object.create(null); // a column called __proto__ is just a column
  headers.forEach((h, i) => { o[h] = rows[i] ?? ''; });
  return o;
}

/* ---- Excel (.xlsx, .xlsm) ----
   An .xlsx file is a ZIP of XML files. The sizes its central directory states are checked before anything
   is inflated (a spreadsheet past XLSX_MAX, or one that expands suspiciously far, is refused), and the
   single-thread reader is used, so no extra worker is started. Only the values are read: formulas give
   their stored result, macros are never run, pictures and charts are skipped. */

const XLSX_MAX = 200 * 1024 * 1024; // the XML inside, inflated

export interface Sheet {
  name: string;
  table: Table;
}

type XlsxCell = string | number | boolean | Date | null | undefined;

function xlsxCell(v: XlsxCell): Cell {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return '';
    // a date without a time of day reads as a date, not as midnight; Excel knows no time zone, so neither does the text
    return v.toISOString().replace(/T00:00:00\.000Z$|\.000Z$|Z$/, '');
  }
  return v;
}

/** The rows of one sheet as a table: the first row names the columns, as in a CSV. */
export function rowsToTable(rows: XlsxCell[][]): Table {
  const [head, ...rest] = rows;
  if (!head) return { headers: [], rows: [] };
  const width = widest(rows);
  const headers = uniqHeaders(Array.from({ length: width }, (_, i) => String(xlsxCell(head[i]))));
  return { headers, rows: rest.map(r => headers.map((_, i) => xlsxCell(r[i]))) };
}

type Shown = { value: unknown; format?: string; formatId?: number } | null;

/** What a cell with a date in it shows: hours that count on past 24, a time of day, or a date. */
function shows(cell: { format?: string; formatId?: number }): 'hours' | 'time' | 'date' {
  const f = (cell.format ?? '').split(';')[0].toLowerCase().replace(/\\.|"[^"]*"|am\/pm|a\/p/g, '');
  if (cell.formatId === 46 || /\[(h+|m+|s+)\]/.test(f)) return 'hours';
  if ([18, 19, 20, 21, 45, 47].includes(cell.formatId ?? -1)) return 'time'; // Excel's own, which have no text in the file
  const bare = f.replace(/\[[^\]]*\]/g, '');
  return /[hs]/.test(bare) && !/[ydgeb]|mmm/.test(bare) ? 'time' : 'date';
}

/** Days as hours, minutes and seconds: 0.5 is 12:00:00, 1.25 is 30:00:00. */
function clock(days: number): string {
  const ms = Math.round(Math.abs(days) * 86_400_000);
  const two = (n: number) => String(Math.floor(n)).padStart(2, '0');
  const rest = ms % 1000;
  return (days < 0 ? '-' : '') + [ms / 3_600_000, (ms / 60_000) % 60, (ms / 1000) % 60].map(two).join(':') + (rest ? '.' + String(rest).padStart(3, '0') : '');
}

/** Excel stores a time of day and a length of time as days since the start of 1900 (or 1904), and the reader makes
    a date of them: 08:30 would become a morning in 1899. Which cells are meant that way is in their number format,
    which costs a second reading, so only sheets with a date that early are read again. */
async function timesOfDay(buf: Uint8Array, sheets: { data: XlsxCell[][] }[], read: (b: Uint8Array, o: object) => Promise<unknown>): Promise<void> {
  const early = (v: XlsxCell): v is Date => v instanceof Date && v.getTime() < 0; // before 1970: 25,568 days, or 613,632 hours
  const again = sheets.flatMap((s, i) => (s.data?.some(r => r.some(early)) ? [i] : []));
  if (!again.length) return;
  // Counting from 1904 the days come back exactly; from 1900 there is a 29 February that never was.
  const files = unzipSync(buf);
  const book = strFromU8(files['xl/workbook.xml']);
  const from1904 = /<(?:\w+:)?workbookPr\b[^>]*\bdate1904\s*=\s*["'](?:1|true|on)["']/.test(book);
  if (!from1904) {
    files['xl/workbook.xml'] = strToU8(book.replace(/<(?:\w+:)?workbook\b[^>]*>/, '$&<workbookPr date1904="1"/>'));
    buf = zipSync(files, { level: 0 });
  }
  for (const i of again) {
    const [{ cells }] = (await read(buf, { sheets: [i + 1], detailed: true })) as { cells: Shown[][] }[];
    sheets[i].data.forEach((row, r) => row.forEach((v, c) => {
      const cell = cells[r]?.[c];
      if (!early(v) || !cell || !(cell.value instanceof Date)) return;
      const days = (cell.value.getTime() - Date.UTC(1904, 0, 1)) / 86_400_000;
      const kind = shows(cell);
      // Without the hours sign, up to ten years is a sum of times and more is a real date that shows only its time.
      if (kind === 'hours' || (kind === 'time' && days < 3653) || (days > 0 && days < 1 && !from1904)) row[c] = clock(days);
    }));
  }
}

async function readSheets(file: File): Promise<Sheet[]> {
  const buf = new Uint8Array(await file.arrayBuffer());
  let size: { entries: number; total: number; largest: number };
  try {
    size = zipDeclaredSize(buf);
  } catch {
    throw new Error('xlsx_read:not a ZIP');
  }
  if (size.total > XLSX_MAX) throw new Error('xlsx_too_big');
  try {
    checkLimits(size.total, buf.length, size.largest, size.entries);
  } catch {
    throw new Error('xlsx_too_big');
  }
  const { default: readXlsx } = await import('read-excel-file/universal-single-thread');
  let sheets: { sheet: string; data: XlsxCell[][] }[];
  try {
    sheets = (await readXlsx(buf)) as { sheet: string; data: XlsxCell[][] }[];
    await timesOfDay(buf, sheets, readXlsx as unknown as (b: Uint8Array, o: object) => Promise<unknown>);
  } catch (e) {
    throw new Error(`xlsx_read:${(e as Error)?.message ?? e}`);
  }
  return sheets.map(s => ({ name: s.sheet, table: rowsToTable(s.data ?? []) }));
}

/** A sheet name as part of a file name: letters, digits, spaces become dashes, nothing that leaves the folder. */
export function sheetFileName(name: string, i: number): string {
  const clean = name.normalize('NFC').replace(/[\\/:*?"<>|\x00-\x1f]+/g, '').replace(/\s+/g, '-').replace(/^[.-]+|[.-]+$/g, '').slice(0, 60);
  return clean || `sheet-${i + 1}`;
}

function tableOut(table: Table, action: string): { out: string; ext: string; mime: string } {
  const rowsAsObjects = () => table.rows.map(r => fromRaw(table.raw, table.headers, r));
  switch (action) {
    case 'data:csv':
      return { out: toCsv(table, ','), ext: 'csv', mime: 'text/csv' };
    case 'data:tsv':
      return { out: toCsv(table, '\t'), ext: 'tsv', mime: 'text/tab-separated-values' };
    case 'data:yaml':
      return { out: toYaml(table.raw ?? rowsAsObjects()), ext: 'yaml', mime: 'text/yaml' };
    case 'data:json':
    default:
      return { out: JSON.stringify(table.raw ?? rowsAsObjects(), null, 2) + '\n', ext: 'json', mime: 'application/json' };
  }
}

/** A workbook: one sheet converts like a CSV; several give one CSV/TSV per sheet in a ZIP, or one JSON/YAML keyed by sheet. */
async function runXlsx(ctx: RunCtx): Promise<JobResult> {
  const { file, action, onProgress } = ctx;
  const sheets = await readSheets(file);
  onProgress(0.6, 'convert');
  const stem = baseName(file.name);
  if (sheets.length <= 1) {
    const table = sheets[0]?.table ?? { headers: [], rows: [] };
    const { out, ext, mime } = tableOut(table, action);
    const bytes = new TextEncoder().encode(out);
    return {
      blob: new Blob([bytes as unknown as BlobPart], { type: `${mime};charset=utf-8` }),
      name: `${stem}.${ext}`, size: bytes.length, saving: 0,
      note: [{ key: 'note.table', vars: { rows: table.rows.length, cols: table.headers.length } }]
    };
  }
  if (action === 'data:csv' || action === 'data:tsv') {
    const entries: Record<string, Uint8Array> = {};
    const used = new Set<string>();
    sheets.forEach((s, i) => {
      const { out, ext } = tableOut(s.table, action);
      let name = `${stem}-${sheetFileName(s.name, i)}`;
      while (used.has(name.toLowerCase())) name += `-${i + 1}`;
      used.add(name.toLowerCase());
      entries[`${name}.${ext}`] = new TextEncoder().encode(out);
    });
    const zipped = zipSync(entries, { level: 6 });
    onProgress(0.9, 'write');
    return {
      blob: new Blob([zipped as unknown as BlobPart], { type: 'application/zip' }),
      name: `${stem}-sheets.zip`, size: zipped.length, saving: 0,
      note: [{ key: 'note.sheets', vars: { n: sheets.length } }]
    };
  }
  // no prototype: a sheet called __proto__ is just a key
  const book: Record<string, Record<string, Cell>[]> = Object.create(null);
  for (const s of sheets) book[s.name] = s.table.rows.map(r => fromRaw(undefined, s.table.headers, r));
  const yaml = action === 'data:yaml';
  const out = yaml ? toYaml(book) : JSON.stringify(book, null, 2) + '\n';
  const bytes = new TextEncoder().encode(out);
  onProgress(0.9, 'write');
  return {
    blob: new Blob([bytes as unknown as BlobPart], { type: `${yaml ? 'text/yaml' : 'application/json'};charset=utf-8` }),
    name: `${stem}.${yaml ? 'yaml' : 'json'}`, size: bytes.length, saving: 0,
    note: [{ key: 'note.sheets', vars: { n: sheets.length } }]
  };
}

export async function runData(ctx: RunCtx): Promise<JobResult> {
  const { file, det, action, onProgress } = ctx;
  if (det.ext === 'xlsx') return runXlsx(ctx);
  const { text, note } = await textOf(file);
  onProgress(0.3, 'parse');

  const srcExt = det.ext === 'yml' ? 'yaml' : det.ext;
  let table: Table;
  if (srcExt === 'csv' || srcExt === 'tsv') {
    table = csvTable(text, srcExt);
  } else if (srcExt === 'json') {
    let parsed: unknown;
    try {
      parsed = parseJson(text);
    } catch (e) {
      throw new Error(`json_parse:${(e as Error).message}`);
    }
    table = structuredToTable(parsed);
  } else if (srcExt === 'yaml') {
    let parsed: unknown;
    try {
      parsed = parseYaml(text);
    } catch (e) {
      throw new Error(`yaml_parse:${(e as Error).message}`);
    }
    table = structuredToTable(parsed);
  } else {
    throw new Error(`unsupported_source:${srcExt}`);
  }
  onProgress(0.6, 'convert');

  const stem = baseName(file.name);
  const rowsAsObjects = () => table.rows.map(r => fromRaw(table.raw, table.headers, r));

  let out: string;
  let ext: string;
  let mime: string;
  switch (action) {
    case 'data:csv':
      out = toCsv(table, ',');
      ext = 'csv'; mime = 'text/csv';
      break;
    case 'data:tsv':
      out = toCsv(table, '\t');
      ext = 'tsv'; mime = 'text/tab-separated-values';
      break;
    case 'data:yaml':
      out = toYaml(table.raw ?? rowsAsObjects());
      ext = 'yaml'; mime = 'text/yaml';
      break;
    case 'data:json':
    default:
      out = JSON.stringify(table.raw ?? rowsAsObjects(), null, 2) + '\n';
      ext = 'json'; mime = 'application/json';
      break;
  }

  const bytes = new TextEncoder().encode(out);
  onProgress(0.9, 'write');
  return {
    blob: new Blob([bytes as unknown as BlobPart], { type: `${mime};charset=utf-8` }),
    name: `${stem}.${ext}`,
    size: bytes.length,
    saving: 0,
    note: [{ key: 'note.table', vars: { rows: table.rows.length, cols: table.headers.length } }, ...note]
  };
}
