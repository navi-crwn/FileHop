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
export const PDF_DATA = {
  disableFontFace: true,
  useSystemFonts: false,
  standardFontDataUrl: '/vendor/pdfjs/standard_fonts/',
  cMapUrl: '/vendor/pdfjs/cmaps/',
  cMapPacked: true,
  /** decoders for fax (CCITT, JBIG2) and JPEG 2000 images, and colour profiles */
  wasmUrl: '/vendor/pdfjs/wasm/',
  useWorkerFetch: true
} as const;
