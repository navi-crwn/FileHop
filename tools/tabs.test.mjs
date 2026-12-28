// "Keep my list after a reload" with several tabs open (web/src/lib/store/persist.ts): each tab is its own copy
// of the module with its own sessionStorage; the database and the locks are shared, as in a browser.
// Run with: node tools/tabs.test.mjs   (tools/tabs-e2e.mjs does the same in a real browser)
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const ts = createRequire(import.meta.url)('typescript');
const dir = mkdtempSync(join(tmpdir(), 'fh-tabs-'));
const js = ts.transpileModule(readFileSync(new URL('../web/src/lib/store/persist.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const DAY = 24 * 3600 * 1000;

/* ------------------------------------------------------------ what a browser shares between tabs */

let store, quota, held, puts;
const size = (v) => (v?.jobs ?? (Array.isArray(v) ? v : [])).reduce((n, j) => n + j.file.size, 0);
let turn = Promise.resolve();
/** Just enough IndexedDB: one store, requests that answer later, one transaction at a time, which fails when the quota is passed. */
const indexedDB = {
  open(name, version) {
    assert.equal(version, 1, 'a tab on the previous release opens version 1 and must not be locked out');
    const later = (r, v) => { setTimeout(() => { r.result = v; r.onsuccess?.(); }); return r; };
    const db = {
      close() {},
      transaction() {
        const t = { waiting: 0, error: null };
        let work, over;
        const before = turn;
        turn = new Promise((r) => (over = r));
        const begin = before.then(() => { work = new Map(store); });
        const settle = () => setTimeout(() => {
          if (t.waiting) return;
          if ([...work.values()].reduce((n, v) => n + size(v), 0) > quota) { t.error = new Error('QuotaExceededError'); over(); return t.onabort?.(); }
          store = work;
          over();
          t.oncomplete?.();
        });
        const ask = (fn) => { const r = {}; t.waiting++; begin.then(() => { r.result = fn(); r.onsuccess?.(); t.waiting--; settle(); }); return r; };
        t.objectStore = () => ({
          get: (k) => ask(() => work.get(k)),
          put: (v, k) => { puts++; return ask(() => { work.set(k, v); }); },
          delete: (k) => ask(() => { work.delete(k); }),
          clear: () => ask(() => { work.clear(); }),
          openCursor: () => {
            const r = {};
            let keys;
            const step = (i) => { t.waiting++; begin.then(() => { keys ??= [...work.keys()].sort(); r.result = i < keys.length ? { key: keys[i], value: work.get(keys[i]), continue: () => step(i + 1) } : null; r.onsuccess?.(); t.waiting--; settle(); }); };
            step(0);
            return r;
          }
        });
        return t;
      }
    };
    return later({}, db);
  }
};

/** Just enough Web Locks: request with ifAvailable or a signal, first come first served. */
function locksOf(tab) {
  return {
    request(name, opts, fn) {
      return new Promise((resolve, reject) => {
        const grant = async () => {
          held.set(name, tab);
          await Promise.race([fn({ name }), tab.closed]);
          held.delete(name);
          resolve();
        };
        const attempt = () => {
          if (!held.has(name)) return void grant();
          if (opts.ifAvailable) return void Promise.resolve(fn(null)).then(resolve);
          if (opts.signal?.aborted) return reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          setTimeout(attempt, 5);
        };
        attempt();
      });
    }
  };
}

let n = 0;
const open = [];
const shut = (tab) => { tab.end(); tab.channels.forEach((c) => c.close()); };
/** Opens a page. `session` is the tab's sessionStorage: pass the one of a closed page to reload or reopen that tab. */
async function page({ session = new Map(), locks = true } = {}) {
  const tab = { on: {}, channels: [] };
  tab.closed = new Promise((r) => (tab.end = r));
  globalThis.__tab = {
    indexedDB,
    sessionStorage: { getItem: (k) => session.get(k) ?? null, setItem: (k, v) => session.set(k, v) },
    navigator: locks ? { locks: locksOf(tab) } : {},
    BroadcastChannel: class extends BroadcastChannel { constructor(name) { super(name); tab.channels.push(this); } },
    window: { addEventListener: (k, f) => (tab.on[k] = f) }
  };
  const file = join(dir, `tab${++n}.mjs`);
  writeFileSync(file, `const { indexedDB, sessionStorage, navigator, BroadcastChannel, window } = globalThis.__tab;\n${js}`);
  const m = await import('file://' + file);
  open.push(tab);
  return {
    ...m, session, tab,
    /** the page goes away: a reload, a closed tab or another address */
    async leave() { tab.on.pagehide?.({ persisted: false }); shut(tab); await new Promise((r) => setTimeout(r, 5)); }
  };
}
const job = (name, bytes = 3) => ({ name, file: new File([new Uint8Array(bytes)], name), det: { category: 'image', ext: 'png' }, action: 'image:jpeg', opts: {} });
const names = (jobs) => jobs.map((j) => j.name);
const quiet = () => new Promise((r) => setTimeout(r, 60)); // the clean-up after a load
const stored = () => [...store].filter(([k]) => k.startsWith('list:')).map(([, v]) => names(v.jobs)).sort();

afterEach(() => { open.splice(0).forEach(shut); });
beforeEach(() => { store = new Map(); quota = Infinity; held = new Map(); puts = 0; });

for (const locks of [true, false]) {
  test(`two open tabs keep a list each (${locks ? 'Web Locks' : 'plain http, no Web Locks'})`, async () => {
    const a = await page({ locks }), b = await page({ locks });
    assert.deepEqual(await a.loadQueue(), []);
    await a.saveQueue([job('a1.png'), job('a2.png')]);
    assert.deepEqual(await b.loadQueue(), [], 'a list an open tab owns is not taken over');
    await b.saveQueue([job('b.png')]);
    await a.leave();
    const a2 = await page({ session: a.session, locks });
    assert.deepEqual(names(await a2.loadQueue()), ['a1.png', 'a2.png']);
    await b.leave();
    assert.deepEqual(names(await (await page({ session: b.session, locks })).loadQueue()), ['b.png']);
  });
}

test('closing the tab and opening a new one brings the most recent list back, once', async () => {
  const a = await page(), b = await page();
  await a.loadQueue(); await a.saveQueue([job('older.png')]);
  await b.loadQueue(); await new Promise((r) => setTimeout(r, 5)); await b.saveQueue([job('newer.png')]);
  await a.leave(); await b.leave();
  const c = await page(), d = await page(), e = await page();
  const got = await Promise.all([c, d, e].map((p) => p.loadQueue().then(names)));
  assert.deepEqual(got.flat().sort(), ['newer.png', 'older.png'], 'three tabs opened at once: no list shows up twice');
  await quiet();
  await Promise.all([c, d, e].map((p) => p.leave()));
  // one after the other the most recent comes first
  const f = await page();
  assert.equal((await f.loadQueue()).length, 1);
});

test('a tab whose own list is empty stays empty after a reload, whatever other tabs left behind', async () => {
  const a = await page(), b = await page();
  await a.loadQueue(); await a.saveQueue([job('a.png')]);
  await b.loadQueue();
  await b.saveQueue([job('b.png')]); await b.saveQueue([]);
  await a.leave(); await b.leave();
  assert.deepEqual(await (await page({ session: b.session })).loadQueue(), []);
});

test('a duplicated tab gets its own list; the first tab keeps hers', async () => {
  const a = await page();
  await a.loadQueue(); await a.saveQueue([job('a.png')]);
  const copy = await page({ session: new Map(a.session) });
  assert.deepEqual(await copy.loadQueue(), []);
  await copy.saveQueue([job('copy.png')]);
  await a.leave();
  assert.deepEqual(names(await (await page({ session: a.session })).loadQueue()), ['a.png']);
});

test('the one list the previous release kept is picked up once', async () => {
  store.set('jobs', [job('old.pdf')]);
  const a = await page(), b = await page();
  const got = await Promise.all([a.loadQueue(), b.loadQueue()]);
  assert.deepEqual(got.map(names).flat(), ['old.pdf'], 'one of two tabs gets it');
  assert.ok(!store.has('jobs'));
  await quiet();
  const owner = got[0].length ? a : b;
  await owner.leave();
  assert.deepEqual(names(await (await page({ session: owner.session })).loadQueue()), ['old.pdf'], 'and still after a reload');
});

test('/send holds the list of its tab and never writes one', async () => {
  const a = await page();
  await a.loadQueue(); await a.saveQueue([job('a.png')]);
  await a.leave();
  const send = await page({ session: a.session });
  await send.holdList();
  assert.deepEqual(await (await page()).loadQueue(), [], 'another tab does not take it meanwhile');
  assert.deepEqual(stored(), [['a.png']]);
  await send.leave();
  assert.deepEqual(names(await (await page({ session: a.session })).loadQueue()), ['a.png']);
});

test('old and surplus lists without an owner are removed, open ones never', async () => {
  const open = await page();
  await open.loadQueue(); await open.saveQueue([job('open.png')]);
  for (const [k, v] of store) store.set(k, { ...v, at: Date.now() - 90 * DAY });
  store.set('list:expired', { at: Date.now() - 8 * DAY, jobs: [job('expired.png')] });
  for (let i = 0; i < 8; i++) store.set('list:o' + i, { at: Date.now() - i * 1000 - 1000, jobs: [job(`o${i}.png`)] });
  const a = await page();
  assert.deepEqual(names(await a.loadQueue()), ['o0.png']);
  await quiet(); await quiet();
  const left = stored().flat();
  assert.ok(left.includes('open.png') && left.includes('o0.png') && !left.includes('expired.png'), left.join());
  assert.equal(left.length, 2 + a.ORPHANS_MAX);
});

test('a full disk: lists nobody owns make room; when that is not enough nothing stale stays', async () => {
  const a = await page();
  await a.loadQueue();
  store.set('list:gone', { at: Date.now(), jobs: [job('gone.png', 600)] });
  quota = 1000;
  assert.equal(await a.saveQueue([job('a.png', 500)]), true);
  assert.deepEqual(stored(), [['a.png']]);
  assert.equal(await a.saveQueue([job('a.png', 500), job('big.png', 900)]), false, 'the page then asks before it is left');
  assert.deepEqual(stored(), [], 'a copy from before would bring back a list that is no longer true');
  assert.equal(await a.saveQueue([job('small.png', 5)]), true, 'and it is kept again once it fits');
});

test('switching the setting off removes every list; on again, the tab saves its own', async () => {
  const a = await page(), b = await page();
  await a.loadQueue(); await a.saveQueue([job('a.png')]);
  await b.loadQueue(); await b.saveQueue([job('b.png')]);
  store.set('jobs', [job('old.png')]);
  await a.forgetLists();
  assert.equal(store.size, 0);
  const list = [job('b.png')];
  await b.saveQueue([]);
  assert.equal(await b.saveQueue(list), true);
  assert.deepEqual(stored(), [['b.png']]);
});

test('the same list is written once, not on every progress tick', async () => {
  const a = await page();
  await a.loadQueue();
  const list = [job('a.png')];
  await a.saveQueue(list);
  const before = puts;
  for (let i = 0; i < 5; i++) await a.saveQueue([{ ...list[0] }]);
  assert.equal(puts, before);
  await a.saveQueue([{ ...list[0], action: 'image:webp' }]);
  assert.equal(puts, before + 1);
});

test('back from the back/forward cache: the tab has its list again, also when another tab took it over', async () => {
  const a = await page();
  await a.loadQueue(); await a.saveQueue([job('a.png')]);
  a.tab.on.pagehide({ persisted: true });
  await quiet();
  const b = await page();
  assert.deepEqual(names(await b.loadQueue()), ['a.png']);
  await b.saveQueue([job('b.png')]);
  a.tab.on.pageshow({ persisted: true });
  await quiet(); await quiet();
  assert.deepEqual(stored(), [['a.png'], ['b.png']]);
});

test('signed out: what the account added goes from this list and from lists without a tab, what a guest added stays', async () => {
  const mine = (name) => ({ ...job(name), acct: 'a1' });
  const closed = await page(), only = await page(), here = await page(), other = await page();
  for (const p of [closed, only, here, other]) await p.loadQueue();
  await closed.saveQueue([job('guest1.png'), mine('mine1.png')]);
  await only.saveQueue([mine('mine2.png')]);
  await here.saveQueue([mine('mine3.png'), job('guest3.png')]);
  await other.saveQueue([mine('mine4.png')]);
  await closed.leave(); await only.leave();
  const at = [...store.values()].find((v) => v.jobs[0].name === 'guest1.png').at;
  await here.forgetAccountFiles(false);
  assert.deepEqual(stored(), [['guest1.png'], ['guest3.png'], ['mine4.png']], 'the list of an open tab is that tab\'s to clean');
  assert.equal([...store.values()].find((v) => v.jobs[0].name === 'guest1.png').at, at, 'its seven days do not start again');
  assert.equal((await (await page({ session: closed.session })).loadQueue())[0].acct, undefined);
});

test('another account: its files and those of a guest stay, those of the account before go', async () => {
  const of = (acct, name) => ({ ...job(name), acct });
  const closed = await page(), here = await page();
  for (const p of [closed, here]) await p.loadQueue();
  await closed.saveQueue([of('a1', 'one.png'), job('guest.png'), of('a2', 'two.png')]);
  await here.saveQueue([of('a1', 'one-here.png')]);
  await closed.leave();
  await here.forgetAccountFiles('a2');
  assert.deepEqual(stored(), [['guest.png', 'two.png']]);
  await here.forgetAccountFiles('a2');
  assert.deepEqual(stored(), [['guest.png', 'two.png']]);
  assert.deepEqual([undefined, false, 'a1', 'a2'].map(acct => here.fileOf('a2')({ acct })), [true, true, false, true]);
  assert.deepEqual([undefined, false, 'a1'].map(acct => here.fileOf(false)({ acct })), [true, true, false]);
});

test('storage that is refused (some private windows) keeps nothing and breaks nothing', async () => {
  const a = await page();
  const broken = indexedDB.open;
  indexedDB.open = () => { throw new Error('SecurityError'); };
  try {
    assert.deepEqual(await a.loadQueue(), []);
    assert.equal(await a.saveQueue([job('a.png')]), false);
    await a.forgetLists();
  } finally { indexedDB.open = broken; }
});
