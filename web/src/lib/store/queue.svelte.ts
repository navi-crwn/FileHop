import { Pool } from '../core/pool';
import { detectFile, baseName } from '../core/detect';
import { actionDef, cardTargets, defaultActionFor, defaultOpts, hasTarget, isHash, mergeCarrier, mergeMembers, NOT_OPENED } from '../core/actions';
import type { ActionId, Job, JobResult } from '../core/types';
import type { SavedJob } from './persist';

/* The queue is the app's only state. `jobs` is a $state array of $state jobs,
   so a progress tick repaints one card instead of the whole list. `version`
   stays as a cheap counter for callers that only need "something changed". */

export interface QueueDeps {
  onChange: () => void;
  onDone?: (job: Job) => void;
}

/** Rough memory ceiling for this device, in MB. Chromium exposes deviceMemory;
    elsewhere assume 4 GB, which is the low end of what runs a modern browser. */
function deviceBudgetMb(): number {
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  const gb = typeof mem === 'number' && mem > 0 ? mem : 4;
  // leave room for the page, the worker and the encoded output; a decode peaks
  // around 4 bytes per pixel plus the source and the result
  return Math.max(128, Math.floor(gb * 1024 * 0.35));
}

/** Best-effort peak estimate. Deliberately pessimistic for images: 4 bytes per
    pixel for the bitmap and again for the canvas, plus the source and output. */
function estimateMb(job: Job): number {
  const mb = job.size / (1024 * 1024);
  // read in pieces: a checksum keeps nothing, packing a file as it is keeps only the result
  if (isHash(job.action)) return 32;
  const repack = job.det.category === 'archive' && !NOT_OPENED.has(job.det.ext);
  if (job.action === 'archive:gz' || (job.action === 'archive:zip' && !repack)) return mb * 2 + 40;
  if (job.det.category === 'image') {
    // without decoding we cannot know the pixel count; 40x the file size is a
    // reasonable ceiling for compressed photos and generous for screenshots
    return mb * 6 + 40;
  }
  if (job.det.category === 'pdf') {
    return job.action === 'pdf:png' || job.action === 'pdf:jpeg' ? mb * 8 + 80 : mb * 3 + 20;
  }
  if (job.det.category === 'archive') {
    // archives may expand; the zip guard also runs inside the engine
    return mb * 8 + 40;
  }
  return mb * 3 + 16;
}

let seq = 0;

export class Queue {
  jobs = $state<Job[]>([]);
  pool: Pool;
  maxBatch = 50;
  private deps: QueueDeps;
  private running = new Map<string, () => void>();

  constructor(pool: Pool, deps: QueueDeps) {
    this.pool = pool;
    this.deps = deps;
  }

  get pending(): Job[] {
    return this.jobs.filter(j => j.status === 'queued');
  }

  get busy(): boolean {
    return this.jobs.some(j => j.status === 'running');
  }

  get doneCount(): number {
    return this.jobs.filter(j => j.status === 'done').length;
  }

  /** Add files up to the limit. `unreadable` counts the ones the browser cannot read (a dropped folder,
      a file that is gone): they are left out, the rest still comes in. */
  async add(files: File[], unreadable?: (n: number) => void): Promise<Job[]> {
    const added: Job[] = [];
    let bad = 0;
    for (const file of files) {
      if (this.jobs.length >= this.maxBatch) break;
      let det;
      try { det = await detectFile(file); } catch { bad++; continue; }
      if (this.jobs.length >= this.maxBatch) break; // another drop filled the list meanwhile
      const action = defaultActionFor(det.category, det.ext);
      const job = $state<Job>({
        id: `job-${++seq}-${Date.now().toString(36)}`,
        file,
        name: file.name,
        size: file.size,
        det,
        action,
        opts: defaultOpts(action),
        status: 'queued',
        progress: 0
      });
      this.jobs.push(job);
      added.push(job);
    }
    if (bad) unreadable?.(bad);
    this.deps.onChange();
    return added;
  }

