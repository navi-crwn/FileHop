// The worker pool when a conversion is cut half-way: a worker that crashes or never loads, memory that runs
// out, a cancel followed by a retry, a tab in the background. The workers are fakes the tests answer for.
// Run with: node tools/pool.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const ts = createRequire(import.meta.url)('typescript');
const dir = mkdtempSync(join(tmpdir(), 'fh-pool-'));
for (const name of ['pool', 'errors']) {
  const js = ts.transpileModule(readFileSync(new URL(`../web/src/lib/core/${name}.ts`, import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  writeFileSync(join(dir, `${name}.mjs`), js.replace("'./errors'", "'./errors.mjs'").replace("'./run'", "'./run.mjs'"));
}
writeFileSync(join(dir, 'run.mjs'), 'export const runJob = (ctx) => globalThis.fakeRun(ctx);');

let workers = [];
globalThis.Worker = class extends EventTarget {
  constructor() { super(); this.got = []; this.dead = false; workers.push(this); }
  postMessage(m) { this.got.push(m); }
  terminate() { this.dead = true; }
  get job() { return this.got.filter(m => m.type === 'run').at(-1)?.job; }
  say(data) { const e = new MessageEvent('message', { data }); this.onmessage?.(e); this.dispatchEvent(e); }
  break_(message = '') { this.onerror?.(Object.assign(new Event('error', { cancelable: true }), { message })); }
};
globalThis.OffscreenCanvas = class {};
globalThis.requestAnimationFrame = () => 0; // a tab in the background: no frame ever comes
Object.defineProperty(globalThis, 'navigator', { value: { hardwareConcurrency: 2, userAgent: 'test' }, configurable: true });
const { Pool } = await import(pathToFileURL(join(dir, 'pool.mjs')).href);

beforeEach(() => { workers = []; });
const start = (pool, id, mime = 'image/png') => {
  const run = pool.run({ id, file: {}, group: [], det: { mime }, action: 'image:webp', opts: {} }, () => {});
  const out = { state: 'waiting', cancel: run.cancel };
  out.done = run.promise.then(() => { out.state = 'done'; }, e => { out.state = e.canceled ? 'canceled' : e.message; });
  return out;
};
const tick = (ms = 0) => new Promise(r => setTimeout(r, ms));
/** wait for something that takes its own time; a busy machine may need longer than a fixed pause */
const until = async (ready, ms = 5000) => { for (const end = Date.now() + ms; !ready() && Date.now() < end;) await tick(20); };
const finish = (w) => w.say({ type: 'done', id: w.job.id, blob: { size: 1 }, name: 'x' });

test('a worker that crashed is replaced: the next file does not wait for ever', async () => {
  const pool = new Pool({ maxWorkers: 1 });
  const a = start(pool, 'a'), b = start(pool, 'b');
  workers[0].say({ type: 'progress', id: workers[0].job.id, p: 0.1 });
  workers[0].break_('boom');
  await a.done;
  assert.equal(a.state, 'worker_crash:boom');
  assert.equal(workers[0].dead, true);
  assert.equal(workers.length, 2);
  finish(workers[1]);
  await b.done;
  assert.equal(b.state, 'done');
});

test('a worker that never loaded says so, for every file, and a later try starts a new one', async () => {
  const pool = new Pool({ maxWorkers: 1 });
  const a = start(pool, 'a'), b = start(pool, 'b');
  workers[0].break_();
  workers[1].break_();
  await Promise.all([a.done, b.done]);
  assert.match(a.state, /^engine_missing/);
  assert.match(b.state, /^engine_missing/);
  const c = start(pool, 'a');
  finish(workers[2]);
  await c.done;
  assert.equal(c.state, 'done');
});

test('an engine that ran out of memory is not used for the next file', async () => {
  const pool = new Pool({ maxWorkers: 1 });
  const a = start(pool, 'a'), b = start(pool, 'b');
  workers[0].say({ type: 'error', id: workers[0].job.id, message: 'unreachable' });
  await a.done;
  assert.equal(workers[0].dead, true);
  assert.equal(workers.length, 2);
  finish(workers[1]);
  await b.done;
  // an ordinary failure keeps the worker, with the engines it already loaded
  const c = start(pool, 'c');
  workers[1].say({ type: 'error', id: workers[1].job.id, message: 'cannot_decode:x' });
  await c.done;
  assert.equal(workers[1].dead, false);
});

test('stop, then try again at once: the second run is left alone', async () => {
  const pool = new Pool({ maxWorkers: 1 });
  const first = start(pool, 'a');
  first.cancel();
  workers[0].say({ type: 'error', id: workers[0].job.id, message: 'canceled', canceled: true });
  await first.done;
  const second = start(pool, 'a');
  await tick(1700);
  assert.equal(second.state, 'waiting');
  finish(workers[0]);
  await second.done;
  assert.equal(second.state, 'done');
});

test('an engine that cannot stop is ended after a moment, and the next file runs', async () => {
  const pool = new Pool({ maxWorkers: 1 });
  const a = start(pool, 'a'), b = start(pool, 'b');
  a.cancel();
  await a.done;
  assert.equal(a.state, 'canceled');
  finish(workers[1]);
  await b.done;
  assert.equal(b.state, 'done');
});

test('SVG files convert in a tab in the background, and one that waits its turn stops at once', async () => {
  const pool = new Pool({ maxWorkers: 1 });
  let go;
  globalThis.fakeRun = () => new Promise(r => { go = r; });
  const a = start(pool, 'a', 'image/svg+xml'), b = start(pool, 'b', 'image/svg+xml'), c = start(pool, 'c', 'image/svg+xml');
  await until(() => go);
  assert.ok(go, 'the first one runs without a frame');
  b.cancel();
  await tick();
  assert.equal(b.state, 'canceled');
  go({});
  await a.done;
  go = undefined;
  await until(() => go);
  assert.ok(go, 'the third gets its turn');
  go({});
  await c.done;
  assert.equal(c.state, 'done');
});
