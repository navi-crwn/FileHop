// "Keep my list after a reload" with several tabs, in a real Chromium and a running FileHop.
//
//   PW_DIR=<folder with playwright-core> CHROME=/path/to/chrome node tools/tabs-e2e.mjs http://localhost:8095
//
// playwright-core is not a dependency of the repo (tools/send-e2e.sh shows how to get it). The unit test
// tools/tabs.test.mjs covers the same rules without a browser.
import { createRequire } from 'node:module';

const base = (process.argv[2] ?? 'http://localhost:8095').replace(/\/$/, '');
const { chromium } = createRequire((process.env.PW_DIR || process.cwd()) + '/')('playwright-core');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');

const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, headless: true, args: ['--no-sandbox'] });
let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };
const problems = [];
const open = async (ctx, path = '/') => {
  const p = await ctx.newPage();
  p.on('pageerror', (e) => problems.push(e.message));
  p.on('dialog', (d) => d.accept().catch(() => {}));
  await p.goto(base + path);
  await p.waitForSelector('input.filepicker', { state: 'attached' });
  await p.waitForTimeout(600);
  return p;
};
const go = async (p, path) => { await p.goto(base + path); await p.waitForTimeout(900); };
const reload = async (p) => { await p.reload(); await p.waitForTimeout(900); };
const add = async (p, ...names) => { await p.setInputFiles('input.filepicker', names.map((name) => ({ name, mimeType: 'image/png', buffer: PNG }))); await p.waitForTimeout(700); };
const list = (p) => p.$$eval('.card .fname', (e) => e.map((x) => x.textContent.trim()));
const is = async (name, p, ...want) => { const got = await list(p); check(name, got.join() === want.join(), got.join() || '(empty)'); };
const setKeep = async (p, on) => {
  await p.evaluate(() => document.querySelector('[data-settings]').click());
  const sw = p.locator('.drawer .switch').nth(1);
  if ((await sw.getAttribute('aria-checked')) !== String(on)) await sw.click();
  await p.keyboard.press('Escape');
  await p.waitForTimeout(700);
};
const storedLists = (p) => p.evaluate(() => new Promise((res) => { const r = indexedDB.open('filehop', 1); r.onsuccess = () => { const q = r.result.transaction('queue').objectStore('queue').getAllKeys(); q.onsuccess = () => { r.result.close(); res(q.result); }; }; }));

{ // two tabs, reloads, closing, /send, clearing
  const ctx = await browser.newContext({ locale: 'en-US' });
  const a = await open(ctx), b = await open(ctx);
  await add(a, 'a1.png', 'a2.png');
  await add(b, 'b1.png');
  await reload(a);
  await is('tab A has its own files after a reload', a, 'a1.png', 'a2.png');
  await reload(b);
  await is('tab B has its own files after a reload', b, 'b1.png');
  await is('a third tab starts empty while both are open', await open(ctx));
  await go(a, '/send');
  await go(a, '/');
  await is('a visit to /send does not empty the list', a, 'a1.png', 'a2.png');
  await b.close();
  const c = await open(ctx);
  await is('a new tab gets the list of the closed one', c, 'b1.png');
  await c.evaluate(() => document.querySelector('.card [data-rm]')?.click());
  await c.waitForTimeout(700);
  await reload(c);
  await is('a list emptied by hand stays empty after a reload', c);
  await go(a, '/changelog');
  await a.goBack();
  await a.waitForTimeout(900);
  await is('back from the changelog: the list is there', a, 'a1.png', 'a2.png');
  await reload(a);
  await is('and still after a reload', a, 'a1.png', 'a2.png');
  await ctx.close();
}
{ // the setting is the browser's
  const ctx = await browser.newContext({ locale: 'en-US' });
  const a = await open(ctx), b = await open(ctx);
  await add(a, 'a.png');
  await add(b, 'b.png');
  await setKeep(a, false);
  check('switched off in one tab: nothing is stored any more', (await storedLists(a)).length === 0, JSON.stringify(await storedLists(a)));
  await add(b, 'b2.png');
  check('the other tab stops storing too', (await storedLists(b)).length === 0, JSON.stringify(await storedLists(b)));
  await setKeep(b, true);
  await a.waitForTimeout(700);
  await reload(a);
  await reload(b);
  await is('switched on again: tab A', a, 'a.png');
  await is('switched on again: tab B', b, 'b.png', 'b2.png');
  await ctx.close();
}
{ // the list the previous release kept
  const ctx = await browser.newContext({ locale: 'en-US' });
  const p = await ctx.newPage();
  await p.goto(base + '/robots.txt');
  await p.evaluate(() => new Promise((res) => {
    const r = indexedDB.open('filehop', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('queue');
    r.onsuccess = () => {
      const t = r.result.transaction('queue', 'readwrite');
      t.objectStore('queue').put([{ name: 'old.png', file: new File(['x'], 'old.png', { type: 'image/png' }), det: { category: 'image', ext: 'png', mime: 'image/png', label: 'PNG', confidence: 'high', mismatch: false }, action: 'image:jpeg', opts: {} }], 'jobs');
      t.oncomplete = () => { r.result.close(); res(); };
    };
  }));
  await p.close();
  const a = await open(ctx), b = await open(ctx);
  await is('the list of the previous release comes back', a, 'old.png');
  await is('in one tab only', b);
  await reload(a);
  await is('and stays with that tab', a, 'old.png');
  await ctx.close();
}
check('no script errors', problems.length === 0, problems.join(' | '));
await browser.close();
console.log(failed ? `RESULT: ${failed} failed` : 'RESULT: all passed');
process.exit(failed ? 1 : 0);
