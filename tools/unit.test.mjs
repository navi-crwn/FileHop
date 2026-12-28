// Unit checks for the pure parts: detection from magic bytes, target selection,
// page ranges and CSV cell typing. No browser needed.
// Run with: node tools/unit.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

/* The sources are TypeScript for the browser. `ts.transpileModule` strips the
   types without bundling, which is all these pure modules need: their only
   cross-imports are type-only except actions.ts -> features.ts. */
const require = createRequire(import.meta.url);
const ts = require('typescript');
const dir = mkdtempSync(join(tmpdir(), 'fh-unit-'));

function transpile(rel) {
  const src = readFileSync(new URL(`../web/src/lib/core/${rel}`, import.meta.url), 'utf8');
  const js = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  return js
    .replace(/from '\.\/features'/g, "from './features.mjs'")
    .replace(/from '\.\/types'/g, "from './types.mjs'")
    .replace(/from '\.\/detect'/g, "from './detect.mjs'")
    .replace(/from '\.\/actions'/g, "from './actions.mjs'")
    .replace(/from '\.\/raw'/g, "from './raw.mjs'");
}

writeFileSync(join(dir, 'types.mjs'), 'export {};');
for (const rel of ['features.ts', 'raw.ts', 'detect.ts', 'actions.ts', 'pages.ts', 'zip.ts', 'errors.ts', 'limits.ts']) {
  writeFileSync(join(dir, rel.replace('.ts', '.mjs')), transpile(rel));
}

const detect = await import('file://' + join(dir, 'detect.mjs').replace(/\\/g, '/'));
const actions = await import('file://' + join(dir, 'actions.mjs').replace(/\\/g, '/'));
const pages = await import('file://' + join(dir, 'pages.mjs').replace(/\\/g, '/'));
const raw = await import('file://' + join(dir, 'raw.mjs').replace(/\\/g, '/'));
const zip = await import('file://' + join(dir, 'zip.mjs').replace(/\\/g, '/'));
const errors = await import('file://' + join(dir, 'errors.mjs').replace(/\\/g, '/'));

const PNG_1PX = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=='),
  c => c.charCodeAt(0)
);

test('detects PNG from bytes even when the name lies', async () => {
  const d = await detect.detectFile(new File([PNG_1PX], 'notes.txt'));
  assert.equal(d.mime, 'image/png');
  assert.equal(d.mismatch, true);
  assert.equal(d.confidence, 'high');
});

test('does not flag a correct extension', async () => {
  const d = await detect.detectFile(new File([PNG_1PX], 'shot.png'));
  assert.equal(d.mismatch, false);
  assert.equal(d.label, 'PNG');
});

test('reads CSV, JSON, Markdown and ZIP', async () => {
  const enc = new TextEncoder();
  assert.equal((await detect.detectFile(new File([enc.encode('a,b\n1,2\n')], 't.csv'))).category, 'data');
  assert.equal((await detect.detectFile(new File([enc.encode('{"a":1}')], 't.json'))).category, 'data');
  assert.equal((await detect.detectFile(new File([enc.encode('# hi')], 't.md'))).category, 'text');
  const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]);
  assert.equal((await detect.detectFile(new File([zip], 't.zip'))).category, 'archive');
});

test('PDF signature wins over a .docx name', async () => {
  const pdf = new TextEncoder().encode('%PDF-1.7\n...');
  const d = await detect.detectFile(new File([pdf], 'report.docx'));
  assert.equal(d.mime, 'application/pdf');
  assert.equal(d.mismatch, true);
});

test('SVG is recognised as an image, not as text', async () => {
  const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>');
  const d = await detect.detectFile(new File([svg], 'logo.svg'));
  assert.equal(d.mime, 'image/svg+xml');
  assert.equal(d.category, 'image');
});

test('a misleading JSON body is still JSON', async () => {
  const json = new TextEncoder().encode('[{"a":1}]');
  const d = await detect.detectFile(new File([json], 'payload.bin'));
  assert.equal(d.mime, 'application/json');
});

test('every action label key is in the English dictionary', () => {
  const en = JSON.parse(readFileSync(new URL('../web/src/lib/i18n/en.json', import.meta.url), 'utf8'));
  for (const a of actions.ACTIONS) {
    if (a.labelKey) assert.ok(a.labelKey in en, `${a.id}: ${a.labelKey}`);
  }
});

test('confirmAction asks with the family dialog when it is loaded, with the native one otherwise', async () => {
  const src = readFileSync(new URL('../web/src/lib/util/confirm.ts', import.meta.url), 'utf8');
  const js = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  writeFileSync(join(dir, 'confirm.mjs'), js);
  const { confirmAction } = await import('file://' + join(dir, 'confirm.mjs').replace(/\\/g, '/'));
  const asked = [];
  globalThis.confirm = (m) => { asked.push(m); return false; };
  try {
    assert.equal(await confirmAction({ title: 'Drop everything?', message: 'Files in the queue: 3.' }), false);
    assert.deepEqual(asked, ['Drop everything?\n\nFiles in the queue: 3.']);
    const seen = [];
    globalThis.HopUI = { confirm: async (o) => { seen.push(o); return true; } };
    assert.equal(await confirmAction({ title: 'Drop everything?', danger: true }), true);
    assert.equal(seen[0].danger, true);
    assert.equal(asked.length, 1, 'the native dialog is not used once HopUI is there');
  } finally {
    delete globalThis.HopUI;
    delete globalThis.confirm;
  }
});

test('the vendored family dialog is byte-identical to hop-assets v5', () => {
  // the integrity values of ui_js and ui_css in hel.ink/hop-assets/apps.json
  const sri = (rel) => 'sha384-' + createHash('sha384').update(readFileSync(new URL(rel, import.meta.url))).digest('base64');
  assert.equal(sri('../web/public/hop-ui/v5/hop-ui.js'), 'sha384-IDcwQXxUXNwfC3GDCIJqMuOMHaY/SCZUaezF7ZhL4Els1pk5yrUMyml00NObV0fq');
  assert.equal(sri('../web/public/hop-ui/v5/hop-ui.css'), 'sha384-wfq/3oTQ0jQYJQZHY7wgY3KoulTamoM2OHTwsb4boVF+dUy7JdPUurlLswZEXSt1');
});

test('the vendored 3D engine and FileHop tile are byte-identical to hop-assets v9', () => {
  const sri = (rel) => 'sha384-' + createHash('sha384').update(readFileSync(new URL(rel, import.meta.url))).digest('base64');
  assert.equal(sri('../web/public/hop-home/hop-hero3d.js'), 'sha384-jks46eMaYf6sn1ojXScKsHuZ0e72rUS/LYgeG92ch4dSS4L98cXZQa2mwZCxqwZd');
  assert.equal(sri('../web/public/hop-home/home/filehop-light.webp'), 'sha384-sQehmbNpKfXLEGZzV7HP5pGrrBefreVGKLT68qTKsyqhvFd6cYRq0YyG8fj8bMbS');
  assert.equal(sri('../web/public/hop-home/hop-motion.js'), 'sha384-DvY+PIyNGgi1uLrJx/yTA/iSEC0iua7i0bxfSYTR3wize3FGuJHh7uVyiybCgIy9');
  assert.equal(sri('../web/public/hop-home/hop-bento.css'), 'sha384-VQTSy6AyvXkz95G0y5qnYl3Y5/VCLRvE4V/kPPS5FulMFcc89uHn4I+NzXsfuAAT');
  assert.equal(sri('../web/public/hop-brand/hop-brand.css'), 'sha384-ZlfcOPrd3O4mr3oM1oUKlm8jXGfSqy6eAg/f5MkNG1YigTXRJXi5gpSTO5MZYcvS');
  assert.equal(sri('../web/public/hop-brand/fonts/brand/filehop-name.woff2'), 'sha384-Fe8AUHRbf7P9J3YTQiisGXgdB7knIwB2Jkv/f4CbR/n5Ga4rEf9/gw+NWWooQnMp');
  assert.equal(sri('../web/public/hop-home/home/filehop-dark.webp'), 'sha384-sQehmbNpKfXLEGZzV7HP5pGrrBefreVGKLT68qTKsyqhvFd6cYRq0YyG8fj8bMbS');
  assert.equal(sri('../web/public/hop-brand/fonts/brand/payhop-name.woff2'), 'sha384-qswotKGL1icifcrY2eYGAf8kZrPnKlmAnCIvGw0oDHYBFZYiqfiWim3QMGtg4WBV');
  assert.ok(readFileSync(new URL('../web/public/hop-brand/hop-brand.css', import.meta.url), 'utf8').includes('.hop-name-payhop'), 'the PayHop name class is in hop-brand.css');
});

test('a camera RAW is told apart from a TIFF by its name, and only when the bytes fit', async () => {
  const tiff = new Uint8Array([0x49, 0x49, 0x2a, 0x00, 8, 0, 0, 0, 0, 0]);
  const nef = await detect.detectFile(new File([tiff], 'DSC_0001.NEF'));
  assert.equal(nef.mime, 'image/x-raw');
  assert.equal(nef.category, 'image');
  assert.equal(nef.label, 'RAW (NEF)');
  assert.equal(nef.mismatch, false);
  assert.equal((await detect.detectFile(new File([tiff], 'scan.tiff'))).mime, 'image/tiff');
  const text = await detect.detectFile(new File([new TextEncoder().encode('hello')], 'fake.nef'));
  assert.notEqual(text.mime, 'image/x-raw', 'a text file named .nef is not a RAW');
});

test('JPEG XL is recognised in both of its wrappers', async () => {
  const codestream = await detect.detectFile(new File([new Uint8Array([0xff, 0x0a, 0, 0, 0, 0])], 'a.jxl'));
  assert.equal(codestream.mime, 'image/jxl');
  const boxed = await detect.detectFile(new File([Uint8Array.from([0, 0, 0, 0x0c, 0x4a, 0x58, 0x4c, 0x20, 0x0d, 0x0a, 0x87, 0x0a])], 'a.jxl'));
  assert.equal(boxed.mime, 'image/jxl');
});

test('the embedded-preview finder picks the largest decodable JPEG and skips lossless data', () => {
  const jpeg = (w, h, sof = 0xc0) => Uint8Array.from([
    0xff, 0xd8, 0xff, sof, 0x00, 0x0b, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x01, 0x01, 0x11, 0x00,
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x12, 0x34, 0xff, 0xd9
  ]);
  const small = jpeg(16, 12);
  const lossless = jpeg(4000, 3000, 0xc3);
  const big = jpeg(640, 480);
  const file = Uint8Array.from([...new Uint8Array(32), ...small, ...new Uint8Array(5), ...lossless, ...big, ...new Uint8Array(9)]);
  const found = raw.findEmbeddedJpegs(file);
  assert.deepEqual(found.map(f => [f.width, f.height]), [[640, 480], [16, 12]]);
  assert.equal(found[0].offset, 32 + small.length + 5 + lossless.length);
  assert.equal(found[0].length, big.length);
  assert.deepEqual(raw.findEmbeddedJpegs(new Uint8Array(64)), []);
  // a preview that ends exactly at the last byte of the file (a plain .jpg is one) is found too
  assert.equal(raw.findEmbeddedJpegs(big).length, 1);
});

test('RAW orientation is read from the TIFF header, little or big endian', () => {
  const le = Uint8Array.from([0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0]);
  assert.equal(raw.tiffOrientation(le, 0), 6);
  const be = Uint8Array.from([0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 8, 0, 0, 0, 0, 0, 0]);
  assert.equal(raw.tiffOrientation(be, 0), 8);
  assert.equal(raw.tiffOrientation(new Uint8Array(4), 0), 0);
  assert.deepEqual(raw.orientationMatrix(6, 300, 200), { m: [0, 1, -1, 0, 200, 0], swap: true });
  assert.equal(raw.orientationMatrix(1, 3, 2).swap, false);
});

test('the new image targets are offered, and never the format the file already is', () => {
  const png = actions.targetsFor('image', 'png');
  assert.ok(png.includes('image:jxl') && png.includes('image:gif'));
  assert.ok(!actions.targetsFor('image', 'gif').includes('image:gif'));
  assert.ok(!actions.targetsFor('image', 'jxl').includes('image:jxl'));
});

test('every category has at least one target', () => {
  for (const cat of ['image', 'pdf', 'data', 'text', 'archive', 'font', 'media', 'unknown']) {
    assert.ok(actions.targetsFor(cat, '').length > 0, `no target for ${cat}`);
  }
});

test('the default target is never a no-op', () => {
  assert.notEqual(actions.defaultActionFor('image', 'png'), 'image:png');
  assert.notEqual(actions.defaultActionFor('data', 'csv'), 'data:csv');
  assert.notEqual(actions.defaultActionFor('text', 'md'), 'text:md');
});

test('a target equal to the source format is not offered', () => {
  assert.ok(!actions.targetsFor('data', 'csv').includes('data:csv'));
  assert.ok(!actions.targetsFor('image', 'png').includes('image:png'));
  assert.ok(!actions.targetsFor('text', 'md').includes('text:md'));
});

test('the real page-range parser handles open ends and clamps', () => {
  assert.deepEqual(pages.parsePages('1-3,7', 10), [0, 1, 2, 6]);
  assert.deepEqual(pages.parsePages('5-', 6), [4, 5]);
  assert.deepEqual(pages.parsePages('-2', 6), [0, 1]);
  assert.deepEqual(pages.parsePages('2', 6), [1]);
  assert.deepEqual(pages.parsePages('3,1,2', 6), [0, 1, 2]);
  assert.deepEqual(pages.parsePages(' 1 - 2 , 5 ', 6), [0, 1, 4]);
});

