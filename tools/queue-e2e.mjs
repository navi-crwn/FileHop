// The conversion list when something cuts a conversion half-way, in a real Chromium and a running FileHop.
//
//   PW_DIR=<folder with playwright-core> CHROME=/path/to/chrome node tools/queue-e2e.mjs http://localhost:8095
//
// playwright-core is not a dependency of the repo (tools/send-e2e.sh shows how to get it). The same rules
// without a browser: tools/pool.test.mjs and tools/unit.test.mjs.
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';

const base = (process.argv[2] ?? 'http://localhost:8095').replace(/\/$/, '');
const { chromium } = createRequire((process.env.PW_DIR || process.cwd()) + '/')('playwright-core');
const tmp = mkdtempSync(join(tmpdir(), 'fh-queue-'));
const file = (name, data) => { const p = join(tmp, name); writeFileSync(p, data); return p; };

const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, headless: true, args: ['--no-sandbox'] });
let failed = 0;
const problems = [];
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };
const open = async (ctx, path = '/') => {
  const p = await ctx.newPage();
  p.on('pageerror', (e) => problems.push(e.message));
  p.on('dialog', (d) => d.accept().catch(() => {}));
  await p.goto(base + path);
  await p.waitForSelector('input.filepicker', { state: 'attached' });
  await p.waitForTimeout(600);
  return p;
};
const add = async (p, files) => { await p.setInputFiles('input.filepicker', files); await p.waitForTimeout(700); };
const state = (p) => p.$$eval('.card', (c) => c.map((x) => x.className.replace(/^card /, '').split(' ')[0]));
const until = async (p, want, ms = 15000) => {
  const end = Date.now() + ms;
  let s = [];
  while (Date.now() < end) { s = await state(p); if (s.join() === want.join()) return s; await p.waitForTimeout(100); }
  return s;
};
const pick = (p, i, label) => p.locator('.card').nth(i).locator('.targets .chip', { hasText: label }).first().click();
const run = (p, i) => p.locator('.card').nth(i).locator('.side .mini').first().click();
const text = (p, i) => p.locator('.card').nth(i).innerText();
// noise takes the JPEG XL encoder some seconds, and it cannot stop in between
const PNG = await (await browser.newPage()).evaluate(() => { const c = document.createElement('canvas'); c.width = c.height = 8; c.getContext('2d').fillRect(0, 0, 8, 8); return c.toDataURL('image/png').split(',')[1]; }).then((b) => Buffer.from(b, 'base64'));
const noise = (p, side, name) => p.evaluate(async ([n, nm]) => {
  const c = new OffscreenCanvas(n, n), x = c.getContext('2d'), d = x.createImageData(n, n);
  for (let i = 0; i < d.data.length; i += 65536) crypto.getRandomValues(d.data.subarray(i, Math.min(d.data.length, i + 65536)));
  for (let i = 3; i < d.data.length; i += 4) d.data[i] = 255;
  x.putImageData(d, 0, 0);
  const f = new File([await c.convertToBlob({ type: 'image/png' })], nm, { type: 'image/png' });
  const dt = new DataTransfer(); dt.items.add(f);
  const el = document.querySelector('input.filepicker');
  el.files = dt.files; el.dispatchEvent(new Event('change', { bubbles: true }));
}, [side, name]).then(() => p.waitForTimeout(1500));

