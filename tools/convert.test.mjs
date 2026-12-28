// What the converters hand out, end to end without a browser: the real modules under web/src/lib/core/run,
// fed files built here. The canvas is a stand-in; everything else (pdf-lib, fflate, Papa Parse) is real.
// Run with: node tools/convert.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { gzipSync, gunzipSync as nodeGunzip, inflateSync } from 'node:zlib';
import { unzipSync, zipSync, strToU8, strFromU8 } from 'fflate';
import { PDFDocument, PDFName, PDFRawStream, StandardFonts } from 'pdf-lib';

const require = createRequire(import.meta.url);
const ts = require('typescript');
// inside the repository, so the transpiled modules find their libraries in node_modules
const here = new URL('.', import.meta.url).pathname;
const dir = mkdtempSync(join(here, '.convert-test-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));

for (const rel of ['raw', 'features', 'actions', 'detect', 'decode', 'frames', 'zip', 'limits', 'pages', 'canvas', 'pdfdata', 'errors', 'run/data', 'run/html', 'run/text', 'run/archive', 'run/pdf', 'run/image']) {
  const src = readFileSync(join(here, '../web/src/lib/core', `${rel}.ts`), 'utf8');
  const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  writeFileSync(join(dir, rel.replace('run/', '') + '.mjs'), js.replace(/from '\.\.?\/(\w+)'/g, "from './$1.mjs'"));
}
writeFileSync(join(dir, 'run.mjs'), `export function throwIfAborted(s) { if (s.aborted) throw new Error('canceled'); }
export const canceledError = () => new Error('canceled');`);
writeFileSync(join(dir, 'engines.mjs'), ['decodeHeic', 'decodeJxl', 'encodeJxl', 'encodeGif'].map(n => `export const ${n} = () => { throw new Error('no ${n} here'); };`).join('\n')
  + `\nexport const decodeTiff = async (bytes, page = 0) => ({ data: new Uint8ClampedArray(4 * (page + 1)), width: page + 1, height: 1 });`);

const load = name => import(pathToFileURL(join(dir, `${name}.mjs`)).href);
const [detect, actions, errors, zip, data, text, archive, pdf, image, canvas] =
  await Promise.all(['detect', 'actions', 'errors', 'zip', 'data', 'text', 'archive', 'pdf', 'image', 'canvas'].map(load));

const RUN = { data: data.runData, text: text.runText, archive: archive.runArchive, pdf: pdf.runPdf, image: image.runImage };
async function convert(content, name, action, { opts = {}, group } = {}) {
  const file = new File([content], name);
  const det = await detect.detectFile(file);
  const res = await RUN[action.split(':')[0]]({
    file, group: group ?? [file], det, action, opts, onProgress() {}, signal: new AbortController().signal
  });
  return { det, res, bytes: new Uint8Array(await res.blob.arrayBuffer()), text: await res.blob.text() };
}
const fixture = name => readFileSync(join(here, name));

/* ---- pictures ---- */

/** the sample photo with an EXIF block: "turn me 90 degrees", a camera name and a GPS position */
function photoWithGps() {
  const tag = (id, type, count, value) => { const b = Buffer.alloc(12); b.writeUInt16LE(id, 0); b.writeUInt16LE(type, 2); b.writeUInt32LE(count, 4); b.writeUInt32LE(value, 8); return b; };
  const u16 = n => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
  const make = Buffer.from('SECRET-CAMERA\0\0\0');
  const makeAt = 8 + 2 + 3 * 12 + 4;
  const gpsAt = makeAt + make.length;
  const tiff = Buffer.concat([Buffer.from('II*\0\x08\0\0\0', 'latin1'),
    u16(3), tag(0x010f, 2, make.length, makeAt), tag(0x0112, 3, 1, 6), tag(0x8825, 4, 1, gpsAt), Buffer.alloc(4), make,
    u16(1), tag(0x001d, 2, 4, Buffer.from('GPS\0').readUInt32LE()), Buffer.alloc(4)]);
  const app1 = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const head = Buffer.from([0xff, 0xe1, 0, 0]);
  head.writeUInt16BE(app1.length + 2, 2);
  const jpg = fixture('fixtures-sample.jpg');
  return Buffer.concat([jpg.subarray(0, 2), head, app1, jpg.subarray(2)]);
}

/** a browser's canvas, as far as image.ts needs one: it decodes nothing and always "encodes" the plain sample */
function fakeCanvas({ limit = Infinity, w = 220, h = 320 } = {}) {
  const drawn = [];
  globalThis.createImageBitmap = async (file, o) => { drawn.push(o); return { width: w, height: h, close() {} }; };
  globalThis.OffscreenCanvas = class {
    constructor(cw, ch) { this.width = cw; this.height = ch; }
    getContext() {
      const over = this.width * this.height > limit;
      return { fillRect() {}, clearRect() {}, drawImage() {}, transform() {}, getImageData: () => ({ data: [0, 0, 0, over ? 0 : 255] }) };
    }
    transferToImageBitmap() { return { width: this.width, height: this.height, close() {} }; }
    async convertToBlob({ type }) {
      return type === 'image/jpeg' ? new Blob([fixture('fixtures-sample.jpg')], { type }) : new Blob([PNG], { type: 'image/png' });
    }
  };
  return drawn;
}
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

test('a JPEG becomes a PDF without its location, camera and other hidden info', async () => {
  const drawn = fakeCanvas();
  const photo = photoWithGps();
  assert.ok(photo.includes('SECRET-CAMERA') && photo.includes('Exif'), 'the photo really carries it');
  const { bytes } = await convert(photo, 'photo.jpg', 'image:pdf');
  const doc = await PDFDocument.load(bytes);
  const streams = doc.context.enumerateIndirectObjects().map(([, o]) => o).filter(o => o instanceof PDFRawStream);
  assert.ok(streams.some(s => s.dict.get(PDFName.of('Filter')) === PDFName.of('DCTDecode')), 'the picture is in the PDF');
  for (const s of streams) {
    const raw = Buffer.from(s.getContents());
    assert.ok(!raw.includes('SECRET-CAMERA') && !raw.includes('Exif'), 'and nothing of its EXIF block is');
  }
  assert.deepEqual(drawn[0], { imageOrientation: 'from-image' }, 'the way up is applied before the EXIF block goes');
  assert.equal(doc.getPage(0).getRotation().angle, 0, 'and not a second time by turning the page');
});

test('what is inside decides how a picture goes into the PDF, not its name', async () => {
  fakeCanvas();
  assert.equal((await convert(photoWithGps(), 'really-a-jpeg.png', 'image:pdf')).res.name, 'really-a-jpeg.pdf');
  assert.equal((await convert(PNG, 'really-a-png.jpg', 'image:pdf')).res.name, 'really-a-png.pdf');
});

test('a canvas past the limit of the browser is an error, never an empty picture', async () => {
  fakeCanvas({ limit: 16_777_216, w: 6000, h: 4000 });
  assert.throws(() => canvas.makeCanvas(6000, 4000), /image_too_large/);
  assert.doesNotThrow(() => canvas.makeCanvas(4000, 3000));
  await assert.rejects(convert(photoWithGps(), 'big.jpg', 'image:jpeg'), /image_too_large/);
  assert.equal((await convert(photoWithGps(), 'big.jpg', 'image:pdf')).res.note[0], '4800×3200', 'a PDF page gets a smaller picture');
  fakeCanvas({ w: 17000, h: 400 });
  await assert.rejects(convert(photoWithGps(), 'wide.jpg', 'image:webp'), /image_too_large/, 'WebP would be cut at 16383 pixels');
  assert.equal((await convert(photoWithGps(), 'wide.jpg', 'image:jpeg')).res.name, 'wide.jpg');
});

test('AVIF is written by the browser that can, and a PNG in its place is an error', async () => {
  fakeCanvas();
  await assert.rejects(convert(PNG, 'a.png', 'image:avif'), /avif_not_supported/);
  globalThis.OffscreenCanvas.prototype.convertToBlob = async ({ type }) => new Blob(['avif'], { type });
  assert.equal((await convert(PNG, 'a.png', 'image:avif')).res.name, 'a.avif');
});

/** a TIFF of pages without pixels; kind 1 marks a small copy, 4 a mask */
function tiffOf(kinds, le = true) {
  const b = Buffer.alloc(8 + kinds.length * 30);
  const u16 = (v, p) => (le ? b.writeUInt16LE(v, p) : b.writeUInt16BE(v, p));
  const u32 = (v, p) => (le ? b.writeUInt32LE(v, p) : b.writeUInt32BE(v, p));
  b.write(le ? 'II' : 'MM'); u16(42, 2); u32(8, 4);
  kinds.forEach((kind, i) => {
    const p = 8 + i * 30;
    u16(2, p); u16(254, p + 2); u16(4, p + 4); u32(1, p + 6); u32(kind, p + 10);
    u16(256, p + 14); u16(3, p + 16); u32(1, p + 18); u16(100, p + 22);
    u32(i + 1 < kinds.length ? p + 30 : 0, p + 26);
  });
  return b;
}

test('a TIFF of several pages becomes a PDF with all of them, and any other target says that it kept one', async () => {
  fakeCanvas();
  globalThis.ImageData = class { constructor(data, width, height) { Object.assign(this, { data, width, height }); } };
  const sizes = [];
  const plain = globalThis.createImageBitmap;
  globalThis.createImageBitmap = async (x, o) => {
    if (x instanceof File) throw new Error('no TIFF in this browser');
    if (x.width) sizes.push(x.width);
    return plain(x, o);
  };
  for (const le of [true, false]) {
    sizes.length = 0;
    const scan = tiffOf([0, 1, 0, 2, 4], le); // page, its small copy, page, page, a mask
    const { res, bytes } = await convert(scan, 'scan.tif', 'image:pdf');
    assert.equal((await PDFDocument.load(bytes)).getPageCount(), 3);
    assert.deepEqual(sizes, [1, 3, 4], 'the pages in their order, without the copy and the mask');
    assert.deepEqual(res.note, [{ key: 'job.pages', vars: { n: 3 } }]);
    assert.deepEqual((await convert(scan, 'scan.tif', 'image:png')).res.note.slice(1), [{ key: 'note.first_only', vars: { n: 3 } }]);
  }
  for (const action of ['image:pdf', 'image:png']) assert.equal((await convert(tiffOf([0, 1]), 'one.tif', action)).res.note.length, 1, 'one page needs no note');
});

test('an animation says that only its first picture was converted', async () => {
  fakeCanvas();
  const chunk = (type, data, big) => { const h = Buffer.alloc(4); big ? h.writeUInt32BE(data.length) : h.writeUInt32LE(data.length); return big ? Buffer.concat([h, Buffer.from(type), data, Buffer.alloc(4)]) : Buffer.concat([Buffer.from(type), h, data, Buffer.alloc(data.length % 2)]); };
  const frame = Buffer.from('2c00000000010001000002024401' + '00', 'hex');
  const gif = n => Buffer.concat([Buffer.from('GIF89a'), Buffer.from('01000100800000' + '000000ffffff', 'hex'), Buffer.from('21f9040000000000', 'hex'), ...Array(n).fill(frame), Buffer.from(';')]);
  const webp = n => { const body = Buffer.concat([Buffer.from('WEBP'), chunk('VP8X', Buffer.alloc(10)), ...Array(n).fill(chunk('ANMF', Buffer.alloc(17)))]); return chunk('RIFF', body); };
  const png = n => { const actl = Buffer.alloc(8); actl.writeUInt32BE(n); return Buffer.concat([PNG.subarray(0, 33), chunk('acTL', actl, true), PNG.subarray(33)]); };
  const avif = n => { const count = Buffer.alloc(4); count.writeUInt32BE(n); return Buffer.concat([Buffer.from('00000018', 'hex'), Buffer.from('ftypavis'), Buffer.from('00000000', 'hex'), Buffer.from('avismif1'), Buffer.from('00000014', 'hex'), Buffer.from('stsz'), Buffer.alloc(8), count]); };
  for (const [make, name] of [[gif, 'a.gif'], [webp, 'a.webp'], [png, 'a.png'], [avif, 'a.avif']]) {
    for (const action of ['image:jpeg', 'image:pdf']) {
      assert.deepEqual((await convert(make(5), name, action)).res.note.slice(1), [{ key: 'note.first_only', vars: { n: 5 } }], `${name} ${action}`);
      assert.equal((await convert(make(1), name, action)).res.note.length, 1, `${name} ${action}, one picture`);
    }
  }
  assert.equal((await convert(PNG, 'b.png', 'image:jpeg')).res.note.length, 1);
});

/* ---- PDF ---- */

test('a protected PDF is refused by everything that changes a PDF, and named in a merge', async () => {
  const plain = await (async () => { const d = await PDFDocument.create(); d.addPage(); return d.save(); })();
  for (const name of ['fixtures-protected.pdf', 'fixtures-locked.pdf']) {
    for (const action of ['pdf:split', 'pdf:rotate', 'pdf:extract']) {
      const err = await convert(fixture(name), name, action).then(() => assert.fail(`${action} of ${name} said Done`), e => e);
      assert.equal(errors.errorInfo(err.message, 'pdf', name).key, 'err.pdf_encrypted', `${action} ${name}`);
    }
    const group = [new File([plain], 'plain.pdf'), new File([fixture(name)], name)];
    const err = await convert(plain, 'plain.pdf', 'pdf:merge', { group }).then(() => assert.fail('merged'), e => e);
    assert.deepEqual(errors.errorInfo(err.message, 'pdf', 'plain.pdf'), { key: 'err.pdf_encrypted_in', detail: '', vars: { name } });
  }
});

test('reading a protected PDF asks for its password, and says when it is wrong', async () => {
  // the browser build of pdf.js needs a page; the build it ships for Node has the same engine
  const src = readFileSync(join(dir, 'pdf.mjs'), 'utf8');
  writeFileSync(join(dir, 'pdf-node.mjs'), src
    .replace("import('pdfjs-dist')", "import('pdfjs-dist/legacy/build/pdf.mjs')")
    .replace('...pdfSetup(lib),', 'verbosity: 0,'));
  const { runPdf } = await load('pdf-node');
  const info = async (name, opts = {}) => {
    const file = new File([fixture(name)], name);
    const res = await runPdf({ file, group: [file], det: await detect.detectFile(file), action: 'pdf:meta', opts, onProgress() {}, signal: new AbortController().signal });
    return JSON.parse(await res.blob.text());
  };
  await assert.rejects(info('fixtures-protected.pdf'), /^Error: pdf_password$/);
  await assert.rejects(info('fixtures-protected.pdf', { password: 'nope' }), /^Error: pdf_password_wrong$/);
  const opened = await info('fixtures-protected.pdf', { password: 'filehop' });
  assert.equal(opened.pages, 3);
  assert.equal(opened.encrypted, true);
  assert.equal((await info('fixtures-locked.pdf')).encrypted, true, 'locked against editing is protected too');
  assert.equal((await info('fixtures-scan.pdf')).encrypted, false);
});

/** every byte a PDF holds, its compressed streams opened */
async function insideOf(bytes) {
  const doc = await PDFDocument.load(bytes);
  const parts = [];
  for (const [, o] of doc.context.enumerateIndirectObjects()) {
    parts.push(o instanceof PDFRawStream ? o.dict.toString() : o.toString());
    if (o instanceof PDFRawStream) {
      const raw = Buffer.from(o.getContents());
      try { parts.push(inflateSync(raw).toString('latin1')); } catch { parts.push(raw.toString('latin1')); }
    }
  }
  const all = parts.join('\n');
  // text in a content stream and in a field is written in hex
  return all + all.replace(/<((?:[0-9A-Fa-f]{2})+)>/g, (_, h) => Buffer.from(h, 'hex').toString('latin1').replace(/\0/g, ''));
}

test('Pick pages and Split leave no other page hidden in the file', async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const [one, two, three] = ['Contents', 'SECRET-TWO', 'SECRET-THREE'].map(t => { const p = doc.addPage([300, 200]); p.drawText(t, { x: 20, y: 100, size: 14, font }); return p; });
  // a form with one field on each page
  const form = doc.getForm();
  [one, two, three].forEach((p, i) => { const f = form.createTextField(`form.field${i}`); f.setText(`VALUE-${i + 1}`); f.addToPage(p, { x: 20, y: 20, width: 100, height: 20 }); });
  // a link to page 3, as in a table of contents
  one.node.Annots().push(doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [20, 90, 120, 120], Dest: [three.ref, 'Fit'] })));
  const src = await doc.save({ useObjectStreams: false });

  const picked = await convert(src, 'doc.pdf', 'pdf:extract', { opts: { pages: '1' } });
  const files = unzipSync((await convert(src, 'doc.pdf', 'pdf:split')).bytes);
  const pages = Object.keys(files).sort();
  assert.equal(pages.length, 3);
  for (const bytes of [picked.bytes, files[pages[0]]]) {
    assert.equal((await PDFDocument.load(bytes)).getPageCount(), 1);
    const inside = await insideOf(bytes);
    assert.ok(inside.includes('Contents') && inside.includes('VALUE-1'), 'the page itself is whole');
    assert.ok(!/SECRET|VALUE-[23]/.test(inside), 'nothing of the other pages came along');
  }
  assert.ok((await insideOf(files[pages[2]])).includes('SECRET-THREE'));
});