test('the page-range parser refuses junk instead of returning nothing', () => {
  assert.throws(() => pages.parsePages('99', 6), /bad_page_selection/);
  assert.throws(() => pages.parsePages('abc', 6), /bad_page_selection/);
  assert.throws(() => pages.parsePages('', 6), /bad_page_selection/);
  assert.throws(() => pages.parsePages('0', 6), /bad_page_selection/);
});

/* "Convert all to…" for a list of several kinds: each format maps to the action that gives it for each kind,
   only formats a waiting file can become are offered, and a file in a merge or already done is left alone. */
test('Convert all to… offers the formats the waiting files can become, with how many', () => {
  const j = (category, ext, status = 'queued', action = 'none') => ({ det: { category, ext }, status, action });
  const jobs = [j('image', 'png'), j('image', 'jpg'), j('pdf', 'pdf'), j('data', 'json'), j('text', 'md'),
    j('image', 'gif', 'done', 'image:webp'), j('pdf', 'pdf', 'queued', 'pdf:merge'), j('image', 'bmp', 'running', 'image:png')];
  const got = Object.fromEntries(actions.allToChoices(jobs).map(c => [c.format, [c.label, c.count]]));
  assert.deepEqual(got.png, ['image:png', 2], 'the JPEG and the free PDF (as pages) can become PNG; the PNG cannot');
  assert.deepEqual(got.jpeg, ['image:jpeg', 3], 'two images and the free PDF');
  assert.deepEqual(got.csv, ['data:csv', 1]);
  assert.deepEqual(got.html, ['text:html', 1]);
  assert.equal(got.json, undefined, 'a JSON file is not offered JSON');
  assert.equal(got.md, undefined, 'a Markdown file is not offered Markdown');
  assert.equal(actions.allToAction(j('pdf', 'pdf'), 'png'), 'pdf:png');
  assert.equal(actions.allToAction(j('image', 'png'), 'png'), undefined);
  assert.equal(actions.allToAction(j('data', 'csv'), 'png'), undefined);
  assert.equal(actions.allToEligible(j('pdf', 'pdf', 'queued', 'pdf:merge')), false, 'a PDF in the merge keeps its place');
  assert.equal(actions.allToEligible(j('image', 'png', 'error', 'image:webp')), true, 'a failed file can be changed');
});

/* Pick pages: a tap on a page picture writes the shortest range text, and the box decides what is picked. */
test('pagesToSpec writes the shortest ranges, and pickedPages reads the box back', () => {
  assert.equal(pages.pagesToSpec([0, 1, 2, 6]), '1-3,7');
  assert.equal(pages.pagesToSpec(new Set([4, 1, 2])), '2-3,5');
  assert.equal(pages.pagesToSpec([3]), '4');
  assert.equal(pages.pagesToSpec([]), '');
  assert.equal(pages.pagesToSpec([2, 2, 0]), '1,3');
  assert.deepEqual([...pages.pickedPages('1-3,7', 6)].sort(), [0, 1, 2], 'page 7 is past the end');
  assert.deepEqual([...pages.pickedPages('5-', 6)].sort(), [4, 5]);
  assert.equal(pages.pickedPages('junk', 6).size, 0);
  assert.equal(pages.pickedPages('', 6).size, 0);
  // round trip: what a tap writes is read back as the same pages
  const set = new Set([0, 2, 3, 5]);
  assert.deepEqual([...pages.pickedPages(pages.pagesToSpec(set), 6)].sort(), [...set]);
});

test('looksLikePages filters obvious junk before it reaches the parser', () => {
  assert.equal(pages.looksLikePages('1-3,7'), true);
  assert.equal(pages.looksLikePages(' 2 '), true);
  assert.equal(pages.looksLikePages('all'), false);
  assert.equal(pages.looksLikePages('1;2'), false);
});

test('CSV cells keep leading zeros and trailing zeros as text', () => {
  // mirrors typedCell in run/data.ts
  const typed = (raw) => {
    const t = raw.trim();
    if (t === '') return '';
    if (t === 'true') return true;
    if (t === 'false') return false;
    if (/^-?(0|[1-9]\d*)(\.\d+)?$/.test(t)) {
      const n = Number(t);
      if (String(n) === t && Number.isFinite(n)) return n;
    }
    return raw;
  };
  assert.equal(typed('3'), 3);
  assert.equal(typed('-2.5'), -2.5);
  assert.equal(typed('007'), '007');
  assert.equal(typed('1.50'), '1.50');
  assert.equal(typed('hello'), 'hello');
  assert.equal(typed('true'), true);
  assert.equal(typed(''), '');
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

test('the tar reader stops at the end marker and refuses traversal', () => {
  // one 512-byte header, name "a.txt", size 3, then data, then two zero blocks
  const block = new Uint8Array(512);
  const name = new TextEncoder().encode('a.txt');
  block.set(name, 0);
  const size = new TextEncoder().encode('00000000003');
  block.set(size, 124);
  block[156] = '0'.charCodeAt(0);
  const data = new Uint8Array(512);
  data.set(new TextEncoder().encode('hey'), 0);
  const end = new Uint8Array(1024);
  const tar = new Uint8Array(512 + 512 + 1024);
  tar.set(block, 0); tar.set(data, 512); tar.set(end, 1024);
  const entries = zip.readTar(tar);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].name, 'a.txt');
  assert.equal(entries[0].size, 3);

  const evil = new Uint8Array(block);
  evil.set(new TextEncoder().encode('../../x'), 0);
  assert.throws(() => zip.readTar(evil), /archive_unsafe_path/);
});

/* Queue behaviour around PDF merge: one merge per group, ever. These lock the
   bug where a second merge could be started for the same group (a mid-run
   target change exposed another card's Run button, and a direct runOne on a
   non-carrier had no guard) and where a card that joined the group mid-run was
   marked merged although its pages were not in the result. */
const transpileFrom = (url, rewrites) =>
  ts.transpileModule(readFileSync(url, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  }).outputText.replace(/from '([^']+)'/g, (m, p) => `from '${rewrites[p] ?? p}'`);

// The pool never spawns workers here: every run() stays pending until the test
// resolves it, which is exactly what a mid-run race needs.
writeFileSync(join(dir, 'pool-stub.mjs'), `
export class Pool {
  constructor() { this.calls = []; }
  run(payload, onProgress) {
    let resolve, reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    this.calls.push({ payload, onProgress, resolve, reject });
    return { promise, cancel: () => reject(Object.assign(new Error('canceled'), { canceled: true })) };
  }
}
`);
// The queue reads navigator.deviceMemory for its memory budget. Node only has a global
// navigator from 21 on; without one every run would stop before it reaches the pool.
if (!('navigator' in globalThis)) globalThis.navigator = {};
// .svelte.ts stores use runes; plain TypeScript leaves them as calls.
globalThis.$state = Object.assign((v) => v, { snapshot: (v) => v });
writeFileSync(join(dir, 'queue.mjs'), transpileFrom(new URL('../web/src/lib/store/queue.svelte.ts', import.meta.url), {
  '../core/pool': './pool-stub.mjs',
  '../core/detect': './detect.mjs',
  '../core/actions': './actions.mjs',
  '../core/limits': './limits.mjs',
  '../core/types': './types.mjs'
}));
const { Queue } = await import('file://' + join(dir, 'queue.mjs').replace(/\\/g, '/'));
const { Pool } = await import('file://' + join(dir, 'pool-stub.mjs').replace(/\\/g, '/'));

