<script lang="ts">
  import { untrack } from 'svelte';
  import Icon from './Icon.svelte';
  import { i18n, actionLabel } from '../i18n/index.svelte';
  import { cardTargets, anyFileTargets, actionDef, isHash, hasTarget, NOT_OPENED } from '../core/actions';
  import type { Job, Note } from '../core/types';
  import { fmtSize, fmtLimit, fmtNum } from '../util/format';
  import { looksLikePages, pagesToSpec, pickedPages } from '../core/pages';
  import { pdfThumbs, dropThumbs, MAX_THUMBS, type ThumbSet } from '../core/thumbs';
  import { account } from '../account.svelte';
  import { errorInfo } from '../core/errors';
  import { largestFile } from '../core/limits';
  import { canSaveToPixelHop, saveToPixelHop, saveErrorKey } from '../core/pixelhop';

  interface Props {
    job: Job;
    /** how many PDFs are in the queue: with two or more the card points to the group's Merge button */
    pdfCount: number;
    /** this PDF is folded into another card's merge, so it has no result of its own */
    absorbed?: boolean;
    /** the group's merge is running on another card: this card's retry waits for it */
    mergeBusy?: boolean;
    /** when this card carries the merge: the names of the PDFs it will join, in queue order */
    mergeNames?: string[];
    onAction: (id: Job['action']) => void;
    /** a finished card: convert the same file again to another target (a new card) */
    onAgain?: (id: Job['action']) => void;
    onOpt: (key: string, value: number | string) => void;
    onRun: () => void;
    /** a protected PDF: try again with this password */
    onPassword?: (password: string) => void;
    onCancel: () => void;
    onRemove: () => void;
    onDownload: () => void;
  }

  let { job, pdfCount, absorbed = false, mergeBusy = false, mergeNames = [], onAction, onAgain, onOpt, onRun, onPassword, onCancel, onRemove, onDownload }: Props = $props();

  // Save to PixelHop: the one place a result leaves the browser, so it asks first and says so.
  let px = $state<'idle' | 'confirm' | 'sending' | 'done' | 'error'>('idle');
  let pxLink = $state('');
  let pxDup = $state(false);
  let pxErr = $state('failed');
  async function sendToPixel() {
    if (!job.result) return;
    px = 'sending';
    const r = await saveToPixelHop(job.result.blob, job.result.name);
    if (r.ok) { pxLink = r.pageUrl; pxDup = r.duplicate; px = 'done'; } else { pxErr = r.error; px = 'error'; }
  }
  let copied = $state(false);

  function noteText(n: Note): string {
    if (typeof n === 'string') return n;
    const vars = Object.entries(n.vars).map(([k, v]) => [k, typeof v === 'number' ? fmtNum(v, i18n.locale) : v]);
    return i18n.t(n.key, Object.fromEntries(vars));
  }

  // While another card is building the group's merge, this card's retry waits:
  // native disabled, with a visible line under the error that the button points at
  // for screen readers. Only a failed or stopped card has a Retry to block.
  const retryBlocked = $derived(
    mergeBusy && job.action === 'pdf:merge' && !absorbed && (job.status === 'error' || job.status === 'canceled')
  );

  // Merge is not a card target: it lives on the PDF group (see App.svelte), so one card can never
  // pick it alone and fail with "needs two PDFs"
  const targets = $derived(cardTargets(job.det.category, job.det.ext));
  // the last ones work for any file: they get a row of their own, so the formats stay easy to find
  const anyTargets = $derived(anyFileTargets(job.det.category, job.det.ext));
  const ownTargets = $derived(targets.filter(t => !anyTargets.includes(t)));
  const def = $derived(actionDef(job.action));
  const icon = $derived(
    job.det.category === 'pdf' ? 'pdf'
    : job.det.category === 'image' ? 'image'
    : job.det.category === 'data' ? 'data'
    : job.det.category === 'text' ? 'text'
    : job.det.category === 'archive' ? 'archive'
    : job.det.category === 'media' ? 'media'
    : job.det.category === 'font' ? 'font'
    : 'file'
  );

  // A picture we already decoded is a better icon than a generic glyph.
  let previewUrl = $state<string | null>(null);
  $effect(() => {
    if (job.det.category !== 'image' || job.size > 40 * 1024 * 1024) return;
    if (!/^(image\/(png|jpeg|webp|gif|avif|bmp))$/.test(job.det.mime)) return;
    const url = URL.createObjectURL(job.file);
    previewUrl = url;
    return () => {
      URL.revokeObjectURL(url);
      previewUrl = null;
    };
  });

  // the name says one thing, the bytes another: say both, in words
  const nameExt = $derived((/\.([a-z0-9]{1,8})$/i.exec(job.name)?.[1] ?? '').toUpperCase());
  const mismatchText = $derived(
    nameExt ? i18n.t('job.mismatch_title', { ext: nameExt, label: job.det.label }) : i18n.t('job.mismatch_plain', { label: job.det.label })
  );

  // never a raw code or a library's own sentence: see core/errors.ts
  const err = $derived(errorInfo(job.error, job.det.category, job.name));
  const tooLarge = (largest: number) => i18n.t('err.file_too_large', { size: fmtLimit(largest) });
  const errText = $derived(err.largest ? tooLarge(err.largest) : err.key ? i18n.t(err.key, err.vars) : '');
  // said on the card as soon as the target is picked, before anything starts
  const largest = $derived(largestFile(job.action, job.det));

  // a protected PDF that only has to be read opens with its password
  const askPassword = $derived(!!onPassword && job.status === 'error' && (err.key === 'err.pdf_password' || err.key === 'err.pdf_password_wrong'));
  let password = $state('');
  function unlock(e: SubmitEvent) {
    e.preventDefault();
    if (password) onPassword?.(password);
    password = '';
  }

  const saving = $derived.by(() => {
    if (!job.result || isHash(job.action)) return null;
    // A size delta only means something when the result is the same artefact in a
    // smaller container. CSV→JSON is not "236% bigger", an SVG is instructions,
    // and PDF→PNG is a set of rendered pages rather than a lighter PDF.
    const comparable = (job.action.startsWith('image:') && job.det.mime !== 'image/svg+xml') ||
      job.action === 'image:pdf' ||
      job.action === 'archive:zip' || job.action === 'archive:gz';
    if (!comparable) return null;
    const d = 1 - job.result.blob.size / Math.max(1, job.size);
    if (Math.abs(d) < 0.005) return i18n.t('job.same_size');
    return d > 0 ? i18n.t('job.saved', { pct: Math.round(d * 100) }) : i18n.t('job.bigger', { pct: Math.round(-d * 100) });
  });

  async function copyHash() {
    if (!job.result?.hash) return;
    try {
      await navigator.clipboard.writeText(job.result.hash);
      copied = true;
      setTimeout(() => (copied = false), 1600);
    } catch {
      /* clipboard blocked: select the text instead */
    }
  }

  function optValue(id: string): number | string {
    return job.opts[id] ?? '';
  }

  /* Pick pages: a small picture of each page (the first MAX_THUMBS), drawn in this tab once the card
     asks for it. A tap adds or removes that page in the range box, which stays the one source of truth. */
  let thumbs = $state<ThumbSet | null>(null);
  let thumbsFailed = $state(false);
  const wantThumbs = $derived(job.action === 'pdf:extract' && job.det.category === 'pdf' && job.status !== 'running' && job.status !== 'done' && !absorbed);
  $effect(() => {
    // only wantThumbs starts or stops the drawing; the pictures arriving must not restart it
    if (!wantThumbs || untrack(() => thumbs || thumbsFailed)) return;
    const ctl = new AbortController();
    let got: ThumbSet | null = null;
    pdfThumbs(job.file, ctl.signal, (set) => { if (!ctl.signal.aborted) thumbs = set; })
      .then((set) => { got = set; if (!ctl.signal.aborted) thumbs = set; })
      .catch(() => { if (!ctl.signal.aborted) thumbsFailed = true; });
    // the addresses stop working here, so the pictures go too: coming back to Pick pages draws them again
    return () => { ctl.abort(); if (got) dropThumbs(got); thumbs = null; };
  });
  const picked = $derived(thumbs ? pickedPages(String(job.opts.pages ?? ''), thumbs.total) : new Set<number>());
  function togglePage(i: number) {
    if (!thumbs) return;
    const next = new Set(picked);
    if (next.has(i)) next.delete(i); else next.add(i);
    onOpt('pages', pagesToSpec(next));
  }

  /** the page-range box is the one free-text option; check it before it runs */
  const pagesOk = $derived.by(() => {
    const spec = job.opts.pages;
    if (typeof spec !== 'string') return true;
    return looksLikePages(spec);
  });