test('pdf.js gets its worker and the decoders for scanned pages, both of its own version', async () => {
  const lib = { version: require('pdfjs-dist/package.json').version, GlobalWorkerOptions: {} };
  const opts = (await load('pdfdata')).pdfSetup(lib);
  // the browser keeps /vendor/ for a year: without the version an update would meet the old files
  assert.equal(lib.GlobalWorkerOptions.workerSrc, `/vendor/pdf.worker.min.mjs?v=${lib.version}`);
  assert.equal(opts.wasmUrl, `/vendor/pdfjs/wasm-${lib.version}/`);
  assert.ok(opts.useWorkerFetch && opts.disableFontFace);
  assert.ok(readFileSync(join(here, '../web/public/vendor/pdf.worker.min.mjs')).equals(readFileSync(join(here, '../node_modules/pdfjs-dist/build/pdf.worker.min.mjs'))), 'the committed worker is the installed one');
  for (const user of ['run/pdf.ts', 'thumbs.ts']) assert.match(readFileSync(join(here, '../web/src/lib/core', user), 'utf8'), /\.\.\.pdfSetup\(lib\)/, user);
  assert.match(readFileSync(join(here, '../web/scripts/copy-pdfjs-assets.mjs'), 'utf8'), /\['standard_fonts', 'cmaps', 'wasm'\]/);
  for (const f of ['openjpeg.wasm', 'jbig2.wasm', 'qcms_bg.wasm']) assert.ok(existsSync(join(here, '../node_modules/pdfjs-dist/wasm', f)), f);
});

