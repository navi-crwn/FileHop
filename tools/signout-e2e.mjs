// What stays in the browser after signing out: nothing of the account, also not behind Back, in another tab or in the
// kept list. What a guest added on this device stays. In a real Chromium, a running FileHop and the stand-in hub:
//
//   FILEHOP_SSO_SECRET=<32+ chars> STUB_AUTO='u1|Ada Test|ada@example.test' go run ./tools/hubstub
//   FILEHOP_SSO_URL=http://localhost:8097 FILEHOP_SSO_SECRET=<same> go run ./cmd/filehop
//   PW_DIR=<folder with playwright-core> CHROME=/path/to/chrome node tools/signout-e2e.mjs http://localhost:8095
//
// playwright-core is not a dependency of the repo (tools/send-e2e.sh shows how to get it).
import { createRequire } from 'node:module';

const base = (process.argv[2] ?? 'http://localhost:8095').replace(/\/$/, '');
const { chromium } = createRequire((process.env.PW_DIR || process.cwd()) + '/')('playwright-core');
// Playwright switches the back/forward cache off, and that cache is what this is about
const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, headless: true, args: ['--no-sandbox'], ignoreDefaultArgs: ['--disable-back-forward-cache'] });
let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };
const MINE = /Ada|ada@example|mine\.csv/;

