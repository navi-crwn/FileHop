/* What a failed card says. The engines throw short codes (`yaml_parse:…`, `archive_bad_zip`),
   and the libraries they call throw English sentences of their own ("Invalid PDF structure").
   Neither is shown as it is: every code maps to a sentence in the dictionary, anything else
   becomes a plain sentence chosen from what the file is, and the original text is kept only as
   a detail the card can tuck away. tools/check-i18n.mjs checks that every key named here exists. */

/** codes that have their own sentence, `err.<code>` */
export const KNOWN_ERRORS = [
  'cannot_decode', 'avif_not_supported', 'encoder_missing', 'bad_page_selection',
  'archive_too_big', 'archive_ratio', 'archive_unsafe_path', 'archive_bad_zip', 'archive_damaged',
  'json_parse', 'csv_parse', 'yaml_parse', 'worker_crash', 'raw_no_preview',
  'already_markdown', 'merge_needs_two', 'svg_needs_main_thread', 'out_of_memory',
  'xlsx_read', 'xlsx_too_big', 'file_unreadable', 'engine_missing',
  'archive_encrypted', 'pdf_password', 'pdf_password_wrong', 'pdf_encrypted', 'image_too_large', 'file_too_large', 'jxl_too_many_pixels'
] as const;

/** codes that share another code's sentence */
const ALIASES: Record<string, string> = {
  unsupported_action: 'err.unsupported',
  unsupported_target: 'err.unsupported',
  unsupported_source: 'err.unsupported',
  list_unsupported: 'err.unsupported',
  hash_unsupported: 'err.unsupported',
  empty_image: 'err.cannot_decode'
};

/** every key errorInfo can return, for the i18n check */
export const ERROR_KEYS = [
  ...KNOWN_ERRORS.map(c => `err.${c}`),
  'err.unsupported', 'err.generic', 'err.pdf_damaged', 'err.pdf_encrypted_in', 'err.office_unsupported'
];

// Excel workbooks (.xlsx, .xlsm) are read now; these Office files are not yet
const OFFICE = /\.(docx|pptx|odt|ods|odp)$/i;

const MEMORY = /\bunreachable\b|out of memory|allocation failed|could not allocate|memory access out of bounds/i;

// what each browser says when a part of the app (an engine, a chunk) cannot be fetched
const NOT_LOADED = /^engine_missing\b|dynamically imported module|importing a module script failed/i;

/** After this error the worker itself is no good: a WebAssembly engine that ran out of memory stays broken,
    and a module that failed to load may be remembered as failed. The pool starts a new one. */
export function spoilsWorker(error: string): boolean {
  return MEMORY.test(error) || NOT_LOADED.test(error);
}

export interface ErrorInfo {
  /** dictionary key of the sentence to show */
  key: string;
  /** the original text, for a "technical details" fold; empty when the sentence says it all */
  detail: string;
  /** words the sentence needs */
  vars?: Record<string, string>;
  /** the largest file that does work, in bytes; the card writes it as {size} */
  largest?: number;
}

export function errorInfo(error: string | undefined, category: string, fileName = ''): ErrorInfo {
  if (!error) return { key: '', detail: '' };
  const colon = error.indexOf(':');
  const head = (colon >= 0 ? error.slice(0, colon) : error).replace(/[^a-z0-9_]/gi, '');
  const rest = colon >= 0 ? error.slice(colon + 1).trim() : '';
  // An Office document is a ZIP inside: whatever the ZIP reader says, the honest answer is
  // that FileHop does not open spreadsheets and Word files yet.
  if (OFFICE.test(fileName) && (head.startsWith('archive_') || head === 'list_unsupported' || head === 'unsupported_source')) {
    return { key: 'err.office_unsupported', detail: '' };
  }
  // in a merge the protected PDF is often not the one whose card shows the message: name it
  if (head === 'pdf_encrypted' && rest && rest !== fileName) return { key: 'err.pdf_encrypted_in', detail: '', vars: { name: rest } };
  if (head === 'file_too_large') return { key: 'err.file_too_large', detail: '', largest: Number(rest) };
  if (head === 'jxl_too_many_pixels') return { key: 'err.jxl_too_many_pixels', detail: '', vars: { n: String(parseInt(rest, 10)) } };
  if (NOT_LOADED.test(error)) return { key: 'err.engine_missing', detail: error };
  if ((KNOWN_ERRORS as readonly string[]).includes(head)) return { key: `err.${head}`, detail: '' };
  // An encoder that runs out of memory (a WebAssembly one stops with "unreachable") says so,
  // with the original text kept as the detail.
  if (MEMORY.test(error)) return { key: 'err.out_of_memory', detail: error };
  if (head in ALIASES) return { key: ALIASES[head], detail: '' };
  if (category === 'pdf') {
    if (/encrypt|password/i.test(error)) return { key: 'err.pdf_encrypted', detail: error };
    return { key: 'err.pdf_damaged', detail: error };
  }
  return { key: 'err.generic', detail: error === head ? error : rest || error };
}
