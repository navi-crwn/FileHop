import { PDFDocument } from 'pdf-lib';
import type { Detection, JobResult, Note } from '../types';
import { baseName } from '../detect';
import { throwIfAborted, type RunCtx } from '../run';
import { decodeSvg, makeCanvas, context2d, encodeCanvas } from '../canvas';
import { decodeHeic, decodeJxl, decodeTiff, encodeJxl, encodeGif, type Pixels } from '../engines';
import { picturesIn, tiffPages } from '../frames';
import { findEmbeddedJpegs, jpegOrientation, tiffOrientation, orientationMatrix, webpOrientation } from '../raw';

/* Image work runs on canvas and createImageBitmap: the browser's own decoders,
   which is why JPEG/PNG/WebP/GIF/BMP and (where shipped) AVIF/JXL/HEIC all open
   without a megabyte of WebAssembly. Re-encoding through a canvas also drops
   EXIF/GPS, because a canvas has nowhere to keep it. */

interface Decoded {
  bitmap: ImageBitmap;
  width: number;
  height: number;
}

async function decode(file: File, det: Detection): Promise<Decoded> {
  // SVG has no bitmap decoder; it goes through <img>, in the page (see canvas.ts).
  if (det.mime === 'image/svg+xml') {
    return decodeSvg(file);
  }
  if (det.mime === 'image/x-raw') return decodeRaw(file);
  try {
    // browsers turn a JPEG or PNG upright by themselves, a WebP not
    const turned = det.mime === 'image/webp' ? webpOrientation(new Uint8Array(await file.arrayBuffer())) : 0;
    if (turned > 1) return upright(await createImageBitmap(file, { imageOrientation: 'none' }), turned);
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    return { bitmap, width: bitmap.width, height: bitmap.height };
  } catch (e) {
    // The browser's own decoder said no. HEIC (Chrome, Firefox, Edge) and JPEG XL
    // (everything but Safari) are read by a WebAssembly decoder instead.
    if (det.mime === 'image/heic') return fromPixels(await decodeHeic(new Uint8Array(await file.arrayBuffer())));
    if (det.mime === 'image/jxl') return fromPixels(await decodeJxl(new Uint8Array(await file.arrayBuffer())));
    if (det.mime === 'image/tiff') return fromPixels(await decodeTiff(new Uint8Array(await file.arrayBuffer())));
    throw new Error(`cannot_decode:${(e as Error).message}`);
  }
}

async function fromPixels(px: Pixels): Promise<Decoded> {
  const bitmap = await createImageBitmap(new ImageData(px.data as Uint8ClampedArray<ArrayBuffer>, px.width, px.height));
  return upright(bitmap, px.orientation ?? 1);
}

/** A camera RAW: the JPEG preview the camera stored, turned upright with the orientation it recorded. */
async function decodeRaw(file: File): Promise<Decoded> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const spans = findEmbeddedJpegs(bytes);
  if (spans.length === 0) throw new Error('raw_no_preview');
  const rawOrientation = tiffOrientation(bytes, 0);
  for (const sp of spans) {
    const jpeg = bytes.subarray(sp.offset, sp.offset + sp.length);
    try {
      const bitmap = await createImageBitmap(new Blob([jpeg], { type: 'image/jpeg' }), { imageOrientation: 'none' });
      // the preview's own orientation wins; most cameras leave it out and put it on the RAW instead
      const o = jpegOrientation(jpeg) || rawOrientation || 1;
      return upright(bitmap, o);
    } catch {
      /* this stream is not a picture a browser reads; try the next largest */
    }
  }
  throw new Error('raw_no_preview');
}

function upright(bitmap: ImageBitmap, o: number): Decoded {
  if (o === 1) return { bitmap, width: bitmap.width, height: bitmap.height };
  const { m, swap } = orientationMatrix(o, bitmap.width, bitmap.height);
  const w = swap ? bitmap.height : bitmap.width;
  const h = swap ? bitmap.width : bitmap.height;
  const canvas = makeCanvas(w, h);
  const ctx = context2d(canvas);
  ctx.transform(...m);
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close?.();
  const out = (canvas as OffscreenCanvas).transferToImageBitmap();
  return { bitmap: out, width: w, height: h };
}

