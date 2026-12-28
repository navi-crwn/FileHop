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