  /** Put back the list kept from before a reload: the same files with the targets that were
      picked, all waiting to be converted again (results are never kept). */
  restore(saved: SavedJob[]): Job[] {
    const room = Math.max(0, this.maxBatch - this.jobs.length);
    const added: Job[] = [];
    for (const s of saved.slice(0, room)) {
      const file = s.file instanceof File ? s.file : new File([s.file], s.name, { type: s.file.type });
      // a list kept by an older version may name a target that is not offered any more
      const known = s.action === 'none' || s.action === 'pdf:merge' || cardTargets(s.det.category, s.det.ext).includes(s.action);
      const action = known ? s.action : defaultActionFor(s.det.category, s.det.ext);
      const job = $state<Job>({
        id: `job-${++seq}-${Date.now().toString(36)}`,
        file,
        name: s.name,
        size: file.size,
        det: s.det,
        action,
        opts: action === s.action ? { ...defaultOpts(action), ...s.opts } : defaultOpts(action),
        status: 'queued',
        progress: 0
      });
      this.jobs.push(job);
      added.push(job);
    }
    if (added.length) this.deps.onChange();
    return added;
  }

  /** the files that belong to the same conversion group (needed by PDF merge) */
  groupFor(job: Job): File[] {
    if (job.action !== 'pdf:merge') return [job.file];
    // Queue order, whichever card carries the merge: it is the order of the cards and
    // the order the carrier card lists, so the pages come out as the person sees them.
    const files = this.mergeGroup().map(j => j.file);
    return files.includes(job.file) ? files : [job.file, ...files];
  }

  /** PDFs that Merge will consume, in queue order: those set to Merge, nothing else */
  mergeGroup(): Job[] {
    return mergeMembers(this.jobs);
  }

  setAction(job: Job, action: ActionId): void {
    // A running conversion keeps the target it started with: the run captured
    // the action and options, and a mid-run change desyncs the card from it.
    if (job.status === 'running') return;
    job.action = action;
    job.opts = { ...defaultOpts(action) };
    this.resetIfFinished(job);
    // Merge is one result for the whole group: a PDF joining it after a finished
    // merge restarts absorbed members, not cards that own completed downloads.
    if (action === 'pdf:merge') {
      for (const j of this.mergeGroup()) {
        if (j.status !== 'done' || !j.result) this.resetIfFinished(j);
      }
    }
    this.deps.onChange();
  }

  /** "Merge N PDFs into one": every PDF that is not busy joins the merge, in queue order */
  startMerge(): void {
    for (const j of this.mergeCandidates()) {
      j.action = 'pdf:merge';
      j.opts = {};
      this.resetIfFinished(j);
    }
    this.deps.onChange();
  }

  /** PDFs the merge button would join: waiting, failed or stopped ones, not finished or busy ones */
  mergeCandidates(): Job[] {
    return this.jobs.filter(j => j.det.category === 'pdf' && (j.status === 'queued' || j.status === 'error' || j.status === 'canceled'));
  }

  /** "Don't merge": the PDFs waiting for the merge go back to nothing chosen */
  stopMerge(): void {
    for (const j of this.mergeGroup()) {
      if (j.status === 'running' || (j.status === 'done' && j.result)) continue;
      j.action = 'none';
      j.opts = {};
      this.resetIfFinished(j);
    }
    this.deps.onChange();
  }

  /** The merge members that are still waiting, in the order their pages will come out. */
  mergeOrder(): Job[] {
    return this.mergeGroup().filter(j => j.status === 'queued' || j.status === 'error' || j.status === 'canceled');
  }

  /** Move a waiting merge member to another place in the merge order. The pages come out in
      queue order, so the members are rearranged among the places they already hold and
      every other card stays where it is. */
  moveInMerge(job: Job, to: number): void {
    const order = this.mergeOrder();
    const from = order.indexOf(job);
    if (from < 0) return;
    const target = Math.max(0, Math.min(order.length - 1, to));
    if (target === from) return;
    const slots = order.map(j => this.jobs.indexOf(j));
    order.splice(from, 1);
    order.splice(target, 0, job);
    const next = [...this.jobs];
    slots.forEach((slot, i) => { next[slot] = order[i]; });
    this.jobs = next;
    this.deps.onChange();
  }