/* ---- tables ---- */

test('negative numbers and phone numbers stay as they are in CSV and TSV; formulas are still made harmless', async () => {
  const cells = ['-50000', '+62812', '+62 812-3456-7890', '-3.5%', '-1.2e-7', '-', '-$5', '-1,234.50'];
  const risky = ['=1+1', '+cmd|x', '@SUM(A1)', '-A1', '-1+SUM(A1)', '=HYPERLINK("http://example.test")', '-2+3', '+1\n=2'];
  const json = JSON.stringify([...cells, ...risky, -7].map(v => ({ v })));
  for (const [action, delimiter] of [['data:csv', ','], ['data:tsv', '\t']]) {
    const { text: out } = await convert(json, 'n.json', action);
    const rows = require('papaparse').parse(out.trimEnd(), { delimiter }).data.slice(1).map(r => r[0]);
    assert.deepEqual(rows, [...cells, ...risky.map(r => `'${r}`), '-7'], action);
  }
  // and there and back again changes nothing
  const back = JSON.parse((await convert('amount,phone\n-50000,+62812\n', 'a.csv', 'data:json')).text);
  assert.deepEqual(back, [{ amount: -50000, phone: '+62812' }]);
});

test('a table conversion loses no cell, row or digit, or it says so', async () => {
  const json = async (body, name) => JSON.parse((await convert(body, name, 'data:json')).text);
  const csv = async (body, name) => (await convert(body, name, 'data:csv')).text;
  // a row longer than the first one
  assert.deepEqual(await json('a,b\n1,2,3\n', 'a.csv'), [{ a: 1, b: 2, column_3: 3 }]);
  // a quote that never closes used to swallow the rest of the file: "Done, 1 rows"
  await assert.rejects(convert('a,b\n1,"open\n2,3\n4,5\n', 'a.csv', 'data:json'), /csv_parse/);
  assert.equal((await json('a,b\n1,"5"" pipe"\n', 'a.csv'))[0].b, '5" pipe');
  // rows of different kinds
  assert.equal(await csv('[[1,2],{"x":1}]', 'a.json'), 'value\n"[1,2]"\n"{""x"":1}"\n');
  assert.equal(await csv('[{"x":1},5]', 'a.json'), 'value\n"{""x"":1}"\n5\n');
  assert.equal(await csv('[{"x":1},{"y":2}]', 'a.json'), 'x,y\n1,\n,2\n');
  // IDs longer than a number can hold, and nothing inside a text touched
  const id = '12345678901234567890';
  const rows = `[{"id":${id},"t":"\\"${id}","n":-1.5,"s":9007199254740991}]`;
  assert.equal(await csv(rows, 'a.json'), `id,t,n,s\n${id},"""${id}",-1.5,9007199254740991\n`);
  assert.deepEqual(await json(`- id: ${id}\n  n: 7\n  d: 1.5\n`, 'a.yaml'), [{ id, n: 7, d: 1.5 }]);
  // a column with an awkward name
  assert.match((await convert('__proto__,b\n1,2\n', 'a.csv', 'data:json')).text, /"__proto__": 1/);
});

test('YAML written for a YAML 1.1 reader too: words and times that look like something else get quotes', async () => {
  const yaml = async body => (await convert(body, 'a.csv', 'data:yaml')).text;
  assert.equal(await yaml('country,open,at,note\nNO,yes,12:30,on\nSE,off,08:05,=\n'),
    '- country: "NO"\n  open: "yes"\n  at: "12:30"\n  note: "on"\n- country: SE\n  open: "off"\n  at: "08:05"\n  note: "="\n');
  // a key as well, and what was a number or a yes/no value stays one
  assert.equal((await convert('{"no":1,"b":true,"c":"2024-01-05","d":"x\\ty"}', 'a.json', 'data:yaml')).text, '"no": 1\nb: true\nc: "2024-01-05"\nd: "x\\ty"\n');
});

test('YAML with merge keys, several documents or a mistake', async () => {
  const json = async body => JSON.parse((await convert(body, 'a.yaml', 'data:json')).text);
  assert.deepEqual(await json('base: &b\n  image: app\n  port: 80\nweb:\n  <<: *b\n  port: 81\n'), { base: { image: 'app', port: 80 }, web: { image: 'app', port: 81 } });
  assert.deepEqual(await json('---\nkind: Service\n---\nkind: Deployment\nid: 12345678901234567890\n---\n'), [{ kind: 'Service' }, { kind: 'Deployment', id: '12345678901234567890' }]);
  assert.deepEqual(await json('---\nkind: Service\n'), { kind: 'Service' });
  await assert.rejects(json('a: 1\n---\nb: [1, 2\n'), /^Error: yaml_parse:/);
  // aliases that grow without end are stopped
  await assert.rejects(json('a: &a [x,x,x,x,x,x,x,x,x]\nb: &b [*a,*a,*a,*a,*a,*a,*a,*a,*a]\nc: &c [*b,*b,*b,*b,*b,*b,*b,*b,*b]\nd: [*c,*c,*c,*c,*c,*c,*c,*c,*c]\n'), /yaml_parse/);
});

