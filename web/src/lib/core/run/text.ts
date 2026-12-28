import { marked } from 'marked';
import type { JobResult } from '../types';
import { baseName } from '../detect';
import { textOf } from './data';
import { canceledError, type RunCtx } from '../run';

/* Markup conversion without pandoc. Markdown→HTML through `marked` (MIT),
   HTML→Markdown through `turndown` (MIT), and plain text from either.

   DOM-free on purpose: this runs in a worker, where `DOMParser` does not exist.
   Turndown needs a DOM, so it runs on a small shim built from the tag structure
   itself only where necessary; see htmlToMarkdown below. LaTeX and DOCX
   round-trips stay out of scope: that needs pandoc (GPL). */

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Minimal HTML → text with block breaks, no DOM. */
export function htmlToText(html: string): string {
  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|template|head)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n');
  const withBreaks = cleaned
    .replace(/<\/(p|div|section|article|li|h[1-6]|tr|blockquote|pre|figcaption|dt|dd)>/gi, '\n\n')
    .replace(/<li\b[^>]*>/gi, '- ')
    .replace(/<\/(td|th)>/gi, '\t');
  const text = withBreaks.replace(/<[^>]+>/g, '');
  return decodeEntities(text)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim() + '\n';
}

function decodeEntities(s: string): string {
  const named: Record<string, string> = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
    mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘',
    ldquo: '“', rdquo: '”', copy: '©', reg: '®', trade: '™', deg: '°'
  };
  // a number that is no character stays as it is written: fromCodePoint would stop the whole conversion
  const char = (m: string, n: number) => (n <= 0x10ffff ? String.fromCodePoint(n) : m);
  return s
    .replace(/&#x([0-9a-f]+);/gi, (m, h) => char(m, parseInt(h, 16)))
    .replace(/&#(\d+);/g, (m, d) => char(m, parseInt(d, 10)))
    .replace(/&([a-z]+);/gi, (m, n) => named[n.toLowerCase()] ?? m);
}

/* Turndown wants a DOM. In a worker there is none, so HTML is converted with a
   small rule set over the same block structure htmlToText uses. It covers the
   constructs a web page actually contains; anything exotic degrades to text
   rather than failing the job. */
function htmlToMarkdown(html: string): string {
  // Finished pieces wait here and a mark stands in for them, so the rules for ordinary text (join the lines,
  // drop the tags) leave them alone: a code sample keeps its lines and the <tags> it is about.
  const kept: string[] = [];
  const keep = (piece: string) => `\uE000${kept.push(piece) - 1}\uE001`;
  const MARK = /\uE000(\d+)\uE001/g;

  let s = html
    .replace(/[\uE000\uE001]/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|template|head)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_, body) =>
      `\n\n${keep('```\n' + decodeEntities(body.replace(/<[^>]+>/g, '')).replace(/^\n+|\s+$/g, '') + '\n```')}\n\n`)
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, body) => keep('`' + decodeEntities(strip(body)).trim() + '`'));

  // headings, emphasis, links, pictures
  s = s
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, lvl, body) => `\n\n${'#'.repeat(Number(lvl))} ${strip(body).trim()}\n\n`)
    .replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, _t, body) => `**${strip(body).trim()}**`)
    .replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, _t, body) => `*${strip(body).trim()}*`)
    .replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, body) =>
      '\n\n' + strip(body).trim().split('\n').map(l => `> ${l}`).join('\n') + '\n\n')
    .replace(/<a\b[^>]*href=["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, body) => {
      const label = strip(body).trim();
      return label ? `[${label}](${href})` : href;
    })
    .replace(/<img\b[^>]*alt=["']([^"']*)["'][^>]*src=["']([^"']*)["'][^>]*\/?>/gi, (_, alt, src) => `![${alt}](${src})`)
    .replace(/<img\b[^>]*src=["']([^"']*)["'][^>]*\/?>/gi, (_, src) => `![](${src})`)
    .replace(/<hr\s*\/?>/gi, '\n\n---\n\n');

  // tables: the first row is the head, as Markdown wants one
  s = s.replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (whole, body: string) => {
    const rows = [...body.matchAll(/<tr\b[^>]*>([\s\S]*?)(?=<tr\b|<\/tr>|$)/gi)]
      .map(r => [...r[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)(?=<t[dh]\b|<\/t[dh]>|$)/gi)].map(c => strip(c[1]).trim().replace(/\|/g, '\\|')))
      .filter(r => r.length);
    if (!rows.length) return whole;
    const width = rows.reduce((w, r) => Math.max(w, r.length), 0);
    const line = (cells: string[]) => `| ${Array.from({ length: width }, (_, i) => cells[i] ?? '').join(' | ')} |`;
    return `\n\n${[line(rows[0]), line(Array(width).fill('---')), ...rows.slice(1).map(line)].join('\n')}\n\n`;
  });

  // lists, the innermost first; a list inside an item is set in below it
  const LIST = /<(ul|ol)\b[^>]*>((?:(?!<(?:ul|ol)\b)[\s\S])*?)<\/\1>/gi;
  for (let before = ''; before !== s;) {
    before = s;
    s = s.replace(LIST, (_, kind: string, body: string) => {
      const items = [...body.matchAll(/<li\b[^>]*>([\s\S]*?)(?=<li\b|<\/li>|$)/gi)].map((m, i) => {
        const bullet = kind.toLowerCase() === 'ol' ? `${i + 1}. ` : '- ';
        const inner: string[] = [];
        const own = strip(m[1].replace(MARK, (mark, n) => (/^(- |1\. |```)/.test(kept[n]) ? (inner.push(kept[n]), ' ') : mark))).trim();
        return bullet + [own, ...inner.map(x => x.replace(/^(?=.)/gm, ' '.repeat(bullet.length)))].join('\n');
      });
      return items.length ? `\n\n${keep(items.join('\n'))}\n\n` : '\n';
    });
  }

  s = decodeEntities(s
    .replace(/<\/(p|div|section|article|tr|figure|li)>/gi, '\n\n')
    .replace(/<[^>]+>/g, ''));
  // what a list kept has not been decoded yet, code has: a mark in a mark is code
  const isCode = (piece: string) => piece.startsWith('`');
  const restore = (text: string): string =>
    text.replace(MARK, (_, n) => (isCode(kept[n]) ? kept[n] : restore(decodeEntities(kept[n]))));
  return tidy(s, restore);
}

/** no spaces at the end of a line and no row of empty lines, except inside the kept pieces */
function tidy(s: string, restore: (text: string) => string): string {
  return restore(s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()) + '\n';
}

/** strip tags and collapse whitespace, for inline fragments (entities are decoded once, at the end) */
function strip(s: string): string {
  return s.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ');
}

function mdToHtml(md: string, title: string): string {
  const body = marked.parse(md, { async: false, gfm: true, breaks: false }) as string;
  return wrapHtml(body, title);
}

function wrapHtml(body: string, title: string): string {
  return `<!doctype html>
<html lang="en">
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
  const raw = await textOf(file); // UTF-16 too: Windows Notepad and Excel still write it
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
    out = isHtml ? wrapHtml(raw, stem) : isMd ? mdToHtml(raw, stem) : wrapHtml(`<pre>${escapeHtml(raw)}</pre>`, stem);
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
    note: `${out.length.toLocaleString()} chars`
  };
}