  /** Convert a finished file again to another target: a new card right under it, so the
      first result stays where it is and the file does not have to be added again. */
  again(job: Job, action: ActionId): Job | undefined {
    if (job.status !== 'done' || action === 'pdf:merge' || !actionDef(action)) return undefined;
    const copy = $state<Job>({
      id: `job-${++seq}-${Date.now().toString(36)}`,
      file: job.file,
      name: job.name,
      size: job.size,
      det: job.det,
      password: job.password,
      action,
      opts: defaultOpts(action),
      status: 'queued',
      progress: 0
    });
    const i = this.jobs.indexOf(job);
    this.jobs.splice(i + 1, 0, copy);
    this.deps.onChange();
    return copy;
  }

  setOpt(job: Job, key: string, value: number | string): void {
    if (job.status === 'running') return;
    job.opts = { ...job.opts, [key]: value };
    this.resetIfFinished(job);
    this.deps.onChange();
  }

  /** Open a protected PDF with the password the person typed. It stays in this tab's memory: it is not part of
      `opts`, which are kept for after a reload. */
  async unlock(job: Job, password: string): Promise<void> {
    job.password = password;
    await this.runOne(job);
  }

  /** apply one target to every job of a category */
  setActionForCategory(cat: string, action: ActionId): void {
    for (const j of this.jobs) {
      const def = actionDef(action);
      if (!def) continue;
      if (j.det.category !== cat) continue;
      // a running conversion keeps its target, and a finished card that already has
      // this target keeps its result: choosing the same target again changes nothing
      if (j.status === 'running') continue;
      if (j.action === action && j.status === 'done' && j.result) continue;
      if (!this.isRelevant(j, action)) continue;
      j.action = action;
      j.opts = { ...defaultOpts(action) };
      this.resetIfFinished(j);
    }
    this.deps.onChange();
  }

  /** a target only applies to a file whose card offers it too */
  private isRelevant(job: Job, action: ActionId): boolean {
    return action === 'pdf:merge' ? job.det.category === 'pdf' : cardTargets(job.det.category, job.det.ext).includes(action);
  }

  private resetIfFinished(job: Job): void {
    if (job.status === 'done' || job.status === 'error' || job.status === 'canceled' || job.status === 'merged') {
      job.status = 'queued';
      job.result = undefined;
      job.downloaded = false; // the next result is a new one
      job.error = undefined;
      job.progress = 0;
    }
  }

  remove(job: Job): void {
    this.running.get(job.id)?.();
    const i = this.jobs.indexOf(job);
    if (i >= 0) this.jobs.splice(i, 1);
    // The merge result of a group went with its card: the members that were folded
    // into it are PDFs waiting for a merge again, not orphans of a result that is gone.
    const lostMerge = job.action === 'pdf:merge' && job.status === 'done' && job.result;
    job.result = undefined;
    if (job.action === 'pdf:merge') {
      const rest = this.mergeGroup();
      if (lostMerge) for (const j of rest) if (j.status === 'merged') this.resetIfFinished(j);
      // a merge needs two: a lone member that is still waiting goes back to its default target
      const waiting = rest.filter(j => j.status !== 'done' && j.status !== 'merged' && !(j.status === 'running'));
      if (rest.length === 1 && waiting.length === 1) {
        waiting[0].action = defaultActionFor(waiting[0].det.category, waiting[0].det.ext);
        waiting[0].opts = { ...defaultOpts(waiting[0].action) };
        this.resetIfFinished(waiting[0]);
      }
    }
    this.deps.onChange();
  }

  clearFinished(): void {
    this.jobs = this.jobs.filter(j => j.status !== 'done' && j.status !== 'error' && j.status !== 'canceled' && j.status !== 'merged');
    this.deps.onChange();
  }

  clearAll(): void {
    for (const c of this.running.values()) c();
    this.running.clear();
    this.jobs = [];
    this.deps.onChange();
  }

  cancel(job: Job): void {
    this.running.get(job.id)?.();
    if (job.status === 'queued') {
      job.status = 'canceled';
      this.deps.onChange();
    }
  }