test('JSON over 4 KB is JSON, by its content or by its name', async () => {
  const rows = Array.from({ length: 400 }, (_, i) => ({ id: i, name: `Person "${i}" \\ {x}`, ok: i % 2 === 0, none: null, n: -1.5e3 }));
  const big = JSON.stringify(rows, null, 1);
  assert.ok(big.length > 4096);
  for (const name of ['big.json', 'big.txt', 'big', 'big.geojson']) {
    const { det, res } = await convert(big, name, 'data:csv');
    assert.equal(det.label, 'JSON', name);
    assert.deepEqual(res.note, [{ key: 'note.table', vars: { rows: 400, cols: 5 } }]);
  }
  // the 4 KB may end anywhere: in a string, a number, a word, right after a comma
  for (let cut = 4000; cut < 4100; cut++) assert.ok(detect.startsAsJson(big.slice(0, cut), false), `cut at ${cut}`);
  // things that only begin like JSON
  for (const s of ['[link](http://example.test) ', '{ color: red; }\n', '[section]\nkey = 1\n', '{"a":1}\n{"a":2}\n', '[1, 2] and then prose ']) {
    assert.equal(detect.startsAsJson(s.repeat(400).slice(0, 4096), false), false, s);
  }
  // a broken .json is still a .json, and the card then says what is wrong
  await assert.rejects(convert('{"a": ', 'broken.json', 'data:csv'), /json_parse/);
});

test('a line like "Note:" does not turn a Markdown, HTML, text or CSV file into YAML', async () => {
  const label = async (body, name) => (await detect.detectFile(new File([body], name))).label;
  assert.equal(await label('# Title\n\nNote:\nsome text\n', 'a.md'), 'Markdown');
  assert.equal(await label('<p>\nhello:\n</p>', 'a.html'), 'HTML');
  assert.equal(await label('Dear all,\nremember:\n- milk\n', 'a.txt'), 'Text');
  assert.equal(await label('name: x,b\n1,2\n', 'a.csv'), 'CSV');
  assert.equal(await label('name: Ada\ncity: London\n', 'a.yaml'), 'YAML');
  assert.equal(await label('name: Ada\ncity: London\n', 'config'), 'YAML');
});

test('a text that starts with the letters of a picture, sound or font signature stays a text', async () => {
  const label = async (body, name) => (await detect.detectFile(new File([body], name))).label;
  assert.equal(await label('BMI,name\n21.5,Ada\n', 'health.csv'), 'CSV');
  assert.equal(await label('BMW;OTTO\n1;2\n', 'cars.csv'), 'CSV');
  assert.equal(await label('OTTO GmbH\n', 'a.txt'), 'Text');
  assert.equal(await label('ID3 tags\n', 'a.md'), 'Markdown');
  assert.equal(await label('OggS and fLaC\n', 'a.txt'), 'Text');
  // the real ones, also under a wrong name
  const bmp = Buffer.alloc(58); bmp.write('BM'); bmp.writeUInt32LE(58, 2); bmp.writeUInt32LE(54, 10); bmp.writeUInt32LE(40, 14);
  assert.equal(await label(bmp, 'a.csv'), 'BMP');
  assert.equal(await label(Buffer.concat([Buffer.from('ID3\x03\0\0\0\0\x0f\x76', 'latin1'), Buffer.alloc(40)]), 'a.txt'), 'MP3');
  assert.equal(await label(Buffer.from([0xff, 0xfb, 0x90, 0x64, 1, 2, 3, 4]), 'a.mp3'), 'MP3');
  assert.equal(await label(Buffer.concat([Buffer.from('OTTO\0\x0b\0\x80', 'latin1'), Buffer.alloc(20, 1)]), 'a'), 'OTF');
  assert.equal(await label(Buffer.concat([Buffer.from('wOF2\0\x01\0\0', 'latin1'), Buffer.alloc(20, 1)]), 'a'), 'WOFF2');
  assert.equal(await label(Buffer.concat([Buffer.from('OggS\0\x02', 'latin1'), Buffer.alloc(20, 1)]), 'a'), 'OGG');
  assert.equal(await label(Buffer.concat([Buffer.from('fLaC\0\0\0\x22', 'latin1'), Buffer.alloc(20, 1)]), 'a'), 'FLAC');
});

test('an Excel workbook with a password says so', async () => {
  const cfb = new Uint8Array(2048);
  cfb.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  assert.equal((await detect.detectFile(new File([cfb], 'secret.xlsx'))).category, 'data', 'so the card offers what explains it');
  const err = await convert(cfb, 'secret.xlsx', 'data:csv').then(() => assert.fail('converted'), e => e);
  assert.equal(errors.errorInfo(err.message, 'data', 'secret.xlsx').key, 'err.xlsx_read');
});

/* ---- text ---- */

test('HTML to Markdown keeps code samples, tables and lists', async () => {
  const md = async html => (await convert(html, 'a.html', 'text:md')).text;
  assert.equal(await md('<pre><code class="x">if <b>a</b>:\n    b = 1 &lt; 2\n\n\n    return</code></pre>'), '```\nif a:\n    b = 1 < 2\n\n\n    return\n```\n');
  assert.equal(await md('<p>one\ntwo <code>x  y</code> and <code>&lt;div&gt;</code> &amp;lt; &#99999999;</p>'), 'one two `x y` and `<div>` &amp;lt; &amp;#99999999;\n');
  assert.equal(await md('<table><tr><th>A</th><th>B|C</th></tr><tr><td>1</td><td><b>2</b></td></tr><tr><td>3</td></tr></table>'), '| A | B\\|C |\n| --- | --- |\n| 1 | **2** |\n| 3 |  |\n');
  assert.equal(await md('<ul><li>A</li><li>B<ol><li>one</li><li>two</li></ol></li></ul>'), '- A\n- B\n  1. one\n  2. two\n');
});

test('HTML to Markdown: an indented page gives no code blocks, and what is text stays text', async () => {
  const md = async html => (await convert(html, 'a.html', 'text:md')).text;
  const page = `<!doctype html>
<html>
    <head><title>Caf&eacute;</title><style>p { color: red }</style></head>
    <body>
        <div class="card">
            <h1>
                Caf&eacute; &amp; Bar
            </h1>
            <p>
                The first line,
                <strong>bold</strong> and
                <a href="/menu (new).html">the menu</a>.
            </p>
            <ul>
                <li>
                    Tea
                </li>
                <li>
                    <p>Coffee</p>
                    <ol start="3"><li>black<li>white</ol>
                </li>
            </ul>
        </div>
    </body>
</html>`;
  const out = await md(page);
  assert.equal(out, '# Café & Bar\n\nThe first line, **bold** and [the menu](</menu (new).html>).\n\n- Tea\n- Coffee\n  3. black\n  4. white\n');
  // the way back: the same page again, and no <pre> that was not there
  const back = (await convert(out, 'a.md', 'text:html')).text;
  assert.match(back, /<h1>Café &amp; Bar<\/h1>/);
  assert.ok(!/<pre>/.test(back));
  // text that only looks like markup
  assert.equal(await md('<p>Write &lt;script&gt; or &amp;copy; or *this* or 2 * 3 or snake_case</p>'), 'Write \\<script> or &amp;copy; or \\*this\\* or 2 * 3 or snake_case\n');
  assert.equal(await md('<p># no heading</p><p>1. no list</p><p>- no list</p><p>-5 degrees</p>'), '\\# no heading\n\n1\\. no list\n\n\\- no list\n\n-5 degrees\n');
  assert.ok(!/<script>/.test((await convert(await md('<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>'), 'a.md', 'text:html')).text), 'the text of a page never becomes a script');
  // entities: named, old ones without a semicolon, Windows numbers, unknown ones
  assert.equal(await md('<p>&Uuml;ber &euro;5 &copy 2020 &#146;s &hellip; &Omega; &nosuch;</p>'), 'Über €5 © 2020 ’s … Ω &amp;nosuch;\n');
  // a break is a break, two make a paragraph; 10² stays 10²
  assert.equal(await md('<p>one<br>two<br><br>three</p>'), 'one  \ntwo\n\nthree\n');
  assert.equal(await md('10<sup>2</sup>'), '10<sup>2</sup>\n');
  // a mark where Markdown would not see one
  assert.equal(await md('<p>x<b>(y)</b>z</p>'), 'x<strong>(y)</strong>z\n');
  // cells over two rows or columns keep the others in their column
  assert.equal(await md('<table><tr><th>a<th>b<th>c<tr><td rowspan=2>1<td colspan=2>2<tr><td>3<td>4</table>'), '| a | b | c |\n| --- | --- | --- |\n| 1 | 2 |  |\n|  | 3 | 4 |\n');
  // a link that runs a script is only its words
  assert.equal(await md('<a href=" java\nscript:alert(1)">go</a>'), 'go\n');
  // code keeps its language
  assert.equal(await md('<pre>\n<code class="language-js">a\n  b</code></pre>'), '```js\na\n  b\n```\n');
});