// Render the real Svelte card on the server so these tests assert the controls
// produced by isAbsorbed + JobCard, rather than only calling queue methods.
const { compile } = await import('svelte/compiler');
const { render } = await import('svelte/server');
const en = JSON.parse(readFileSync(new URL('../web/src/lib/i18n/en.json', import.meta.url), 'utf8'));
writeFileSync(join(dir, 'i18n-stub.mjs'), `
export const i18n = { locale: 'en', dict: ${JSON.stringify(en)}, t: (key, vars) => (i18n.dict[key] ?? key).replace(/\\{(\\w+)\\}/g, (_, name) => vars?.[name] ?? '') };
export const actionLabel = (def) => def.labelKey ? i18n.t(def.labelKey) : def.label;
`);
writeFileSync(join(dir, 'format-stub.mjs'), 'export const fmtSize = (n) => `${n} B`; export const fmtLimit = (n) => `${Math.floor(n / 1048576)} MB`; export const fmtNum = (n, locale) => new Intl.NumberFormat(locale).format(n);');
writeFileSync(join(dir, 'pages-stub.mjs'), 'export const looksLikePages = () => true; export const pagesToSpec = () => ""; export const pickedPages = () => new Set();');
writeFileSync(join(dir, 'thumbs-stub.mjs'), 'export const MAX_THUMBS = 60; export const pdfThumbs = async () => ({ total: 0, urls: [] }); export const dropThumbs = () => {};');
// the account store (a mutable object the tests flip) and the real Save to PixelHop helpers
writeFileSync(join(dir, 'account-stub.mjs'), 'export const account = { signedIn: false, pixelhop: null, family: [] };');
writeFileSync(join(dir, 'pixelhop.mjs'), ts.transpileModule(readFileSync(new URL('../web/src/lib/core/pixelhop.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText);
writeFileSync(join(dir, 'announcements.mjs'), ts.transpileModule(readFileSync(new URL('../web/src/lib/announcements.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText);
for (const name of ['Icon', 'JobCard', 'Announcement']) {
  const url = new URL(`../web/src/lib/components/${name}.svelte`, import.meta.url);
  const compiled = compile(readFileSync(url, 'utf8'), { filename: `${name}.svelte`, generate: 'server' });
  writeFileSync(join(dir, `${name}.mjs`), compiled.js.code
    .replace(/from 'svelte\/internal\/server'/g, `from '${new URL('../node_modules/svelte/src/internal/server/index.js', import.meta.url).href}'`)
    .replace("from './Icon.svelte'", "from './Icon.mjs'")
    .replace(/from 'svelte'/g, `from '${new URL('../node_modules/svelte/src/index-server.js', import.meta.url).href}'`)
    .replace("from '../i18n/index.svelte'", "from './i18n-stub.mjs'")
    .replace("from '../core/actions'", "from './actions.mjs'")
    .replace("from '../core/errors'", "from './errors.mjs'")
    .replace("from '../core/limits'", "from './limits.mjs'")
    .replace("from '../util/format'", "from './format-stub.mjs'")
    .replace("from '../core/pages'", "from './pages-stub.mjs'")
    .replace("from '../core/thumbs'", "from './thumbs-stub.mjs'")
    .replace("from '../account.svelte'", "from './account-stub.mjs'")
    .replace("from '../core/pixelhop'", "from './pixelhop.mjs'")
    .replace("from '../announcements'", "from './announcements.mjs'"));
}
const { default: JobCard } = await import('file://' + join(dir, 'JobCard.mjs').replace(/\\/g, '/'));
const { account: accountStub } = await import('file://' + join(dir, 'account-stub.mjs').replace(/\\/g, '/'));
test('Save to PixelHop shows only for a signed-in person, when it is on, on a result PixelHop takes', () => {
  const noop = () => {};
  const job = (name, type, size) => ({ id: 'j', file: new File(['x'], 'in.jpg'), name: 'in.jpg', size: 10, det: { mime: 'image/jpeg' }, action: 'webp', opts: {}, status: 'done', progress: 1,
    result: { blob: new Blob(['x'], { type }), name, size, saving: 0 } });
  const html = (j) => render(JobCard, { props: { job: j, pdfCount: 0, onAction: noop, onOpt: noop, onRun: noop, onCancel: noop, onRemove: noop, onDownload: noop } }).body;
  const png = job('in.png', 'image/png', 1000);
  assert.ok(!html(png).includes('save-px'), 'a guest has no action');
  accountStub.signedIn = true;
  assert.ok(!html(png).includes('save-px'), 'switched off on the server: no action');
  accountStub.pixelhop = { url: 'https://pixel.example.org', max: 20 << 20 };
  const on = html(png);
  assert.ok(on.includes('save-px') && on.includes('Save to PixelHop'), 'signed in, on, a PNG: the action');
  assert.ok(!on.includes(en['save.notice']), 'the confirmation sentence appears once the action is pressed, not before');
  assert.ok(!html(job('in.json', 'application/json', 1000)).includes('save-px'), 'a JSON result is not offered');
  assert.ok(!html(job('in.png', 'image/png', 21 << 20)).includes('save-px'), 'over the cap is not offered');
  accountStub.signedIn = false; accountStub.pixelhop = null;
});

/* When Save to PixelHop is not set up on this FileHop, a signed-in person with a picture result is told why
   (a closed "Where is Save to PixelHop?" fold) instead of the action silently missing. */
test('Save to PixelHop explains itself when it is not set up', () => {
  const noop = () => {};
  const job = (name, type) => ({ id: 'j', file: new File(['x'], 'in.jpg'), name: 'in.jpg', size: 10, det: { mime: 'image/jpeg' }, action: 'webp', opts: {}, status: 'done', progress: 1,
    result: { blob: new Blob(['x'], { type }), name, size: 1000, saving: 0 } });
  const html = (j) => render(JobCard, { props: { job: j, pdfCount: 0, onAction: noop, onOpt: noop, onRun: noop, onCancel: noop, onRemove: noop, onDownload: noop } }).body;
  const png = job('in.png', 'image/png');
  assert.ok(!html(png).includes('px-off'), 'a guest is not told about it');
  accountStub.signedIn = true;
  const off = html(png);
  assert.ok(off.includes('px-off') && off.includes(en['save.off_title'].replace(/[“”]/g, (c) => c)), 'signed in, switched off: the fold');
  assert.ok(!off.includes('save-px'), 'and no dead action');
  assert.ok(!off.includes('Open PixelHop'), 'no PixelHop link when the hub lists none');
  accountStub.family = [{ slug: 'pixelhop', url: 'https://pics.family.example' }];
  assert.ok(html(png).includes('href="https://pics.family.example"'), 'a link to this family\'s PixelHop');
  accountStub.hubUrl = 'https://id.family.example/';
  assert.ok(html(png).includes('href="https://id.family.example/apps/pixelhop"'), 'through the hub launcher when there is a hub');
  delete accountStub.hubUrl;
  assert.ok(!html(job('in.json', 'application/json')).includes('px-off'), 'nothing for a result PixelHop would not take');
  accountStub.pixelhop = { url: 'https://pixel.example.org', max: 20 << 20 };
  assert.ok(!html(png).includes('px-off'), 'switched on: the action instead');
  accountStub.signedIn = false; accountStub.pixelhop = null; accountStub.family = [];
});

function cardButtons(job, jobs) {
  const noop = () => {};
  const { body } = render(JobCard, { props: {
    job, pdfCount: jobs.length, absorbed: actions.isAbsorbed(job, jobs),
    onAction: noop, onOpt: noop, onRun: noop, onCancel: noop, onRemove: noop, onDownload: noop
  } });
  const side = body.match(/<div class="side[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? body;
  return [...side.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g)].map(m =>
    m[1].replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, '').trim()
  );
}

// SSR produces the actual button. Server-rendered markup carries no event
// attributes (handlers live in the compiled component), so the honest
// server-side equivalent of a click invokes the callback the button's onclick
// binds to. Returns the rendered body so callers assert on the same state.
async function invokeCardButton(job, jobs, label, onRun) {
  const { body } = render(JobCard, { props: {
    job, pdfCount: jobs.length, absorbed: actions.isAbsorbed(job, jobs),
    mergeBusy: actions.mergeCarrier(jobs)?.status === 'running',
    onAction() {}, onOpt() {}, onRun, onCancel() {}, onRemove() {}, onDownload() {}
  } });
  const match = [...body.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)].find(m =>
    m[2].replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, '').trim() === label
  );
  assert.ok(match, `real JobCard exposes ${label}`);
  assert.ok(!/\bdisabled\b/.test(match[1]), `${label} is enabled`);
  onRun();
  return body;
}

const pdfFile = (name) => new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], name, { type: 'application/pdf' });
const mergedResult = (name = 'm-merged.pdf') => ({ blob: new Blob([new Uint8Array([1])]), name, size: 1, saving: 0, pages: 3 });

async function queueWith(names) {
  const pool = new Pool();
  const q = new Queue(pool, { onChange: () => {} });
  const jobs = await q.add(names.map(pdfFile));
  return { pool, q, jobs };
}

test('merge only takes the PDFs whose target is Merge, in queue order', async () => {
  const { q, jobs } = await queueWith(['a.pdf', 'b.pdf', 'c.pdf']);
  q.setAction(jobs[0], 'pdf:merge');
  q.setAction(jobs[2], 'pdf:merge'); // b.pdf keeps its Split target
  assert.deepEqual(q.mergeGroup().map(j => j.name), ['a.pdf', 'c.pdf']);
  assert.deepEqual(q.groupFor(jobs[0]).map(f => f.name), ['a.pdf', 'c.pdf']);
  assert.equal(actions.mergeCarrier(q.jobs), jobs[0]);
});

test('runOne on a card that is not the carrier starts nothing', async () => {
  const { pool, q, jobs } = await queueWith(['a.pdf', 'b.pdf']);
  q.setAction(jobs[0], 'pdf:merge');
  q.setAction(jobs[1], 'pdf:merge');
  // not awaited: on the unfixed code this would start a merge and never return
  q.runOne(jobs[1]); // absorbed card: it has no merge of its own
  assert.equal(pool.calls.length, 0, 'a second merge must never be started');
  assert.equal(jobs[1].status, 'queued');
});

test('a running merge keeps its target and its group closed', async () => {
  const { pool, q, jobs } = await queueWith(['a.pdf', 'b.pdf']);
  q.setAction(jobs[0], 'pdf:merge');
  q.setAction(jobs[1], 'pdf:merge');
  const run = q.runOne(jobs[0]);
  assert.equal(pool.calls.length, 1);
  q.setAction(jobs[0], 'pdf:rotate'); // the run already captured its target
  assert.equal(jobs[0].action, 'pdf:merge', 'a running card cannot change target');
  // not awaited for the same reason as above
  q.runOne(jobs[1]); // still the absorbed card: no second merge
  assert.equal(pool.calls.length, 1, 'the group merged exactly once');
  pool.calls[0].resolve(mergedResult());
  await run;
  assert.equal(jobs[0].status, 'done');
  assert.equal(jobs[1].status, 'merged');
});

test('a card that joins the merge mid-run is not marked merged', async () => {
  const { pool, q, jobs } = await queueWith(['a.pdf', 'b.pdf']);
  q.setAction(jobs[0], 'pdf:merge');
  q.setAction(jobs[1], 'pdf:merge');
  const run = q.runOne(jobs[0]); // group snapshot: a.pdf + b.pdf
  const [late] = await q.add([pdfFile('c.pdf')]);
  q.setAction(late, 'pdf:merge'); // joins after the run started
  pool.calls[0].resolve(mergedResult());
  await run;
  assert.equal(jobs[1].status, 'merged', 'b.pdf was in the merge');
  assert.equal(late.status, 'queued', 'c.pdf was not in the merge, so it is not merged');
  assert.equal(actions.mergeCarrier(q.jobs), late, 'the queued joiner carries the next merge');
  assert.equal(actions.isAbsorbed(jobs[0], q.jobs), false, 'a finished result is not absorbed by the next run');
  assert.equal(actions.isAbsorbed(jobs[1], q.jobs), true, 'the absorbed member stays folded beside the completed owner');
  assert.equal(jobs[0].result.name, 'm-merged.pdf', 'the previous download remains on its owner');
  assert.equal(jobs[1].result, undefined, 'an absorbed member has no result of its own');
});

test('bulk target and option changes cannot mutate a running merge', async () => {
  const { pool, q, jobs } = await queueWith(['a.pdf', 'b.pdf', 'c.pdf']);
  q.setAction(jobs[0], 'pdf:merge');
  q.setAction(jobs[1], 'pdf:merge');
  q.setAction(jobs[2], 'pdf:extract');
  const run = q.runOne(jobs[0]);
  q.setActionForCategory('pdf', 'pdf:split');
  q.setOpt(jobs[0], 'pages', '99');
  assert.equal(jobs[0].action, 'pdf:merge');
  assert.deepEqual(jobs[0].opts, {});
  assert.equal(pool.calls[0].payload.action, 'pdf:merge');
  assert.equal(jobs[1].action, 'pdf:split');
  assert.equal(jobs[2].action, 'pdf:split');
  pool.calls[0].resolve(mergedResult());
  await run;
  assert.equal(jobs[0].status, 'done');
  assert.equal(jobs[1].status, 'queued', 'a member that left the running group is not marked merged');
  assert.equal(actions.isAbsorbed(jobs[0], q.jobs), false);
});

test('an earlier queued joiner cannot displace the running merge or hide Cancel', async () => {
  const { pool, q, jobs } = await queueWith(['a.pdf', 'b.pdf', 'c.pdf']);
  q.setAction(jobs[1], 'pdf:merge');
  q.setAction(jobs[2], 'pdf:merge');
  const running = q.runOne(jobs[1]); // fixed payload B+C
  q.setAction(jobs[0], 'pdf:merge'); // earlier A joins after B+C started
  assert.deepEqual(pool.calls[0].payload.group.map(f => f.name), ['b.pdf', 'c.pdf']);
  assert.equal(actions.mergeCarrier(q.jobs), jobs[1], 'running carrier wins globally over earlier queued A');
  assert.equal(actions.isAbsorbed(jobs[1], q.jobs), false);
  assert.deepEqual(cardButtons(jobs[1], q.jobs), [], 'running B has no text button; its X cancels');
  assert.equal(actions.isAbsorbed(jobs[2], q.jobs), true, 'C is already absorbed by running B');
  await q.runOne(jobs[0]);
  assert.equal(pool.calls.length, 1, 'A cannot start a concurrent second merge');
  assert.equal(jobs[1].status, 'running');
  pool.calls[0].resolve(mergedResult('bc.pdf'));
  await running;
  assert.equal(jobs[0].status, 'queued', 'late A is not claimed by B+C');
  assert.equal(jobs[2].status, 'merged');
  assert.equal(actions.mergeCarrier(q.jobs), jobs[0], 'A becomes eligible only after B finishes');
});

test('bulk Merge selection preserves completed result ownership and Download', async () => {
  const { pool, q, jobs } = await queueWith(['a.pdf', 'b.pdf']);
  q.setAction(jobs[0], 'pdf:merge');
  q.setAction(jobs[1], 'pdf:merge');
  const run = q.runOne(jobs[0]);
  pool.calls[0].resolve(mergedResult('finished.pdf'));
  await run;
  const result = jobs[0].result;
  q.setActionForCategory('pdf', 'pdf:merge'); // clicking the already-selected target
  assert.equal(jobs[0].status, 'done');
  assert.equal(jobs[0].result, result, 'same-action bulk selection does not clear the result');
  assert.equal(jobs[0].result.name, 'finished.pdf');
  assert.deepEqual(cardButtons(jobs[0], q.jobs), [en['job.download']]);
  q.setActionForCategory('pdf', 'pdf:split'); // another target: the chip must do something
  assert.equal(jobs[0].action, 'pdf:split');
  assert.equal(jobs[0].status, 'queued', 'a different bulk target re-queues the finished card');
  assert.equal(jobs[1].status, 'queued', 'and the card that was folded into the merge');
  assert.deepEqual(cardButtons(jobs[0], q.jobs), [en['job.run']]);
});

test('a failed carrier beside a queued member exposes error and Retry in the real card', async () => {
  const { pool, q, jobs } = await queueWith(['a.pdf', 'b.pdf']);
  q.setAction(jobs[0], 'pdf:merge');
  q.setAction(jobs[1], 'pdf:merge');
  const failed = q.runOne(jobs[0]);
  pool.calls[0].reject(new Error('worker_crash'));
  await failed;
  assert.equal(jobs[0].status, 'error');
  assert.equal(actions.isAbsorbed(jobs[0], q.jobs), false, 'an error is never absorbed by another run');
  const { body } = render(JobCard, { props: {
    job: jobs[0], pdfCount: jobs.length, absorbed: actions.isAbsorbed(jobs[0], q.jobs),
    onAction() {}, onOpt() {}, onRun() {}, onCancel() {}, onRemove() {}, onDownload() {}
  } });
  assert.match(body, /class="err"/, 'the error remains visible');
  assert.match(body, /err\.worker_crash|Worker crashed|worker/i, 'the error text remains visible');
  assert.deepEqual(cardButtons(jobs[0], q.jobs), [en['job.retry']], 'Retry remains available; Remove is the row X');
});

test('completion uses the execution action, not mutable card state', async () => {
  const { pool, q, jobs } = await queueWith(['a.pdf', 'b.pdf']);
  q.setAction(jobs[0], 'pdf:merge');
  q.setAction(jobs[1], 'pdf:merge');
  const run = q.runOne(jobs[0]);
  // Simulate state changing through any unforeseen path: the run must still
  // finish its own merge group, rather than silently skipping that completion.
  jobs[0].action = 'pdf:rotate';
  pool.calls[0].resolve(mergedResult());
  await run;
  assert.equal(jobs[0].result.name, 'm-merged.pdf');
  assert.equal(jobs[1].status, 'merged');
});

test('a queued joiner runs next and every completed merge keeps its result', async () => {
  const { pool, q, jobs } = await queueWith(['a.pdf', 'b.pdf']);
  q.setAction(jobs[0], 'pdf:merge');
  q.setAction(jobs[1], 'pdf:merge');
  const first = q.runOne(jobs[0]);
  const [late] = await q.add([pdfFile('c.pdf')]);
  q.setAction(late, 'pdf:merge');
  pool.calls[0].resolve(mergedResult('first.pdf'));
  await first;
  assert.equal(actions.isAbsorbed(jobs[0], q.jobs), false);
  const second = q.runOne(late);
  assert.equal(pool.calls.length, 2, 'the queued joiner is the next execution carrier');
  assert.deepEqual(pool.calls[1].payload.group.map(f => f.name), ['a.pdf', 'b.pdf', 'c.pdf'], 'queue order, although C carries it');
  pool.calls[1].resolve(mergedResult('second.pdf'));
  await second;
  assert.equal(jobs[0].result.name, 'first.pdf', 'the next merge does not replace the old result');
  assert.equal(late.result.name, 'second.pdf');
  assert.equal(actions.isAbsorbed(jobs[0], q.jobs), false);
  assert.equal(actions.isAbsorbed(late, q.jobs), false);
  const doneResults = q.jobs.filter(j => j.status === 'done' && j.result).map(j => j.result.name);
  assert.deepEqual(doneResults, ['first.pdf', 'second.pdf'], 'both outputs stay downloadable');
  assert.equal(q.doneCount, 2, 'done results and absorbed membership are separate counts');
});

test('a failed carrier exposes a queued member, and that member\'s success folds the failed card in', async () => {
  const { pool, q, jobs } = await queueWith(['a.pdf', 'b.pdf']);
  q.setAction(jobs[0], 'pdf:merge');
  q.setAction(jobs[1], 'pdf:merge');
  const failed = q.runOne(jobs[0]);
  pool.calls[0].reject(new Error('worker_crash'));
  await failed;
  assert.equal(jobs[0].status, 'error');
  assert.equal(jobs[0].error, 'worker_crash');
  assert.equal(actions.mergeCarrier(q.jobs), jobs[1]);
  assert.equal(actions.isAbsorbed(jobs[1], q.jobs), false, 'the next member exposes Run');
  const next = q.runOne(jobs[1]);
  assert.deepEqual(pool.calls[1].payload.group.map(f => f.name), ['a.pdf', 'b.pdf'], 'queue order, although B carries it');
  pool.calls[1].resolve(mergedResult('after-error.pdf'));
  await next;
  assert.equal(jobs[0].status, 'merged', 'the failed card is inside the result that succeeded');
  assert.equal(jobs[0].error, undefined, 'its old error no longer holds');
  assert.equal(jobs[1].result.name, 'after-error.pdf');
  assert.equal(actions.isAbsorbed(jobs[1], q.jobs), false);
  assert.deepEqual(cardButtons(jobs[0], q.jobs), [], 'nothing left to retry on the folded card');
  assert.equal(pool.calls.length, 2, 'the group was merged once after the failure');
});

test('the SSR Retry callback makes failed A the carrier of eligible A+B', async () => {
  const { pool, q, jobs } = await queueWith(['a.pdf', 'b.pdf']);
  q.setAction(jobs[0], 'pdf:merge');
  q.setAction(jobs[1], 'pdf:merge');
  const failed = q.runOne(jobs[0]);
  pool.calls[0].reject(new Error('worker_crash'));
  await failed;
  assert.equal(actions.mergeCarrier(q.jobs), jobs[1], 'the pre-fix carrier incorrectly selects queued B');
  let retried;
  await invokeCardButton(jobs[0], q.jobs, en['job.retry'], () => { retried = q.runOne(jobs[0]); });
  assert.equal(pool.calls.length, 2, 'Retry starts a run instead of silently returning');
  assert.equal(pool.calls[1].payload.id, jobs[0].id, 'failed A owns its retried result');
  assert.deepEqual(pool.calls[1].payload.group.map(f => f.name), ['a.pdf', 'b.pdf']);
  pool.calls[1].resolve(mergedResult('retry-before-b.pdf'));
  await retried;
  assert.equal(jobs[0].status, 'done');
  assert.equal(jobs[1].status, 'merged');
  assert.equal(jobs[0].result.name, 'retry-before-b.pdf');
});

test('SSR Retry is disabled with a visible hint while B runs, then B\'s result folds the failed card in', async () => {
  const { pool, q, jobs } = await queueWith(['a.pdf', 'b.pdf']);
  q.setAction(jobs[0], 'pdf:merge');
  q.setAction(jobs[1], 'pdf:merge');
  const failed = q.runOne(jobs[0]);
  pool.calls[0].reject(new Error('worker_crash'));
  await failed;
  const running = q.runOne(jobs[1]);
  const { body } = render(JobCard, { props: {
    job: jobs[0], pdfCount: jobs.length, absorbed: actions.isAbsorbed(jobs[0], q.jobs),
    mergeBusy: actions.mergeCarrier(q.jobs)?.status === 'running',
    onAction() {}, onOpt() {}, onRun() { assert.fail('disabled Retry must not run'); },
    onCancel() {}, onRemove() {}, onDownload() {}
  } });
  const retry = [...body.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)].find(m =>
    m[2].replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, '').trim() === en['job.retry']
  );
  assert.ok(retry, 'error A keeps Retry beside running B');
  assert.match(retry[1], /\bdisabled\b/);
  const hint = body.match(/<p[^>]*\bid="(retry-wait-[^"]+)"[^>]*>([\s\S]*?)<\/p>/);
  assert.ok(hint, 'the disabled Retry has a visible explanation');
  assert.equal(hint[1], 'retry-wait-' + jobs[0].id, 'the hint belongs to this card');
  assert.equal(hint[2].trim(), en['job.retry_wait'], 'the hint says why in words');
  assert.match(retry[1], new RegExp('aria-describedby="' + hint[1] + '"'), 'the Retry button points at the hint');
  assert.ok(!/title=/.test(retry[1]), 'no title-only explanation');
  assert.match(body, /class="err"/, 'the original error stays visible');
  assert.equal(pool.calls.length, 2, 'B is still the only running merge');
  pool.calls[1].resolve(mergedResult('b-first.pdf'));
  await running;
  // B's result holds A's pages too: the failed card is folded into it
  assert.equal(jobs[0].status, 'merged');
  assert.equal(jobs[1].result.name, 'b-first.pdf');
  const { body: after } = render(JobCard, { props: {
    job: jobs[0], pdfCount: jobs.length, absorbed: actions.isAbsorbed(jobs[0], q.jobs),
    mergeBusy: actions.mergeCarrier(q.jobs)?.status === 'running',
    onAction() {}, onOpt() {}, onRun() {}, onCancel() {}, onRemove() {}, onDownload() {}
  } });
  assert.ok(!/retry-wait-/.test(after), 'the hint is gone once no merge runs');
  assert.ok(!/class="err"/.test(after), 'and so is the old error');
  assert.deepEqual(cardButtons(jobs[0], q.jobs), []);
  assert.equal(pool.calls.length, 2, 'no third merge');
});