  cancelAll(): void {
    for (const j of this.jobs) {
      if (j.status === 'queued' || j.status === 'running') this.cancel(j);
    }
  }

  async runOne(job: Job): Promise<void> {
    if (job.status === 'running' || !hasTarget(job)) return;
    // One merge per group, ever: a card that is not the carrier has no merge of
    // its own to run, so it can never build the group a second time. (runAll
    // applies the same rule; a lone Merge card still runs and says it needs two.)
    // A failed or stopped card the person retries takes the group from a merely
    // queued member; a merge that is already running still wins.
    const carrier = job.action === 'pdf:merge' ? mergeCarrier(this.jobs) : undefined;
    const retrying = job.status === 'error' || job.status === 'canceled';
    if (carrier && carrier.id !== job.id && !(retrying && carrier.status !== 'running')) return;

    // Refuse what this device cannot hold instead of crashing the tab.
    const budget = deviceBudgetMb();
    const needMb = estimateMb(job);
    if (needMb > budget) {
      job.status = 'error';
      job.error = 'out_of_memory';
      job.progress = 0;
      this.deps.onChange();
      return;
    }

    job.status = 'running';
    job.progress = 0;
    job.error = undefined;
    job.startedAt = performance.now();
    this.deps.onChange();

    // the group this run builds, fixed at the start: a card that joins later is
    // not in the result and must not be marked as if it were
    const action = job.action;
    const groupRest = action === 'pdf:merge' ? this.mergeGroup().filter(j => j.id !== job.id) : [];
    const { promise, cancel } = this.pool.run(
      {
        id: job.id,
        file: job.file,
        group: this.groupFor(job),
        // a $state proxy cannot cross into a worker; snapshot it to plain data
        det: $state.snapshot(job.det) as Job['det'],
        action,
        opts: { ...($state.snapshot(job.opts) as Record<string, number | string>), ...(job.password ? { password: job.password } : {}) }
      },
      (p) => {
        job.progress = Math.max(job.progress, Math.min(0.999, p));
        this.deps.onChange();
      }
    );
    this.running.set(job.id, cancel);

    try {
      const result: JobResult = await promise;
      job.result = { ...result, size: result.blob.size };
      job.status = 'done';
      job.progress = 1;
      job.endedAt = performance.now();
      if (action === 'pdf:merge') {
        // the PDFs of the group are inside this result: they are finished too, with
        // nothing of their own. That includes a member whose own attempt failed
        // earlier: its pages are in this result, so its old error no longer holds.
        // A stopped member was never part of the group and stays as it is.
        for (const j of groupRest) {
          if ((j.status === 'queued' || j.status === 'error') && j.action === 'pdf:merge') {
            j.status = 'merged';
            j.error = undefined;
            j.progress = 1;
            j.endedAt = job.endedAt;
          }
        }
      }
      this.deps.onDone?.(job);
    } catch (e) {
      const err = e as Error & { canceled?: boolean };
      if (err.canceled || err.message === 'canceled') {
        job.status = 'canceled';
      } else {
        job.status = 'error';
        job.error = err.message || 'unknown';
      }
      job.endedAt = performance.now();
    } finally {
      this.running.delete(job.id);
      this.deps.onChange();
    }
  }

  async runAll(): Promise<void> {
    // A merge consumes the whole PDF group; every other target runs per file.
    const carrier = mergeCarrier(this.jobs);
    const list = this.jobs.filter(j => {
      if (j.status !== 'queued' || !hasTarget(j)) return false;
      if (j.action === 'pdf:merge' && (!carrier || carrier.id !== j.id)) return false;
      return true;
    });
    await Promise.all(list.map(j => this.runOne(j)));
  }

  isHashJob(job: Job): boolean {
    return isHash(job.action);
  }

  /** the name a finished job downloads as */
  outName(job: Job): string {
    if (job.result?.name) return job.result.name;
    const def = actionDef(job.action);
    return def?.ext ? `${baseName(job.name)}.${def.ext}` : job.name;
  }
}