test('HTML to plain text reads the page the same way', async () => {
  const txt = async html => (await convert(html, 'a.html', 'text:txt')).text;
  assert.equal(await txt('<body>\n    <h1>\n      Caf&eacute;\n    </h1>\n    <p>\n      one\n      two<br>three</p>\n    <ol><li>A</li><li>B</li></ol>\n    <table><tr><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr></table>'),
    'Café\n\none two\nthree\n\n1. A\n2. B\n\n1\t2\n3\t4\n');
});

test('odd HTML is read in reasonable time and loses no words', async () => {
  const md = async html => (await convert(html, 'a.html', 'text:md')).text;
  for (const html of ['<div>'.repeat(50_000) + 'x', '<ul><li>'.repeat(50_000) + 'x', '<'.repeat(200_000) + ' x', `<p>${'<span> a </span>'.repeat(100_000)}x`, `<p>${'<br>'.repeat(100_000)}x`, `<table>${'<tr><td rowspan=9999 colspan=9999>a<td>b'.repeat(300)}</table>x`]) {
    const t = performance.now();
    assert.match(await md(html), /x\n$/);
    assert.ok(performance.now() - t < 6000, `${html.slice(0, 20)}: ${Math.round(performance.now() - t)} ms`);
  }
});

test('HTML: 200,000 paragraphs, list items and stray blocks in one parent', async () => {
  const n = 200_000;
  for (const [html, md, txt] of [
    ['<div>' + '<p>Message 1</p>'.repeat(n) + '</div>', '\n\n', '\n\n'],
    ['<ul><li>Message 1</li><div>' + '<p>Message 1</p>'.repeat(n - 1) + '</div></ul>', null, null],
    ['<table><tr><td>' + '<p>Message 1</p>'.repeat(n) + '</td></tr></table>', '\n\n', '\n\n']
  ]) {
    for (const [to, gap] of [['text:md', md], ['text:txt', txt]]) {
      const out = (await convert(html, 'a.html', to)).text;
      assert.equal(out.match(/Message 1/g).length, n);
      if (gap) assert.ok(out.startsWith(`Message 1${gap}Message 1${gap}`), to);
    }
  }
});

test('a UTF-16 text file is read as text', async () => {
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('# Grüße\n', 'utf16le')]);
  assert.match((await convert(utf16, 'a.md', 'text:html')).text, /<h1>Grüße<\/h1>/);
  assert.equal((await convert(utf16, 'a.md', 'text:txt')).text, '# Grüße\n');
});

test('CSV: rows of empty cells stay, a line "sep=;" is no row, and lines with nothing in them do not count', async () => {
  const tsv = async (csv, name = 'a.csv') => (await convert(csv, name, 'data:tsv')).text;
  assert.equal(await tsv('a,b\n1,2\n,\n3,4\n'), 'a\tb\n1\t2\n\t\n3\t4\n');
  assert.equal(await tsv('a,b\n1,2\n\n3,4\n\n\n'), 'a\tb\n1\t2\n3\t4\n', 'an empty line between rows of two cells is no row');
  assert.equal(await tsv('name\nAna\n\nBudi\n'), 'name\nAna\n\nBudi\n', 'in one column it is an empty cell');
  assert.equal(await tsv(',,\n\nName,Age,\nAna,3,\n'), 'Name\tAge\tcolumn_3\nAna\t3\t\n', 'the names come first');
  for (const first of ['sep=;', '"sep=;"', 'SEP=;', 'sep=;;;']) {
    assert.deepEqual(JSON.parse((await convert(`${first}\r\nName;Note\r\nAna;1,5\r\n`, 'a.csv', 'data:json')).text), [{ Name: 'Ana', Note: '1,5' }], first);
  }
  assert.equal(await tsv('sep=a day\nx\n'), 'sep=a day\nx\n', 'a column may be called that');
  for (const none of ['', '\n\n', ',,\n,,\n']) await assert.rejects(tsv(none), /csv_parse/);
});

test('pages in a ZIP have as many digits as the last page needs, so they sort in order', async () => {
  const many = async (n) => { const d = await PDFDocument.create(); for (let i = 0; i < n; i++) d.addPage([50, 50]); return Object.keys(unzipSync((await convert(await d.save(), 'doc.pdf', 'pdf:split')).bytes)); };
  const names = await many(101);
  assert.deepEqual([names[0], names[100]], ['doc-p001.pdf', 'doc-p101.pdf']);
  assert.deepEqual([...names].sort(), names);
  assert.equal((await many(3))[0], 'doc-p01.pdf');
});

test('a WebP with a note about the way up is turned like a JPEG', async () => {
  const drawn = fakeCanvas({ w: 30, h: 20 });
  const exif = Buffer.concat([Buffer.from('II*\0\x08\0\0\0\x01\0', 'latin1'), Buffer.from([0x12, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0])]);
  const chunk = (id, b) => { const l = Buffer.alloc(4); l.writeUInt32LE(b.length); return Buffer.concat([Buffer.from(id), l, b, Buffer.alloc(b.length % 2)]); };
  const webp = (...parts) => { const b = Buffer.concat([Buffer.from('WEBP'), ...parts]); const l = Buffer.alloc(4); l.writeUInt32LE(b.length); return Buffer.concat([Buffer.from('RIFF'), l, b]); };
  for (const e of [exif, Buffer.concat([Buffer.from('Exif\0\0'), exif])]) {
    const { res } = await convert(webp(chunk('VP8X', Buffer.alloc(10)), chunk('VP8 ', Buffer.alloc(7)), chunk('EXIF', e)), 'a.webp', 'image:png');
    assert.equal(res.note[0], '20×30');
  }
  assert.deepEqual(drawn[0], { imageOrientation: 'none' }, 'and not twice where a browser does it itself');
  assert.equal((await convert(webp(chunk('VP8 ', Buffer.alloc(8))), 'a.webp', 'image:png')).res.note[0], '30×20');
});

