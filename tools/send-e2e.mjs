// Two-browser proof for /send: two separate headless Chromium instances pair through a running
// FileHop server and exchange files over a real RTCDataChannel.
//
//   node tools/send-e2e.mjs --base http://127.0.0.1:18300 [--size 100] [--only transfer,cancel,...] [--log out.log]
//
// Needs `playwright-core` (not a dependency of the repo; PW_DIR points at where it is installed) and a Chromium: set CHROME to its path, or
// use --channel msedge. The server must be the production build (`npm run build`, then `go build`) started with
// FILEHOP_TRUST_PROXY=1 (see tools/send-e2e.sh).
// Peers on one host find each other only without mDNS candidates, hence the test-only browser flag.
// The native save dialog (File System Access) cannot be driven headless, so the saves here use the
// private file system (opfs) and the in-memory Blob; ?store= forces the tier.
//
// Scenarios: transfer (>= 100 MiB by default, four hashes compared), corrupt (one byte flipped on
// the wire: nothing may be offered for saving), cancel (both directions), early (data or an offer
// before both pressed Match closes the connection), forged (an offer above the sender's limit is
// refused, a hostile name is cleaned), nomatch, rooms (unknown code, third device), multi (three files
// in a row, every Save intact), abandoned (the code of a device that left, an empty room, a new #code in
// the same tab), slowcreator (no code on screen before its device is in the room), gone (a file deleted
// before it is sent), drop (files dropped or pasted on the page), pause (one browser frozen for 9 s, then for good).
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, readFileSync, mkdirSync, statSync, writeFileSync, createWriteStream, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const base = arg('base', 'http://127.0.0.1:18300');
const sizeMiB = Number(arg('size', '100'));
const only = (arg('only', '') || '').split(',').filter(Boolean);
const logPath = arg('log', '');
const out = arg('out', 'out-send');
mkdirSync(out, { recursive: true });

let chromium;
try {
  // PW_DIR: a folder with playwright-core installed (tools/send-e2e.sh makes one); default is the current folder
  const { createRequire } = await import('node:module');
  ({ chromium } = createRequire((process.env.PW_DIR || process.cwd()) + '/')('playwright-core'));
} catch { console.error('playwright-core is not installed (set PW_DIR to a folder where it is)'); process.exit(2); }

const T0 = Date.now();
const lines = [];
const log = (s) => { const l = `[${((Date.now() - T0) / 1000).toFixed(1).padStart(6)}s] ${s}`; lines.push(l); console.log(l); };
const sha = (p) => new Promise((res, rej) => { const h = createHash('sha256'); createReadStream(p).on('data', (d) => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej); });

function makeFile(name, mib) {
  const p = join(out, name);
  if (existsSync(p) && statSync(p).size === mib * 1048576) return p;
  const ws = createWriteStream(p);
  for (let i = 0; i < mib; i++) ws.write(randomBytes(1048576));
  return new Promise((res) => ws.end(() => res(p)));
}

const launchOptions = {
  executablePath: process.env.CHROME || undefined,
  channel: arg('channel', undefined),
  headless: true,
  args: ['--no-sandbox', '--disable-features=WebRtcHideLocalIpsWithMdns']
};
const launch = () => chromium.launch(launchOptions);

// Rooms are limited to 10 per hour per visitor address. The test server runs with
// FILEHOP_TRUST_PROXY=1 and every device presents its own address, like visitors behind a proxy.
let nextAddr = Number(process.env.E2E_ADDR_BASE || 1); // a loop of runs gives each its own range
/** A page for one device. `init` runs in the page before the app does. */
async function device(browser, init) {
  const n = nextAddr++;
  const ctx = await browser.newContext({ acceptDownloads: true, extraHTTPHeaders: { 'X-Forwarded-For': `10.77.${n >> 8}.${n & 255}` } });
  const page = await ctx.newPage();
  const problems = [];
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
  await page.addInitScript(() => {
    const L = (window.__log = []); const t0 = performance.now();
    const log = (s) => L.push(Math.round(performance.now() - t0) + 'ms ' + s);
    const PC = window.RTCPeerConnection;
    window.RTCPeerConnection = class extends PC {
      constructor(...a) {
        super(...a); log('pc:new');
        this.addEventListener('connectionstatechange', () => log('pc:' + this.connectionState));
        this.addEventListener('iceconnectionstatechange', () => log('ice:' + this.iceConnectionState));
        this.addEventListener('datachannel', () => log('pc:datachannel'));
      }
    };
    for (const k of ['generateCertificate']) window.RTCPeerConnection[k] = PC[k].bind(PC);
    const WS = window.WebSocket;
    window.WebSocket = class extends WS {
      constructor(...a) { super(...a); this.addEventListener('message', (e) => { try { log('ws:' + JSON.parse(e.data).t); } catch {} }); this.addEventListener('close', (e) => log('ws:close ' + e.code)); }
    };
  });
  if (init) await page.addInitScript(init);
  return { ctx, page, problems };
}

/** Starts a room on A, joins B, waits for both verification numbers. Does not press Match unless asked. */
async function pair(browsers, { initA, initB, store = 'opfs', match = true } = {}) {
  const A = await device(browsers[0], initA), B = await device(browsers[1], initB);
  const qs = `?store=${store}`;
  await A.page.goto(`${base}/send${qs}`);
  await B.page.goto(`${base}/send${qs}`);
  await A.page.click('#start');
  await A.page.waitForSelector('#room-code');
  const code = (await A.page.textContent('#room-code')).replace(/\s/g, '');
  await B.page.fill('#code-in', code);
  await B.page.click('#join');
  // either the numbers appear on both screens or the page shows an error (with its technical detail)
  try {
    await Promise.all([A, B].map((d) => d.page.waitForSelector('#sas, #error', { timeout: 40000 })));
  } catch (e) {
    const dump = await Promise.all([A, B].map((d) => d.page.evaluate(() => ({ log: window.__log, text: (document.querySelector('.send')?.innerText ?? '').replace(/s+/g, ' ').slice(180, 520) })).catch(() => null)));
    throw new Error('pairing stalled: ' + JSON.stringify(dump) + ' console A: ' + A.problems.join(' | ') + ' B: ' + B.problems.join(' | '));
  }
  const failed = await Promise.all([A, B].map((d) => d.page.$('#error')));
  if (failed[0] || failed[1]) {
    const info = await Promise.all([A, B].map((d) => d.page.evaluate(() => ({ why: document.querySelector('#error')?.getAttribute('data-reason'), tech: document.querySelector('.tech code')?.textContent }))));
    throw new Error(`pairing failed: A ${JSON.stringify(info[0])} | B ${JSON.stringify(info[1])}`);
  }
  const sas = [(await A.page.textContent('#sas')).trim(), (await B.page.textContent('#sas')).trim()];
  if (match) {
    if (sas[0] !== sas[1]) throw new Error(`verification numbers differ: ${sas}`);
    await Promise.all([A.page.click('#sas-ok'), B.page.click('#sas-ok')]);
    await Promise.all([A.page.waitForSelector('#pick', { state: 'attached', timeout: 15000 }), B.page.waitForSelector('#pick', { state: 'attached', timeout: 15000 })]);
  }
  return { A, B, code, sas, close: () => Promise.all([A.ctx.close(), B.ctx.close()]).catch(() => {}) };
}