test('canceling or removing a member never marks it merged or restores its file', async () => {
  const { pool, q, jobs } = await queueWith(['a.pdf', 'b.pdf']);
  q.setAction(jobs[0], 'pdf:merge');
  q.setAction(jobs[1], 'pdf:merge');
  const first = q.runOne(jobs[0]);
  q.cancel(jobs[1]);
  assert.equal(jobs[1].status, 'canceled');
  assert.equal(actions.isAbsorbed(jobs[1], q.jobs), false, 'a stopped member keeps its own Retry');
  pool.calls[0].resolve(mergedResult('kept.pdf'));
  await first;
  assert.equal(jobs[1].status, 'canceled', 'completion does not overwrite cancellation');
  q.remove(jobs[1]);
  assert.deepEqual(q.jobs, [jobs[0]]);
  const retry = q.runOne(jobs[0]);
  assert.deepEqual(pool.calls[1].payload.group.map(f => f.name), ['a.pdf']);
  pool.calls[1].resolve(mergedResult('without-removed.pdf'));
  await retry;
  assert.equal(jobs[0].result.name, 'without-removed.pdf');
});

test('canceling a running carrier leaves other members runnable and removal is final', async () => {
  const { pool, q, jobs } = await queueWith(['a.pdf', 'b.pdf']);
  q.setAction(jobs[0], 'pdf:merge');
  q.setAction(jobs[1], 'pdf:merge');
  const canceled = q.runOne(jobs[0]);
  q.cancel(jobs[0]);
  await canceled;
  assert.equal(jobs[0].status, 'canceled');
  assert.equal(actions.mergeCarrier(q.jobs), jobs[1]);
  assert.equal(actions.isAbsorbed(jobs[1], q.jobs), false);
  const next = q.runOne(jobs[1]);
  assert.deepEqual(pool.calls[1].payload.group.map(f => f.name), ['b.pdf']);
  q.remove(jobs[0]);
  assert.deepEqual(q.jobs, [jobs[1]]);
  pool.calls[1].resolve(mergedResult('after-cancel.pdf'));
  await next;
  assert.equal(jobs[1].result.name, 'after-cancel.pdf');
  q.remove(jobs[1]);
  assert.deepEqual(q.jobs, []);
  assert.equal(pool.calls.length, 2);
});

test('a merge stopped while it ran can be tried again and joins the same PDFs', async () => {
  const { pool, q, jobs } = await queueWith(['a.pdf', 'b.pdf']);
  q.setAction(jobs[0], 'pdf:merge');
  q.setAction(jobs[1], 'pdf:merge');
  const stopped = q.runOne(jobs[0]);
  q.cancel(jobs[0]);
  await stopped;
  assert.equal(jobs[0].status, 'canceled');
  assert.equal(actions.isAbsorbed(jobs[0], q.jobs), false, 'the stopped card is not shown as folded into a merge');
  assert.deepEqual(cardButtons(jobs[0], q.jobs), [en['job.retry']], 'Retry; Remove is the row X');
  const again = q.runOne(jobs[0]);
  assert.equal(pool.calls.length, 2, 'Retry starts the merge again');
  assert.deepEqual(pool.calls[1].payload.group.map(f => f.name), ['a.pdf', 'b.pdf']);
  pool.calls[1].resolve(mergedResult('again.pdf'));
  await again;
  assert.equal(jobs[0].status, 'done');
  assert.equal(jobs[1].status, 'merged');
});

test('runAll runs the merge once and skips the absorbed cards', async () => {
  const { pool, q, jobs } = await queueWith(['a.pdf', 'b.pdf', 'c.pdf']);
  q.setAction(jobs[0], 'pdf:merge');
  q.setAction(jobs[1], 'pdf:merge');
  const all = q.runAll();
  const merges = pool.calls.filter(c => c.payload.action === 'pdf:merge');
  assert.equal(merges.length, 1);
  assert.equal(merges[0].payload.id, jobs[0].id);
  for (const c of pool.calls) c.resolve(mergedResult());
  await all;
});

process.on('exit', () => rmSync(dir, { recursive: true, force: true }));

/* U-1: the family list in the app is the family manifest (hop-assets apps.json, copied to tools/hop-apps.json),
   minus FileHop itself, in names and marks only: the addresses come from this installation's hub. */