test('a text in an older encoding keeps its letters, and the card says how it was read', async () => {
  const bytes = {
    'windows-1252': s => Buffer.from([...s].map(c => ({ '€': 0x80, '“': 0x93, '”': 0x94, '’': 0x92, '–': 0x96 })[c] ?? c.charCodeAt(0))),
    // the letters of an encoding, found by asking its decoder about every byte or pair of bytes
    of(encoding, s) {
      const map = new Map();
      const one = new TextDecoder(encoding);
      for (let a = 0; a < 256; a++) map.set(one.decode(Buffer.from([a])), [a]);
      for (let a = 0x81; a < 0xff; a++) for (let b = 0x40; b < 0xff; b++) { const c = one.decode(Buffer.from([a, b])); if ([...c].length === 1 && !map.has(c)) map.set(c, [a, b]); }
      return Buffer.from([...s].flatMap(c => map.get(c)));
    }
  };
  const named = async (body, name, action = 'data:json') => { const { res, text: out } = await convert(body, name, action); return [out, res.note.find(n => n.key === 'note.encoding')?.vars.name]; };
  const csv = 'Name;Straße;Betrag\nJörg Müller;Süßer Weg 3;5 €\nRenée;Rue Élysée;7\n';
  let [out, name] = await named(bytes['windows-1252'](csv), 'kunden.csv');
  assert.equal(name, 'Windows-1252');
  assert.deepEqual(JSON.parse(out)[0], { Name: 'Jörg Müller', 'Straße': 'Süßer Weg 3', Betrag: '5 €' });
  // English with nothing but curly quotes is not Japanese
  [out, name] = await named(bytes['windows-1252']('He said “Hello” – it’s “fine” and “good”.'), 'a.txt', 'text:txt');
  assert.deepEqual([out, name], ['He said “Hello” – it’s “fine” and “good”.', 'Windows-1252']);
  // two such letters side by side are not Russian
  [out, name] = await named(bytes['windows-1252']('Größe;Maß\n5;süß\n'), 'a.csv');
  assert.deepEqual([JSON.parse(out), name], [[{ 'Größe': 5, 'Maß': 'süß' }], 'Windows-1252']);
  for (const [encoding, shown, s] of [
    ['windows-1251', 'Windows-1251', 'Имя,Город\nАнна,Омск\nПётр,Санкт-Петербург\n'],
    ['koi8-r', 'KOI8-R', 'Имя,Город\nАнна,Омск\nПавел,Санкт-Петербург\n'],
    ['ibm866', 'CP866', 'Имя,Город\nАнна,Омск\nПавел,Санкт-Петербург\n'],
    ['shift_jis', 'Shift_JIS', '名前,都市\nさくら,東京\nタロウ,大阪\n'],
    ['shift_jis', 'Shift_JIS', '氏名,住所\n山田太郎,東京都港区\n鈴木一郎,大阪市北区\n'],
    ['gb18030', 'GB18030', '姓名,城市\n张伟,北京\n王芳,上海\n这是一个测试文件,广州\n']
  ]) {
    [out, name] = await named(bytes.of(encoding, s), 'a.csv', 'data:tsv');
    assert.deepEqual([out, name], [s.replaceAll(',', '\t'), shown]);
  }
  // a page says itself what it is
  const page = '<html><head><meta charset="windows-1251"></head><body><p>\xcf\xf0\xe8</p></body></html>';
  [out, name] = await named(Buffer.from(page, 'latin1'), 'a.html', 'text:txt');
  assert.deepEqual([out, name], ['При\n', 'Windows-1251']);
  // UTF-8 stays UTF-8, with a word about a broken letter
  assert.deepEqual((await convert('größe,ü\n1,2\n', 'a.csv', 'data:tsv')).res.note.length, 1);
  const cut = await convert(Buffer.concat([Buffer.from('größer, süßer, über, Äpfel, schön '), Buffer.from([0xc3])]), 'a.txt', 'text:txt');
  assert.match(cut.text, /^größer, süßer, über, Äpfel, schön \ufffd$/);
  assert.deepEqual(cut.res.note[1], { key: 'note.unreadable', vars: { n: 1 } });
  // a byte order mark is never part of the text
  assert.equal((await convert('\ufeffa,b\n1,2\n', 'a.csv', 'data:tsv')).text, 'a\tb\n1\t2\n');
});

/* ---- archives, and packing any file ---- */

test('any file can be packed as ZIP or GZIP and comes back byte for byte', async () => {
  const big = new Uint8Array(9 * 1024 * 1024 + 7).map((_, i) => (i * 31 + (i >> 9)) & 255); // more than two read steps
  for (const [content, name] of [[big, 'clip.bin'], [photoWithGps(), 'photo.jpg'], [new Uint8Array(0), 'empty.txt'], [fixture('fixtures-protected.pdf'), 'laporan akhir é.pdf']]) {
    const z = await convert(content, name, 'archive:zip');
    assert.equal(z.res.name, name.replace(/\.\w+$/, '.zip'));
    const files = unzipSync(z.bytes);
    assert.deepEqual(Object.keys(files), [name]);
    assert.ok(Buffer.from(files[name]).equals(Buffer.from(content)), `${name} in the ZIP`);
    assert.equal(zip.readZip(z.bytes).length, 1); // sizes and CRC in the central directory are right
    const g = await convert(content, name, 'archive:gz');
    assert.equal(g.res.name, `${name}.gz`);
    assert.ok(nodeGunzip(g.bytes).equals(Buffer.from(content)), `${name} in the GZIP`);
  }
});

test('ZIP, GZIP and checksums are offered for every file, and nothing is offered twice', () => {
  for (const [cat, ext] of [['image', 'jpg'], ['pdf', 'pdf'], ['data', 'csv'], ['text', 'md'], ['archive', 'zip'], ['archive', 'tar'], ['archive', 'rar'], ['archive', '7z'], ['media', 'mp4'], ['font', 'woff2'], ['unknown', 'bin']]) {
    const t = actions.cardTargets(cat, ext);
    for (const id of ['archive:zip', 'archive:gz', 'hash:sha256', 'hash:blake3', 'hash:md5']) assert.ok(t.includes(id), `${id} for ${ext}`);
    assert.equal(new Set(t).size, t.length, ext);
  }
  assert.ok(!actions.cardTargets('archive', 'gz').includes('archive:gz'), 'a GZIP is not packed as GZIP again');
  for (const ext of ['rar', '7z']) assert.ok(!actions.cardTargets('archive', ext).includes('archive:list'), `${ext} cannot be listed`);
  const jobs = [['image', 'png'], ['pdf', 'pdf'], ['media', 'mp4']].map(([category, ext]) => ({ det: { category, ext }, status: 'queued', action: 'none' }));
  assert.equal(actions.allToChoices(jobs).find(c => c.format === 'zip')?.count, 3, '"Convert all to" has ZIP for a mixed list');
});

test('a GZIP made of several parts is read to the end, and a damaged or cut one is refused', async () => {
  const two = Buffer.concat([gzipSync('first\n'), gzipSync('second\n')]);
  const list = JSON.parse((await convert(two, 'log.gz', 'archive:list')).text);
  assert.deepEqual(list.entries, [{ name: 'log', size: 13 }]);
  assert.equal(strFromU8(unzipSync((await convert(two, 'log.gz', 'archive:zip')).bytes).log), 'first\nsecond\n');
  assert.deepEqual(Object.keys(unzipSync((await convert(gzipSync('x'), 'site.tgz', 'archive:zip')).bytes)), ['site.tar']);
  assert.equal((await detect.detectFile(new File([gzipSync('x')], 'site.tgz'))).mismatch, false);

  const bad = gzipSync('some text that is long enough to break');
  bad[bad.length - 6] ^= 1; // the checksum
  await assert.rejects(convert(bad, 'bad.gz', 'archive:zip'), /archive_damaged/);
  const whole = gzipSync(Buffer.from(Array.from({ length: 50000 }, (_, i) => String(i * 7919 % 10007)).join(' ')));
  await assert.rejects(convert(whole.subarray(0, whole.length >> 1), 'cut.gz', 'archive:list'), /archive_/);
  await assert.rejects(convert(whole.subarray(0, whole.length - 3), 'cut.gz', 'archive:list'), /archive_/);
});

test('a GZIP bomb is stopped while it is unpacked, before it is whole', () => {
  const bomb = gzipSync(new Uint8Array(200 * 1024 * 1024), { level: 9 });
  let got = 0;
  assert.throws(() => archive.gunzip(new Uint8Array(bomb), p => { got += p.length; }), /archive_ratio/);
  assert.ok(got < 100 * 1024 * 1024, `stopped after ${got} bytes`);
});

test('zip entry names that escape the archive are refused', () => {
  assert.throws(() => zip.assertSafeName('../etc/passwd'), /archive_unsafe_path/);
  assert.throws(() => zip.assertSafeName('a/../../b'), /archive_unsafe_path/);
  assert.throws(() => zip.assertSafeName('/etc/passwd'), /archive_unsafe_path/);
  assert.throws(() => zip.assertSafeName('C:/Windows/x'), /archive_unsafe_path/);
  assert.equal(zip.assertSafeName('notes/a.txt'), 'notes/a.txt');
  assert.equal(zip.assertSafeName('deep\\win\\path.txt'), 'deep/win/path.txt');
});

