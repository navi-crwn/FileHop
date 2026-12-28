import { PDFDocument, PDFArray, PDFDict, PDFName, PDFPageLeaf, PDFRef, PDFStream, degrees, type PDFObject } from 'pdf-lib';
import { zipSync } from 'fflate';
import type { PDFPageProxy } from 'pdfjs-dist';
import type { JobResult } from '../types';
import { baseName } from '../detect';
import { throwIfAborted, type RunCtx } from '../run';
import { parsePages } from '../pages';
import { pdfSetup } from '../pdfdata';
import { makeCanvas, context2d, encodeCanvas } from '../canvas';

/* PDFs are read with pdf.js (Apache-2.0) and written with pdf-lib (MIT).
   No MuPDF, no Ghostscript: nothing here is AGPL.

   Protected PDFs: pdf.js can open one with its password, so pages to pictures and Info ask for it. pdf-lib
   cannot decrypt at all, and told to go on anyway it writes a file of scrambled pages, so Merge, Split,
   Rotate and Pick pages refuse a protected PDF. */

let pdfjsPromise: Promise<typeof import('pdfjs-dist')> | null = null;

async function pdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import('pdfjs-dist');
    pdfjsPromise.catch(() => { pdfjsPromise = null; }); // the next PDF may try to load it again
  }
  return pdfjsPromise;
}

async function openDoc(file: File, password?: string) {
  const lib = await pdfjs();
  // pdf.js 6 has no eval path at all (the isEvalSupported switch is gone from the
  // API because the code it guarded was removed), so a PDF cannot run script here.
  const task = lib.getDocument({ ...pdfSetup(lib), data: new Uint8Array(await file.arrayBuffer()), password });
  try {
    return { doc: await task.promise, task };
  } catch (e) {
    await task.destroy().catch(() => {});
    if ((e as Error)?.name === 'PasswordException') throw new Error(password ? 'pdf_password_wrong' : 'pdf_password');
    throw e;
  }
}

/** Open a PDF to change it. A protected one is refused, also when it opens without a password (only
    printing or editing is locked): its content is encrypted all the same. */
async function loadForEdit(file: File): Promise<PDFDocument> {
  try {
    return await PDFDocument.load(await file.arrayBuffer());
  } catch (e) {
    if (/is encrypted/i.test((e as Error)?.message ?? '')) throw new Error(`pdf_encrypted:${file.name}`);
    throw e;
  }
}

/** Remove what a picked page dragged along. pdf-lib copies everything a page points to, so a link in a table
    of contents, or a form field spread over several pages, brought whole other pages into the file: not
    shown, but there for anyone who looks inside. Pages that were not picked go, and so does everything only
    they used. */
export function dropHiddenPages(doc: PDFDocument): void {
  const { context } = doc;
  const N = PDFName.of;
  const shown = new Set<PDFRef>(doc.getPages().map(p => p.ref));

  // a form field on this page points up to its form, and from there to the fields of every other page
  for (const page of doc.getPages()) {
    const annots = page.node.Annots();
    for (let i = 0; i < (annots?.size() ?? 0); i++) {
      const widget = annots!.lookup(i);
      if (!(widget instanceof PDFDict) || widget.get(N('Subtype')) !== N('Widget')) continue;
      let up = widget.lookup(N('Parent'));
      for (let hops = 0; up instanceof PDFDict && hops < 32; hops++) {
        for (const key of ['FT', 'Ff', 'V', 'DA', 'Opt', 'MaxLen']) {
          const value = up.get(N(key));
          if (value && !widget.has(N(key))) widget.set(N(key), value);
        }
        up = up.lookup(N('Parent'));
      }
      widget.delete(N('Parent'));
    }
  }

  for (const [ref, obj] of context.enumerateIndirectObjects()) {
    if (obj instanceof PDFPageLeaf && !shown.has(ref)) context.delete(ref);
  }
  const used = new Set<PDFRef>();
  const todo: (PDFObject | undefined)[] = Object.values(context.trailerInfo);
  while (todo.length) {
    const o = todo.pop();
    if (o instanceof PDFRef) {
      if (used.has(o)) continue;
      used.add(o);
      todo.push(context.lookup(o));
    } else if (o instanceof PDFArray) {
      for (const x of o.asArray()) todo.push(x);
    } else if (o instanceof PDFDict) {
      for (const x of o.values()) todo.push(x);
    } else if (o instanceof PDFStream) {
      todo.push(o.dict);
    }
  }
  for (const [ref] of context.enumerateIndirectObjects()) if (!used.has(ref)) context.delete(ref);
}