</script>

{#snippet chip(t: Job['action'])}
  {@const td = actionDef(t)}
  {#if td}
    <button
      type="button"
      class="chip"
      class:on={job.action === t}
      aria-pressed={job.action === t}
      onclick={() => onAction(t)}
    >{actionLabel(td)}</button>
  {/if}
{/snippet}

<article class="card {job.status}">
  <div class="ico" aria-hidden="true">
    {#if previewUrl}
      <img src={previewUrl} alt="" />
    {:else}
      <Icon name={icon} size={20} />
    {/if}
  </div>

  <div class="meta">
    <div class="name">
      <span class="fname" title={job.name}>{job.name}</span>
      <span class="badge">{job.det.label}</span>
      {#if job.det.mismatch}
        <span class="badge warn" title={mismatchText}>{i18n.t('job.mismatch')}</span>
      {/if}
      {#if absorbed || job.status === 'merged'}
        <span class="badge">{i18n.t('job.absorbed')}</span>
      {:else if job.status === 'done'}
        <span class="badge ok">{i18n.t('job.done')}</span>
      {:else if job.status === 'error'}
        <span class="badge bad">{i18n.t('job.error')}</span>
      {:else if job.status === 'canceled'}
        <span class="badge">{i18n.t('job.canceled')}</span>
      {/if}
    </div>

    <div class="sub">
      <span>{fmtSize(job.size)}</span>
      <span class="dot"></span>
      <span class="mono">{job.det.mime}</span>
      {#each job.result?.note ?? [] as n, i (i)}
        <span class="dot"></span>
        <span>{noteText(n)}</span>
      {/each}
      {#if job.det.mime === 'image/x-raw'}
        <span class="dot"></span>
        <span>{i18n.t('note.raw_preview')}</span>
      {/if}
    </div>

    {#if job.det.mismatch}
      <p class="muted small mismatch-note">{mismatchText}</p>
    {/if}

    {#if mergeNames.length > 1 && job.status !== 'done'}
      <p class="merge-list" title={mergeNames.join(', ')}>
        <strong>{i18n.t('job.merge_of', { n: mergeNames.length })}:</strong>
        {mergeNames.join(' · ')}
      </p>
    {/if}

    {#if job.status !== 'done' && job.status !== 'merged' && job.status !== 'running' && !absorbed}
      <div class="targets" role="group" aria-label={i18n.t('job.target')}>
        {#each ownTargets as t (t)}{@render chip(t)}{/each}
      </div>
      {#if anyTargets.length}
        <div class="targets as-is" role="group" aria-label={i18n.t('job.as_is')}>
          <span class="small muted again-label">{i18n.t('job.as_is')}</span>
          {#each anyTargets as t (t)}{@render chip(t)}{/each}
        </div>
      {/if}

      {#if !hasTarget(job)}
        <p class="muted small target-hint choose-hint">{i18n.t(pdfCount > 1 ? 'job.choose_pdf_many' : 'job.choose_pdf')}</p>
      {:else if job.action === 'pdf:merge' && !absorbed}
        <p class="muted small target-hint">{i18n.t('job.merge_here')}</p>
      {/if}

      {#if job.status === 'queued' && job.size > largest}
        <p class="err too-large"><Icon name="alert" size={15} /><span>{tooLarge(largest)}</span></p>
      {/if}

      {#if NOT_OPENED.has(job.det.ext)}
        <p class="muted small target-hint">{i18n.t('hint.not_opened', { label: job.det.label })}</p>
      {/if}

      {#if job.det.category === 'image' && (job.action === 'archive:zip' || job.action === 'archive:gz')}
        <p class="muted small target-hint">{i18n.t('hint.photo_as_is')}</p>
      {/if}

      {#if def?.hintKey}
        <p class="muted small target-hint">{i18n.t(def.hintKey)}</p>
      {/if}

      {#if def?.options?.length}
        <div class="opts">
          {#each def.options as o (o.id)}
            {#if o.type === 'range'}
              <label class="opt">
                <span>{i18n.t(o.labelKey)}</span>
                <input
                  type="range"
                  aria-label={i18n.t(o.labelKey)}
                  min={o.min}
                  max={o.max}
                  step={o.step}
                  value={optValue(o.id)}
                  oninput={(e) => onOpt(o.id, Number((e.currentTarget as HTMLInputElement).value))}
                />
                <span class="val">{optValue(o.id)}</span>
              </label>
            {:else if o.type === 'number'}
              <label class="opt">
                <span>{i18n.t(o.labelKey)}</span>
                <input
                  class="field-input"
                  type="number"
                  value={optValue(o.id)}
                  oninput={(e) => onOpt(o.id, Number((e.currentTarget as HTMLInputElement).value))}
                />
              </label>
            {:else}
              <label class="opt">
                <span>{i18n.t(o.labelKey)}</span>
                <input
                  class="field-input"
                  type="text"
                  inputmode="numeric"
                  placeholder="1-3,7"
                  aria-invalid={!pagesOk}
                  value={optValue(o.id)}
                  oninput={(e) => onOpt(o.id, (e.currentTarget as HTMLInputElement).value)}
                />
              </label>
              {#if !pagesOk}
                <span class="small" style="color:var(--red)">{i18n.t('opt.pages_bad')}</span>
              {/if}
              {#if thumbs && thumbs.urls.length}
                <div class="thumbs" role="group" aria-label={i18n.t('thumbs.label')}>
                  {#each thumbs.urls as url, i (url)}
                    <button type="button" class="thumb" aria-pressed={picked.has(i)} onclick={() => togglePage(i)}
                      aria-label={i18n.t('thumbs.page', { n: i + 1 })} title={i18n.t('thumbs.page', { n: i + 1 })}>
                      <img src={url} alt="" /><span class="pn">{i + 1}</span>
                    </button>
                  {/each}
                </div>
                <p class="muted small thumbs-hint">{i18n.t(thumbs.total > MAX_THUMBS ? 'thumbs.hint_more' : 'thumbs.hint', { max: MAX_THUMBS, total: thumbs.total })}</p>
              {/if}
            {/if}
          {/each}
        </div>
      {/if}
    {/if}

    {#if job.status === 'running'}
      <div class="bar"><i style="width:{Math.round(job.progress * 100)}%"></i></div>
    {:else if job.status === 'done' && job.result}
      <div class="result">
        {#if !isHash(job.action) && job.result.name}
          <span class="out-name" title={job.result.name}><Icon name="download" size={13} />{job.result.name}</span>
        {/if}
        <span class="badge ok">{fmtSize(job.result.size)}</span>
        {#if saving}<span class="muted">{saving}</span>{/if}
        {#if job.result.pages}<span class="muted">{i18n.t('job.pages', { n: fmtNum(job.result.pages, i18n.locale) })}</span>{/if}
        {#if job.result.hash}
          <code class="hash">{job.result.hash}</code>
        {/if}
        {#if job.result.listing?.length}
          <span class="muted">{i18n.t('job.entries', { n: fmtNum(job.result.listing.length, i18n.locale) })}</span>
        {/if}
      </div>
      {#if account.signedIn && account.pixelhop && canSaveToPixelHop(job.result, account.pixelhop.max)}
        <div class="px" data-state={px}>
          {#if px === 'idle'}
            <button class="mini secondary save-px" type="button" onclick={() => (px = 'confirm')}><Icon name="upload" size={14} />{i18n.t('save.action')}</button>
          {:else if px === 'confirm'}
            <p class="muted small px-note">{i18n.t('save.notice')}</p>
            <span class="px-row">
              <button class="mini secondary save-px-go" type="button" onclick={sendToPixel}>{i18n.t('save.confirm')}</button>
              <button class="mini" type="button" onclick={() => (px = 'idle')}>{i18n.t('save.cancel')}</button>
            </span>
          {:else if px === 'sending'}
            <span class="muted small" aria-live="polite">{i18n.t('save.sending')}</span>
          {:else if px === 'done'}
            <span class="small ok-text" aria-live="polite">{i18n.t(pxDup ? 'save.duplicate' : 'save.done')} {#if pxLink}<a class="px-link" href={pxLink} target="_blank" rel="noopener">{i18n.t('save.open')}</a>{/if}</span>
          {:else}
            <p class="err px-err" role="alert"><Icon name="alert" size={15} /><span>{i18n.t(saveErrorKey(pxErr))}</span></p>
            <span class="px-row">
              {#if pxErr === 'no_account' || pxErr === 'unsure'}<a class="mini secondary" href={account.pixelhop.url} target="_blank" rel="noopener">{i18n.t('save.open_pixelhop')}</a>{/if}
              <button class="mini" type="button" onclick={() => (px = 'confirm')}>{i18n.t('job.retry')}</button>
            </span>
          {/if}
        </div>
      {/if}
      {#if account.signedIn && !account.pixelhop && canSaveToPixelHop(job.result, Infinity)}
        <!-- Save to PixelHop is not set up on this FileHop: say so, instead of leaving people to wonder where it is -->
        <!-- through the hub's launcher, which signs the person in to PixelHop too (as the family menu does) -->
        {@const pxHome = account.family.some(f => f.slug === 'pixelhop') ? (account.hubUrl ? account.hubUrl.replace(/\/+$/, '') + '/apps/pixelhop' : account.family.find(f => f.slug === 'pixelhop')?.url) : ''}
        <details class="px-off">
          <summary class="small muted">{i18n.t('save.off_title')}</summary>
          <p class="small muted px-off-body">{i18n.t('save.off_body')}</p>
          {#if pxHome}<a class="mini secondary" href={pxHome} target="_blank" rel="noopener">{i18n.t('save.open_pixelhop')}</a>{/if}
        </details>
      {/if}
      {#if onAgain && targets.length > 1 && job.action !== 'pdf:merge'}
        <div class="targets again" role="group" aria-label={i18n.t('job.again')}>
          <span class="small muted again-label">{i18n.t('job.again')}</span>
          {#each targets.filter(t => t !== job.action) as t (t)}
            {@const td = actionDef(t)}
            {#if td}
              <button type="button" class="chip" onclick={() => onAgain?.(t)}>{actionLabel(td)}</button>
            {/if}
          {/each}
        </div>
      {/if}
    {:else if job.status === 'error'}
      <p class="err"><Icon name="alert" size={15} /><span>{errText}</span></p>
      {#if askPassword}
        <!-- the password is used in this tab only; autocomplete is off so no password manager offers to keep it for this site -->
        <form class="unlock" onsubmit={unlock}>
          <input class="field-input" type="password" autocomplete="off" aria-label={i18n.t('pdf.password')} placeholder={i18n.t('pdf.password')} bind:value={password} />
          <button class="mini secondary" type="submit" disabled={!password}>{i18n.t('pdf.unlock')}</button>
        </form>
        <p class="muted small target-hint">{i18n.t('pdf.password_note')}</p>
      {/if}
      {#if err.detail}
        <details class="err-detail"><summary>{i18n.t('err.details')}</summary><code>{err.detail}</code></details>
      {/if}
    {/if}
    {#if retryBlocked}
      <p class="wait" id="retry-wait-{job.id}">{i18n.t('job.retry_wait')}</p>
    {/if}
  </div>

  <div class="side">
    {#if absorbed || job.status === 'merged' || job.status === 'running'}
      <!-- nothing of its own: the X at the end of the row removes it or stops it -->
    {:else if job.status === 'queued' && !hasTarget(job)}
      <!-- nothing chosen yet: no Convert until a target is picked -->
    {:else if job.status === 'queued'}
      <button class="mini secondary" type="button" onclick={onRun}><Icon name="play" size={14} />{i18n.t('job.run')}</button>
    {:else if job.status === 'done'}
      <button class="mini secondary" type="button" onclick={onDownload}><Icon name="download" size={14} />{i18n.t('job.download')}</button>
      {#if job.result?.hash}
        <button class="mini" type="button" onclick={copyHash}>{copied ? i18n.t('job.copied') : i18n.t('job.copy_hash')}</button>
      {/if}
    {:else if !askPassword}
      <button class="mini" type="button" onclick={onRun} disabled={retryBlocked} aria-describedby={retryBlocked ? 'retry-wait-' + job.id : undefined}><Icon name="refresh" size={14} />{i18n.t('job.retry')}</button>
    {/if}
  </div>

  <!-- One X at the end of every row. A running file is stopped (the others keep going and the row stays,
       with Try again); any other file leaves the list. A finished file's download is not affected. -->
  <button
    class="rm"
    type="button"
    data-rm
    onclick={job.status === 'running' ? onCancel : onRemove}
    aria-label={i18n.t(job.status === 'running' ? 'job.cancel_file' : 'job.remove_file', { name: job.name })}
    title={i18n.t(job.status === 'running' ? 'job.cancel_file' : 'job.remove_file', { name: job.name })}
  ><Icon name="close" size={16} /></button>
</article>

<style>
  .px { margin-top: 10px; display: flex; flex-direction: column; align-items: flex-start; gap: 8px; }
  .px-note { margin: 0; max-width: 52ch; }
  .px-row { display: flex; gap: 8px; flex-wrap: wrap; }
  .px-err { margin: 0; }
  .ok-text { color: var(--green); }
  .px-link { color: inherit; text-decoration: underline; }
  .px-off { margin-top: 8px; max-width: 60ch; }
  .px-off summary { cursor: pointer; width: fit-content; }
  .px-off-body { margin: 6px 0 8px; }
  .card .side :global(svg) { flex: none; }
  .target-hint { margin: 6px 0 0; max-width: 52ch; }
  .merge-list {
    margin: 2px 0 0;
    font-size: 12px;
    line-height: 1.4;
    color: var(--muted);
    overflow: hidden;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    word-break: break-word;
  }
  .merge-list strong { color: var(--text); font-weight: 600; }
  .out-name { display: inline-flex; align-items: center; gap: 5px; font: 600 12.5px var(--mono); color: var(--text); min-width: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .again { margin-top: 10px; align-items: center; }
  .again-label { margin-right: 2px; }
  .as-is { margin-top: 8px; align-items: center; }
  .unlock { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 8px; }
  .mismatch-note { margin: 2px 0 0; max-width: 60ch; }
  .err-detail { margin: 4px 0 0; font-size: 12px; color: var(--muted); }
  .err-detail summary { cursor: pointer; }
  .err-detail code { display: block; margin-top: 4px; word-break: break-word; white-space: pre-wrap; }
  .thumbs { flex-basis: 100%; min-width: 0; max-width: 100%; display: flex; gap: 8px; overflow-x: auto; padding: 4px 2px 8px; scroll-snap-type: x proximity; }
  .thumb { position: relative; flex: none; width: 80px; padding: 0; border: 2px solid var(--line-2); border-radius: 8px; background: #fff; cursor: pointer; overflow: hidden; scroll-snap-align: start; }
  .thumb img { display: block; width: 100%; height: auto; opacity: .55; transition: opacity .15s ease; }
  .thumb[aria-pressed="true"] { border-color: var(--amber); box-shadow: 0 0 0 2px color-mix(in oklab, var(--amber) 35%, transparent); }
  .thumb[aria-pressed="true"] img { opacity: 1; }
  .thumb .pn { position: absolute; left: 4px; bottom: 4px; min-width: 20px; padding: 1px 5px; border-radius: 6px; font: 600 11px var(--mono); color: var(--text); background: var(--panel); border: 1px solid var(--line-2); }
  .thumb[aria-pressed="true"] .pn { background: var(--amber); border-color: var(--amber); color: var(--on-accent); }
  .thumbs-hint { flex-basis: 100%; margin: 0; }
  .wait { margin: 6px 0 0; font-size: 12.5px; line-height: 1.4; color: var(--muted); }
</style>