test('a bomb is refused from the declared size, before inflating', () => {
  // 900 MB declared from 40 KB compressed
  assert.throws(() => zip.checkLimits(900 * 1024 * 1024, 40 * 1024, 900 * 1024 * 1024, 1), /archive_too_big/);
  // high ratio but tiny absolute size: allowed, the floor protects real archives
  assert.doesNotThrow(() => zip.checkLimits(1 * 1024 * 1024, 4096, 1 * 1024 * 1024, 1));
  // large ratio above the floor
  assert.throws(() => zip.checkLimits(100 * 1024 * 1024, 100 * 1024, 100 * 1024 * 1024, 1), /archive_ratio/);
  // too many entries
  assert.throws(() => zip.checkLimits(1024, 1024, 1024, 200_000), /archive_too_big/);
});

test('a normal archive passes every limit', () => {
  assert.doesNotThrow(() => zip.checkLimits(3 * 1024 * 1024, 1 * 1024 * 1024, 2 * 1024 * 1024, 12));
});

/** where a ZIP keeps the nth header of a kind */
const zipAt = (z, sig, nth = 0) => { const dv = new DataView(z.buffer, z.byteOffset, z.length); for (let i = 0, k = 0; i < z.length - 4; i++) if (dv.getUint32(i, true) === sig && k++ === nth) return i; };
const LOCAL = 0x04034b50, CENTRAL = 0x02014b50;

test('a ZIP whose header lies about a size is refused, not repacked truncated', async () => {
  const good = zipSync({ 'big.txt': new Uint8Array(200_000).fill(65), 'small.txt': strToU8('hi') });
  assert.equal(zip.readZip(good).length, 2);
  assert.equal(zip.crc32(strToU8('123456789')), 0xcbf43926);
  for (const size of [1000, 300_000]) {
    const lying = good.slice();
    const dv = new DataView(lying.buffer);
    dv.setUint32(zipAt(lying, LOCAL) + 22, size, true);
    dv.setUint32(zipAt(lying, CENTRAL) + 24, size, true);
    await assert.rejects(convert(lying, 'a.zip', 'archive:zip'), /archive_damaged/);
  }
  // a directory that ends early
  const short = good.slice();
  short[zipAt(short, CENTRAL, 1)] = 0;
  await assert.rejects(convert(short, 'a.zip', 'archive:zip'), /archive_bad_zip/);
});

test('a ZIP that holds a name twice opens with the later entry, as other programs do', async () => {
  const twice = zipSync({ 'a.txt': strToU8('old'), 'b.txt': strToU8('newer') });
  twice[zipAt(twice, LOCAL, 1) + 30] = 0x61; // b.txt is called a.txt, in both places a ZIP writes it
  twice[zipAt(twice, CENTRAL, 1) + 46] = 0x61;
  const files = unzipSync((await convert(twice, 'a.zip', 'archive:zip')).bytes);
  assert.deepEqual(Object.entries(files).map(([n, d]) => [n, strFromU8(d)]), [['a.txt', 'newer']]);
});

/** name, date, permissions and content of every entry, as the directory of a ZIP states them */
const inside = z => zip.readZip(z).map(e => [e.name, e.dir ? null : strFromU8(e.data), e.mode?.toString(8), e.modified.getFullYear() + '-' + (e.modified.getMonth() + 1) + '-' + e.modified.getDate() + ' ' + e.modified.getHours() + ':' + e.modified.getMinutes() + ':' + e.modified.getSeconds()]);

test('repacking a ZIP keeps dates, permissions, empty folders and every name', async () => {
  // __proto__ written by hand, because an object cannot carry it as a name
  const parts = {
    'run.sh': [strToU8('#!/bin/sh'), { mtime: new Date(2021, 4, 6, 7, 8, 10), os: 3, attrs: 0o100755 << 16 }],
    'empty/': [new Uint8Array(0), { mtime: new Date(2020, 0, 2, 3, 4, 6), os: 3, attrs: (0o40750 << 16) | 16 }],
    '__pr0to__': [strToU8('kept'), { mtime: new Date(1980, 0, 1), os: 0 }],
    'photo é.txt': [strToU8('é'), { mtime: new Date(2099, 11, 31, 23, 59, 58), os: 0 }]
  };
  const z = zipSync(parts);
  for (const sig of [LOCAL, CENTRAL]) z[zipAt(z, sig, 2) + (sig === LOCAL ? 30 : 46) + 4] = 0x6f;
  const want = [
    ['run.sh', '#!/bin/sh', '755', '2021-5-6 7:8:10'], ['empty/', null, '750', '2020-1-2 3:4:6'],
    ['__proto__', 'kept', undefined, '1980-1-1 0:0:0'], ['photo é.txt', 'é', undefined, '2099-12-31 23:59:58']
  ];
  assert.deepEqual(inside(z), want, 'the reader');
  const { res, bytes } = await convert(z, 'a.zip', 'archive:zip');
  assert.deepEqual(inside(bytes), want, 'and what is written');
  assert.equal(res.note, undefined);
  const list = JSON.parse((await convert(z, 'a.zip', 'archive:list')).text);
  assert.deepEqual(list.entries.map(e => e.name), want.map(e => e[0]));
});

test('names in a ZIP from an older program are read in their own letters', async () => {
  const cp437 = { 'é': 0x82, 'ü': 0x81, 'ß': 0xe1, 'Ä': 0x8e, 'ñ': 0xa4 };
  const encode = { cp437: s => [...s].map(c => cp437[c] ?? c.charCodeAt(0)) };
  for (const [encoding, first] of [['shift_jis', 0x81], ['ibm866', 0], ['gb18030', 0x81]]) {
    const dec = new TextDecoder(encoding), map = new Map();
    for (let b = 0; b < 256; b++) map.set(dec.decode(Buffer.from([b])), [b]);
    if (first) for (let a = first; a < 0xff; a++) for (let b = 0x40; b < 0xff; b++) { const c = dec.decode(Buffer.from([a, b])); if ([...c].length === 1 && !map.has(c)) map.set(c, [a, b]); }
    encode[encoding] = s => [...s].flatMap(c => map.get(c));
  }
  for (const [encoding, name] of [['cp437', 'Café Müller Straße.txt'], ['cp437', 'Ärger.txt'], ['cp437', 'año.txt'], ['shift_jis', '新しいフォルダー/写真.txt'], ['ibm866', 'Документы/Отчёт.txt'], ['gb18030', '新建文件夹/测试文件.txt']]) {
    const raw = encode[encoding](name);
    const z = zipSync({ ['x'.repeat(raw.length)]: strToU8('same') });
    z.set(raw, zipAt(z, LOCAL) + 30);
    z.set(raw, zipAt(z, CENTRAL) + 46);
    const files = unzipSync((await convert(z, 'a.zip', 'archive:zip')).bytes);
    assert.deepEqual(Object.keys(files), [name], encoding);
  }
});

test('a ZIP64 file is judged by its real sizes', async () => {
  const z = zipSync({ 'a.txt': strToU8('hello, hello, hello, hello') });
  const c = zipAt(z, CENTRAL), e = zipAt(z, 0x06054b50);
  // the same archive with the size moved to the extra field, the way big files are written
  const dir = Buffer.from(z.slice(c, e));
  const extra = Buffer.alloc(12);
  extra.writeUInt16LE(1, 0); extra.writeUInt16LE(8, 2); extra.writeBigUInt64LE(26n, 4);
  dir.writeUInt32LE(0xffffffff, 24);
  dir.writeUInt16LE(12, 30);
  const end = Buffer.from(z.slice(e));
  end.writeUInt32LE(dir.length + 12, 12);
  const z64 = Buffer.concat([z.slice(0, c), dir, extra, end]);
  assert.equal(strFromU8(unzipSync((await convert(z64, 'a.zip', 'archive:zip')).bytes)['a.txt']), 'hello, hello, hello, hello');
  extra.writeBigUInt64LE(3n * 2n ** 30n, 4);
  await assert.rejects(convert(Buffer.concat([z.slice(0, c), dir, extra, end]), 'a.zip', 'archive:zip'), /archive_too_big/);
});

