/* What every pdf.js document of FileHop is opened with (the converter in run/pdf.ts, the page pictures in
   thumbs.ts). The files are copied from pdfjs-dist by web/scripts/copy-pdfjs-assets.mjs and fetched only when
   a PDF needs them.

   useWorkerFetch must be said out loud. Left out, pdf.js looks at `document` to decide and, inside the
   conversion worker, where there is no document, fails to load every one of these files: text in a font the
   PDF does not carry came from whatever the device had (or was missing), and so did scanned pages. */
export const PDF_DATA = {
  standardFontDataUrl: '/vendor/pdfjs/standard_fonts/',
  cMapUrl: '/vendor/pdfjs/cmaps/',
  cMapPacked: true,
  /** decoders for fax (CCITT, JBIG2) and JPEG 2000 images, and colour profiles */
  wasmUrl: '/vendor/pdfjs/wasm/',
  useWorkerFetch: true
} as const;