export async function runPdf(ctx: RunCtx): Promise<JobResult> {
  const { file, action, opts } = ctx;
  switch (action) {
    case 'pdf:merge':
      return merge(ctx);
    case 'pdf:split':
      return split(ctx);
    case 'pdf:rotate':
      return rotate(ctx);
    case 'pdf:extract':
      return extract(ctx, String(opts.pages ?? '1-3'));
    case 'pdf:png':
      return rasterize(ctx, 'image/png', 'png');
    case 'pdf:jpeg':
      return rasterize(ctx, 'image/jpeg', 'jpg');
    case 'pdf:meta':
      return meta(ctx);
    default:
      throw new Error(`unsupported_action:${action}`);
  }
}

async function merge(ctx: RunCtx): Promise<JobResult> {
  const { file, group, onProgress, signal } = ctx;
  const files = group.length > 1 ? group : [file];
  if (files.length === 1) throw new Error('merge_needs_two');
  const out = await PDFDocument.create();
  let i = 0;
  for (const f of files) {
    throwIfAborted(signal);
    const src = await loadForEdit(f);
    const pages = await out.copyPages(src, src.getPageIndices());
    pages.forEach(p => out.addPage(p));
    i++;
    onProgress(i / (files.length + 1), 'merge');
  }
  out.setProducer('FileHop');
  out.setCreator('FileHop (processed in the browser)');
  onProgress(0.9, 'save');
  const bytes = await out.save();
  return {
    blob: new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' }),
    name: `${baseName(file.name)}-merged.pdf`,
    size: bytes.length,
    saving: 0,
    pages: out.getPageCount(),
    note: [{ key: 'note.files', vars: { n: files.length } }]
  };
}

/** The number of a page in a file name, with as many digits as the last page has, so the files sort in page order. */
const pageNo = (n: number, total: number) => String(n).padStart(Math.max(2, String(total).length), '0');

async function split(ctx: RunCtx): Promise<JobResult> {
  const { file, onProgress, signal } = ctx;
  const src = await loadForEdit(file);
  const total = src.getPageCount();
  const entries: Record<string, Uint8Array> = {};
  const stem = baseName(file.name);
  for (let i = 0; i < total; i++) {
    throwIfAborted(signal);
    const one = await PDFDocument.create();
    const [p] = await one.copyPages(src, [i]);
    one.addPage(p);
    one.setProducer('FileHop');
    dropHiddenPages(one);
    entries[`${stem}-p${pageNo(i + 1, total)}.pdf`] = await one.save();
    onProgress(0.05 + 0.85 * ((i + 1) / total), 'split');
  }
  const zipped = zipSync(entries, { level: 6 });
  return {
    blob: new Blob([zipped as unknown as BlobPart], { type: 'application/zip' }),
    name: `${stem}-pages.zip`,
    size: zipped.length,
    saving: 0,
    pages: total
  };
}

async function rotate(ctx: RunCtx): Promise<JobResult> {
  const { file, onProgress } = ctx;
  const doc = await loadForEdit(file);
  for (const page of doc.getPages()) {
    page.setRotation(degrees((page.getRotation().angle + 90) % 360));
  }
  doc.setProducer('FileHop');
  onProgress(0.8, 'save');
  const bytes = await doc.save();
  return {
    blob: new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' }),
    name: `${baseName(file.name)}-rotated.pdf`,
    size: bytes.length,
    saving: 0
  };
}

