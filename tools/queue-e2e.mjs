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
import { PDFDocument } from 'pdf-lib';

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
