/* What every pdf.js document of FileHop is opened with (the converter in run/pdf.ts, the page pictures in
   thumbs.ts). The files are copied from pdfjs-dist by web/scripts/copy-pdfjs-assets.mjs and fetched only when
   a PDF needs them.

   disableFontFace: pages are drawn on an OffscreenCanvas inside the conversion worker, where pdf.js cannot
   register a FontFace, so glyphs fell back to a font without them and every letter came out as an empty
   box. Now each glyph is drawn as a path from the font program itself, which works in a worker and in the
   page alike. A font that is named but not embedded is read from the bundled standard fonts (a system font
   cannot be drawn as paths, hence useSystemFonts: false).

   useWorkerFetch must be said out loud. Left out, pdf.js looks at `document` to decide and, inside the
   conversion worker, where there is no document, fails to load every one of these files: text in a font the
   PDF does not carry was missing, and so were scanned pages. */
const PDF_DATA = {
  disableFontFace: true,
  useSystemFonts: false,
  standardFontDataUrl: '/vendor/pdfjs/standard_fonts/',
  cMapUrl: '/vendor/pdfjs/cmaps/',
  cMapPacked: true,
  useWorkerFetch: true
} as const;

/** Point pdf.js at its worker and give the options for getDocument. A browser keeps everything under /vendor/ for
    a year, and pdf.js refuses a worker of another version than its own: the version in the address makes an
    update of the library fetch the new worker and decoders. */
export function pdfSetup(lib: { version: string; GlobalWorkerOptions: { workerSrc: string } }) {
  lib.GlobalWorkerOptions.workerSrc = `/vendor/pdf.worker.min.mjs?v=${lib.version}`;
  /** wasm: decoders for fax (CCITT, JBIG2) and JPEG 2000 images, and colour profiles */
  return { ...PDF_DATA, wasmUrl: `/vendor/pdfjs/wasm-${lib.version}/` };
}