async function extract(ctx: RunCtx, spec: string): Promise<JobResult> {
  const { file, onProgress } = ctx;
  const src = await loadForEdit(file);
  const idx = parsePages(spec, src.getPageCount());
  const out = await PDFDocument.create();
  const pages = await out.copyPages(src, idx);
  pages.forEach(p => out.addPage(p));
  out.setProducer('FileHop');
  dropHiddenPages(out);
  onProgress(0.85, 'save');
  const bytes = await out.save();
  return {
    blob: new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' }),
    name: `${baseName(file.name)}-selection.pdf`,
    size: bytes.length,
    saving: 0,
    pages: idx.length
  };
}

/** A canvas for this page, at `scale` or as much smaller as this browser needs. */
function pageCanvas(page: PDFPageProxy, scale: number) {
  for (;;) {
    const viewport = page.getViewport({ scale });
    try {
      return { viewport, canvas: makeCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height)) };
    } catch (e) {
      if (scale < 0.1) throw e;
      scale /= 2;
    }
  }
}

async function rasterize(ctx: RunCtx, mime: string, ext: string): Promise<JobResult> {
  const { file, opts, onProgress, signal } = ctx;
  const { doc, task } = await openDoc(file, opts.password as string | undefined);
  const total = doc.numPages;
  const entries: Record<string, Uint8Array> = {};
  const stem = baseName(file.name);
  // A 2x scale keeps text crisp on retina without blowing memory on long documents. A page as large as a
  // poster may not fit on a canvas at that size, and is then drawn smaller.
  const scale = 2;
  let smallest = scale;

  for (let n = 1; n <= total; n++) {
    throwIfAborted(signal);
    const page = await doc.getPage(n);
    // pdf.js wants a real canvas element; in a worker we use OffscreenCanvas
    // where pdf.js supports it, else a detached <canvas> from the page.
    const { viewport, canvas } = pageCanvas(page, scale);
    smallest = Math.min(smallest, viewport.scale);
    const c2d = context2d(canvas);
    c2d.fillStyle = '#ffffff';
    c2d.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({
      canvas: canvas as HTMLCanvasElement,
      canvasContext: c2d as CanvasRenderingContext2D,
      viewport
    }).promise;
    page.cleanup();
    const blob = await encodeCanvas(canvas, mime, 92);
    entries[`${stem}-p${pageNo(n, total)}.${ext}`] = new Uint8Array(await blob.arrayBuffer());
    onProgress(0.05 + 0.9 * (n / total), 'render');
  }
  await task.destroy();
  const zipped = zipSync(entries, { level: 0 }); // images are already compressed
  return {
    blob: new Blob([zipped as unknown as BlobPart], { type: 'application/zip' }),
    name: `${stem}-${ext}.zip`,
    size: zipped.length,
    saving: 0,
    pages: total,
    note: [`${smallest}×`]
  };
}

async function meta(ctx: RunCtx): Promise<JobResult> {
  const { file, opts, onProgress } = ctx;
  const { doc, task } = await openDoc(file, opts.password as string | undefined);
  const info = await doc.getMetadata().catch(() => null);
  const pages: { page: number; width: number; height: number; chars: number }[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const [, , w, h] = page.view;
    pages.push({
      page: n,
      width: Math.round(w),
      height: Math.round(h),
      chars: 0
    });
    page.cleanup();
    onProgress(0.1 + 0.5 * (n / doc.numPages), 'read');
  }
  const md = info?.info as Record<string, unknown> | undefined;
  const out = {
    file: file.name,
    pages: doc.numPages,
    encrypted: !!md?.EncryptFilterName,
    metadata: md ?? {},
    pageSizes: pages.map(p => ({ page: p.page, width: p.width, height: p.height }))
  };
  await task.destroy();
  const json = new TextEncoder().encode(JSON.stringify(out, null, 2));
  return {
    blob: new Blob([json as unknown as BlobPart], { type: 'application/json' }),
    name: `${baseName(file.name)}-info.json`,
    size: json.length,
    saving: 0,
    pages: out.pages
  };
}
