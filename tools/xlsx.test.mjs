// Excel (.xlsx) reading, end to end without a browser: the real data.ts with read-excel-file, fed
// workbooks built here with fflate. Run with: node tools/xlsx.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';

const require = createRequire(import.meta.url);
const ts = require('typescript');
// inside the repository, so the transpiled modules find papaparse, yaml, fflate and read-excel-file in node_modules
const dir = mkdtempSync(join(new URL('.', import.meta.url).pathname, '.xlsx-test-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));

function transpile(rel, out) {
  const src = readFileSync(new URL(`../web/src/lib/core/${rel}`, import.meta.url), 'utf8');
  const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
    .replace(/from '\.\.?\/detect'/g, "from './detect.mjs'")
    .replace(/from '\.\.?\/zip'/g, "from './zip.mjs'")
    .replace(/from '\.\.?\/decode'/g, "from './decode.mjs'")
    .replace(/from '\.\/raw'/g, "from './raw.mjs'");
  writeFileSync(join(dir, out), js);
}
transpile('raw.ts', 'raw.mjs');
transpile('detect.ts', 'detect.mjs');
transpile('zip.ts', 'zip.mjs');
transpile('decode.ts', 'decode.mjs');
transpile('run/data.ts', 'data.mjs');
const data = await import(pathToFileURL(join(dir, 'data.mjs')).href);
const detect = await import(pathToFileURL(join(dir, 'detect.mjs')).href);

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
/** a minimal real workbook: sheets = [[name, rows]], strings shared, numbers inline */
function workbook(sheets) {
  const strings = [];
  const si = (s) => (strings.includes(s) ? strings.indexOf(s) : strings.push(s) - 1);
  const files = {
    '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>`,
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map(([n], i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`
  };
  const rels = sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`);
  sheets.forEach(([, rows], i) => {
    const body = rows.map((row, r) => `<row r="${r + 1}">${row.map((v, c) => {
      const ref = String.fromCharCode(65 + c) + (r + 1);
      return typeof v === 'number' ? `<c r="${ref}"><v>${v}</v></c>` : `<c r="${ref}" t="s"><v>${si(v)}</v></c>`;
    }).join('')}</row>`).join('');
    files[`xl/worksheets/sheet${i + 1}.xml`] = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${body}</sheetData></worksheet>`;
  });
  rels.push(`<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>`);
  files['xl/_rels/workbook.xml.rels'] = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`;
  files['xl/sharedStrings.xml'] = `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${strings.map(s => `<si><t>${esc(s)}</t></si>`).join('')}</sst>`;
  return zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));
}

async function convert(bytes, name, action) {
  const file = new File([bytes], name);
  const det = await detect.detectFile(file);
  const res = await data.runData({ file, det, action, opts: {}, onProgress() {}, signal: new AbortController().signal });
  return { det, res };
}

const PEOPLE = [['name', 'city', 'languages'], ['Ada', 'London', 3], ['Budi', 'Jakarta', 2], ['=HYPERLINK("http://example.test")', 'Tokyo', 4]];

test('an .xlsx is detected as a spreadsheet, by name or by its workbook parts', async () => {
  const wb = workbook([['People', PEOPLE]]);
  for (const name of ['people.xlsx', 'people.xlsm', 'people']) {
    const d = await detect.detectFile(new File([wb], name));
    assert.equal(d.category, 'data', name);
    assert.equal(d.ext, 'xlsx', name);
    assert.equal(d.mismatch, false, name);
  }
  // a plain ZIP stays an archive
  const zip = zipSync({ 'a.txt': strToU8('hi') });
  assert.equal((await detect.detectFile(new File([zip], 'a.zip'))).category, 'archive');
});

test('one sheet becomes a CSV with the formula cell made harmless, and JSON rows', async () => {
  const wb = workbook([['People', PEOPLE]]);
  const { res } = await convert(wb, 'people.xlsx', 'data:csv');
  assert.equal(res.name, 'people.csv');
  const csv = await res.blob.text();
  assert.equal(csv.split('\n')[0], 'name,city,languages');
  assert.ok(csv.includes('Ada,London,3'));
  assert.ok(csv.includes(`"'=HYPERLINK(""http://example.test"")"`), 'a formula-looking cell is escaped in the CSV');
  const json = JSON.parse(await (await convert(wb, 'people.xlsx', 'data:json')).res.blob.text());
  assert.deepEqual(json[1], { name: 'Budi', city: 'Jakarta', languages: 2 });
});

test('several sheets: one CSV per sheet in a ZIP, or one JSON keyed by sheet', async () => {
  const wb = workbook([['People', PEOPLE], ['Cities / 2026', [['city', 'country'], ['London', 'UK']]], ['__proto__', [['x'], [1]]]]);
  const { res } = await convert(wb, 'book.xlsx', 'data:csv');
  assert.equal(res.name, 'book-sheets.zip');
  const files = unzipSync(new Uint8Array(await res.blob.arrayBuffer()));
  assert.deepEqual(Object.keys(files).sort(), ['book-Cities-2026.csv', 'book-People.csv', 'book-__proto__.csv']);
  assert.equal(strFromU8(files['book-Cities-2026.csv']), 'city,country\nLondon,UK\n');
  const json = JSON.parse(await (await convert(wb, 'book.xlsx', 'data:json')).res.blob.text());
  assert.deepEqual(Object.keys(json), ['People', 'Cities / 2026', '__proto__']);
  assert.deepEqual(json['Cities / 2026'], [{ city: 'London', country: 'UK' }]);
  assert.equal(({}).x, undefined, 'a sheet called __proto__ touched no prototype');
});

/** a workbook with one sheet of numbers that each have a number format: a name, a number of days, and the format */
function timed(cells, { from1904 = false, prefix = '' } = {}) {
  const x = prefix;
  const own = cells.flatMap(([, , f]) => (typeof f === 'string' ? [f] : []));
  const id = f => (typeof f === 'string' ? 164 + own.indexOf(f) : f);
  const base = unzipSync(workbook([['Times', [['what', 'when'], ...cells.map(([n]) => [n, 0])]]]));
  base['xl/styles.xml'] = strToU8(`<?xml version="1.0"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="${own.length}">${own.map((f, i) => `<numFmt numFmtId="${164 + i}" formatCode="${esc(f)}"/>`).join('')}</numFmts><cellXfs count="${cells.length + 1}"><xf numFmtId="0"/>${cells.map(([, , f]) => `<xf numFmtId="${id(f)}" applyNumberFormat="1"/>`).join('')}</cellXfs></styleSheet>`);
  base['xl/_rels/workbook.xml.rels'] = strToU8(strFromU8(base['xl/_rels/workbook.xml.rels']).replace('</Relationships>', '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'));
  let sheet = strFromU8(base['xl/worksheets/sheet1.xml']);
  cells.forEach(([, days], i) => { sheet = sheet.replace(`<c r="B${i + 2}"><v>0</v></c>`, `<c r="B${i + 2}" s="${i + 1}"><v>${days}</v></c>`); });
  base['xl/worksheets/sheet1.xml'] = strToU8(sheet);
  let book = strFromU8(base['xl/workbook.xml']);
  if (from1904) book = book.replace('<sheets>', '<workbookPr defaultThemeVersion="1" date1904="1"/><sheets>');
  if (x) book = book.replace(/<(\/?)(workbook|sheets|sheet)\b/g, `<$1${x}:$2`).replace('xmlns=', `xmlns:${x}=`);
  base['xl/workbook.xml'] = strToU8(book);
  return zipSync(base);
}
const when = async (cells, o) => JSON.parse(await (await convert(timed(cells, o), 'times.xlsx', 'data:json')).res.blob.text()).map(r => r.when);

test('times and lengths of time in a workbook stay what they show, and no date gets a time zone', async () => {
  const cells = [
    ['time of day', 8.5 / 24, 20, '08:30:00'],
    ['with seconds', (8 * 3600 + 30 * 60 + 15) / 86400, 21, '08:30:15'],
    ['afternoon', 0.75, 'h:mm AM/PM', '18:00:00'],
    ['midnight', 0, 20, '00:00:00'],
    ['hours, Excel\u2019s own', 30 / 24 + 5 / 1440, 46, '30:05:00'],
    ['hours', 30 / 24 + 5 / 1440, '[h]:mm', '30:05:00'],
    ['hours in words', 1.5, '[hh]" h "mm" min"', '36:00:00'],
    ['minutes', 90 / 1440, '[mm]:ss', '01:30:00'],
    ['60 days', 60.25, '[h]:mm', '1446:00:00'], // in the days around the 29 February 1900 that never was
    ['59 days', 59.25, 46, '1422:00:00'],
    ['a year of a whole company', 6250.5, '[h]:mm', '150012:00:00'],
    ['a sum shown without its days', 1.25, 'h:mm', '30:00:00'],
    ['a moment', 45296.354166666664, 22, '2024-01-05T08:30:00'],
    ['a moment that shows its time', 45296.354166666664, 'hh:mm', '2024-01-05T08:30:00'],
    ['a day', 45296, 14, '2024-01-05'],
    ['born in 1905', 2000, 'yyyy\\-mm\\-dd', '1905-06-22'],
    ['early 1900', 32, 'd mmm yyyy', '1900-02-01']
  ];
  assert.deepEqual(await when(cells), cells.map(c => c[3]));
  assert.deepEqual(await when(cells, { prefix: 'x' }), cells.map(c => c[3]));
  // counted from 1904, where day 0 is a real day
  const old = [['time', 8.5 / 24, 20, '08:30:00'], ['hours', 60.25, '[h]:mm', '1446:00:00'], ['first morning', 0.25, 'd/m/yyyy h:mm', '1904-01-01T06:00:00'], ['less than nothing', -1.5 / 24, '[h]:mm', '-01:30:00'], ['day', 43834, 14, '2024-01-05']];
  assert.deepEqual(await when(old, { from1904: true }), old.map(c => c[3]));
  const csv = await (await convert(timed(cells.slice(0, 1)), 'times.xlsx', 'data:csv')).res.blob.text();
  assert.equal(csv, 'what,when\ntime of day,08:30:00\n');
});

test('a damaged or oversized workbook gets a plain error code, before anything is inflated', async () => {
  await assert.rejects(convert(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]), 'broken.xlsx', 'data:csv'), /^Error: xlsx_read/);
  await assert.rejects(convert(zipSync({ 'a.txt': strToU8('not a workbook') }), 'fake.xlsx', 'data:csv'), /^Error: xlsx_read/);
  // a "bomb": the central directory claims 300 MB of XML
  const wb = workbook([['People', PEOPLE]]);
  const big = new Uint8Array(wb);
  const dv = new DataView(big.buffer);
  for (let i = big.length - 22; i >= 0; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      const cd = dv.getUint32(i + 16, true);
      dv.setUint32(cd + 24, 300 * 1024 * 1024, true); // the first entry's uncompressed size
      break;
    }
  }
  await assert.rejects(convert(big, 'big.xlsx', 'data:csv'), /^Error: xlsx_too_big$/);
});

test('sheet names become safe file names', () => {
  assert.equal(data.sheetFileName('Q1 / Sales: "final"', 0), 'Q1-Sales-final');
  assert.equal(data.sheetFileName('../../etc', 1), 'etc');
  assert.equal(data.sheetFileName('...', 2), 'sheet-3');
});

test('a sheet or a JSON list with very many rows still converts', async () => {
  const rows = Array.from({ length: 400_000 }, (_, i) => [i, 'x']);
  assert.equal(data.rowsToTable([['a'], ...rows]).headers.length, 2);
  const { res } = await convert(new TextEncoder().encode(JSON.stringify(rows)), 'many.json', 'data:csv');
  assert.equal((await res.blob.text()).split('\n').length, 400_002);
});