test('FAMILY in App.svelte equals the family manifest, without FileHop, and carries no address', () => {
  const src = readFileSync(new URL('../web/src/App.svelte', import.meta.url), 'utf8');
  const block = src.match(/const FAMILY = \[([\s\S]*?)\n  \];/)[1];
  const got = [...block.matchAll(/\{ slug: '([^']+)', name: '([^']+)', mark: '([^']+)' \}/g)]
    .map(m => ({ slug: m[1], name: m[2], mark: m[3] }));
  const manifest = JSON.parse(readFileSync(new URL('./hop-apps.json', import.meta.url), 'utf8'));
  const want = manifest.apps.filter(a => a.public && a.slug !== 'filehop').map(a => ({ slug: a.slug, name: a.name }));
  assert.deepEqual(got.map(({ slug, name }) => ({ slug, name })), want);
  assert.ok(!/url:/.test(block), 'no address written into the family list');
  for (const a of got) {
    assert.equal(a.mark, a.slug === 'hub' ? '/hop-id-mark.png' : `/hop-marks/${a.slug}.svg`);
    assert.ok(existsSync(new URL(`../web/public${a.mark}`, import.meta.url)), `${a.mark} is vendored`);
  }
});

/* No link a person clicks goes to the public hel.ink apps; family, Help, Terms,
   Announcements and "Part of" follow the hub (account.family / account.hubUrl) or are left out. */
test('"Part of" names HEL.ink, never the old long name', () => {
  const src = readFileSync(new URL('../web/src/App.svelte', import.meta.url), 'utf8');
  assert.ok(!src.includes('Hop Easy Link'));
  assert.equal((src.match(/\{#if i > 0\}<b>HEL\.ink<\/b>\{\/if\}/g) ?? []).length, 2, 'sidebar and footer');
});

test('App.svelte links to the configured hub and its apps, never to *.hel.ink', () => {
  const src = readFileSync(new URL('../web/src/App.svelte', import.meta.url), 'utf8');
  assert.equal(src.match(/href="https?:\/\/([a-z]+\.)?hel\.ink[^"]*"/g), null);
  assert.match(src, /account\.family\.find/);
  for (const page of ['help', 'terms', 'announcements']) assert.ok(src.includes(`href="{feedbackHub}/${page}"`), page);
  assert.equal((src.match(/\{#each family as app \(app\.slug\)\}/g) ?? []).length, 2, 'sidebar and footer read the hub list');
});

test('the top bar has no app grid; the family list lives in the footer', () => {
  const src = readFileSync(new URL('../web/src/App.svelte', import.meta.url), 'utf8');
  assert.ok(!/class="apps/.test(src) && !/SWITCHER/.test(src));
  assert.match(src, /\{#each family as app/);
  assert.match(src, /href=\{withLang\('\/changelog'\)\}/); // the link keeps the language of a per-language address
});

test('the changelog scripts list FileHop and the snapshot is FileHop only', () => {
  const py = readFileSync(new URL('../scripts/build-changelog.py', import.meta.url), 'utf8');
  assert.match(py, /PUBLIC = \{[^}]*"FileHop": "FileHop"/);
  const snap = JSON.parse(readFileSync(new URL('../web/changelog.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(snap.sources), ['FileHop']);
  assert.ok(snap.entries.length > 0 && snap.entries.every(e => e.repo === 'FileHop'));
});

/* The X at the end of every row (owner request): one button per row, last in the card, with the file name in
   its label. A running file is stopped (other files keep running); anything else leaves the list. */
function rowX(job, jobs) {
  const noop = () => {};
  const { body } = render(JobCard, { props: {
    job, pdfCount: jobs.length, absorbed: actions.isAbsorbed(job, jobs),
    onAction: noop, onOpt: noop, onRun: noop, onCancel: noop, onRemove: noop, onDownload: noop
  } });
  const all = [...body.matchAll(/<button\b([^>]*)>/g)].map(m => m[1]);
  const x = all.filter(a => /data-rm/.test(a));
  assert.equal(x.length, 1, 'exactly one X per row');
  assert.ok(/data-rm/.test(all[all.length - 1]), 'the X is the last control of the card');
  return x[0].match(/aria-label="([^"]*)"/)[1];
}
const label = (key, name) => en[key].replace('{name}', name);

test('every state has one X with the file name: Cancel while running, Remove otherwise', async () => {
  const { q, jobs } = await queueWith(['a.pdf', 'b.pdf', 'c.pdf']);
  for (const j of jobs) q.setAction(j, 'pdf:split');
  assert.equal(rowX(jobs[0], q.jobs), label('job.remove_file', 'a.pdf'), 'queued');
  const run = q.runOne(jobs[1]);
  assert.equal(rowX(jobs[1], q.jobs), label('job.cancel_file', 'b.pdf'), 'running');
  q.cancel(jobs[1]); await run;
  assert.equal(jobs[1].status, 'canceled');
  assert.equal(rowX(jobs[1], q.jobs), label('job.remove_file', 'b.pdf'), 'stopped');
  jobs[2].status = 'done'; jobs[2].result = mergedResult('c-out.pdf');
  assert.equal(rowX(jobs[2], q.jobs), label('job.remove_file', 'c.pdf'), 'done');
  jobs[2].status = 'error'; jobs[2].error = 'cannot_decode';
  assert.equal(rowX(jobs[2], q.jobs), label('job.remove_file', 'c.pdf'), 'failed');
});

test('X on a queued file removes only it, before anything is processed', async () => {
  const { pool, q, jobs } = await queueWith(['a.pdf', 'b.pdf', 'c.pdf']);
  q.remove(jobs[1]);
  assert.deepEqual(q.jobs.map(j => j.name), ['a.pdf', 'c.pdf']);
  assert.equal(pool.calls.length, 0, 'nothing was started');
});

test('X on a running file stops that file only; the others keep running', async () => {
  const { pool, q, jobs } = await queueWith(['a.pdf', 'b.pdf']);
  for (const j of jobs) q.setAction(j, 'pdf:split');
  const ra = q.runOne(jobs[0]);
  const rb = q.runOne(jobs[1]);
  assert.equal(pool.calls.length, 2);
  q.cancel(jobs[0]);
  await ra;
  assert.equal(jobs[0].status, 'canceled');
  assert.equal(jobs[1].status, 'running', 'the other file is untouched');
  pool.calls[1].resolve(mergedResult('b-out.pdf'));
  await rb;
  assert.equal(jobs[1].status, 'done');
});

test('removing a finished file leaves the others and their results alone', async () => {
  const { pool, q, jobs } = await queueWith(['a.pdf', 'b.pdf']);
  q.setAction(jobs[0], 'pdf:split');
  const ra = q.runOne(jobs[0]);
  pool.calls[0].resolve(mergedResult('a-out.pdf'));
  await ra;
  const kept = jobs[0].result;
  q.remove(jobs[1]);
  assert.deepEqual(q.jobs.map(j => j.name), ['a.pdf']);
  assert.equal(jobs[0].status, 'done');
  assert.equal(jobs[0].result, kept);
});

test('merge group: removing a member keeps the group sound', async () => {
  const { pool, q, jobs } = await queueWith(['a.pdf', 'b.pdf', 'c.pdf']);
  for (const j of jobs) q.setAction(j, 'pdf:merge');
  q.remove(jobs[0]); // the carrier: the next queued PDF takes over
  assert.equal(actions.mergeCarrier(q.jobs), jobs[1]);
  assert.deepEqual(q.groupFor(jobs[1]).map(f => f.name), ['b.pdf', 'c.pdf']);
  q.remove(jobs[2]); // one member left: it goes back to nothing chosen, never a silent Split
  assert.equal(jobs[1].action, 'none');
  assert.equal(jobs[1].status, 'queued');
  assert.equal(pool.calls.length, 0);
});

test('merge group: removing the merged result frees the folded members; removing a folded member keeps the result', async () => {
  const { pool, q, jobs } = await queueWith(['a.pdf', 'b.pdf', 'c.pdf']);
  for (const j of jobs) q.setAction(j, 'pdf:merge');
  const run = q.runOne(jobs[0]);
  pool.calls[0].resolve(mergedResult());
  await run;
  assert.deepEqual(jobs.map(j => j.status), ['done', 'merged', 'merged']);
  q.remove(jobs[2]); // a folded member: the result stays
  assert.equal(jobs[0].status, 'done');
  assert.ok(jobs[0].result);
  q.remove(jobs[0]); // the result itself: b.pdf is a waiting PDF again, not an orphan
  assert.equal(jobs[1].status, 'queued');
  assert.equal(jobs[1].action, 'none', 'alone, it waits for the person to choose');
});

/* The dashboard (/dashboard) lives in App.svelte next to the public page. There is no DOM
   library in this repository, so these read the component's source for what the family
   chrome spec fixes: one list of HOP family apps without FileHop itself, no separate gear
   button in the dashboard topbar (settings sit in the account menu), and every string the
   dashboard uses present in all nine languages. */
test('dashboard chrome follows the family spec', () => {
  const src = readFileSync(new URL('../web/src/App.svelte', import.meta.url), 'utf8');
  const start = src.indexOf('<div class="shell"');
  const end = src.indexOf('<div class="app">');
  assert.ok(start > 0 && end > start, 'dashboard block found');
  const dash = src.slice(start, src.indexOf('</main>', start));
  assert.ok(dash.includes('class="shell-side"') && dash.includes('class="topbar shell-top"'), 'sidebar and topbar exist');
  assert.ok(dash.includes('{#each family as app'), 'the HOP family list is in the sidebar');
  assert.ok(!src.includes("slug: 'filehop'"), 'FileHop is not in its own family list');
  assert.ok(dash.includes('{@render tools()}'), 'topbar uses the shared tools (add, language, theme, account)');
  const t0 = src.indexOf('{#snippet tools()}');
  const tools = src.slice(t0, src.indexOf('{/snippet}', t0));
  assert.ok(!tools.includes('tsettings'), 'no standalone gear button in the top bar (action, language, theme, account)');
  assert.ok(tools.includes('class="acct-item"') && tools.includes('nav.settings'), 'dashboard settings are in the account menu');
  assert.ok(!/class="hero/.test(dash), 'no marketing hero on the dashboard');
  assert.ok(dash.includes('{@render workspace()}') && dash.includes('class="dash-card"'), 'workspace and account card');
});

test('every string the dashboard adds exists in all locales', () => {
  const dir = new URL('../web/src/lib/i18n/', import.meta.url);
  const files = readdirSync(dir).filter((x) => x.endsWith('.json'));
  assert.equal(files.length, 9);
  for (const f of files) {
    const d = JSON.parse(readFileSync(new URL(f, dir), 'utf8'));
    for (const k of ['dash.title', 'dash.convert', 'dash.menu', 'dash.account', 'dash.never_uploaded']) {
      assert.ok(typeof d[k] === 'string' && d[k].trim(), `${f} lacks ${k}`);
    }
  }
});

/* K-7: robots.txt points at the sitemap. The sitemap itself is written by the Go server (one entry per public page,
   with the nine language alternates and x-default; internal/app/lang_test.go), so no static copy may linger. */
test('robots.txt has the Sitemap line, and there is no static sitemap.xml left to go stale', () => {
  const pub = (f) => readFileSync(new URL(`../web/public/${f}`, import.meta.url), 'utf8');
  assert.equal(existsSync(new URL('../web/public/sitemap.xml', import.meta.url)), false);
  assert.match(pub('robots.txt'), /^Sitemap: https:\/\/file\.hel\.ink\/sitemap\.xml$/m);
  assert.match(pub('robots.txt'), /^Disallow: \/dashboard$/m);
});

/* Settings stay reachable without a gear in the top bar: a footer item for everyone (guests included)
   and an item in the account menu for people signed in. */
test('settings are reachable by guests (footer) and by signed-in people (account menu), not by a top-bar gear', () => {
  const src = readFileSync(new URL('../web/src/App.svelte', import.meta.url), 'utf8');
  const foot = src.slice(src.indexOf('<footer'), src.indexOf('</footer>'));
  assert.match(foot, /<button class="ft-link" type="button" data-settings onclick=\{\(\) => \(settingsOpen = true\)\}>\{i18n\.t\('nav\.settings'\)\}<\/button>/);
  assert.ok(!/\{#if account/.test(foot), 'the footer item is not behind a sign-in check');
  const t0 = src.indexOf('{#snippet tools()}');
  const menu = src.slice(src.indexOf('<div class="acct-menu">', t0), src.indexOf('</details>', t0));
  assert.ok(menu.includes('settingsOpen = true') && menu.includes("nav.settings") && !/\{#if dash\}/.test(menu), 'account menu item, on every page');
});

/* Family preference cookies (dokumen KONTRAK-PREFERENSI): hop_theme and hop_lang, for the whole family on
   *.hel.ink and for this host elsewhere, plain text, one year, SameSite=Lax, never HttpOnly. */
writeFileSync(join(dir, 'prefs.mjs'), ts.transpileModule(readFileSync(new URL('../web/src/lib/util/prefs.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText);
const prefs = await import('file://' + join(dir, 'prefs.mjs').replace(/\\/g, '/'));

test('the family cookies are set for .hel.ink on the family hosts and for this host elsewhere', () => {
  for (const host of ['file.hel.ink', 'hel.ink', 'pay.hel.ink']) {
    assert.equal(prefs.prefCookie('hop_theme', 'dark', host), 'hop_theme=dark; Path=/; Max-Age=31536000; SameSite=Lax; domain=.hel.ink; Secure');
  }
  for (const host of ['localhost', 'files.example.org', 'hel.ink.example.org', 'nothel.ink']) {
    assert.equal(prefs.prefCookie('hop_lang', 'pt-BR', host), 'hop_lang=pt-BR; Path=/; Max-Age=31536000; SameSite=Lax');
  }
  assert.equal(prefs.readCookie('hop_lang', 'hop_ui=clean; hop_lang=zh-CN; x=1'), 'zh-CN');
  assert.equal(prefs.readCookie('hop_lang', 'xhop_lang=de'), null);
});

test('theme.js and changelog.js write the family cookies exactly as prefs.ts does', () => {
  const pub = (f) => readFileSync(new URL(`../web/public/${f}`, import.meta.url), 'utf8');
  for (const f of ['theme.js', 'changelog.js']) {
    const src = pub(f);
    assert.ok(src.includes("'; Path=/; Max-Age=31536000; SameSite=Lax'"), f);
    assert.ok(src.includes("/(^|\\.)hel\\.ink$/.test(location.hostname) ? '; domain=.hel.ink; Secure' : ''"), f);
    assert.ok(readFileSync(new URL('../web/src/lib/util/prefs.ts', import.meta.url), 'utf8').includes('/(^|\\.)hel\\.ink$/'), 'prefs.ts');
  }
  assert.match(pub('changelog.js'), /setPref\('hop_theme', next\);\s*try \{ localStorage\.setItem\('hop-theme', next\)/);
  assert.match(pub('changelog.js'), /setPref\('hop_lang', a\.getAttribute\('data-lang'\)\);\s*try \{ localStorage\.setItem\('hop-lang'/);
});

/* theme.js runs before the first paint: cookie, then the old key (moved once into the cookie), then the system. */
test('theme.js reads hop_theme first, moves the old key into it once, and leaves anything else to the system', async () => {
  const { runInNewContext } = await import('node:vm');
  const src = readFileSync(new URL('../web/public/theme.js', import.meta.url), 'utf8');
  const run = (cookie, stored, host = 'localhost') => {
    const written = [];
    const document = { documentElement: { dataset: {} } };
    Object.defineProperty(document, 'cookie', { get: () => cookie, set: (v) => written.push(v) });
    runInNewContext(src, { document, location: { hostname: host }, localStorage: { getItem: (k) => (k === 'hop-theme' ? stored : null) } });
    return { theme: document.documentElement.dataset.theme, written };
  };
  assert.deepEqual(run('hop_theme=dark', 'light'), { theme: 'dark', written: [] });
  assert.deepEqual(run('', 'light'), { theme: 'light', written: ['hop_theme=light; Path=/; Max-Age=31536000; SameSite=Lax'] });
  assert.deepEqual(run('', 'dark', 'file.hel.ink').written, ['hop_theme=dark; Path=/; Max-Age=31536000; SameSite=Lax; domain=.hel.ink; Secure']);
  assert.deepEqual(run('hop_theme=system', 'dark'), { theme: undefined, written: [] });
  assert.deepEqual(run('', null), { theme: undefined, written: [] });
});



/* U-3: the family palette (hop_palette) is applied by theme.js before paint, on the dashboard only; the cookie is written like hop_theme. */
test('theme.js sets data-palette from hop_palette on the dashboard only, and anything but mist/sand is classic (no attribute)', async () => {
  const { runInNewContext } = await import('node:vm');
  const src = readFileSync(new URL('../web/public/theme.js', import.meta.url), 'utf8');
  const pal = (cookie, path) => {
    const document = { documentElement: { dataset: {} } };
    Object.defineProperty(document, 'cookie', { get: () => cookie, set: () => {} });
    runInNewContext(src, { document, location: { hostname: 'localhost', pathname: path }, localStorage: { getItem: () => null } });
    return document.documentElement.dataset.palette;
  };
  assert.equal(pal('hop_palette=mist', '/dashboard'), 'mist');
  assert.equal(pal('hop_theme=dark; hop_palette=sand', '/dashboard'), 'sand');
  for (const junk of ['classic', 'neon', '', 'MIST', 'mist%20', '<x>']) assert.equal(pal('hop_palette=' + junk, '/dashboard'), undefined, junk);
  assert.equal(pal('', '/dashboard'), undefined);
  for (const path of ['/', '/send', '/changelog', '/dashboardx']) assert.equal(pal('hop_palette=mist', path), undefined, 'public page ' + path);
});
test('the palette picker is in the dashboard sidebar only, above the foot, writes hop_palette, and has no transition on a switch', () => {
  const src = readFileSync(new URL('../web/src/App.svelte', import.meta.url), 'utf8');
  const side = src.slice(src.indexOf('<aside class="shell-side"'), src.indexOf('</aside>'));
  assert.match(side, /\{#if dash\}\s*<div class="shell-pal"[\s\S]*?\{\/if\}\s*<nav class="shell-side-foot"/);
  assert.match(src, /setPref\('hop_palette', v\)/);
  const css = readFileSync(new URL('../web/src/app.css', import.meta.url), 'utf8');
  assert.match(css, /:root\.pal-swap \*,[\s\S]*transition: none !important/);
  for (const f of readdirSync(new URL('../web/src/lib/i18n/', import.meta.url)).filter((n) => n.endsWith('.json'))) {
    const d = JSON.parse(readFileSync(new URL(`../web/src/lib/i18n/${f}`, import.meta.url), 'utf8'));
    for (const k of ['palette.label', 'palette.classic', 'palette.mist', 'palette.sand']) assert.ok(typeof d[k] === 'string' && d[k].trim(), `${f} lacks ${k}`);
  }
});
test('the frozen Mist and Sand values are in the stylesheet and Classic has no rule', () => {
  const css = readFileSync(new URL('../web/src/app.css', import.meta.url), 'utf8');
  for (const v of ['#f4f6fc, #0d1120', '#ffffff, #141a2e', '#eef1fa, #1a2138', '#dde2f1, #262e4a', '#faf6f1, #17110d', '#ffffff, #1f1814', '#f5eee6, #271f19', '#ece2d6, #3a2e25']) assert.ok(css.includes(v), v);
  assert.doesNotMatch(css, /data-palette="classic"/);
  assert.doesNotMatch(css, /palette-depth|hop_palette_depth/);
});

/* The family notice card of the dashboard: the items come from the hub through /api/v1/me, nothing is kept in the code;
   closing hides a notice for seven days (key ann-<id>); a critical one cannot be closed; text is drawn as plain text. */
const { default: Announcement } = await import('file://' + join(dir, 'Announcement.mjs').replace(/\\/g, '/'));
const annMod = await import('file://' + join(dir, 'announcements.mjs').replace(/\\/g, '/'));
const { announceKey, parseAnnouncements } = annMod;
const draw = (items) => withStorage({}, () => render(Announcement, { props: { items } }).body).replace(/<!--.*?-->/g, '');
const note = (o = {}) => ({ id: '12', level: 'info', title: 'Scheduled maintenance', body: 'Sunday 02:00 UTC.', closable: true, ...o });
function withStorage(map, fn) {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k) => map[k] ?? null, setItem: (k, v) => { map[k] = v; } } });
  try { return fn(); } finally { if (had) Object.defineProperty(globalThis, 'localStorage', had); else delete globalThis.localStorage; }
}
test('no data means no card and no empty space: the code holds no list of notices', () => {
  assert.equal(annMod.ANNOUNCEMENTS, undefined);
  assert.doesNotMatch(render(Announcement, { props: {} }).body, /announce/);
  assert.doesNotMatch(render(Announcement, { props: { items: [] } }).body, /announce/);
  assert.deepEqual(parseAnnouncements(undefined), []);
  assert.deepEqual(parseAnnouncements('x'), []);
  assert.deepEqual(parseAnnouncements([null, 3, { id: '', title: 'x' }, { id: '1', title: '' }]), []);
});
test('a notice is drawn with its title, its text as the hub wrote it and a labelled close button', () => {
  const body = draw([note()]);
  assert.match(body, /class="announce"/);
  assert.match(body, /<h2[^>]*>Announcement<\/h2>/);
  assert.match(body, /<strong>Scheduled maintenance<\/strong> Sunday 02:00 UTC\./);
  assert.match(body, /<button[^>]*class="announce-x"[^>]*aria-label="Close announcement"/);
  // the same single-language text in every interface language
  assert.match(withStorage({}, () => render(Announcement, { props: { items: [note()], locale: 'ja' } }).body), /Sunday 02:00 UTC\./);
});
test('the title links to the notice when the hub gave a link, and html in the text is shown as text', () => {
  const linked = draw([note({ url: 'https://hel.ink/announcements/12' })]);
  assert.match(linked, /<strong><a href="https:\/\/hel\.ink\/announcements\/12" rel="noopener">Scheduled maintenance<\/a><\/strong>/);
  const evil = draw([note({ title: '<b>Hi</b>', body: '<img src=x onerror=alert(1)>' })]);
  assert.doesNotMatch(evil, /<img|<b>/);
  assert.match(evil, /&lt;img src=x onerror=alert\(1\)>/);
  // the page only keeps http(s) links
  assert.equal(parseAnnouncements([{ id: '1', title: 't', url: 'javascript:alert(1)' }])[0].url, undefined);
});
test('a critical notice has no close button and is shown even if a closed mark exists', () => {
  const crit = note({ id: '9', level: 'critical', closable: false });
  const body = withStorage({ [announceKey('9')]: String(Date.now()) }, () => render(Announcement, { props: { items: [crit] } }).body);
  assert.match(body, /class="announce"/);
  assert.doesNotMatch(body, /announce-x/);
  // the page never trusts closable:true on a critical notice
  assert.equal(parseAnnouncements([{ id: '9', title: 't', level: 'critical', closable: true }])[0].closable, false);
});
test('a closed notice stays away for seven days (key ann-<id>) and then comes back', () => {
  const day = 864e5;
  assert.equal(announceKey('12'), 'ann-12');
  assert.doesNotMatch(withStorage({ [announceKey('12')]: String(Date.now() - day) }, () => render(Announcement, { props: { items: [note()] } }).body), /announce/);
  assert.match(withStorage({ [announceKey('12')]: String(Date.now() - 8 * day) }, () => render(Announcement, { props: { items: [note()] } }).body), /class="announce"/);
  // closing one does not close the next, and only one card is drawn at a time
  const two = [note(), note({ id: '13', title: 'Second notice' })];
  const body = withStorage({ [announceKey('12')]: String(Date.now()) }, () => render(Announcement, { props: { items: two } }).body);
  assert.match(body, /Second notice/);
  assert.equal((withStorage({}, () => render(Announcement, { props: { items: two } }).body).match(/class="announce"/g) ?? []).length, 1);
});
test('the card sits only on the dashboard (not on /send) and nothing in the code lists notices', () => {
  const src = readFileSync(new URL('../web/src/App.svelte', import.meta.url), 'utf8');
  assert.match(src, /\{:else\}\s*<Announcement \/>/);
  const a = readFileSync(new URL('../web/src/lib/announcements.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(a, /VITE_DEMO|ANNOUNCEMENTS/);
});
test('for a signed-in person the logo, Convert and the main button of /send lead to the dashboard, and the account menu has a Dashboard entry', () => {
  const src = readFileSync(new URL('../web/src/App.svelte', import.meta.url), 'utf8');
  assert.match(src, /const home = \$derived\(dash \|\| \(account\.ready && account\.signedIn\) \? '\/dashboard' : '\/'\)/);
  assert.match(src, /<a class="shell-brand" href=\{home\}>/);
  assert.match(src, /<a href=\{home\} aria-current=\{dash \? 'page' : undefined\}>/);
  assert.match(src, /<a class="tbtn primary" href=\{home\}>/);
  assert.match(src, /\{#if !dash\}<a href="\/dashboard">\{i18n\.t\('dash\.nav'\)\}<\/a>\{\/if\}/);
  assert.doesNotMatch(src, /href=\{dash \? '\/dashboard' : '\/'\}/);
});
/* U-2: the sidebar foot is the same in every HOP app, one item per line in a fixed order, then "Part of HEL.ink";
   FileHop writes it twice (the Svelte app and the first view the server paints on /send), and both must agree. */
const footItems = (html) => {
  const start = html.indexOf('<nav class="shell-side-foot"');
  const nav = html.slice(start, html.indexOf('</nav>', start))
    .replace(/\{\{href "([^"]*)"\}\}/g, '$1').replace(/\{withLang\('([^']*)'\)\}/g, '$1')
    .replace(/\{\{t "([^"]*)"\}\}/g, '$1').replace(/\{i18n\.t\('([^']*)'\)\}/g, '$1')
    // Feedback, Help, Terms and Announcement are drawn only with a hub address, the same address in both copies
    .replace(/\{\{if \.(Feedback|Hub)\}\}|\{\{end\}\}|\{#if (feedback|feedbackHub)\}|\{\/if\}/g, '').replace(/\{\{\.Feedback\}\}|\{feedback\}/g, 'FEEDBACK')
    .replace(/\{\{\.Hub\}\}|\{feedbackHub\}/g, 'HUB');
  return [...nav.matchAll(/<li><a href="?([^"\s>]*)"?[^>]*>([^<]*)<\/a><\/li>/g)].map((m) => [m[1], m[2]]);
};
const FOOT = [
  ['HUB/help', 'footer.help'],
  ['FEEDBACK', 'footer.feedback'],
  ['HUB/terms', 'footer.terms'],
  ['/#privacy', 'footer.privacy'],
  ['/changelog', 'footer.changelog'],
  ['https://github.com/navi-crwn/FileHop', 'GitHub'],
  ['HUB/announcements', 'announce.title']
];
test('the sidebar foot lists Help, Feedback, Terms, Privacy, Changelog, GitHub, Announcement in that order, in the app and in the first view', () => {
  const src = readFileSync(new URL('../web/src/App.svelte', import.meta.url), 'utf8');
  const from = src.indexOf('<aside class="shell-side"');
  const side = src.slice(from, src.indexOf('</aside>', from));
  const fv = readFileSync(new URL('../internal/app/firstview.html.tmpl', import.meta.url), 'utf8');
  const fvSide = fv.slice(fv.indexOf('{{define "send"}}'));
  assert.deepEqual(footItems(side), FOOT);
  assert.deepEqual(footItems(fvSide), FOOT);
  // Feedback opens in a new tab, so work in the app is not lost, and exists only where a hub address does
  assert.match(side, /\{#if feedback\}<li><a href=\{feedback\} target="_blank" rel="noopener">/);
  assert.match(fvSide, /\{\{if \.Feedback\}\}<li><a href="\{\{\.Feedback\}\}" target="_blank" rel="noopener">/);
  // nothing else in the foot: Source and Licenses live in the public footer
  assert.doesNotMatch(side, /shell-side-foot[\s\S]*ft-link[\s\S]*<\/aside>/);
  assert.doesNotMatch(fvSide, /shell-side-foot[\s\S]*ft-link[\s\S]*<\/aside>/);
});
test('"Part of HEL.ink" comes right after the foot, as the last element of the dashboard sidebar, and the first view has it too', () => {
  const src = readFileSync(new URL('../web/src/App.svelte', import.meta.url), 'utf8');
  const from = src.indexOf('<aside class="shell-side"');
  const side = src.slice(from, src.indexOf('</aside>', from));
  // it points at this installation's hub, and is left out without one
  assert.match(side, /<\/nav>\s*\{#if feedbackHub\}\s*<a class="ft-part" href=\{feedbackHub\}[\s\S]*<\/a>\s*\{\/if\}\s*$/);
  assert.ok(side.indexOf('shell-side-foot') < side.indexOf('ft-part'));
  const fv = readFileSync(new URL('../internal/app/firstview.html.tmpl', import.meta.url), 'utf8');
  assert.match(fv, /<nav class="shell-side-foot"[\s\S]*?<\/nav>\{\{if \.Hub\}\}<a class="ft-part" href="\{\{\.Hub\}\}"[\s\S]*?<\/aside>/);
});
test('every language has the new Help word and the announcement label', () => {
  for (const f of readdirSync(new URL('../web/src/lib/i18n/', import.meta.url)).filter((n) => n.endsWith('.json'))) {
    const d = JSON.parse(readFileSync(new URL(`../web/src/lib/i18n/${f}`, import.meta.url), 'utf8'));
    for (const k of ['footer.help', 'footer.feedback', 'privacy.feedback', 'privacy.feedback_link', 'announce.title']) assert.ok(typeof d[k] === 'string' && d[k].trim(), `${f} lacks ${k}`);
  }
});

test('the sign-in link of the top bar is shortened on a phone so a long word cannot push the bar past the screen', () => {
  const src = readFileSync(new URL('../web/src/App.svelte', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../web/src/app.css', import.meta.url), 'utf8');
  assert.ok(src.includes('class="tbtn signin"'));
  assert.ok(css.includes('.tbtn.signin { max-width: 6.2rem; overflow: hidden; text-overflow: ellipsis;'));
});

/* The Feedback link (F-1 of the family checklist): {hub}/feedback?app=filehop&from=<screen>&v=<version>; the screen name is
   fixed per route, never the address, so no send code, id, query or fragment can reach the hub. */
const fbSrc = ts.transpileModule(readFileSync(new URL('../web/src/lib/feedback.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
}).outputText;
writeFileSync(join(dir, 'feedback.mjs'), fbSrc);
const fb = await import(pathToFileURL(join(dir, 'feedback.mjs')).href);
test('parseFamily keeps only known slugs with an http(s) address', () => {
  assert.deepEqual(fb.parseFamily([
    { slug: 'hub', url: 'https://id.example/' }, { slug: 'pixelhop', url: 'http://localhost:8003' },
    { slug: 'x', url: 'javascript:alert(1)' }, { slug: 'Bad Slug', url: 'https://a.example' }, null, 'str', { slug: 'payhop' }
  ]), [{ slug: 'hub', url: 'https://id.example' }, { slug: 'pixelhop', url: 'http://localhost:8003' }]);
  assert.deepEqual(fb.parseFamily(undefined), []);
});

test('the Feedback link names the app, a fixed screen and the version, and is empty without a hub address', () => {
  assert.equal(fb.feedbackUrl('https://hel.ink/', '/', '1.4.0'), 'https://hel.ink/feedback?app=filehop&from=home&v=1.4.0');
  assert.equal(fb.feedbackUrl('https://hub.example.org', '/dashboard', 'dev'), 'https://hub.example.org/feedback?app=filehop&from=dashboard&v=dev');
  assert.equal(fb.feedbackUrl('https://hel.ink', '/changelog', ''), 'https://hel.ink/feedback?app=filehop&from=changelog');
  assert.equal(fb.feedbackUrl('', '/', '1.4.0'), '');
  assert.equal(fb.feedbackUrl('javascript:alert(1)', '/', '1.4.0'), '');
  assert.equal(fb.feedbackUrl('not a url', '/', '1.4.0'), '');
});
test('the screen name is never the address: a send code, an id, a query or a fragment does not reach the link', () => {
  for (const path of ['/send?code=123456', '/send#123456', '/send/123456', '/dashboard?x=1#y', '/f/9f8e7d6c', '/nothing/at/all']) {
    const url = fb.feedbackUrl('https://hel.ink', path, '1.4.0');
    assert.ok(!/123456|9f8e7d6c|x=1|nothing/.test(url), url);
    assert.match(url, /from=(send|dashboard|other)&/);
  }
  assert.equal(fb.screenName('/send/'), 'send');
  assert.equal(fb.screenName('/nothing/at/all'), 'other');
  const odd = fb.feedbackUrl('https://hel.ink', '/', '1.0 beta<script>');
  assert.match(odd, /&v=1\.0betascript$/);
});

test('a ZIP whose header lies about a size is refused, not repacked truncated', () => {
  const { zipSync, unzipSync } = require('fflate');
  const big = new Uint8Array(200_000).fill(65);
  const good = zipSync({ 'big.txt': big, 'small.txt': new TextEncoder().encode('hi') });
  assert.doesNotThrow(() => zip.verifyZipEntries(good, unzipSync(good)));
  assert.equal(zip.crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  // Say 1000 bytes in the local header (offset 22) and in the central directory (offset 24).
  const lying = good.slice();
  const dv = new DataView(lying.buffer);
  dv.setUint32(22, 1000, true);
  for (let i = 0; i < lying.length - 4; i++) { // the first central directory entry is big.txt's
    if (dv.getUint32(i, true) === 0x02014b50) { dv.setUint32(i + 24, 1000, true); break; }
  }
  let files;
  try { files = unzipSync(lying); } catch { return; } // fflate refusing it outright is fine too
  assert.equal(files['big.txt'].length, 1000, 'fflate cuts the entry at the size the header claims');
  assert.throws(() => zip.verifyZipEntries(lying, files), /archive_damaged/);
});

test('a ZIP that holds a name twice opens with the later entry, as other programs do', async () => {
  const { zipSync, unzipSync } = await import('fflate');
  const zipped = zipSync({ 'a.txt': new TextEncoder().encode('old'), 'b.txt': new TextEncoder().encode('newer') });
  const at = (sig, nth) => { for (let i = 0, k = 0; i < zipped.length - 4; i++) if (new DataView(zipped.buffer, zipped.byteOffset).getUint32(i, true) === sig && k++ === nth) return i; };
  zipped[at(0x04034b50, 1) + 30] = 0x61; // b.txt is called a.txt, in both places a ZIP writes it
  zipped[at(0x02014b50, 1) + 46] = 0x61;
  const files = unzipSync(zipped);
  assert.equal(new TextDecoder().decode(files['a.txt']), 'newer');
  assert.doesNotThrow(() => zip.verifyZipEntries(zipped, files));
});

test('CSV export escapes formula cells', async () => {
  const Papa = require('papaparse');
  const out = Papa.unparse({ fields: ['a'], data: [['=HYPERLINK("http://evil","x")'], ['+1+1'], ['plain']] }, { escapeFormulae: true });
  assert.match(out, /'=HYPERLINK/);
  assert.match(out, /'\+1\+1/);
  assert.match(out, /\nplain$/);
});

test('a failed card never shows a raw error code: every code maps to a sentence in every language', () => {
  const dirL = new URL('../web/src/lib/i18n/', import.meta.url);
  const dicts = readdirSync(dirL).filter(n => n.endsWith('.json')).map(n => [n, JSON.parse(readFileSync(new URL(n, dirL), 'utf8'))]);
  assert.equal(errors.errorInfo('yaml_parse:bad indentation at line 2', 'data').key, 'err.yaml_parse');
  assert.equal(errors.errorInfo('unsupported_target:image/foo', 'image').key, 'err.unsupported');
  assert.equal(errors.errorInfo('raw_no_preview', 'image').key, 'err.raw_no_preview');
  const odd = errors.errorInfo('something odd happened', 'data');
  assert.equal(odd.key, 'err.generic', 'an unknown message becomes a plain sentence');
  assert.equal(odd.detail, 'something odd happened', 'and the original is kept as a detail');
  for (const key of errors.ERROR_KEYS) {
    for (const [name, d] of dicts) assert.ok(typeof d[key] === 'string' && d[key].trim(), `${key} missing in ${name}`);
  }
});

test('a converter that runs out of memory says so instead of "could not convert"', () => {
  // a 12000 x 12000 picture to JPEG XL stops inside the WebAssembly encoder with "unreachable"
  for (const msg of ['unreachable', 'RuntimeError: unreachable', 'Out of memory', 'Array buffer allocation failed',
    'RangeError: WebAssembly.Memory(): could not allocate memory', 'memory access out of bounds']) {
    const info = errors.errorInfo(msg, 'image');
    assert.equal(info.key, 'err.out_of_memory', msg);
    assert.equal(info.detail, msg, 'the original text stays under technical details');
  }
  assert.equal(errors.errorInfo('something odd happened', 'image').key, 'err.generic');
});

test('a file that is too large is refused before anything starts, and the card says up to which size it works', async () => {
  const limits = await import(pathToFileURL(join(dir, 'limits.mjs')).href);
  const memory = (gb) => Object.defineProperty(globalThis.navigator, 'deviceMemory', { value: gb, configurable: true });
  const MB = 1024 * 1024;
  const card = (job) => render(JobCard, { props: { job, pdfCount: 0, onAction() {}, onOpt() {}, onRun() {}, onCancel() {}, onRemove() {}, onDownload() {} } }).body;
  try {
    memory(undefined);
    const { pool, q, jobs: [job] } = await queueWith(['big.pdf']);
    const at = (action) => Math.floor(limits.largestFile(action, job.det) / MB);
    assert.equal(at('pdf:png'), 169);
    assert.equal(at('archive:gz'), 696, 'a file packed as it is needs less memory');
    assert.equal(at('hash:sha256'), Infinity, 'a checksum works for any size');

    job.action = 'pdf:png';
    job.size = limits.largestFile('pdf:png', job.det) + 1;
    assert.ok(card(job).includes('up to about 169 MB'), 'said as soon as the target is picked');
    await q.runOne(job);
    assert.equal(pool.calls.length, 0, 'nothing was started');
    assert.equal(job.status, 'error');
    const info = errors.errorInfo(job.error, 'pdf');
    assert.equal(info.key, 'err.file_too_large');
    assert.equal(card(job).split('up to about 169 MB').length, 2, 'said once on a refused card');

    memory(8);
    assert.ok(!card({ ...job, status: 'queued', error: undefined }).includes('too large'), 'more memory takes the same file');
    job.size = limits.largestFile('pdf:png', job.det);
    void q.runOne(job);
    assert.equal(pool.calls.length, 1, 'a file of exactly the limit starts');
    memory(32);
    assert.equal(limits.largestFile('archive:zip', job.det), 0xffffffff, 'a ZIP ends at 4 GB whatever the memory');
  } finally { memory(undefined); }
});

test('a broken PDF and an Office file get plain sentences, and the mismatch badge explains itself', async () => {
  assert.equal(errors.errorInfo('Invalid PDF structure.', 'pdf').key, 'err.pdf_damaged');
  assert.equal(errors.errorInfo('Input document to `PDFDocument.load` is encrypted.', 'pdf').key, 'err.pdf_encrypted');
  assert.equal(errors.errorInfo('archive_bad_zip', 'archive', 'doc.docx').key, 'err.office_unsupported');
  // Excel workbooks are read now: their own two sentences, never "Office is not supported"
  assert.equal(errors.errorInfo('xlsx_read:bad', 'data', 'doc.xlsx').key, 'err.xlsx_read');
  assert.equal(errors.errorInfo('xlsx_too_big', 'data', 'doc.xlsx').key, 'err.xlsx_too_big');
  assert.equal((await detect.detectFile(new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04, 20, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])], 'doc.xlsx'))).category, 'data');
  assert.equal(errors.errorInfo('archive_bad_zip', 'archive', 'real.zip').key, 'err.archive_bad_zip');
  // an .xlsx is a ZIP inside: that is not a lying name
  const ZIP_EMPTY = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 20, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal((await detect.detectFile(new File([ZIP_EMPTY], 'doc.xlsx'))).mismatch, false);
  const lying = await detect.detectFile(new File([PNG_1PX], 'notes.txt'));
  const { body } = render(JobCard, { props: {
    job: { id: 'm', file: new File([PNG_1PX], 'notes.txt'), name: 'notes.txt', size: 10, det: lying, action: 'image:webp', opts: {}, status: 'queued', progress: 0 },
    pdfCount: 0, onAction() {}, onOpt() {}, onRun() {}, onCancel() {}, onRemove() {}, onDownload() {}
  } });
  assert.ok(!body.includes('≠'), 'no cryptic symbol');
  assert.ok(body.includes('The name ends in .TXT, but the file inside is PNG'), 'the card says it in words');
});

test('the facts on a finished card are in the language of the page', async () => {
  const done = async (note, extra = {}) => {
    const { body } = render(JobCard, { props: {
      job: { id: 'n', file: new File(['a'], 'a.csv'), name: 'a.csv', size: 1, det: await detect.detectFile(new File(['a,b\n1,2\n'], 'a.csv')), action: 'data:json', opts: {}, status: 'done', progress: 1,
        result: { blob: new Blob(['x']), name: 'a.json', size: 1, saving: 0, note, ...extra } },
      pdfCount: 0, onAction() {}, onOpt() {}, onRun() {}, onCancel() {}, onRemove() {}, onDownload() {}
    } });
    return body.replace(/<!--.*?-->/g, '');
  };
  const { i18n } = await import(pathToFileURL(join(dir, 'i18n-stub.mjs')).href);
  const note = [{ key: 'note.table', vars: { rows: 1234, cols: 6 } }, '800×600'];
  assert.match(await done(note), />Rows: 1,234, columns: 6<.*>800×600</s);
  Object.assign(i18n, { locale: 'de', dict: JSON.parse(readFileSync(new URL('../web/src/lib/i18n/de.json', import.meta.url), 'utf8')) });
  try {
    const de = await done(note, { pages: 1 });
    assert.match(de, />Zeilen: 1\.234, Spalten: 6</);
    assert.match(de, />Seiten: 1</, 'and never "1 Seiten"');
  } finally {
    Object.assign(i18n, { locale: 'en', dict: en });
  }
});

test('a PDF starts with nothing chosen, Convert all leaves it alone, and no card offers Merge', async () => {
  const { pool, q, jobs } = await queueWith(['p1.pdf', 'p2.pdf', 'p3.pdf']);
  assert.deepEqual(jobs.map(j => j.action), ['none', 'none', 'none'], 'no silent Split default');
  await q.runAll();
  assert.equal(pool.calls.length, 0, 'Convert all never runs an action nobody picked');
  await q.runOne(jobs[0]);
  assert.equal(pool.calls.length, 0, 'a card without a target has nothing to run');
  assert.ok(!actions.cardTargets('pdf', 'pdf').includes('pdf:merge'), 'Merge is not a card target');
  const { body } = render(JobCard, { props: { job: jobs[0], pdfCount: 3, onAction() {}, onOpt() {}, onRun() {}, onCancel() {}, onRemove() {}, onDownload() {} } });
  assert.ok(!body.includes('>Merge<'), 'the card has no Merge chip');
  assert.ok(body.includes(en['job.choose_pdf_many']), 'the card says to choose, or to use the Merge button');
  assert.deepEqual(cardButtons(jobs[0], q.jobs), [], 'no Convert button until a target is picked');
});

test('Merge N PDFs joins every waiting PDF in one run, and the order can be changed first', async () => {
  const { pool, q, jobs } = await queueWith(['p1.pdf', 'p2.pdf', 'p3.pdf']);
  q.startMerge();
  assert.deepEqual(q.mergeOrder().map(j => j.name), ['p1.pdf', 'p2.pdf', 'p3.pdf']);
  q.moveInMerge(jobs[2], 0); // drag p3 to the top
  assert.deepEqual(q.mergeOrder().map(j => j.name), ['p3.pdf', 'p1.pdf', 'p2.pdf']);
  q.moveInMerge(jobs[0], 5); // past the end clamps to the last place
  assert.deepEqual(q.mergeOrder().map(j => j.name), ['p3.pdf', 'p2.pdf', 'p1.pdf']);
  await q.add([new File(['x'], 'photo.txt')]);
  assert.equal(q.jobs[3].name, 'photo.txt', 'other cards keep their place');
  const run = q.runAll();
  const pdfRuns = pool.calls.filter(c => c.payload.det.category === 'pdf');
  assert.equal(pdfRuns.length, 1, 'one merge, not three separate runs');
  assert.equal(pdfRuns[0].payload.action, 'pdf:merge');
  assert.deepEqual(pdfRuns[0].payload.group.map(f => f.name), ['p3.pdf', 'p2.pdf', 'p1.pdf'], 'pages in the chosen order');
  pool.calls[0].resolve(mergedResult());
  for (const c of pool.calls.slice(1)) c.resolve(mergedResult('x'));
  await run;
  assert.deepEqual(jobs.map(j => j.status).sort(), ['done', 'merged', 'merged']);
  assert.ok(!jobs.some(j => j.error), 'no card fails with "needs two PDFs"');
});

test('Don\'t merge puts the waiting PDFs back to nothing chosen', async () => {
  const { q, jobs } = await queueWith(['a.pdf', 'b.pdf']);
  q.startMerge();
  q.stopMerge();
  assert.deepEqual(jobs.map(j => j.action), ['none', 'none']);
  assert.equal(q.mergeOrder().length, 0);
});

test('a finished card names its output file and keeps the format choices for another conversion', async () => {
  const pool = new Pool();
  const q = new Queue(pool, { onChange: () => {} });
  const [job] = await q.add([new File([PNG_1PX], 'photo.png')]);
  q.setAction(job, 'image:webp');
  const run = q.runOne(job);
  pool.calls[0].resolve({ blob: new Blob([new Uint8Array([1, 2])], { type: 'image/webp' }), name: 'photo.webp', size: 2, saving: 0.3 });
  await run;
  const { body } = render(JobCard, { props: { job, pdfCount: 0, onAction() {}, onAgain() {}, onOpt() {}, onRun() {}, onCancel() {}, onRemove() {}, onDownload() {} } });
  assert.ok(body.includes('photo.webp'), 'the output file name is shown');
  assert.ok(body.includes(en['job.again']) && body.includes('>JPEG<'), 'other formats are still offered');
  const copy = q.again(job, 'image:jpeg');
  assert.equal(q.jobs.length, 2);
  assert.equal(q.jobs[1], copy, 'the new card sits right under the first');
  assert.equal(copy.status, 'queued');
  assert.equal(job.status, 'done', 'the first result is kept');
  assert.equal(job.result.name, 'photo.webp');
  assert.equal(q.again(job, 'pdf:merge'), undefined, 'merge is never a per-file conversion');
});

test('on the home page the converter sits right under the hero, before the explanations, and only with files', () => {
  const app = readFileSync(new URL('../web/src/App.svelte', import.meta.url), 'utf8');
  const home = app.slice(app.indexOf("{#if !dash && !sendPage}"));
  const conv = home.indexOf('<div class="converter" id="convert">');
  assert.ok(conv > home.indexOf('<section class="hero">'), 'after the hero');
  assert.ok(conv < home.indexOf('class="sec two-things"'), 'before "Two things FileHop does"');
  assert.match(home, /\{#if totalCount > 0\}\s*<!--[^>]*-->\s*<div class="converter"/, 'an empty queue is not drawn on the home page');
  const ws = app.slice(app.indexOf('{#snippet workspace()}'), app.indexOf('{/snippet}', app.indexOf('{#snippet workspace()}')));
  assert.ok(!ws.includes('type="file"'), 'the file picker does not live inside the queue');
  assert.equal((app.match(/type="file"/g) ?? []).length, 1, 'one file picker for every button');
});

test('the home page copy has no developer jargon in any language', () => {
  const keys = ['hero.lead', 'hero.proof', 'how.title', 'how.s1_p', 'how.s2_p', 'how.s3_p', 'home.two_convert_p',
    'formats.images_v', 'formats.hash_v', 'formats.soon', 'privacy.body', 'settings.title', 'nav.settings', 'confirm.drop_ok', 'err.out_of_memory'];
  const jargon = /WASM|WebAssembly|blob URL|File API|main thread|Network tab|\bCPU\b|pandoc|WebCodecs|encoder|max width|Engine/i;
  const dirL = new URL('../web/src/lib/i18n/', import.meta.url);
  for (const n of readdirSync(dirL).filter(f => f.endsWith('.json'))) {
    const d = JSON.parse(readFileSync(new URL(n, dirL), 'utf8'));
    for (const k of keys) assert.ok(!jargon.test(d[k]), `${n} ${k}: ${d[k]}`);
  }
});

test('Send has one name everywhere, and the hero has no second Send button', () => {
  const app = readFileSync(new URL('../web/src/App.svelte', import.meta.url), 'utf8');
  const links = [...app.matchAll(/<a [^>]*href=\{withLang\('\/send'\)\}[^>]*>([\s\S]*?)<\/a>/g)].map(m => m[1]);
  assert.ok(links.length >= 4);
  for (const l of links) assert.match(l, /i18n\.t\('send\.nav'\)/, `a Send link with another label: ${l}`);
  const hero = app.slice(app.indexOf('<section class="hero">'), app.indexOf('</section>', app.indexOf('<section class="hero">')));
  assert.ok(!hero.includes("'/send'"), 'the hero offers converting; Send is in the bar and the card below');
  const dirL = new URL('../web/src/lib/i18n/', import.meta.url);
  for (const n of readdirSync(dirL).filter(f => f.endsWith('.json'))) {
    const d = JSON.parse(readFileSync(new URL(n, dirL), 'utf8'));
    assert.equal(d['send.nav'], d['home.two_send_h'], `${n}: the link says what the section is called`);
  }
});

test('the list survives a reload: files and targets come back, results do not, big lists are not kept', async () => {
  writeFileSync(join(dir, 'persist.mjs'), transpileFrom(new URL('../web/src/lib/store/persist.ts', import.meta.url), {}));
  const persist = await import('file://' + join(dir, 'persist.mjs').replace(/\\/g, '/'));
  const pool = new Pool();
  const q = new Queue(pool, { onChange: () => {} });
  const [img, p1, p2] = await q.add([new File([PNG_1PX], 'photo.png'), pdfFile('a.pdf'), pdfFile('b.pdf')]);
  q.setAction(img, 'image:jpeg');
  q.setOpt(img, 'quality', 60);
  q.startMerge();
  const run = q.runOne(img);
  pool.calls[0].resolve({ blob: new Blob([new Uint8Array([1])]), name: 'photo.jpg', size: 1, saving: 0 });
  await run;
  assert.equal(persist.unsavedResults(q.jobs), 1, 'a result nobody downloaded');
  img.downloaded = true;
  assert.equal(persist.unsavedResults(q.jobs), 0);
  const saved = persist.snapshotJobs(q.jobs);
  assert.deepEqual(saved.map(s => [s.name, s.action]), [['photo.png', 'image:jpeg'], ['a.pdf', 'pdf:merge'], ['b.pdf', 'pdf:merge']]);
  assert.ok(!('result' in saved[0]), 'results are never kept');
  // after the reload: a fresh queue gets the same files back, waiting
  const q2 = new Queue(new Pool(), { onChange: () => {} });
  const back = q2.restore(saved.map(s => ({ ...s, file: new Blob([s.file]) })));
  assert.deepEqual(back.map(j => [j.name, j.action, j.status]), [['photo.png', 'image:jpeg', 'queued'], ['a.pdf', 'pdf:merge', 'queued'], ['b.pdf', 'pdf:merge', 'queued']]);
  assert.equal(back[0].opts.quality, 60, 'the chosen quality too');
  assert.ok(back[0].file instanceof File && back[0].file.name === 'photo.png');
  assert.equal(q2.mergeOrder().length, 2, 'the merge is ready to run again');
  const huge = [{ ...img, size: persist.KEEP_MAX_BYTES + 1 }];
  assert.deepEqual(persist.snapshotJobs(huge), [], 'too big to keep');
  void p1; void p2;
});

/* ---- cut half-way: files that cannot be read, two drops at once ---- */

test('a folder or a vanished file among the dropped ones is left out, the rest still comes in', async () => {
  const q = new Queue(new Pool(), { onChange: () => {} });
  const gone = { name: 'folder', size: 4096, slice: () => ({ arrayBuffer: async () => { throw new DOMException('gone', 'NotFoundError'); } }) };
  let bad = 0;
  const added = await q.add([pdfFile('a.pdf'), gone, pdfFile('b.pdf')], n => { bad = n; });
  assert.deepEqual(added.map(j => j.name), ['a.pdf', 'b.pdf']);
  assert.equal(bad, 1);
});

test('two drops at the same moment together stay within the limit', async () => {
  const q = new Queue(new Pool(), { onChange: () => {} });
  const many = (p) => Array.from({ length: 30 }, (_, i) => pdfFile(`${p}${i}.pdf`));
  const [a, b] = await Promise.all([q.add(many('a')), q.add(many('b'))]);
  assert.equal(q.jobs.length, 50);
  assert.equal(a.length + b.length, 50);
});

test('the same file twice is two cards that convert apart', async () => {
  const { pool, q, jobs } = await queueWith(['a.pdf', 'a.pdf']);
  assert.notEqual(jobs[0].id, jobs[1].id);
  q.setAction(jobs[0], 'hash:md5');
  q.setAction(jobs[1], 'hash:md5');
  const all = q.runAll();
  q.cancel(jobs[0]);
  pool.calls[1].resolve({ blob: new Blob(['x']), name: 'a.md5.txt', size: 1, saving: 0 });
  await all;
  assert.deepEqual(jobs.map(j => j.status), ['canceled', 'done']);
});

test('a part of the app that did not load is not called a damaged file', () => {
  for (const e of ['engine_missing:/assets/x.wasm', 'Failed to fetch dynamically imported module: https://x/assets/pdf-1.js',
    'error loading dynamically imported module: https://x/a.js', 'Importing a module script failed.']) {
    assert.equal(errors.errorInfo(e, 'pdf', 'a.pdf').key, 'err.engine_missing', e);
  }
  assert.equal(errors.errorInfo('file_unreadable', 'pdf', 'a.pdf').key, 'err.file_unreadable');
});

test('the stand-in for Helvetica and Arial is the OFL release, with its licence beside it', async () => {
  // GPL files of pdfjs-dist must not slip back in with an update of the library
  const { execFileSync } = await import('node:child_process');
  execFileSync(process.execPath, [new URL('../web/scripts/copy-pdfjs-assets.mjs', import.meta.url).pathname]);
  const out = new URL('../web/public/vendor/pdfjs/standard_fonts/', import.meta.url);
  const faces = readdirSync(out).filter(f => f.startsWith('Liberation'));
  assert.deepEqual(faces.sort(), readdirSync(new URL('../node_modules/pdfjs-dist/standard_fonts/', import.meta.url)).filter(f => f.startsWith('Liberation')).sort());
  assert.equal(faces.length, 4);
  for (const f of faces) {
    const names = readFileSync(new URL(f, out)).toString('latin1').replace(/\0/g, '');
    assert.match(names, /Version 2\.1\.5/, f);
    assert.match(names, /SIL Open Font License/, f);
  }
  const licence = readFileSync(new URL('LICENSE_LIBERATION', out), 'utf8');
  assert.match(licence, /SIL OPEN FONT LICENSE Version 1\.1/);
  assert.match(licence, /Reserved Font Name Liberation/);
  assert.doesNotMatch(licence, /GNU/);
  // the image decoders come along with their licences; QuickJS, which runs a PDF's own scripts, does not
  const wasm = readdirSync(new URL(`../wasm-${require('pdfjs-dist/package.json').version}/`, out));
  assert.deepEqual(wasm.filter(f => !f.startsWith('LICENSE')).sort(), ['jbig2.wasm', 'openjpeg.wasm', 'qcms_bg.wasm']);
  assert.ok(['LICENSE_JBIG2', 'LICENSE_OPENJPEG', 'LICENSE_QCMS'].every(f => wasm.includes(f)));
});

test('the Docker image gets every file the server embeds, and a data folder it may write in', () => {
  const root = new URL('../', import.meta.url);
  const dockerfile = readFileSync(new URL('Dockerfile', root), 'utf8');
  const goStage = dockerfile.split(/^FROM /m).find(s => s.startsWith('golang'));
  const copied = [...goStage.matchAll(/^COPY (?:--\S+ )?(.+) \S+$/gm)].flatMap(m => m[1].split(' ')).map(p => p.replace(/^\/src\//, ''));
  const embeds = [...readFileSync(new URL('web/embed.go', root), 'utf8').matchAll(/^\/\/go:embed (\S+)/gm)]
    .map(m => 'web/' + m[1].replace(/^all:/, '').replace(/\/\*.*$/, ''));
  assert.equal(embeds.length, 3);
  for (const path of embeds) assert.ok(copied.includes(path), `${path} is not copied for the Go build`);
  assert.match(dockerfile, /COPY --from=go --chown=65532:65532 \/data \/data/);
  // the installer mounts a folder of the person who runs it, so the program runs as its owner
  const install = readFileSync(new URL('install.sh', root), 'utf8');
  assert.match(install, /RUN_AS="\$\(stat -c '%u:%g' "\$OWN"/);
  assert.match(install, /^ {4}user: "\$RUN_AS"$/m);
});