{ // stop during a job, then at once again
  const p = await open(await browser.newContext({ locale: 'en-US' }));
  await noise(p, 1400, 'big.png');
  await pick(p, 0, 'JPEG XL');
  await run(p, 0);
  check('a long job is running', (await until(p, ['running'])).join() === 'running');
  await p.waitForTimeout(500);
  await p.locator('.card [data-rm]').click();
  check('stop: the card says stopped', (await until(p, ['canceled'], 4000)).join() === 'canceled', (await state(p)).join());
  await run(p, 0);
  check('try again right after a stop finishes', (await until(p, ['done'], 60000)).join() === 'done', (await state(p)).join() + ' ' + (await text(p, 0)).replace(/\n/g, ' ').slice(0, 160));
  await p.context().close();
}
{ // the page goes away during a job
  const ctx = await browser.newContext({ locale: 'en-US' });
  const p = await open(ctx);
  await noise(p, 1400, 'big.png');
  await pick(p, 0, 'JPEG XL');
  await run(p, 0);
  await until(p, ['running']);
  await p.waitForTimeout(500);
  await p.reload();
  await p.waitForTimeout(900);
  check('reload during a job: the file waits again, with its target', (await state(p)).join() === 'queued' && (await p.locator('.card .chip.on').first().innerText()) === 'JPEG XL', (await state(p)).join() + ' ' + (await p.locator('.card .chip.on').allInnerTexts()).join());
  await run(p, 0);
  await until(p, ['running']);
  await p.close();
  const q = await open(ctx);
  check('tab closed during a job: the next tab has the file', (await state(q)).join() === 'queued', (await state(q)).join());
  // the tab itself crashes, as when it uses up its memory
  const cdp = await ctx.newCDPSession(q);
  const crashed = new Promise((r) => q.once('crash', r));
  cdp.send('Page.crash').catch(() => {});
  await crashed;
  await q.close().catch(() => {});
  const r = await open(ctx);
  check('tab crashed: the next tab has the file', (await state(r)).join() === 'queued', (await state(r)).join());
  await ctx.close();
}
{ // a file that is gone, a part of the app that does not load, the same file twice
  const ctx = await browser.newContext({ locale: 'en-US', acceptDownloads: true });
  const p = await open(ctx);
  const gone = file('gone.png', PNG);
  await add(p, [gone]);
  rmSync(gone);
  await run(p, 0);
  await until(p, ['error']);
  check('a file deleted after it was added: says so', /cannot read this file any more/.test(await text(p, 0)), (await text(p, 0)).replace(/\n/g, ' ').slice(-160));
  await p.locator('.card [data-rm]').click();

  await ctx.route(/\/assets\/.*(jxl_enc).*/, (r) => r.abort());
  await add(p, [file('same.png', PNG)]);
  await pick(p, 0, 'JPEG XL');
  await run(p, 0);
  await until(p, ['error']);
  check('an engine that does not load: says so', /did not load/.test(await text(p, 0)), (await text(p, 0)).replace(/\n/g, ' ').slice(-200));
  await ctx.unroute(/\/assets\/.*(jxl_enc).*/);
  await run(p, 0);
  check('and works when it can be loaded again', (await until(p, ['done'])).join() === 'done', (await state(p)).join());

  await p.locator('.card [data-rm]').click();
  await add(p, [join(tmp, 'same.png')]);
  await add(p, [join(tmp, 'same.png')]);
  check('the same file twice is two cards', (await state(p)).length === 2);
  for (const i of [0, 1]) { await pick(p, i, 'WebP'); await run(p, i); }
  await until(p, ['done', 'done']);
  const [dl] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: 'Download all' }).first().click()]);
  const names = Object.keys(unzipSync(readFileSync(await dl.path()))).sort();
  check('and both are in the ZIP', names.join() === 'same-1.webp,same.webp', names.join());
  await ctx.close();
}
{ // Pick pages, away from it and back
  const p = await open(await browser.newContext({ locale: 'en-US' }));
  const doc = await PDFDocument.create();
  for (let i = 0; i < 3; i++) doc.addPage([200, 280]);
  await add(p, [file('pages.pdf', await doc.save())]);
  const seen = async () => {
    await p.waitForTimeout(2500);
    return p.$$eval('.thumb img', (i) => i.map((x) => (x.complete && x.naturalWidth > 0 ? 'ok' : 'broken')).join());
  };
  await pick(p, 0, 'Pick pages');
  const first = await seen();
  await pick(p, 0, 'PNG');
  await pick(p, 0, 'Pick pages');
  const again = await seen();
  check('the page pictures are there again after another target', first === 'ok,ok,ok' && again === first, `${first} / ${again}`);
  await p.context().close();
}
const ink = async (p, zip) => {
  const pages = unzipSync(readFileSync(zip));
  const out = [];
  for (const n of Object.keys(pages).sort()) {
    if (process.env.OUT) writeFileSync(join(process.env.OUT, n), pages[n]);
    out.push(await p.evaluate(async (b64) => {
      const bm = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))]));
      const c = new OffscreenCanvas(bm.width, bm.height), x = c.getContext('2d'); x.drawImage(bm, 0, 0);
      const d = x.getImageData(0, 0, bm.width, bm.height).data; let k = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] < 128) k++;
      return k;
    }, Buffer.from(pages[n]).toString('base64')));
  }
  return out;
};
const toPng = async (p) => {
  await pick(p, 0, 'Pages → PNG');
  await run(p, 0);
  await until(p, ['done']);
  const [dl] = await Promise.all([p.waitForEvent('download'), run(p, 0)]);
  return ink(p, await dl.path());
};
{ // a PDF that names Helvetica or Arial and does not carry the font
  const p = await open(await browser.newContext({ locale: 'en-US' }));
  const fonts = [];
  p.on('request', (r) => { if (r.url().includes('/standard_fonts/')) fonts.push(r.url().split('/').pop()); });
  const doc = await PDFDocument.create();
  for (const [std, name] of [[StandardFonts.Helvetica, 'Helvetica'], [StandardFonts.HelveticaBoldOblique, 'Arial,BoldItalic'], [StandardFonts.TimesRoman, 'Times-Roman']]) {
    const f = await doc.embedFont(std);
    await doc.flush();
    doc.context.lookup(f.ref).set(PDFName.of('BaseFont'), PDFName.of(name));
    doc.addPage([300, 120]).drawText('Hamburg ' + name, { x: 20, y: 50, size: 24, font: f });
  }
  await add(p, [file('names.pdf', await doc.save())]);
  check('no standard font is fetched before a PDF needs one', fonts.length === 0, fonts.join());
  const drawn = await toPng(p);
  check('text in Helvetica, Arial and Times is drawn', drawn.length === 3 && drawn.every((k) => k > 200), drawn.join());
  check('with the fonts of FileHop, not the ones of the device', ['LiberationSans-Regular.ttf', 'LiberationSans-BoldItalic.ttf', 'FoxitSerif.pfb'].every((f) => fonts.includes(f)), fonts.join());
  await p.context().close();
}
{ // what the file is counts, not what it is called; and a photo keeps the way up its camera recorded
  const p = await open(await browser.newContext({ locale: 'en-US' }));
  const size = async () => {
    const [dl] = await Promise.all([p.waitForEvent('download'), run(p, 0)]);
    const page = (await PDFDocument.load(readFileSync(await dl.path()))).getPage(0);
    const { width, height } = page.getSize();
    return (page.getRotation().angle % 180 ? height > width : width > height) ? 'landscape' : 'portrait';
  };
  const jpeg = Buffer.from(await p.evaluate(() => { const c = document.createElement('canvas'); c.width = 80; c.height = 40; c.getContext('2d').fillRect(0, 0, 40, 40); return c.toDataURL('image/jpeg').split(',')[1]; }), 'base64');
  // an EXIF block that says orientation 6: turn it a quarter to the right
  const exif = Buffer.from('ffe1002245786966000049492a0008000000010012010300010000000600000000000000', 'hex');
  const turned = Buffer.concat([jpeg.subarray(0, 2), exif, jpeg.subarray(2)]);
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>';
  for (const [name, data, target, want] of [['png-inside.jpg', PNG, 'PDF', 'portrait'], ['photo.jpg', jpeg, 'PDF', 'landscape'], ['turned.jpg', turned, 'PDF', 'portrait'], ['png-inside.svg', PNG, 'WebP', ''], ['svg-inside.png', svg, 'WebP', '']]) {
    await add(p, [file(name, data)]);
    await pick(p, 0, target);
    await run(p, 0);
    const s = (await until(p, ['done'], 5000)).join();
    const got = s === 'done' && want ? await size() : '';
    check(`${name} → ${target}`, s === 'done' && got === want, `${s} ${got}`);
    await p.locator('.card [data-rm]').click();
  }
  await p.context().close();
}
{ // files dropped on the merge list are added, and a changed target is a result not yet downloaded
  const p = await open(await browser.newContext({ locale: 'en-US' }));
  const doc = await PDFDocument.create(); doc.addPage();
  const pdf = Buffer.from(await doc.save());
  await add(p, [file('one.pdf', pdf), file('two.pdf', pdf)]);
  await p.locator('[data-merge-start]').click();
  await p.evaluate(() => {
    const li = document.querySelectorAll('.merge-order li')[1];
    const dt = new DataTransfer();
    dt.items.add(new File(['a,b\n1,2\n'], 'three.csv', { type: 'text/csv' }));
    for (const t of ['dragenter', 'dragover', 'drop']) li.dispatchEvent(new DragEvent(t, { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  await p.waitForTimeout(700);
  const names = await p.$$eval('.merge-order .mname', (n) => n.map((x) => x.textContent).join());
  check('a file dropped on the merge list is added and the order stays', (await p.locator('.card').count()) === 3 && names === 'one.pdf,two.pdf', names);
  await p.evaluate(() => {
    const [a, b] = document.querySelectorAll('.merge-order li');
    const dt = new DataTransfer();
    const go = (el, t) => el.dispatchEvent(new DragEvent(t, { dataTransfer: dt, bubbles: true, cancelable: true }));
    go(a, 'dragstart'); go(b, 'dragover'); go(b, 'drop'); go(a, 'dragend');
  });
  await p.waitForTimeout(200);
  const moved = await p.$$eval('.merge-order .mname', (n) => n.map((x) => x.textContent).join());
  check('a row dragged to another place still moves', moved === 'two.pdf,one.pdf', moved);
  await p.context().close();

  const q = await open(await browser.newContext({ locale: 'en-US' }));
  const asks = () => q.evaluate(() => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; });
  await add(q, [file('again.csv', 'a,b\n1,2\n'), file('other.csv', 'a,b\n1,2\n')]);
  await run(q, 0); await until(q, ['done', 'queued']);
  const before = await asks();
  await Promise.all([q.waitForEvent('download'), run(q, 0)]);
  const saved = await asks();
  await q.locator('.group-head .chip', { hasText: 'YAML' }).click(); await run(q, 0); await until(q, ['done', 'queued']);
  check('leaving asks again for a new result of a file downloaded before', before && !saved && (await asks()), `${before} ${saved}`);
  await q.context().close();
}
{ // scanned pages: a fax image and a JPEG 2000 image, each a black box on white
  const p = await open(await browser.newContext({ locale: 'en-US' }));
  for (const [name, b64] of [['fax', 'JVBERi0xLjQKJSBjcmVhdGVkIGJ5IFBpbGxvdyBQREYgZHJpdmVyCjQgMCBvYmo8PAovVHlwZSAvQ2F0YWxvZwovUGFnZXMgNSAwIFIKPj5lbmRvYmoKNSAwIG9iajw8Ci9UeXBlIC9QYWdlcwovQ291bnQgMQovS2lkcyBbIDIgMCBSIF0KPj5lbmRvYmoKMSAwIG9iajw8Ci9UeXBlIC9YT2JqZWN0Ci9TdWJ0eXBlIC9JbWFnZQovV2lkdGggOTYKL0hlaWdodCA0OAovRmlsdGVyIFsgL0NDSVRURmF4RGVjb2RlIF0KL0RlY29kZVBhcm1zIFsgPDwKL0sgLTEKL0JsYWNrSXMxIHRydWUKL0NvbHVtbnMgOTYKL1Jvd3MgNDgKPj4gXQovQml0c1BlckNvbXBvbmVudCAxCi9Db2xvclNwYWNlIC9EZXZpY2VHcmF5Ci9MZW5ndGggMTQyCj4+c3RyZWFtCiageDV///IRU/////////////8f////+ACACAAJAAABAwABAAAAYAAAAAEBAwABAAAAMAAAAAIBAwABAAAAAQAAAAMBAwABAAAABAAAAAYBAwABAAAAAQAAABEBBAABAAAACAAAABYBAwABAAAAMAAAABcBBAABAAAAGwAAABwBAwABAAAAAQAAAAAAAAAKZW5kc3RyZWFtCmVuZG9iagoyIDAgb2JqPDwKL1Jlc291cmNlcyA8PAovUHJvY1NldCBbIC9QREYgL0ltYWdlQiBdCi9YT2JqZWN0IDw8Ci9pbWFnZSAxIDAgUgo+Pgo+PgovTWVkaWFCb3ggWyAwIDAgOTYuMCA0OC4wIF0KL0NvbnRlbnRzIDMgMCBSCi9UeXBlIC9QYWdlCi9QYXJlbnQgNSAwIFIKPj5lbmRvYmoKMyAwIG9iajw8Ci9MZW5ndGggNDUKPj5zdHJlYW0KcSA5Ni4wMDAwMDAgMCAwIDQ4LjAwMDAwMCAwIDAgY20gL2ltYWdlIERvIFEKCmVuZHN0cmVhbQplbmRvYmoKNiAwIG9iajw8Ci9DcmVhdGlvbkRhdGUgKEQ6MjAyNjEyMjgwNjE2MzNaKQovTW9kRGF0ZSAoRDoyMDI2MTIyODA2MTYzM1opCj4+ZW5kb2JqCnhyZWYKMCA3CjAwMDAwMDAwMDAgNjU1MzYgZiAKMDAwMDAwMDE0NCAwMDAwMCBuIAowMDAwMDAwNTI0IDAwMDAwIG4gCjAwMDAwMDA2ODQgMDAwMDAgbiAKMDAwMDAwMDA0MCAwMDAwMCBuIAowMDAwMDAwMDg3IDAwMDAwIG4gCjAwMDAwMDA3NzcgMDAwMDAgbiAKdHJhaWxlcgo8PAovUm9vdCA0IDAgUgovU2l6ZSA3Ci9JbmZvIDYgMCBSCj4+CnN0YXJ0eHJlZgo4NTkKJSVFT0Y='], ['jpeg2000', 'JVBERi0xLjQKJSBjcmVhdGVkIGJ5IFBpbGxvdyBQREYgZHJpdmVyCjQgMCBvYmo8PAovVHlwZSAvQ2F0YWxvZwovUGFnZXMgNSAwIFIKPj5lbmRvYmoKNSAwIG9iajw8Ci9UeXBlIC9QYWdlcwovQ291bnQgMQovS2lkcyBbIDIgMCBSIF0KPj5lbmRvYmoKMSAwIG9iajw8Ci9UeXBlIC9YT2JqZWN0Ci9TdWJ0eXBlIC9JbWFnZQovV2lkdGggOTYKL0hlaWdodCA0OAovRmlsdGVyIC9KUFhEZWNvZGUKL1NNYXNrSW5EYXRhIDEKL0xlbmd0aCAxMzE1Cj4+c3RyZWFtCgAAAAxqUCAgDQqHCgAAABRmdHlwanAyIAAAAABqcDIgAAAAT2pwMmgAAAAWaWhkcgAAADAAAABgAAQHBwAAAAAAD2NvbHIBAAAAAAAQAAAAImNkZWYABAAAAAAAAQABAAAAAgACAAAAAwADAAEAAAAABLRqcDJj/0//UQAyAAAAAABgAAAAMAAAAAAAAAAAAAAAYAAAADAAAAAAAAAAAAAEBwEBBwEBBwEBBwEB/1IADAAAAAEABQQEAAH/XAATQEBISFBISFBISFBISFBISFD/ZAAlAAFDcmVhdGVkIGJ5IE9wZW5KUEVHIHZlcnNpb24gMi41LjT/kAAKAAAAAAQqAAH/k9+AQBBdFxgY/KpB34BAEF0XGBj8qkHfgEAQXRcYGPyqQc+0DAHYV8/AIvzBY/AEDDQszk4sRh0MQoPmvwgsX6zPwCL8wWPwBAw0LM5OLEYdDEKD5r8ILF+sz8Ai/MFj8AQMNCzOTixGHQxCg+a/CCxfrIDPwD5+AnD7Q4AfbHpF0YRA7JYYxloMS68SlLvcr9jPTLnPy511qzOkLpU/G2Pfhxbj3l6/yjt0sQ/PwD5+AnD7Q4AfbHpF0YRA7JYYxloMS68SlLvcr9jPTLnPy511qzOkLpU/G2Pfhxbj3l6/yjt0sQ/PwD5+AnD7Q4AfbHpF0YRA7JYYxloMS68SlLvcr9jPTLnPy511qzOkLpU/G2Pfhxbj3l6/yjt0sQ+Az8BWfgRQ+0QAGHHrG7XmAxYSRRWaEl6M8Uizi2uCGvuRUkxHCaz0inMEtGV1OGahwfy7Ot5AtLhS8h+LCqThvxXaf5geKve2QMA3rQtu/3/PwFZ+BFD7RAAYcesbteYDFhJFFZoSXozxSLOLa4Ia+5FSTEcJrPSKcwS0ZXU4ZqHB/Ls63kC0uFLyH4sKpOG/Fdp/mB4q97ZAwDetC27/f8/AVn4EUPtEABhx6xu15gMWEkUVmhJejPFIs4trghr7kVJMRwms9IpzBLRldThmocH8uzreQLS4UvIfiwqk4b8V2n+YHir3tkDAN60Lbv9/gM/Aej7TWD6hUGGzfGa55fSb7DcDAn4SJtpSmD/+auqCcjTyU5Fd9yLiFf4UksQm/jowuzbnhKZ/uVsMxE45EQbRYRHEicAFcseNPOzrCjQhd/OVICC3JlQ60BYfHcyEd6rwQR7dW5/6gT4U78rh6/Hrz8B6PtNYPqFQYbN8Zrnl9JvsNwMCfhIm2lKYP/5q6oJyNPJTkV33IuIV/hSSxCb+OjC7NueEpn+5WwzETjkRBtFhEcSJwAVyx4087OsKNCF385UgILcmVDrQFh8dzIR3qvBBHt1bn/qBPhTvyuHr8evPwHo+01g+oVBhs3xmueX0m+w3AwJ+EibaUpg//mrqgnI08lORXfci4hX+FJLEJv46MLs254Smf7lbDMROOREG0WERxInABXLHjTzs6wo0IXfzlSAgtyZUOtAWHx3MhHeq8EEe3Vuf+oE+FO/K4evx64DPwE5+AvD7QoCiMiOa5W98vtFAxTlz1YzX8f2/o+7pCtmKO50/UlHPTyiMz4YxTShWc4+hozEV4Enwn/9/z8BOfgLw+0KAojIjmuVvfL7RQMU5c9WM1/H9v6Pu6QrZijudP1JRz08ojM+GMU0oVnOPoaMxFeBJ8J//f8/ATn4C8PtCgKIyI5rlb3y+0UDFOXPVjNfx/b+j7ukK2Yo7nT9SUc9PKIzPhjFNKFZzj6GjMRXgSfCf/3+A/9kKZW5kc3RyZWFtCmVuZG9iagoyIDAgb2JqPDwKL1Jlc291cmNlcyA8PAovUHJvY1NldCBbIC9QREYgL0ltYWdlQyBdCi9YT2JqZWN0IDw8Ci9pbWFnZSAxIDAgUgo+Pgo+PgovTWVkaWFCb3ggWyAwIDAgOTYuMCA0OC4wIF0KL0NvbnRlbnRzIDMgMCBSCi9UeXBlIC9QYWdlCi9QYXJlbnQgNSAwIFIKPj5lbmRvYmoKMyAwIG9iajw8Ci9MZW5ndGggNDUKPj5zdHJlYW0KcSA5Ni4wMDAwMDAgMCAwIDQ4LjAwMDAwMCAwIDAgY20gL2ltYWdlIERvIFEKCmVuZHN0cmVhbQplbmRvYmoKNiAwIG9iajw8Ci9DcmVhdGlvbkRhdGUgKEQ6MjAyNjEyMjgwNjE2MzNaKQovTW9kRGF0ZSAoRDoyMDI2MTIyODA2MTYzM1opCj4+ZW5kb2JqCnhyZWYKMCA3CjAwMDAwMDAwMDAgNjU1MzYgZiAKMDAwMDAwMDE0NCAwMDAwMCBuIAowMDAwMDAxNTk1IDAwMDAwIG4gCjAwMDAwMDE3NTUgMDAwMDAgbiAKMDAwMDAwMDA0MCAwMDAwMCBuIAowMDAwMDAwMDg3IDAwMDAwIG4gCjAwMDAwMDE4NDggMDAwMDAgbiAKdHJhaWxlcgo8PAovUm9vdCA0IDAgUgovU2l6ZSA3Ci9JbmZvIDYgMCBSCj4+CnN0YXJ0eHJlZgoxOTMwCiUlRU9G']]) {
    await add(p, [file(name + '.pdf', Buffer.from(b64, 'base64'))]);
    const drawn = await toPng(p);
    check(`a scanned page (${name}) is not empty`, drawn[0] > 1000, drawn.join());
    await p.locator('.card [data-rm]').click();
  }
  await p.context().close();
}
{ // an SVG in a tab in the background: the browser gives such a tab no frames
  const ctx = await browser.newContext({ locale: 'en-US' });
  await ctx.addInitScript(() => { window.requestAnimationFrame = () => 0; });
  const p = await open(ctx);
  await add(p, [file('a.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>')]);
  await p.evaluate(() => document.querySelector('.card .side .mini').click()); // Playwright's own click waits for frames
  check('an SVG converts without frames', (await until(p, ['done'], 5000)).join() === 'done', (await state(p)).join());
  await ctx.close();
}
check('no script errors', problems.length === 0, problems.join(' | '));
await browser.close();
rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `RESULT: ${failed} failed` : 'RESULT: all passed');
process.exit(failed ? 1 : 0);