/** Downscale to a maximum width, keeping the aspect ratio. */
function targetSize(w: number, h: number, maxW: number | undefined): [number, number] {
  if (!maxW || maxW <= 0 || w <= maxW) return [w, h];
  const s = maxW / w;
  return [Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s))];
}

/** Downscale in halving steps: one huge jump loses detail, several small ones do not. */
function drawTo(bitmap: ImageBitmap, w: number, h: number, background?: string): OffscreenCanvas | HTMLCanvasElement {
  let srcW = bitmap.width;
  let srcH = bitmap.height;
  let cur: ImageBitmap | HTMLCanvasElement | OffscreenCanvas = bitmap;

  while (srcW > w * 2 && srcH > h * 2) {
    const nw = Math.round(srcW / 2);
    const nh = Math.round(srcH / 2);
    const step = makeCanvas(nw, nh);
    const ctx = context2d(step);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(cur as CanvasImageSource, 0, 0, nw, nh);
    cur = step;
    srcW = nw;
    srcH = nh;
  }

  const canvas = makeCanvas(w, h);
  const ctx = context2d(canvas);
  ctx.imageSmoothingQuality = 'high';
  if (background) {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, w, h);
  }
  ctx.drawImage(cur as CanvasImageSource, 0, 0, w, h);
  return canvas;
}

const MIME: Record<string, string> = {
  webp: 'image/webp',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  png: 'image/png',
  avif: 'image/avif',
  gif: 'image/gif',
  jxl: 'image/jxl'
};

/** The longest side a format can store. A browser asked for more cuts the picture off without a word. */
const MAX_SIDE: Record<string, number> = { webp: 16383, jpeg: 65535, gif: 65535 };

export async function runImage(ctx: RunCtx): Promise<JobResult> {
  const { file, action, opts, onProgress, signal, det } = ctx;
  const target = action.slice('image:'.length);
  onProgress(0.05, 'decode');

  if (target === 'pdf') return imageToPdf(ctx);

  const mime = MIME[target];
  if (!mime) throw new Error(`unsupported_target:${target}`);

  const pictures = await picturesIn(file, det.mime);
  const { bitmap } = await decode(file, det);
  throwIfAborted(signal);
  onProgress(0.35, 'resize');

  const maxW = typeof opts.width === 'number' ? opts.width : undefined;
  const [w, h] = targetSize(bitmap.width, bitmap.height, maxW);
  if (Math.max(w, h) > (MAX_SIDE[target] ?? Infinity)) throw new Error('image_too_large');
  // JPEG cannot carry alpha: flatten onto white so a transparent PNG does not turn black
  const canvas = drawTo(bitmap, w, h, target === 'jpeg' ? '#ffffff' : undefined);
  throwIfAborted(signal);
  onProgress(0.65, 'encode');

  const quality = typeof opts.quality === 'number' ? opts.quality : 82;
  let blob: Blob;
  if (target === 'gif' || target === 'jxl') {
    // These two have no canvas encoder: read the pixels back and hand them to a WebAssembly one.
    const img = context2d(canvas).getImageData(0, 0, w, h);
    const px: Pixels = { data: img.data, width: w, height: h };
    const bytes = target === 'gif' ? await encodeGif(px) : await encodeJxl(px, quality);
    blob = new Blob([bytes as unknown as BlobPart], { type: mime });
  } else {
    blob = await encodeCanvas(canvas, mime, target === 'png' ? 100 : quality);
    // a browser that cannot write a format hands back a PNG: an error, not a PNG quietly named .avif
    if (blob.type !== mime) throw new Error(target === 'avif' ? 'avif_not_supported' : `encoder_missing:${mime}`);
  }
  bitmap.close?.();

  return {
    blob,
    name: `${baseName(file.name)}.${target === 'jpeg' ? 'jpg' : target}`,
    size: blob.size,
    saving: 0,
    note: [`${w}×${h}`, ...firstOnly(pictures)]
  };
}

