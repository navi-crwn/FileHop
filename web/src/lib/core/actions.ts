import type { ActionDef, ActionId, Category, Job } from './types';
import { AVIF_ENCODABLE } from './features';

/* What a file can become. One flat table keeps the UI, the radial menu and the
   command palette reading from the same source of truth. `label` is the English
   word; an action whose label is a word rather than a format name also carries a
   `labelKey`, and the UI shows `actionLabel()` from the i18n module. */

const QUALITY = {
  id: 'quality' as const,
  labelKey: 'opt.quality',
  type: 'range' as const,
  min: 1, max: 100, step: 1, default: 82
};

export const ACTIONS: ActionDef[] = [
  // images
  { id: 'image:webp', ext: 'webp', label: 'WebP', options: [QUALITY] },
  { id: 'image:avif', ext: 'avif', label: 'AVIF', options: [QUALITY], feature: 'avif' },
  { id: 'image:jpeg', ext: 'jpg', label: 'JPEG', options: [QUALITY] },
  { id: 'image:png', ext: 'png', label: 'PNG' },
  { id: 'image:jxl', ext: 'jxl', label: 'JPEG XL', options: [QUALITY] },
  { id: 'image:gif', ext: 'gif', label: 'GIF', hintKey: 'hint.image_gif' },
  { id: 'image:pdf', ext: 'pdf', label: 'PDF', hintKey: 'hint.image_pdf' },
  // pdf
  { id: 'pdf:merge', ext: 'pdf', label: 'Merge', labelKey: 'action.pdf_merge', batch: true },
  { id: 'pdf:split', ext: 'zip', label: 'Split', labelKey: 'action.pdf_split' },
  { id: 'pdf:rotate', ext: 'pdf', label: 'Rotate 90°', labelKey: 'action.pdf_rotate' },
  { id: 'pdf:extract', ext: 'pdf', label: 'Pick pages', labelKey: 'action.pdf_extract', options: [{ id: 'pages', labelKey: 'opt.pages', type: 'text', default: '1-3' }] },
  { id: 'pdf:png', ext: 'zip', label: 'Pages → PNG', labelKey: 'action.pdf_png' },
  { id: 'pdf:jpeg', ext: 'zip', label: 'Pages → JPEG', labelKey: 'action.pdf_jpeg' },
  { id: 'pdf:meta', ext: 'json', label: 'Info', labelKey: 'action.pdf_meta' },
  // data
  { id: 'data:json', ext: 'json', label: 'JSON' },
  { id: 'data:csv', ext: 'csv', label: 'CSV' },
  { id: 'data:tsv', ext: 'tsv', label: 'TSV' },
  { id: 'data:yaml', ext: 'yaml', label: 'YAML' },
  // archives
  { id: 'archive:zip', ext: 'zip', label: 'ZIP' },
  { id: 'archive:gz', ext: 'gz', label: 'GZIP' },
  { id: 'archive:list', ext: 'json', label: 'List', labelKey: 'action.archive_list' },
  // text
  { id: 'text:html', ext: 'html', label: 'HTML' },
  { id: 'text:md', ext: 'md', label: 'Markdown' },
  { id: 'text:txt', ext: 'txt', label: 'Plain text', labelKey: 'action.text_txt' },
  // hashes (no file out)
  { id: 'hash:sha256', ext: '', label: 'SHA-256' },
  { id: 'hash:blake3', ext: '', label: 'BLAKE3' },
  { id: 'hash:md5', ext: '', label: 'MD5' }
];

const BY_ID = new Map<ActionId, ActionDef>(ACTIONS.map(a => [a.id, a]));

export function actionDef(id: ActionId): ActionDef | undefined {
  return BY_ID.get(id);
}

const IMAGE_TARGETS: ActionId[] = ['image:webp', 'image:avif', 'image:jpeg', 'image:png', 'image:jxl', 'image:gif', 'image:pdf'];
const DATA_TARGETS: ActionId[] = ['data:json', 'data:csv', 'data:tsv', 'data:yaml'];
const TEXT_TARGETS: ActionId[] = ['text:md', 'text:html', 'text:txt'];
const HASH_TARGETS: ActionId[] = ['hash:sha256', 'hash:blake3', 'hash:md5'];

