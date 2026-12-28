/* What every pdf.js document here is opened with: the converter and the page pictures of "Pick pages".

   disableFontFace: pages are drawn on an OffscreenCanvas inside the conversion worker, where pdf.js cannot
   register a FontFace, so glyphs fell back to a font without them and every letter came out as an empty
   box. Now each glyph is drawn as a path from the font program itself, which works in a worker and in the
   page alike. A font that is named but not embedded is read from the bundled standard fonts (a system font
   cannot be drawn as paths, hence useSystemFonts: false).

   wasmUrl: the readers for JPEG 2000 and JBIG2 pictures and for colour profiles. Scanners and archives use
   those two formats a lot. Without this address pdf.js only logs a warning and leaves the picture out, and
   a scanned document became a row of empty pages.

   scripts/copy-pdfjs-assets.mjs puts these files next to the app. */
export const PDF_DATA = {
  disableFontFace: true,
  useSystemFonts: false,
  standardFontDataUrl: '/vendor/pdfjs/standard_fonts/',
  cMapUrl: '/vendor/pdfjs/cmaps/',
  cMapPacked: true,
  wasmUrl: '/vendor/pdfjs/wasm/',
  // said here because pdf.js would look at `document` to decide it, and a worker has none
  useWorkerFetch: true
} as const;
