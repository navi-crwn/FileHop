export type Category = 'image' | 'pdf' | 'data' | 'archive' | 'text' | 'media' | 'font' | 'unknown';

export interface Detection {
  /** from magic bytes, not the file name */
  mime: string;
  ext: string;
  category: Category;
  /** file name says something else */
  mismatch: boolean;
  /** short human label, e.g. "WebP" */
  label: string;
  confidence: 'high' | 'low';
}

export type ActionId =
  | 'image:png' | 'image:jpeg' | 'image:webp' | 'image:avif' | 'image:jxl' | 'image:gif' | 'image:pdf'
  | 'pdf:merge' | 'pdf:split' | 'pdf:rotate' | 'pdf:extract' | 'pdf:meta' | 'pdf:png' | 'pdf:jpeg'
  | 'data:json' | 'data:csv' | 'data:tsv' | 'data:yaml'
  | 'archive:zip' | 'archive:gz' | 'archive:list'
  | 'text:html' | 'text:md' | 'text:txt'
  | 'hash:sha256' | 'hash:blake3' | 'hash:md5'
  /** nothing chosen yet: a PDF waits for the person to pick what to do, Convert all skips it */
  | 'none';

export interface ActionOption {
  id: 'quality' | 'width' | 'pages' | 'title';
  labelKey: string;
  type: 'range' | 'number' | 'text';
  min?: number;
  max?: number;
  step?: number;
  default: number | string;
}

export interface ActionDef {
  id: ActionId;
  /** output extension, empty when the action does not produce a file (list/hash) */
  ext: string;
  /** the English label; format names (WebP, JSON, ZIP) are the same in every language */
  label: string;
  /** i18n key for a label that is a word rather than a format name (Merge, Split, Pages → PNG) */
  labelKey?: string;
  hintKey?: string;
  options?: ActionOption[];
  /** needs more than one file of the same group */
  batch?: boolean;
  /** true when the browser may not support it; checked at runtime */
  feature?: 'avif';
}

export type JobStatus = 'queued' | 'running' | 'done' | 'error' | 'canceled' | 'merged';

/** A word that is the same in every language ("800×600"), or a key of the dictionary: a converter runs in a
    worker and does not know the language of the page. */
export type Note = string | { key: string; vars: Record<string, string | number> };

export interface JobResult {
  blob: Blob;
  name: string;
  size: number;
  /** 0..1, how much smaller than the source (negative = bigger) */
  saving: number;
  hash?: string;
  pages?: number;
  listing?: { name: string; size: number; dir?: boolean }[];
  /** short facts about the result, shown on the card */
  note?: Note[];
}

export interface Job {
  id: string;
  file: File;
  name: string;
  size: number;
  det: Detection;
  action: ActionId;
  opts: Record<string, number | string>;
  /** the account it was added in (accountMark): it goes when that account signs out or another one signs in.
      false: added by a guest; undefined: added before the server had answered */
  acct?: string | false;
  /** typed for a protected PDF; only ever in this tab's memory, never in `opts` (those are kept after a reload) */
  password?: string;
  status: JobStatus;
  progress: number;
  result?: JobResult;
  error?: string;
  startedAt?: number;
  endedAt?: number;
  /** the result was downloaded (alone or in the ZIP), so leaving the page loses nothing */
  downloaded?: boolean;
}