const finished = (page, dir) => page.waitForSelector(`.xfer[data-dir=${dir}][data-state=done], .xfer[data-dir=${dir}][data-state=failed]`, { timeout: 900000 });
const state = (page, dir) => page.getAttribute(`.xfer[data-dir=${dir}]`, 'data-state');
const opfsLeft = (page) => page.evaluate(async () => {
  try {
    const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('filehop-send');
    const names = []; for await (const k of d.keys()) names.push(k); return names;
  } catch { return []; }
});
// the worker removes its file a moment after the page marks the transfer failed
const opfsEmpty = async (page) => { for (let i = 0; i < 30; i++) { if (!(await opfsLeft(page)).length) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };
const checks = [];
const check = (name, ok, extra = '') => { checks.push([name, ok]); log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };

// ------------------------------------------------------------------ scenarios

const scenarios = {
  async transfer(b) {
    for (const store of ['opfs', 'blob']) {
      const mib = store === 'blob' ? Math.min(sizeMiB, 100) : sizeMiB;
      const file = await makeFile(`random-${mib}MiB.bin`, mib);
      const src = await sha(file);
      const p = await pair(b, { store });
      const route = await p.A.page.getAttribute('#route', 'data-route');
      log(`[${store}] paired, verification number "${p.sas[0]}", route ${route}`);
      await p.A.page.setInputFiles('#pick', file);
      await p.B.page.waitForSelector('.offer-accept', { timeout: 15000 });
      const t0 = Date.now();
      await p.B.page.click('.offer-accept');
      await Promise.all([finished(p.A.page, 'out'), finished(p.B.page, 'in')]);
      const wall = (Date.now() - t0) / 1000;
      const [sa, sb] = [await state(p.A.page, 'out'), await state(p.B.page, 'in')];
      const hA = (await p.A.page.textContent('.xfer[data-dir=out] .hash'))?.trim();
      const hB = (await p.B.page.textContent('.xfer[data-dir=in] .hash'))?.trim();
      let disk = '', diskSize = 0;
      if (sb === 'done') {
        const [dl] = await Promise.all([p.B.page.waitForEvent('download'), p.B.page.click('.xfer[data-dir=in] .save')]);
        const dest = join(out, `received-${store}.bin`);
        await dl.saveAs(dest);
        diskSize = statSync(dest).size; disk = await sha(dest);
      }
      log(`[${store}] ${mib} MiB in ${wall.toFixed(1)} s = ${(mib / wall).toFixed(1)} MiB/s (loopback, shared VPS: not a network measurement)`);
      check(`transfer ${mib} MiB (${store}): both sides done, original = sender = receiver = saved file`, sa === 'done' && sb === 'done' && [hA, hB, disk].every((h) => h === src) && diskSize === mib * 1048576, `sha256 ${src}`);
      const bad = [...p.A.problems, ...p.B.problems].filter((m) => /Content Security Policy|Refused|Cross-Origin|pageerror/i.test(m));
      check(`transfer (${store}): no CSP / COEP violations or page errors`, bad.length === 0, bad.join(' | '));
      check(`transfer (${store}): crossOriginIsolated`, await p.A.page.evaluate(() => self.crossOriginIsolated));
      await p.close();
    }
  },

  async corrupt(b) {
    const file = await makeFile('random-8MiB.bin', 8);
    const flip = () => { // test only: one byte of the 50th data message is changed on the wire
      const orig = RTCDataChannel.prototype.send; let n = 0;
      RTCDataChannel.prototype.send = function (d) {
        if (d instanceof ArrayBuffer && ++n === 50) { const u = new Uint8Array(d.slice(0)); u[7] ^= 0xff; d = u.buffer; }
        return orig.call(this, d);
      };
    };
    for (const store of ['opfs', 'blob']) {
      const p = await pair(b, { initA: flip, initB: flip, store }); // whichever side sends, one byte is wrong
      await p.A.page.setInputFiles('#pick', file);
      await p.B.page.waitForSelector('.offer-accept', { timeout: 15000 });
      await p.B.page.click('.offer-accept');
      await Promise.all([finished(p.A.page, 'out'), finished(p.B.page, 'in')]);
      const sb = await state(p.B.page, 'in');
      const why = (await p.B.page.textContent('.xfer[data-dir=in] .result')).trim();
      check(`corrupt byte (${store}): receiver marks it failed`, sb === 'failed', why);
      check(`corrupt byte (${store}): no save link is offered`, (await p.B.page.$('.xfer[data-dir=in] .save')) === null);
      check(`corrupt byte (${store}): the sender is told it failed`, (await state(p.A.page, 'out')) === 'failed');
      check(`corrupt byte (${store}): nothing left in private storage`, await opfsEmpty(p.B.page), JSON.stringify(await opfsLeft(p.B.page)));
      await p.close();
    }
  },

  async cancel(b) {
    const file = await makeFile('random-64MiB.bin', 64);
    for (const by of ['sender', 'receiver']) {
      const p = await pair(b);
      await p.A.page.setInputFiles('#pick', file);
      await p.B.page.waitForSelector('.offer-accept', { timeout: 15000 });
      await p.B.page.click('.offer-accept');
      await p.A.page.waitForFunction(() => { const e = document.querySelector('.xfer[data-dir=out] progress'); return e && e.value > 2 * 1048576; }, null, { timeout: 60000 });
      const side = by === 'sender' ? p.A : p.B;
      await side.page.click(`.xfer[data-dir=${by === 'sender' ? 'out' : 'in'}] button`);
      await Promise.all([finished(p.A.page, 'out'), finished(p.B.page, 'in')]);
      check(`cancel by ${by}: both sides end as failed`, (await state(p.A.page, 'out')) === 'failed' && (await state(p.B.page, 'in')) === 'failed');
      check(`cancel by ${by}: no save link, nothing left in private storage`, (await p.B.page.$('.xfer[data-dir=in] .save')) === null && (await opfsEmpty(p.B.page)), JSON.stringify(await opfsLeft(p.B.page)));
      await p.close();
    }
  },

  async early(b) {
    // B (the joiner) opens the channel; its page keeps the channel so the test can misuse it.
    const keep = () => {
      const o = RTCPeerConnection.prototype.createDataChannel;
      RTCPeerConnection.prototype.createDataChannel = function (...a) { const dc = o.apply(this, a); window.__dc = dc; window.__msgs = []; dc.addEventListener('message', (e) => window.__msgs.push(e.data)); return dc; };
    };
    for (const kind of ['bytes', 'offer']) {
      const p = await pair(b, { initB: keep, match: false });
      await p.B.page.evaluate((k) => {
        if (k === 'bytes') window.__dc.send(new ArrayBuffer(4096));
        else window.__dc.send(JSON.stringify({ t: 'offer', id: 'early1', name: 'x.bin', size: 10, mime: '' }));
      }, kind);
      await p.A.page.waitForSelector('#error', { timeout: 10000 });
      check(`before Match, ${kind === 'bytes' ? 'file data' : 'an offer'} closes the connection on the receiver`, (await p.A.page.getAttribute('#error', 'data-reason')) === 'protocol');
      check(`before Match, no offer reaches the receiver's screen`, (await p.A.page.$('.offer')) === null);
      await p.close();
    }
  },

  async forged(b) {
    const keep = () => {
      const o = RTCPeerConnection.prototype.createDataChannel;
      RTCPeerConnection.prototype.createDataChannel = function (...a) { const dc = o.apply(this, a); window.__dc = dc; window.__msgs = []; dc.addEventListener('message', (e) => window.__msgs.push(e.data)); return dc; };
    };
    const p = await pair(b, { initB: keep });
    // B is a guest: an offer of 3 GiB is above what the server says B may send (2 GiB)
    await p.B.page.evaluate(() => window.__dc.send(JSON.stringify({ t: 'offer', id: 'big1', name: 'big.bin', size: 3 * 2 ** 30, mime: '' })));
    await p.B.page.waitForFunction(() => window.__msgs.some((m) => typeof m === 'string' && m.includes('too_big')), null, { timeout: 10000 });
    check('an offer above the sender\'s limit is refused by the receiver (too_big)', (await p.A.page.$('.offer')) === null);
    // a hostile name is cleaned before it is shown
    await p.B.page.evaluate(() => window.__dc.send(JSON.stringify({ t: 'offer', id: 'name1', name: 'tagihan‮fdp.exe', size: 10, mime: '' })));
    await p.A.page.waitForSelector('.offer .sname', { timeout: 10000 });
    const shown = (await p.A.page.textContent('.offer .sname')).trim();
    check('a right-to-left override in a file name is removed before it is shown', shown === 'tagihanfdp.exe', JSON.stringify(shown));
    await p.close();
  },

  async lostreveal(b) {
    // the answerer's (A's) first reveal never reaches B: the pairing must still complete
    const drop = () => {
      const o = RTCDataChannel.prototype.send; let dropped = false;
      RTCDataChannel.prototype.send = function (d) { if (!dropped && typeof d === 'string' && d.includes('"reveal"')) { dropped = true; return; } return o.call(this, d); };
    };
    const p = await pair(b, { initA: drop });
    check('with the first reveal lost, both screens still show the same number', p.sas[0] === p.sas[1], p.sas.join(' / '));
    await p.close();
  },

  async revealnoise(b) {
    const keep = () => {
      const o = RTCPeerConnection.prototype.createDataChannel;
      RTCPeerConnection.prototype.createDataChannel = function (...a) { const dc = o.apply(this, a); window.__dc = dc; window.__msgs = []; dc.addEventListener('message', (e) => window.__msgs.push(e.data)); return dc; };
    };
    const p = await pair(b, { initB: keep }); // both pressed Match
    const before = await p.B.page.evaluate(() => window.__msgs.length);
    await p.B.page.evaluate(() => { for (let i = 0; i < 3; i++) window.__dc.send(JSON.stringify({ t: 'reveal', n: '00' })); });
    await new Promise((r) => setTimeout(r, 1500));
    const after = await p.B.page.evaluate(() => window.__msgs.length);
    check('after both matched, extra reveals produce no traffic back', after === before, `${before} -> ${after}`);
    check('the connection is still fine', (await p.A.page.$('#error')) === null && (await p.B.page.$('#error')) === null);
    await p.close();
  },

  async nomatch(b) {
    const p = await pair(b, { match: false });
    await p.A.page.click('#sas-ok');
    await p.B.page.click('#sas-no'); // B leaves
    await p.A.page.waitForSelector('#error', { timeout: 10000 });
    check('"They differ" ends the pairing for both', (await p.A.page.getAttribute('#error', 'data-reason')) === 'connection_lost');
    await p.close();
  },

  async limit(b) {
    // a scanner spends its wrong tries, then guesses right: it must still be refused, and the real receiver gets in
    const A = await device(b[0]), S = await device(b[1]), R = await device(b[1]);
    await A.page.goto(`${base}/send`);
    await A.page.click('#start');
    await A.page.waitForSelector('#room-code');
    const code = (await A.page.textContent('#room-code')).replace(/\s/g, '');
    await S.page.goto(`${base}/send`);
    const tryJoin = (page, c) => page.evaluate((cc) => new Promise((res) => {
      const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/api/send/signal');
      ws.onopen = () => ws.send(JSON.stringify({ t: 'join', code: cc }));
      ws.onmessage = (e) => { if (JSON.parse(e.data).t === 'hello') { res('joined'); ws.close(); } };
      ws.onclose = (e) => res(String(e.code));
    }), c);
    const codes = [];
    for (let i = 0; i < 10; i++) codes.push(await tryJoin(S.page, '000000'));
    check('ten wrong codes from one address are told "unknown"', codes.every((c) => c === '4404'), codes.join(','));
    const after = await tryJoin(S.page, code);
    check('then the CORRECT code from that address is refused (4429)', after === '4429', after);
    await R.page.goto(`${base}/send`);
    const rj = await tryJoin(R.page, code);
    check('another address still joins the waiting room', rj === 'joined', rj);
    await Promise.all([A, S, R].map((d) => d.ctx.close()));
  },

  async multi(b) {
    // three files in one pick: every Save link must still give its own, intact file (receiving one
    // file used to delete the earlier ones from private storage, so their Save failed)
    const files = [await makeFile('multi-a-3MiB.bin', 3), await makeFile('multi-b-2MiB.bin', 2), await makeFile('multi-c-1MiB.bin', 1)];
    const p = await pair(b, { store: 'opfs' });
    await p.A.page.setInputFiles('#pick', files);
    for (let i = 1; i <= files.length; i++) {
      await p.B.page.waitForSelector('.offer-accept:not([disabled])', { timeout: 15000 });
      await p.B.page.click('.offer-accept');
      await p.B.page.waitForFunction((n) => document.querySelectorAll('.xfer[data-dir=in][data-state=done], .xfer[data-dir=in][data-state=failed]').length >= n, i, { timeout: 60000 });
    }
    const results = [];
    for (const f of files) {
      const name = f.split(/[\\/]/).pop();
      const [dl] = await Promise.all([p.B.page.waitForEvent('download'), p.B.page.click(`.xfer[data-dir=in] .save[download="${name}"]`)]);
      const dest = join(out, `received-${name}`);
      let ok = false;
      try { await dl.saveAs(dest); ok = (await sha(dest)) === (await sha(f)); } catch (e) { log(`  ${name}: ${String(e).split('\n')[0]}`); }
      results.push(`${name}=${ok ? 'intact' : 'FAILED'}`);
    }
    check('three files received one after another: all three Save links give intact files', results.every((r) => r.endsWith('intact')), results.join(' '));
    check('the received files stay in private storage while the page is open', (await opfsLeft(p.B.page)).length === files.length, JSON.stringify(await opfsLeft(p.B.page)));
    await p.close();
  },

  async groupaccept(b) {
    // "Accept all" is for the group on offer and nothing after it (audit finding 1): the three files of
    // the group arrive without a click, then every later offer shows its card again
    const files = [await makeFile('grp-a-1MiB.bin', 1), await makeFile('grp-b-1MiB.bin', 1), await makeFile('grp-c-1MiB.bin', 1)];
    const p = await pair(b, { store: 'opfs' });
    await p.A.page.setInputFiles('#pick', files);
    await p.B.page.waitForSelector('.offer-accept-all', { timeout: 15000 });
    await p.B.page.click('.offer-accept-all');
    await p.B.page.waitForFunction((k) => document.querySelectorAll('.xfer[data-dir=in][data-state=done]').length >= k, 3, { timeout: 60000 });
    check('Accept all: the three files of the group arrive without another click', (await p.B.page.$$('.xfer[data-dir=in][data-state=done]')).length === 3 && (await p.B.page.$('.offer')) === null);
    // a new group of two: it must ask (a card), not arrive by itself
    await p.A.page.setInputFiles('#pick', [files[0], files[1]]);
    let card = await p.B.page.waitForSelector('.offer', { timeout: 15000 }).then(() => true, () => false);
    await p.B.page.waitForTimeout(1500);
    check('after Accept all, the next group shows a card and waits', card && (await p.B.page.$$('.xfer[data-dir=in]')).length === 3);
    check('the "Accept all is on" note is gone once the group is over', (await p.B.page.$('.auto')) === null);
    await p.B.page.click('.offer .offer-decline'); // this file only
    await p.B.page.waitForSelector('.offer', { timeout: 15000 }); // the second file of that group asks again
    await p.B.page.click('.offer .offer-decline');
    // a single file
    await p.A.page.setInputFiles('#pick', files[2]);
    card = await p.B.page.waitForSelector('.offer', { timeout: 15000 }).then(() => true, () => false);
    await p.B.page.waitForTimeout(800);
    check('after Accept all, a single file shows a card', card && (await p.B.page.$$('.xfer[data-dir=in]')).length === 3);
    await p.close();
  },

  async groupdecline(b) {
    // "Decline all" is for the group on offer (audit finding 3): a later offer shows its card
    const files = [await makeFile('grp-a-1MiB.bin', 1), await makeFile('grp-b-1MiB.bin', 1), await makeFile('grp-c-1MiB.bin', 1)];
    const p = await pair(b, { store: 'opfs' });
    await p.A.page.setInputFiles('#pick', files);
    await p.B.page.waitForSelector('.offer-decline-all', { timeout: 15000 });
    await p.B.page.click('.offer-decline-all');
    await p.A.page.waitForFunction(() => document.querySelectorAll('.xfer[data-dir=out][data-state=failed]').length >= 3, null, { timeout: 15000 });
    check('Decline all: the sender stops the whole group', (await p.B.page.$('.offer')) === null && (await p.B.page.$$('.xfer[data-dir=in]')).length === 0);
    await p.A.page.setInputFiles('#pick', files[0]);
    const card = await p.B.page.waitForSelector('.offer', { timeout: 15000 }).then(() => true, () => false);
    check('after Decline all, a new offer shows a card (it is not refused unseen)', card);
    await p.close();
  },

  async grouplies(b) {
    // the offer's group fields come from the sender and are not trusted (audit findings 1 and 2)
    const keep = () => {
      const o = RTCPeerConnection.prototype.createDataChannel;
      RTCPeerConnection.prototype.createDataChannel = function (...a) { const dc = o.apply(this, a); window.__dc = dc; const send = dc.send.bind(dc); dc.send = (d) => { if (typeof d === 'string' && d.includes('"cancel"')) return; send(d); }; /* this page's own session must not withdraw the forged offers */ window.__msgs = []; dc.addEventListener('message', (e) => window.__msgs.push(e.data)); return dc; };
    };
    const MiB = 1048576;
    const sendOffer = (p, o) => p.B.page.evaluate((x) => window.__dc.send(JSON.stringify({ t: 'offer', name: 'x.bin', mime: '', ...x })), o);
    const heard = (p, ...parts) => p.B.page.evaluate((ps) => window.__msgs.some((m) => typeof m === 'string' && ps.every((q) => m.includes(q))), parts);
    const wait = (p, ...parts) => p.B.page.waitForFunction((ps) => window.__msgs.some((m) => typeof m === 'string' && ps.every((q) => m.includes(q))), parts, { timeout: 10000 });
    // (c) a group whose announced total is above 512 MiB is refused at the first offer
    let p = await pair(b, { initB: keep });
    await sendOffer(p, { id: 'big1', size: 10, n: 1, of: 3, total: 600 * MiB });
    await wait(p, 'reject', 'big1').catch(() => {});
    check('a group announcing more than 512 MiB is refused at its first offer', (await heard(p, 'group_too_big', 'big1')) && (await p.A.page.$('.offer')) === null);
    await sendOffer(p, { id: 'big2', size: 600 * MiB, n: 1, of: 2, total: 600 * MiB });
    await wait(p, 'reject', 'big2').catch(() => {});
    check('a file of a group announced above 512 MiB is refused', (await heard(p, 'group_too_big', 'big2')) && (await p.A.page.$('.offer')) === null);
    // one file is not a group: a 1 GiB file announced "1 of 1" gets its card, as on main
    await sendOffer(p, { id: 'one1', size: 1024 * MiB, n: 1, of: 1, total: 1024 * MiB });
    const one = await p.A.page.waitForSelector('.offer', { timeout: 10000 }).then(() => true, () => false);
    check('a single 1 GiB file announced as "1 of 1" shows its card (no group cap)', one && !(await heard(p, 'group_too_big', 'one1')));
    await p.close();
    // a sender that claims "1 of 1000" to get the Accept all button, then goes on offering
    p = await pair(b, { initB: keep });
    const oneByte = '6e340b9cffb37a989ca544e6bb780a2c78901d3fb33738768511a30617afa01d'; // sha-256 of the single byte 0x00
    await sendOffer(p, { id: 'lie1', size: 1, n: 1, of: 1000, total: 1 });
    await p.A.page.waitForSelector('.offer-accept-all', { timeout: 10000 });
    await p.A.page.click('.offer-accept-all');
    await wait(p, '"accept"', 'lie1');
    await p.B.page.evaluate((h) => { window.__dc.send(new Uint8Array(1).buffer); window.__dc.send(JSON.stringify({ t: 'end', id: 'lie1', size: 1, sha256: h })); }, oneByte);
    await p.A.page.waitForSelector('.xfer[data-dir=in][data-state=done]', { timeout: 15000 }).catch(async (e) => { log('DEBUG A: ' + (await p.A.page.innerText('.send')).replaceAll('\n', ' ').slice(0, 900) + ' | B msgs: ' + JSON.stringify(await p.B.page.evaluate(() => window.__msgs))); throw e; });
    // the same lie again: "1 of 1000" starts a group, so it asks
    await sendOffer(p, { id: 'lie2', size: 1, n: 1, of: 1000, total: 1 });
    const card1 = await p.A.page.waitForSelector('.offer', { timeout: 10000 }).then(() => true, () => false);
    check('"1 of 1000" repeated does not ride on the earlier Accept all: the card is shown', card1 && !(await heard(p, '"accept"', 'lie2')));
    await p.A.page.click('.offer .offer-decline');
    // an offer with no group fields at all (an old sender)
    await sendOffer(p, { id: 'lie3', size: 1 });
    const card2 = await p.A.page.waitForSelector('.offer', { timeout: 10000 }).then(() => true, () => false);
    check('an offer without group fields shows its card', card2 && !(await heard(p, '"accept"', 'lie3')));
    await p.close();
  },

  async singlefile(b) {
    // a sender with one file writes no group fields at all, so an older receiver and the group rules see a plain offer
    const spy = () => { const o = RTCDataChannel.prototype.send; window.__sent = []; RTCDataChannel.prototype.send = function (d) { if (typeof d === 'string') window.__sent.push(d); return o.call(this, d); }; };
    const p = await pair(b, { initB: spy });
    await p.B.page.setInputFiles('#pick', await makeFile('random-2MiB.bin', 2));
    await p.A.page.waitForSelector('.offer', { timeout: 15000 });
    const offer = await p.B.page.evaluate(() => window.__sent.map((m) => JSON.parse(m)).find((m) => m.t === 'offer'));
    check('one file is offered without group fields (n, of, total)', !!offer && !('n' in offer) && !('of' in offer) && !('total' in offer), JSON.stringify(offer));
    check('the receiver shows no "Accept all" for one file', (await p.A.page.$('.offer-accept-all')) === null);
    await p.close();
  },

  async cancelwait(b) {
    // the sender cancels a file the receiver has not answered (audit finding 4): no card or row is left
    // hanging, and the next offer is not refused as "busy". The save dialog is stood in for by a page
    // function that stays open until the test closes it.
    const dialog = () => { window.showSaveFilePicker = () => new Promise((_, rej) => { window.__closeDialog = () => rej(new DOMException('closed', 'AbortError')); }); };
    const file = await makeFile('random-2MiB.bin', 2);
    const p = await pair(b, { initB: dialog, store: 'auto' });
    // a) the card is still showing
    await p.A.page.setInputFiles('#pick', file);
    await p.B.page.waitForSelector('.offer', { timeout: 15000 });
    await p.A.page.click('.xfer[data-dir=out] button');
    await p.B.page.waitForFunction(() => !document.querySelector('.offer'), null, { timeout: 10000 });
    check('cancelled by the sender before an answer: the card goes away', true);
    // b) the receiver pressed Accept and the save dialog is open
    await p.A.page.setInputFiles('#pick', file);
    await p.B.page.waitForSelector('.offer-accept', { timeout: 15000 });
    await p.B.page.click('.offer-accept');
    await p.A.page.waitForSelector('.xfer[data-dir=out]:not([data-state=failed]) button', { timeout: 10000 });
    await p.A.page.click('.xfer[data-dir=out]:not([data-state=failed]) button');
    await p.A.page.waitForTimeout(500);
    await p.B.page.evaluate(() => window.__closeDialog?.());
    await p.B.page.waitForTimeout(1500);
    const running = await p.B.page.$$('.xfer[data-dir=in][data-state=run]');
    check('cancelled while the save dialog was open: no receive row is left running at 0 bytes', running.length === 0);
    await p.A.page.setInputFiles('#pick', file);
    const card = await p.B.page.waitForSelector('.offer', { timeout: 15000 }).then(() => true, () => false);
    check('and the next offer is not refused as busy', card);
    await p.close();
  },

  async acceptall(b) {
    // three files picked at once travel as one group: the receiver accepts them with one click
    const files = [await makeFile('gr-a-2MiB.bin', 2), await makeFile('gr-b-3MiB.bin', 3), await makeFile('gr-c-1MiB.bin', 1)];
    const p = await pair(b, { store: 'opfs' });
    await p.A.page.setInputFiles('#pick', files);
    await p.B.page.waitForSelector('.offer-accept-all', { timeout: 15000 });
    const offerText = (await p.B.page.textContent('.offer'))?.replace(/\s+/g, ' ') ?? '';
    check('the offer says which file of the group it is and what the group holds',
      /1 \/ 3|1 of 3/.test(offerText) && /3/.test(offerText), offerText.slice(0, 160));
    await p.B.page.click('.offer-accept-all');
    await p.B.page.waitForFunction(() => document.querySelectorAll('.xfer[data-dir=in][data-state=done], .xfer[data-dir=in][data-state=failed]').length >= 3, null, { timeout: 60000 });
    const results = [];
    for (const f of files) {
      const name = f.split(/[\\/]/).pop();
      const row = await p.B.page.$(`.xfer[data-dir=in] .sname:text-is("${name}")`);
      const state = row ? await row.evaluate((el) => el.closest('.xfer').getAttribute('data-state')) : null;
      const label = row ? await row.evaluate((el) => el.closest('.xfer').querySelector('.label')?.textContent ?? '') : '';
      results.push(`${name}=${state}`);
      if (!/3/.test(label)) check(`every received row keeps its "File n of 3" label (${name})`, false, label.trim());
    }
    check('Accept all: every file of the group arrives done', results.every((r) => r.endsWith('=done')), results.join(' '));
    await p.close();
  },

  async cancelqueue(b) {
    // a queued file is cancelled by its own button, the rest by "Cancel the rest", the running one keeps going
    const files = [await makeFile('cq-a-64MiB.bin', 64), await makeFile('cq-b-1MiB.bin', 1), await makeFile('cq-c-1MiB.bin', 1), await makeFile('cq-d-1MiB.bin', 1)];
    const p = await pair(b, { store: 'opfs' });
    await p.A.page.setInputFiles('#pick', files);
    await p.B.page.waitForSelector('.offer-accept', { timeout: 15000 });
    await p.B.page.click('.offer-accept');
    await p.A.page.waitForFunction(() => { const e = document.querySelector('.xfer[data-dir=out] progress'); return e && e.value > 2 * 1048576; }, null, { timeout: 60000 });
    // every queued row has its own Cancel; three are waiting behind the running one
    await p.A.page.waitForFunction(() => document.querySelectorAll('.xfer[data-dir=out][data-state=queued]').length >= 3, null, { timeout: 15000 });
    const rows = await p.A.page.$$('.xfer[data-dir=out][data-state=queued] button');
    check('the sender queue shows every waiting file with its own Cancel', rows.length >= 3, `${rows.length} buttons`);
    await rows[0].click(); // per-file cancel
    await p.A.page.waitForFunction(() => document.querySelectorAll('.xfer[data-dir=out][data-state=failed]').length >= 1, null, { timeout: 10000 });
    const gone = await p.A.page.$('.xfer[data-dir=out][data-state=failed] .result');
    check('a per-file cancel ends that row as cancelled', ((await gone?.textContent()) ?? '').includes('Cancelled'), ((await gone?.textContent()) ?? '').trim());
    await p.A.page.click('.xfers button:has-text("Cancel the rest")');
    await p.A.page.waitForFunction(() => document.querySelectorAll('.xfer[data-dir=out][data-state=failed]').length >= 3, null, { timeout: 10000 });
    check('"Cancel the rest" ends every queued row', (await p.A.page.$$('.xfer[data-dir=out][data-state=failed]')).length >= 3);
    await Promise.all([
      p.A.page.waitForFunction(() => document.querySelector('.xfer[data-dir=out]')?.getAttribute('data-state') === 'done', null, { timeout: 120000 }),
      p.B.page.waitForFunction(() => document.querySelector('.xfer[data-dir=in]')?.getAttribute('data-state') === 'done', null, { timeout: 120000 }),
    ]);
    check('the running file is untouched by both cancels and still arrives', (await state(p.A.page, 'out')) === 'done' && (await state(p.B.page, 'in')) === 'done');
    check('the receiver only ever saw the one accepted file', (await p.B.page.$$('.xfer[data-dir=in]')).length === 1);
    await p.close();
  },

  async saveall(b) {
    // two received files become one ZIP; every row then says Saved and offers Save again
    const files = [await makeFile('sa-a-2MiB.bin', 2), await makeFile('sa-b-3MiB.bin', 3)];
    const p = await pair(b, { store: 'opfs' });
    await p.A.page.setInputFiles('#pick', files);
    for (let i = 0; i < files.length; i++) {
      await p.B.page.waitForSelector('.offer-accept:not([disabled])', { timeout: 15000 });
      await p.B.page.click('.offer-accept');
      await p.B.page.waitForFunction((n) => document.querySelectorAll('.xfer[data-dir=in][data-state=done], .xfer[data-dir=in][data-state=failed]').length >= n, i + 1, { timeout: 60000 });
    }
    await p.B.page.waitForSelector('.saveall button', { timeout: 10000 });
    const [dl] = await Promise.all([p.B.page.waitForEvent('download'), p.B.page.click('.saveall button')]);
    const dest = join(out, 'saveall.zip');
    await dl.saveAs(dest);
    const zip = readFileSync(dest);
    const names = files.map((f) => f.split(/[\\/]/).pop());
    check('Save all downloads one ZIP that carries both names', zip[0] === 0x50 && zip[1] === 0x4b && names.every((n) => zip.includes(n)),
      `${dl.suggestedFilename()} ${zip.length} bytes`);
    const saved = await p.B.page.$$('.xfer[data-dir=in] .save[disabled]');
    const again = await p.B.page.$$('.xfer[data-dir=in] .save-again');
    check('after Save all every row says Saved and offers Save again', saved.length === 2 && again.length === 2, `saved=${saved.length} again=${again.length}`);
    check('the Save all row is gone once everything is saved', (await p.B.page.$('.saveall button')) === null);
    await p.close();
  },

  async declinedall(b) {
    // "Decline all" refuses this file and every later one of the group; the sender stops its queue
    const files = [await makeFile('dg-a-2MiB.bin', 2), await makeFile('dg-b-2MiB.bin', 2), await makeFile('dg-c-2MiB.bin', 2)];
    const p = await pair(b, { store: 'opfs' });
    await p.A.page.setInputFiles('#pick', files);
    await p.B.page.waitForSelector('.offer-accept-all', { timeout: 15000 });
    await p.B.page.click('.offer .tbtn.ghost'); // Decline all
    await p.A.page.waitForFunction(() => document.querySelectorAll('.xfer[data-dir=out][data-state=failed]').length >= 3, null, { timeout: 30000 });
    const rows = await p.A.page.$$('.xfer[data-dir=out][data-state=failed]');
    check('Decline all ends the whole group on the sender', rows.length === 3, `${rows.length} failed rows`);
    const first = await p.A.page.$('.xfer[data-dir=out][data-state=failed] .result');
    check('the refused file says the other device declined', ((await first?.textContent()) ?? '').toLowerCase().includes('declined'), ((await first?.textContent()) ?? '').trim());
    await p.B.page.waitForTimeout(500);
    check('the receiver got nothing to save and no later offer', (await p.B.page.$$('.xfer')).length === 0 && (await p.B.page.$$('.offer')).length === 0);
    await p.close();
  },

  async abandoned(b) {
    // A-37: a code whose device left must not keep anyone waiting with the old code on screen
    const A = await device(b[0]), B = await device(b[1]);
    const hello = (page) => page.waitForFunction(() => window.__log.some((l) => l.includes('ws:hello')), null, { timeout: 10000 });
    await A.page.goto(`${base}/send`);
    await A.page.click('#start');
    await A.page.waitForSelector('#room-code');
    await hello(A.page);
    const old = (await A.page.textContent('#room-code')).replace(/\s/g, '');
    await A.page.reload(); // the device that showed the code reloads (or leaves) before anyone joined
    await B.page.goto(`${base}/send#${old}`);
    await B.page.waitForSelector('#error', { timeout: 10000 });
    check('scanning the code of a device that left says the room is gone (not "waiting")', (await B.page.getAttribute('#error', 'data-reason')) === 'room_unknown' && (await B.page.$('#room-code')) === null);
    // a room that was opened but never entered (the page died before its socket): the joiner is told
    const ghost = await A.page.evaluate(async () => (await (await fetch('/api/send/room', { method: 'POST' })).json()).code);
    await B.page.goto(`${base}/send`);
    await B.page.fill('#code-in', ghost);
    await B.page.click('#join');
    await B.page.waitForSelector('#error', { timeout: 10000 });
    check('joining an empty room says the other device already left', (await B.page.getAttribute('#error', 'data-reason')) === 'room_empty');
    // the device that left shows a new code; the second one opens it in the same tab (only the #fragment changes)
    await A.page.click('#start');
    await A.page.waitForSelector('#room-code');
    await hello(A.page);
    const fresh = (await A.page.textContent('#room-code')).replace(/\s/g, '');
    await B.page.evaluate((c) => { location.hash = c; }, '#' + fresh);
    await Promise.all([A, B].map((d) => d.page.waitForSelector('#sas, #error', { timeout: 40000 })));
    const sas = await Promise.all([A, B].map((d) => d.page.textContent('#sas').catch(() => '')));
    check('a new code opened in the same tab joins the new room', sas[0] && sas[0] === sas[1], `A ${sas[0]} B ${sas[1]}`);
    await Promise.all([A, B].map((d) => d.ctx.close()));
  },

  /** a file that is gone by the time it is sent ends on both sides, and the next one goes on */
  async gone(b) {
    const p = await pair(b);
    const files = [];
    for (const [name, mib] of [['gone.bin', 3], ['later.bin', 3], ['stays.bin', 1]]) { const f = await makeFile(name, mib); files.push(f); }
    // deleted before it is offered: the other person is not even asked
    await p.A.page.setInputFiles('#pick', files);
    rmSync(files[1]);
    await p.B.page.waitForSelector('.offer');
    rmSync(files[0]); // deleted while the other device decides
    await p.B.page.click('.offer-accept');
    await p.B.page.waitForSelector('.xfer[data-dir=in][data-state=failed]', { timeout: 15000 }).catch(() => {});
    const said = (page, dir) => page.$$eval(`.xfer[data-dir=${dir}][data-state=failed] .result`, (l) => l.map((x) => x.textContent.replace(/\s+/g, ' ').trim()));
    const inn = await said(p.B.page, 'in');
    check('a file deleted after the offer: the receiver is told', inn.length === 1 && /other device could not read/.test(inn[0]), inn.join(' | '));
    await p.B.page.waitForSelector('.offer', { timeout: 15000 }).catch(() => {});
    const shown = await p.B.page.$$eval('.offer .sname', (l) => l.map((x) => x.textContent));
    check('a file deleted before its turn is never offered, the next one is', shown.join() === 'stays.bin', shown.join());
    const outs = await said(p.A.page, 'out');
    check('the sender reads that the files could not be read', outs.length === 2 && outs.every((x) => /could not be read/.test(x)), outs.join(' | '));
    if (shown.length) await p.B.page.click('.offer-accept');
    await p.B.page.waitForSelector('.xfer[data-dir=in][data-state=done]', { timeout: 15000 }).catch(() => {});
    check('and arrives', (await p.B.page.$$('.xfer[data-dir=in][data-state=done]')).length === 1);
    await p.close();
  },

  /** files dropped or pasted on this page go to the other device, never into the list of the converter */
  async drop(b) {
    const give = (page, type, name) => page.evaluate(([type, name]) => {
      const dt = new DataTransfer();
      dt.items.add(new File(['a,b\n1,2\n'], name, { type: 'text/csv' }));
      if (type === 'paste') window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      else for (const t of ['dragenter', 'dragover', 'drop']) document.body.dispatchEvent(new DragEvent(t, { dataTransfer: dt, bubbles: true, cancelable: true, clientX: 300, clientY: 300 }));
    }, [type, name]);
    const A = await device(b[0]);
    await A.page.goto(`${base}/send`);
    await A.page.waitForSelector('#start');
    await give(A.page, 'drop', 'early.csv');
    const toast = await A.page.waitForSelector('.toast', { timeout: 5000 }).then((e) => e.textContent(), () => '');
    check('dropped before two devices are connected: the page says to connect first', /Connect the two devices first/.test(toast), toast.trim());
    await A.page.goto(`${base}/`);
    await A.page.waitForTimeout(800);
    check('and nothing waits in the converter', !(await A.page.textContent('body')).includes('early.csv'));
    await A.ctx.close();
    const p = await pair(b);
    for (const type of ['drop', 'paste']) {
      await give(p.A.page, type, `by-${type}.csv`);
      await p.B.page.waitForFunction((n) => document.querySelector('.offer .sname')?.textContent === n, `by-${type}.csv`, { timeout: 8000 }).catch(() => {});
      const name = await p.B.page.$$eval('.offer .sname', (l) => l.map((x) => x.textContent).join());
      check(`a file given by ${type} is offered to the other device`, name === `by-${type}.csv`, name);
      if (name) await p.B.page.click('.offer-accept');
      await p.B.page.waitForFunction((n) => document.querySelectorAll('.xfer[data-dir=in][data-state=done]').length === n, type === 'drop' ? 1 : 2, { timeout: 8000 }).catch(() => {});
    }
    check('both arrive', (await p.B.page.$$('.xfer[data-dir=in][data-state=done]')).length === 2);
    await p.close();
  },

  /** a device that sleeps for a few seconds comes back to the same transfer; one that stays away is given up */
  async pause(b) {
    const server = await chromium.launchServer(launchOptions);
    const sleeper = await chromium.connect(server.wsEndpoint());
    const all = (signal) => process.kill(-server.process().pid, signal); // the browser with all its processes
    try {
      const p = await pair([b[0], sleeper]);
      const f = await makeFile('pause.bin', 200);
      await p.A.page.setInputFiles('#pick', f);
      await p.B.page.waitForSelector('.offer');
      await p.B.page.click('.offer-accept');
      await p.A.page.waitForSelector('.xfer[data-dir=out][data-state=run]');
      all('SIGSTOP');
      await new Promise((r) => setTimeout(r, 9000));
      all('SIGCONT');
      await Promise.all([finished(p.A.page, 'out'), finished(p.B.page, 'in')]);
      check('a device frozen for 9 s in the middle of a file: the file still arrives whole', (await state(p.A.page, 'out')) === 'done' && (await state(p.B.page, 'in')) === 'done',
        (await p.A.page.textContent('.xfer[data-dir=out]')).replace(/\s+/g, ' ').slice(0, 160));
      const t = Date.now();
      all('SIGSTOP');
      await p.A.page.waitForSelector('#error', { timeout: 60000 }).catch(() => {});
      const why = await p.A.page.getAttribute('#error', 'data-reason').catch(() => null);
      check('a device that stays away: the other one says so in the end', why === 'connection_lost', `${why} after ${((Date.now() - t) / 1000).toFixed(0)} s`);
      all('SIGCONT');
      await p.close();
    } finally { await server.kill(); }
  },

  async slowcreator(b) {
    // the device that opens the room is slow to get into it: its code must not be on screen before it is
    // in the room, or the other device could enter the still empty room, give up and take the room with it
    const slow = () => {
      const send = WebSocket.prototype.send;
      WebSocket.prototype.send = function (d) { if (String(d).includes('"join"')) setTimeout(() => send.call(this, d), 2500); else send.call(this, d); };
    };
    const A = await device(b[0], slow), B = await device(b[1]);
    await A.page.goto(`${base}/send`);
    await B.page.goto(`${base}/send`);
    await A.page.click('#start');
    await A.page.waitForTimeout(1200);
    check('the code is not shown before the room is entered', (await A.page.$('#room-code')) === null && (await A.page.$('#status')) !== null);
    await A.page.waitForSelector('#room-code', { timeout: 10000 });
    const code = (await A.page.textContent('#room-code')).replace(/\s/g, '');
    await B.page.fill('#code-in', code);
    await B.page.click('#join');
    await Promise.all([A, B].map((d) => d.page.waitForSelector('#sas, #error', { timeout: 40000 })));
    check('once shown, the code pairs', !!(await A.page.$('#sas')) && !!(await B.page.$('#sas')));
    await Promise.all([A, B].map((d) => d.ctx.close()));
  },

  async rooms(b) {
    const A = await device(b[0]), B = await device(b[1]);
    await A.page.goto(`${base}/send`);
    await A.page.fill('#code-in', '000000');
    await A.page.click('#join');
    await A.page.waitForSelector('#error', { timeout: 10000 });
    check('an unknown code says so', (await A.page.getAttribute('#error', 'data-reason')) === 'room_unknown');
    await B.ctx.close(); await A.ctx.close();
    const p = await pair(b);
    const C = await device(b[0]);
    await C.page.goto(`${base}/send`);
    await C.page.fill('#code-in', p.code);
    await C.page.click('#join');
    await C.page.waitForSelector('#error', { timeout: 10000 });
    check('a third device is refused (room full)', (await C.page.getAttribute('#error', 'data-reason')) === 'room_full');
    await C.ctx.close(); await p.close();
  }
};

const browsers = [await launch(), await launch()];
let crashed = false;
try {
  for (const [name, fn] of Object.entries(scenarios)) {
    if (only.length && !only.includes(name)) continue;
    log(`--- ${name}`);
    try { await fn(browsers); } catch (e) { crashed = true; check(`${name} ran to the end`, false, String(e?.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
  }
} finally {
  await Promise.all(browsers.map((x) => x.close().catch(() => {})));
  const failed = checks.filter(([, ok]) => !ok).length;
  log(`RESULT: ${checks.length - failed} passed, ${failed} failed${crashed ? ' (a scenario crashed)' : ''}`);
  if (logPath) writeFileSync(logPath, lines.join('\n') + '\n');
  process.exitCode = failed || crashed ? 1 : 0;
}
