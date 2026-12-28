import { marked } from 'marked';
import type { JobResult } from '../types';
import { baseName } from '../detect';
import { textOf } from '../decode';
import { canceledError, type RunCtx } from '../run';
import { htmlToMarkdown, htmlToText } from './html';

/* Markup conversion without pandoc. Markdown→HTML through `marked` (MIT); HTML→Markdown and plain text
   through html.ts, which works in a worker, where there is no DOMParser. LaTeX and DOCX stay out of scope:
   that needs pandoc (GPL). */

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function mdToHtml(md: string, title: string): string {
  const body = marked.parse(md, { async: false, gfm: true, breaks: false }) as string;
  return wrapHtml(body, title);
}

function wrapHtml(body: string, title: string): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light dark; }
  body { max-width: 44rem; margin: 0 auto; padding: 3rem 1.25rem 6rem; font: 16px/1.65 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  pre { overflow-x: auto; padding: 1rem; border-radius: 10px; background: rgba(127,127,127,.14); }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: .92em; }
  img, table { max-width: 100%; }
  blockquote { margin: 1.4em 0; padding-left: 1em; border-left: 3px solid rgba(127,127,127,.4); color: inherit; opacity: .85; }
  table { border-collapse: collapse; } th, td { padding: .4em .7em; border: 1px solid rgba(127,127,127,.35); }
</style>
</head>
<body>
${body}
</body>
</html>
`;
}

export async function runText(ctx: RunCtx): Promise<JobResult> {
  const { file, det, action, onProgress, signal } = ctx;
  const { text: raw, note } = await textOf(file);
  if (signal.aborted) throw canceledError();
  onProgress(0.4, 'read');
  const stem = baseName(file.name);
  const srcExt = det.ext;
  const isHtml = srcExt === 'html' || srcExt === 'htm';
  const isMd = srcExt === 'md' || srcExt === 'markdown';

  let out: string;
  let ext: string;
  let mime: string;

  if (action === 'text:html') {
    if (isHtml) throw new Error('unsupported_target:html'); // it is HTML already, and not offered
    out = isMd ? mdToHtml(raw, stem) : wrapHtml(`<pre>${escapeHtml(raw)}</pre>`, stem);
    ext = 'html'; mime = 'text/html';
  } else if (action === 'text:md') {
    if (isMd) throw new Error('already_markdown');
    if (isHtml) {
      out = htmlToMarkdown(raw);
    } else {
      out = raw.split(/\r?\n/).map(l => l.trimEnd()).join('\n').trim() + '\n';
    }
    ext = 'md'; mime = 'text/markdown';
  } else {
    // text:txt
    out = isHtml ? htmlToText(raw) : raw;
    ext = 'txt'; mime = 'text/plain';
  }

  const bytes = new TextEncoder().encode(out);
  onProgress(0.9, 'write');
  return {
    blob: new Blob([bytes as unknown as BlobPart], { type: `${mime};charset=utf-8` }),
    name: `${stem}.${ext}`,
    size: bytes.length,
    saving: 0,
    note: [{ key: 'note.chars', vars: { n: out.length } }, ...note]
  };
}