/** The PDFs that take part in the merge: only those whose target is Merge, in queue
    order. A PDF set to Split or Rotate, or one already finished with another target,
    is not part of it. */
export function mergeMembers(jobs: Job[]): Job[] {
  return jobs.filter(j => j.action === 'pdf:merge' && j.status !== 'canceled');
}

/** One merge per group: a running carrier wins globally, then the first queued
    PDF starts the next merge. Finished cards do not take over a queued joiner. */
export function mergeCarrier(jobs: Job[]): Job | undefined {
  const members = mergeMembers(jobs);
  return members.find(j => j.status === 'running') ?? members.find(j => j.status === 'queued') ?? members[0];
}

/** Targets offered for a category, in the order the radial ring and the card show them.
    A target this browser cannot write is never offered: no dead buttons. */
export function targetsFor(cat: Category, ext: string): ActionId[] {
  const filter = (ids: ActionId[]) =>
    ids.filter(id => {
      if (id === 'image:avif') return AVIF_ENCODABLE;
      if (id === 'image:png' && ext === 'png') return false;
      if (id === 'image:gif' && ext === 'gif') return false;
      if (id === 'image:jxl' && ext === 'jxl') return false;
      return true;
    });
  switch (cat) {
    case 'image':
      return filter(IMAGE_TARGETS);
    case 'pdf':
      return ['pdf:merge', 'pdf:split', 'pdf:rotate', 'pdf:extract', 'pdf:png', 'pdf:jpeg', 'pdf:meta'];
    case 'data':
      return DATA_TARGETS.filter(id => {
        if (ext === 'csv' && id === 'data:csv') return false;
        if (ext === 'tsv' && id === 'data:tsv') return false;
        if (ext === 'json' && id === 'data:json') return false;
        if ((ext === 'yaml' || ext === 'yml') && id === 'data:yaml') return false;
        return true;
      });
    case 'text':
      return TEXT_TARGETS.filter(id => !(ext === 'md' && id === 'text:md'));
    case 'archive':
      return ['archive:list', 'archive:zip'];
    case 'font':
    case 'media':
    case 'unknown':
      return HASH_TARGETS;
    default:
      return HASH_TARGETS;
  }
}

/** Has anything in this list already taken responsibility for the merge? A card that
    failed or was stopped keeps its own Retry, and a card with a result keeps its Download. */
export function isAbsorbed(job: Job, jobs: Job[]): boolean {
  if (job.action !== 'pdf:merge') return false;
  if (job.status === 'error' || job.status === 'canceled' || (job.status === 'done' && job.result)) return false;
  const carrier = mergeCarrier(jobs);
  return !!carrier && carrier.id !== job.id;
}

/** The targets a single card offers. Merge joins several PDFs, so it is a queue-level
    action (the "Merge N PDFs into one" button of the PDF group), never a chip on one card. */
export function cardTargets(cat: Category, ext: string): ActionId[] {
  return targetsFor(cat, ext).filter(id => id !== 'pdf:merge');
}

/** True when the card has a target to run; 'none' waits for the person to choose. */
export function hasTarget(job: Job): boolean {
  return job.action !== 'none';
}

/** Default action picked when a file lands: the first sensible one, never a no-op
    and never one that cannot work alone. Every PDF action changes the document in
    a different way (split, rotate, merge…), so a PDF starts with nothing chosen and
    Convert all leaves it alone until the person picks one. */
export function defaultActionFor(cat: Category, ext: string): ActionId {
  if (cat === 'pdf') return 'none';
  const t = targetsFor(cat, ext);
  return t[0] ?? 'hash:sha256';
}

export function defaultOpts(id: ActionId): Record<string, number | string> {
  const def = BY_ID.get(id);
  const out: Record<string, number | string> = {};
  for (const o of def?.options ?? []) out[o.id] = o.default;
  return out;
}

export function isHash(a: ActionId): boolean {
  return a.startsWith('hash:');
}
