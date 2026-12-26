/* Small pictures of a PDF's pages for "Pick pages", drawn in this tab with pdf.js (the same copy the
   converter uses, from this origin). Nothing is uploaded. Only the first MAX_THUMBS pages get a picture,
   so a long document cannot fill the memory; the page-range box still reaches every page. */

export const MAX_THUMBS = 60;
const WIDTH = 160; // pixels drawn (shown at about 80 CSS pixels, sharp on a phone screen)

export interface ThumbSet {
  /** pages in the document */
  total: number;
  /** blob: addresses of the pictures, page 1 first; revoke them with dropThumbs */
  urls: string[];
}

export async function pdfThumbs(file: File, signal: AbortSignal, onPage?: (set: ThumbSet) => void): Promise<ThumbSet> {
  const lib = await import('pdfjs-dist');
  lib.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.min.mjs';
  const task = lib.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    disableFontFace: true,
    useSystemFonts: false,
    standardFontDataUrl: '/vendor/pdfjs/standard_fonts/',
    cMapUrl: '/vendor/pdfjs/cmaps/',
    cMapPacked: true
  });
  const set: ThumbSet = { total: 0, urls: [] };
  try {
    const doc = await task.promise;
    set.total = doc.numPages;
    for (let n = 1; n <= Math.min(doc.numPages, MAX_THUMBS); n++) {
      if (signal.aborted) break;
      const page = await doc.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: WIDTH / base.width });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const c2d = canvas.getContext('2d');
      if (!c2d) break;
      c2d.fillStyle = '#ffffff';
      c2d.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvas, canvasContext: c2d, viewport }).promise;
      page.cleanup();
      const blob = await new Promise<Blob | null>(res => canvas.toBlob(res, 'image/png'));
      if (!blob) break;
      set.urls.push(URL.createObjectURL(blob));
      onPage?.({ total: set.total, urls: [...set.urls] });
    }
  } finally {
    await task.destroy();
  }
  if (signal.aborted) {
    dropThumbs(set);
    return { total: set.total, urls: [] };
  }
  return set;
}

export function dropThumbs(set: ThumbSet | null): void {
  for (const u of set?.urls ?? []) URL.revokeObjectURL(u);
}