test('an archive with more files than an old ZIP can count comes out whole', () => {
  const many = Array.from({ length: 70_000 }, (_, i) => ({ name: `f${i}`, size: 1, data: new Uint8Array([i & 255]), dir: false }));
  return zip.writeZip(many).arrayBuffer().then(b => {
    const back = zip.readZip(new Uint8Array(b));
    assert.equal(back.length, 70_000);
    assert.equal(back[69_999].name, 'f69999');
  });
});

test('a ZIP with a password says so', async () => {
  const z = zipSync({ 'a.txt': strToU8('hello') });
  const dv = new DataView(z.buffer, z.byteOffset);
  for (let i = 0; i + 4 <= z.length; i++) if (dv.getUint32(i, true) === 0x02014b50) dv.setUint16(i + 8, 1, true);
  await assert.rejects(convert(z, 'a.zip', 'archive:list'), /^Error: archive_encrypted$/);
});

/** one tar entry, header and content */
function tarEntry(name, content, type = '0', { link = '', cut = 0, mode = 0, time = 0 } = {}) {
  const body = Buffer.from(content);
  const head = Buffer.alloc(512);
  head.write(name.slice(0, 100), 0, 'latin1');
  head.write(body.length.toString(8).padStart(11, '0'), 124);
  head.write(type, 156);
  head.write(link, 157);
  head.write('ustar\0', 257, 'latin1');
  head.write(mode.toString(8).padStart(7, '0'), 100);
  head.write(time.toString(8).padStart(11, '0'), 136);
  head.fill(' ', 148, 156);
  head.write(head.reduce((n, b) => n + b, 0).toString(8).padStart(6, '0') + '\0 ', 148, 'latin1');
  return Buffer.concat([head, body, Buffer.alloc((512 - (body.length % 512)) % 512)]).subarray(0, cut || undefined);
}

test('TAR: long names, hard links, and a file cut short', async () => {
  const long = 'folder/' + 'long-name-'.repeat(15) + 'é.txt';
  const record = s => { const len = Buffer.byteLength(s) + 2; let n = len; while (String(n).length + len !== n) n = String(n).length + len; return `${n} ${s}\n`; };
  const end = Buffer.alloc(1024);
  const gnu = Buffer.concat([tarEntry('././@LongLink', long + '\0', 'L'), tarEntry(long, 'gnu'), tarEntry('b.txt', 'b'), end]);
  const pax = Buffer.concat([tarEntry('pax_global_header', record('comment=abc'), 'g'), tarEntry('PaxHeader/x', record(`path=${long}`), 'x'), tarEntry(long, 'pax'), tarEntry('b.txt', 'b'), tarEntry('c.txt', '', '1', { link: 'b.txt' }), end]);
  for (const [tar, word] of [[gnu, 'gnu'], [pax, 'pax']]) {
    const files = unzipSync((await convert(tar, 'a.tar', 'archive:zip')).bytes);
    assert.deepEqual(Object.keys(files).filter(n => n !== 'c.txt').sort(), ['b.txt', long].sort(), word);
    assert.equal(strFromU8(files[long]), word);
    if (word === 'pax') assert.equal(strFromU8(files['c.txt']), 'b', 'a hard link is a file with the same content');
  }
  const cut = Buffer.concat([tarEntry('a.txt', 'a'), tarEntry('b.txt', 'x'.repeat(4000), '0', { cut: 1500 })]);
  await assert.rejects(convert(cut, 'cut.tar', 'archive:zip'), /archive_damaged/);
});

test('TAR to ZIP: links become files, what has no content is named on the card, dates and permissions stay', async () => {
  const long = 'folder/' + 'long-name-'.repeat(15) + '.txt';
  const record = s => { const len = Buffer.byteLength(s) + 2; let n = len; while (String(n).length + len !== n) n = String(n).length + len; return `${n} ${s}\n`; };
  const time = new Date(2022, 1, 3, 4, 5, 6).getTime() / 1000;
  const tar = Buffer.concat([
    tarEntry('bin/', '', '5', { mode: 0o755, time }), tarEntry('empty', '', '5', { mode: 0o700, time }),
    tarEntry('bin/run', 'go', '0', { mode: 0o4755, time }),
    tarEntry('PaxHeader', record(`path=${long}`) + record(`mtime=${time}.25`), 'x'), tarEntry('short', 'long', '0', { mode: 0o644 }),
    tarEntry('PaxHeader', record(`linkpath=${long}`), 'x'), tarEntry('hard-pax', '', '1', { link: long.slice(0, 100) }),
    tarEntry('././@LongLink', long + '\0', 'K'), tarEntry('hard-gnu', '', '1', { link: long.slice(0, 100) }),
    tarEntry('start', '', '2', { link: 'bin/run' }), tarEntry('bin/again', '', '2', { link: '../start' }),
    tarEntry('gone', '', '2', { link: 'nowhere' }), tarEntry('out', '', '2', { link: '../../etc/passwd' }), tarEntry('abs', '', '2', { link: '/etc/passwd' }),
    tarEntry('loop', '', '2', { link: 'loop' }), tarEntry('folder-link', '', '2', { link: 'bin' }), tarEntry('tty', '', '3'), tarEntry('lost', '', '1', { link: 'nowhere' }),
    tarEntry('Gr\xfc\xdfe.txt', 'old name'), Buffer.alloc(1024)
  ]);
  const { res, bytes } = await convert(tar, 'a.tar', 'archive:zip');
  assert.deepEqual(inside(bytes).map(e => e.slice(0, 3)), [
    ['bin/', null, '755'], ['empty/', null, '700'], ['bin/run', 'go', '755'], [long, 'long', '644'], ['hard-pax', 'long', undefined], ['hard-gnu', 'long', undefined],
    ['start', 'go', '755'], ['bin/again', 'go', '755'], ['Grüße.txt', 'old name', undefined]
  ]);
  assert.deepEqual(inside(bytes).slice(0, 4).map(e => e[3]), Array(4).fill('2022-2-3 4:5:6'));
  assert.deepEqual(res.note, [{ key: 'note.left_out', vars: { n: 7 } }]);
  const list = JSON.parse((await convert(tar, 'a.tar', 'archive:list')).text);
  assert.equal(list.entries.find(e => e.name === 'gone').link, 'nowhere', 'the list names every entry, links with where they lead');
  assert.equal(list.count, 16);
});

test('TAR: sizes too big for octal digits, a damaged header, and a path that leaves the archive', () => {
  const big = tarEntry('a.txt', 'hey');
  big.writeUInt32BE(0x80000000, 124); big.writeUInt32BE(0, 128); big.writeUInt32BE(3, 132);
  big.fill(' ', 148, 156);
  big.write(big.subarray(0, 512).reduce((n, b) => n + b, 0).toString(8).padStart(6, '0') + '\0 ', 148, 'latin1');
  assert.deepEqual(zip.readTar(Buffer.concat([big, Buffer.alloc(1024), Buffer.from('rubbish after the end')])).map(e => [e.name, e.size]), [['a.txt', 3]]);
  const hurt = Buffer.concat([tarEntry('a.txt', 'a'), tarEntry('b.txt', 'b'), Buffer.alloc(1024)]);
  hurt[1024] ^= 1;
  assert.throws(() => zip.readTar(hurt), /archive_damaged/);
  assert.throws(() => zip.readTar(tarEntry('../../x', '')), /archive_unsafe_path/);
});

test('every new error code has a sentence', () => {
  for (const code of ['archive_encrypted', 'pdf_password', 'pdf_password_wrong', 'pdf_encrypted', 'image_too_large', 'file_too_large']) {
    assert.equal(errors.errorInfo(code, 'pdf').key, `err.${code}`);
  }
});
