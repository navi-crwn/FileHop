// Copies the data files pdf.js loads at run time into public/vendor/pdfjs/,
// from the installed pdfjs-dist, so they always match the library version:
//   standard_fonts/  the standard PDF fonts, for files that name a font without
//                    embedding it. Two sets, fetched only when such a file is
//                    drawn: the Foxit set of pdfjs-dist (BSD-3-Clause, PDFium)
//                    and Liberation Sans, which stands in for Helvetica and
//                    Arial. pdfjs-dist ships Liberation Sans 1.07, which is
//                    GPL-2.0 with a font exception, and FileHop carries no GPL
//                    code or data. So its four files are replaced, under the
//                    same names, by Liberation Sans 2.1.5 from web/fonts/,
//                    which is under the SIL Open Font License 1.1.
//   cmaps/           character maps for CJK text
//   wasm-<version>/  decoders for images in PDFs: JBIG2 and CCITT fax (PDFium,
//                    BSD-3-Clause), JPEG 2000 (OpenJPEG, BSD-2-Clause) and
//                    colour profiles (qcms, MIT). Not QuickJS, which runs a
//                    PDF's own scripts, and not the copies without WebAssembly.
// The worker beside that folder (public/vendor/pdf.worker.min.mjs, committed) is
// copied too: pdf.js refuses one of another version than its own.
// Runs before `vite dev` and `vite build`; the folder is not committed.
import { cpSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const src = dirname(require.resolve('pdfjs-dist/package.json'));
const dest = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'vendor', 'pdfjs');

const { version } = require('pdfjs-dist/package.json');

cpSync(join(src, 'build', 'pdf.worker.min.mjs'), join(dest, '..', 'pdf.worker.min.mjs'));
rmSync(dest, { recursive: true, force: true });
for (const dir of ['standard_fonts', 'cmaps', 'wasm']) {
  const from = join(src, dir);
  if (!existsSync(from)) {
    console.error(`pdfjs-dist has no ${dir}/ (looked in ${src})`);
    process.exit(1);
  }
  // the version in the address, because browsers keep these files for a year (see pdfdata.ts)
  cpSync(from, join(dest, dir === 'wasm' ? `wasm-${version}` : dir), {
    recursive: true,
    filter: p => !/Liberation|quickjs|nowasm/i.test(p.slice(from.length))
  });
}
const wanted = readdirSync(join(src, 'standard_fonts')).filter(f => /^Liberation.*\.ttf$/.test(f));
const liberation = join(dirname(fileURLToPath(import.meta.url)), '..', 'fonts', 'liberation-2.1.5');
for (const f of [...wanted, 'LICENSE_LIBERATION']) { // a name pdf.js adds later stops the build here
  cpSync(join(liberation, f), join(dest, 'standard_fonts', f));
}
console.log(`pdf.js data copied to ${dest}`);