const firstOnly = (n: number): Note[] => (n > 1 ? [{ key: 'note.first_only', vars: { n } }] : []);

async function imageToPdf(ctx: RunCtx): Promise<JobResult> {
  const { file, onProgress, signal, det } = ctx;
  const tiff = det.mime === 'image/tiff' ? new Uint8Array(await file.arrayBuffer()) : null;
  const pages = tiff ? tiffPages(tiff) : [];
  const pdf = await PDFDocument.create();
  let note: Note[];
  if (tiff && pages.length > 1) {
    // a scan of several sheets: every one of them, in their order
    for (const [i, page] of pages.entries()) {
      throwIfAborted(signal);
      onProgress(0.05 + (0.8 * i) / pages.length, 'encode');
      await addPicture(pdf, (await fromPixels(await decodeTiff(tiff, page))).bitmap, false);
    }
    note = [{ key: 'job.pages', vars: { n: pages.length } }];
  } else {
    const { bitmap } = await decode(file, det);
    throwIfAborted(signal);
    onProgress(0.4, 'encode');
    note = [await addPicture(pdf, bitmap, det.mime === 'image/png'), ...firstOnly(await picturesIn(file, det.mime))];
  }
  pdf.setProducer('FileHop');
  pdf.setCreator('FileHop (processed in the browser)');
  onProgress(0.85, 'save');
  const out = await pdf.save();
  return {
    blob: new Blob([out as unknown as BlobPart], { type: 'application/pdf' }),
    name: `${baseName(file.name)}.pdf`,
    size: out.length,
    saving: 0,
    note
  };
}

/** One more page with the picture on it. Returns the size the picture has there, in pixels. */
async function addPicture(pdf: PDFDocument, bitmap: ImageBitmap, png: boolean): Promise<string> {
  // The picture always goes through the canvas, never the file's own bytes: a JPEG put in the PDF as it is
  // keeps its GPS position, camera and thumbnail. The way up that a phone notes in the same place is applied
  // first (decode asks for it), so the picture stands upright and the note can go with the rest.
  // PNG stays PNG, so sharp edges and transparency survive; everything else becomes a JPEG.
  if (bitmap.width === 0) throw new Error('empty_image');
  let shrink = 1;
  let canvas: ReturnType<typeof drawTo> | undefined;
  while (!canvas) {
    try {
      canvas = drawTo(bitmap, Math.max(1, Math.round(bitmap.width * shrink)), Math.max(1, Math.round(bitmap.height * shrink)), png ? undefined : '#ffffff');
    } catch (e) {
      // more pixels than this browser can draw (older iPhones stop at 16 megapixels): a little smaller is
      // still far more than an A4 page can show
      if (shrink < 0.05) throw e;
      shrink *= 0.8;
    }
  }
  const mime = png ? 'image/png' : 'image/jpeg';
  const blob = await encodeCanvas(canvas, mime, 92);
  if (blob.type !== mime) throw new Error(`encoder_missing:${mime}`);
  bitmap.close?.();
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const img = png ? await pdf.embedPng(bytes) : await pdf.embedJpg(bytes);
  // one page, image fitted to A4 with a 24pt margin, portrait or landscape by aspect
  const A4 = { w: 595.28, h: 841.89 };
  const landscape = img.width > img.height;
  const pageW = landscape ? A4.h : A4.w;
  const pageH = landscape ? A4.w : A4.h;
  const margin = 24;
  const scale = Math.min((pageW - margin * 2) / img.width, (pageH - margin * 2) / img.height);
  const w = img.width * scale;
  const h = img.height * scale;
  const page = pdf.addPage([pageW, pageH]);
  page.drawImage(img, { x: (pageW - w) / 2, y: (pageH - h) / 2, width: w, height: h });
  return `${canvas.width}×${canvas.height}`;
}