async function tab(ctx, path) {
  const p = await ctx.newPage();
  p.on('dialog', (d) => d.accept().catch(() => {}));
  await p.addInitScript(() => { addEventListener('pageshow', (e) => { window.__cached = e.persisted; }); });
  await p.goto(base + path);
  await p.waitForTimeout(700);
  return p;
}
const signIn = async (p, next = '%2Fdashboard') => { await p.goto(`${base}/auth/sso?next=${next}`); await p.waitForTimeout(900); };
const add = async (p, name) => { await p.setInputFiles('input.filepicker', [{ name, mimeType: 'text/csv', buffer: Buffer.from('a,b\n1,2\n') }]); await p.waitForTimeout(800); };
const signOut = async (p) => { await p.locator('.acct summary').click(); await p.locator('.acct-menu a').last().click(); await p.waitForTimeout(900); };
const shown = (p) => p.evaluate(() => document.body.innerText + [...document.querySelectorAll('[title],[aria-label]')].map((e) => ` ${e.title} ${e.ariaLabel}`).join(''));
const files = (p) => p.$$eval('.card .fname', (e) => e.map((x) => x.textContent.trim()).join());
const stored = (p) => p.evaluate(() => new Promise((res) => {
  const r = indexedDB.open('filehop', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('queue');
  r.onsuccess = () => { const q = r.result.transaction('queue').objectStore('queue').getAll(); q.onsuccess = () => { r.result.close(); res(q.result.flatMap((l) => l.jobs.map((j) => j.name)).join()); }; };
}));

{ // Back, page by page
  const ctx = await browser.newContext({ locale: 'en-US' });
  const p = await tab(ctx, '/');
  await signIn(p);
  await add(p, 'mine.csv');
  check('signed in, with a file', MINE.test(await shown(p)) && (await files(p)) === 'mine.csv');
  await p.goto(base + '/changelog'); await p.waitForTimeout(500);
  await p.goto(base + '/send'); await p.waitForTimeout(500);
  await signOut(p);
  check('after signing out: the home page, a guest, no list', p.url() === base + '/' && !MINE.test(await shown(p)) && (await files(p)) === '', p.url());
  check('the kept copy of the list is gone', (await stored(p)) === '', await stored(p));
  let cached = 0;
  for (let i = 1; i <= 6; i++) {
    await p.goBack({ waitUntil: 'commit' }).catch(() => {});
    const first = p.url().startsWith(base) ? await p.evaluate(() => (getComputedStyle(document.body).visibility === 'hidden' ? '' : document.body.innerText)).catch(() => '') : '';
    await p.waitForTimeout(900);
    if (!p.url().startsWith(base)) continue;
    cached += (await p.evaluate(() => window.__cached)) ? 1 : 0;
    const text = await shown(p);
    check(`Back ${i} (${new URL(p.url()).pathname}): nothing of the account`, !MINE.test(first) && !MINE.test(text), (text + first).match(MINE)?.[0] ?? '');
  }
  console.log(`      ${cached} of these pages came out of the back/forward cache`);
  await ctx.close();
}
{ // another tab
  const ctx = await browser.newContext({ locale: 'en-US' });
  const a = await tab(ctx, '/');
  await signIn(a);
  const b = await tab(ctx, '/dashboard');
  await add(b, 'mine.csv');
  const c = await tab(ctx, '/changelog');
  await a.bringToFront();
  await signOut(a);
  for (const [name, t] of [['the dashboard', b], ['/changelog', c]]) {
    await t.bringToFront();
    await t.evaluate(() => { dispatchEvent(new Event('focus')); }); // a headless tab is never out of sight
    await t.waitForTimeout(1200);
    const text = t.url().startsWith(base) ? await shown(t) : '';
    check(`another tab with ${name}: nothing of the account`, !MINE.test(text), text.match(MINE)?.[0] ?? '');
  }
  check('and no list of it is kept', (await stored(a)) === '', await stored(a));
  await ctx.close();
}
{ // a tab with a result that was not downloaded keeps it, but not the name of the account, and it is not stored
  const ctx = await browser.newContext({ locale: 'en-US' });
  const a = await tab(ctx, '/');
  await signIn(a);
  const b = await tab(ctx, '/dashboard');
  await add(b, 'mine.csv');
  await b.keyboard.press('Control+Enter');
  await b.waitForSelector('.card.done');
  await a.bringToFront();
  await signOut(a);
  await b.bringToFront();
  await b.evaluate(() => { dispatchEvent(new Event('focus')); });
  await b.waitForTimeout(1200);
  check('a result that was not downloaded stays in its tab', (await files(b)) === 'mine.csv' && !/Ada|ada@/.test(await shown(b)), b.url());
  check('but is not kept', (await stored(a)) === '', await stored(a));
  await ctx.close();
}
{ // a guest's files stay, those added while signed in go
  const ctx = await browser.newContext({ locale: 'en-US' });
  const p = await tab(ctx, '/');
  await add(p, 'guest.csv');
  await signIn(p);
  await add(p, 'mine.csv');
  check('both are in the list', (await files(p)) === 'guest.csv,mine.csv', await files(p));
  await signOut(p);
  check('after signing out the file of the guest is still there, alone', (await files(p)) === 'guest.csv', await files(p));
  // the same through the hub, without a visit to this page: the session ends, the tab is closed, a new one opens
  await signIn(p);
  await add(p, 'mine.csv');
  await p.close();
  const other = await ctx.newPage();
  await other.goto(base + '/auth/sso/logout');
  await other.waitForTimeout(900);
  check('a closed tab leaves only the file of the guest', (await files(other)) === 'guest.csv', await files(other));
  await ctx.close();
}
{ // another account on the same browser: with the first one signed out at the hub or not, in a new tab and in one still open
  for (const out of [true, false]) {
    const how = out ? 'signed out at the hub' : 'account switched';
    const ctx = await browser.newContext({ locale: 'en-US' });
    const be = (who) => ctx.addCookies([{ name: 'stub_acct', value: who, domain: new URL(base).hostname, path: '/' }]);
    const p = await tab(ctx, '/');
    await add(p, 'guest.csv');
    await be('u1|Ada Test|ada@example.test');
    await signIn(p);
    await add(p, 'mine.csv');
    const open = await tab(ctx, '/dashboard');
    await add(open, 'mine.csv');
    await open.keyboard.press('Control+Enter');
    await open.waitForSelector('.card.done');
    const log = await tab(ctx, '/changelog');
    await p.close();
    if (out) await ctx.request.get(base + '/auth/sso/logout', { maxRedirects: 0 }); // no page of FileHop is opened
    await be('u2|Ben Other|ben@example.test');
    const q = await ctx.newPage();
    await signIn(q);
    check(`${how}, then another account: only the file of the guest`, (await files(q)) === 'guest.csv' && /Ben/.test(await shown(q)), `${q.url()} ${await files(q)}`);
    for (const [name, t] of [['the open dashboard', open], ['the open changelog', log]]) {
      await t.waitForTimeout(600);
      const text = await shown(t);
      check(`${how}, ${name}: the new account, nothing of the one before`, /Ben/.test(text) && !MINE.test(text), text.match(MINE)?.[0] ?? '');
    }
    check(`${how}: nothing of the one before is kept`, (await stored(q)) === 'guest.csv', await stored(q));
    await add(q, 'bens.csv');
    await q.reload(); await q.waitForTimeout(900);
    check(`${how}: the new account keeps its own list after a reload`, (await files(q)) === 'guest.csv,bens.csv', await files(q));
    await ctx.close();
  }
}
{ // no answer about the account is not a sign-out
  const ctx = await browser.newContext({ locale: 'en-US' });
  const p = await tab(ctx, '/');
  await signIn(p, '%2F');
  await add(p, 'mine.csv');
  const kept = async (name) => check(`${name}: the list stays`, (await files(p)) === 'mine.csv' && (await stored(p)) === 'mine.csv', `${p.url()} ${await files(p)}`);
  for (const [name, answer] of [['the hub cannot vouch just now', { json: { sso: true, signed_in: false, stale: true } }], ['the server fails', { status: 502, body: 'x' }]]) {
    await p.route('**/api/v1/me', (r) => r.fulfill(answer));
    await p.evaluate(() => { dispatchEvent(new Event('focus')); });
    await p.waitForTimeout(600);
    await kept(`${name}, asked again`);
    check(`${name}, asked again: still signed in on the page`, /Ada/.test(await shown(p)));
    await p.unroute('**/api/v1/me');
    await p.route('**/api/v1/me', (r) => r.fulfill(answer), { times: 1 }); // and on a new page: one trip through the hub settles it
    await p.reload(); await p.waitForTimeout(2000);
    await kept(`${name}, on a reload`);
    await p.unroute('**/api/v1/me');
  }
  await ctx.close();
}
await browser.close();
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
