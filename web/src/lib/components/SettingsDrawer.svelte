<script lang="ts">
  import Icon from './Icon.svelte';
  import { i18n } from '../i18n/index.svelte';
  import { LOCALES, LOCALE_NAMES } from '../i18n/index.svelte';
  import { AVIF_ENCODABLE } from '../core/features';
  import { hardwareSlots } from '../core/pool';

  interface Props {
    locale: string;
    onLocale: (l: string) => void;
    maxWorkers: number;
    autoWorkers: number;
    batterySaver: boolean;
    /** keep the list of files across a reload (stored in this browser only) */
    keepQueue: boolean;
    onKeep: (v: boolean) => void;
    onWorkers: (n: number) => void;
    onBattery: (v: boolean) => void;
    networkCount: number;
    onClearAll: (anchor?: Element | null) => void;
    onClose: () => void;
  }

  let {
    locale, onLocale, maxWorkers, autoWorkers, batterySaver, keepQueue, onKeep,
    onWorkers, onBattery, networkCount, onClearAll, onClose
  }: Props = $props();

  // optional Clean style: one cookie on .hel.ink, so the choice holds in every HOP app
  let uiStyle = $state(document.documentElement.dataset.ui === 'clean' ? 'clean' : 'hop');
  function setUiStyle(v: string) {
    uiStyle = v === 'clean' ? 'clean' : 'hop';
    const dom = /(^|\.)hel\.ink$/.test(location.hostname) ? '; domain=.hel.ink; Secure' : '';
    document.cookie = 'hop_ui=' + uiStyle + '; path=/; max-age=31536000; SameSite=Lax' + dom;
    if (uiStyle === 'clean') document.documentElement.dataset.ui = 'clean';
    else delete document.documentElement.dataset.ui;
  }

  const isolated = $derived(typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated);

  // a dialog takes focus when it opens, so the next Tab and Escape land in it
  let root: HTMLDivElement | undefined;
  $effect(() => {
    root?.focus();
  });
  const auto = $derived(autoWorkers || hardwareSlots());
</script>

<div class="drawer" role="dialog" aria-modal="true" aria-labelledby="settings-h" tabindex="-1" bind:this={root}>
  <div class="dhead">
    <h2 id="settings-h">{i18n.t('settings.title')}</h2>
    <button class="tbtn icon ghost" type="button" onclick={onClose} aria-label={i18n.t('licenses.close')}>
      <Icon name="close" size={17} />
    </button>
  </div>

  <div class="slider-row">
    <label class="lbl" for="workers">
      <span>{i18n.t('settings.workers')}</span>
      <span class="mono">{maxWorkers === 0 ? i18n.t('settings.workers_auto', { n: auto }) : maxWorkers}</span>
    </label>
    <input
      id="workers"
      type="range"
      min="0"
      max="8"
      step="1"
      value={maxWorkers}
      disabled={batterySaver}
      oninput={(e) => onWorkers(Number((e.currentTarget as HTMLInputElement).value))}
    />
    <span class="small faint">{i18n.t('settings.workers_auto', { n: auto })}</span>
  </div>

  <div class="row">
    <span class="lbl">{i18n.t('settings.battery')}</span>
    <button
      type="button"
      class="switch"
      class:on={batterySaver}
      role="switch"
      aria-checked={batterySaver}
      aria-label={i18n.t('settings.battery')}
      onclick={() => onBattery(!batterySaver)}
    ></button>
  </div>

  <div class="row">
    <span class="lbl">{i18n.t('settings.keep')}</span>
    <button
      type="button"
      class="switch"
      class:on={keepQueue}
      role="switch"
      aria-checked={keepQueue}
      aria-label={i18n.t('settings.keep')}
      onclick={() => onKeep(!keepQueue)}
    ></button>
  </div>
  <p class="small faint" style="margin:-4px 0 10px">{i18n.t('settings.keep_hint')}</p>

  <div class="row">
    <span class="lbl">{i18n.t('settings.isolation')}</span>
    <span class="val">{isolated ? i18n.t('settings.isolation_on') : i18n.t('settings.isolation_off')}</span>
  </div>

  <div class="row">
    <span class="lbl">AVIF</span>
    <span class="val">{AVIF_ENCODABLE ? i18n.t('settings.avif_on') : i18n.t('settings.avif_off')}</span>
  </div>

  <h3 class="small" style="margin:22px 0 8px;font:700 11px var(--mono);letter-spacing:.06em;text-transform:uppercase;color:var(--muted)">
    {i18n.t('settings.engines')}
  </h3>
  <dl>
    <dt>{i18n.t('group.image')}</dt><dd>{i18n.t('settings.engine_image')}</dd>
    <dt>PDF</dt><dd>{i18n.t('settings.engine_pdf', { pv: '6', lv: '1.17' })}</dd>
    <dt>{i18n.t('formats.hash')}</dt><dd>{i18n.t('settings.engine_hash')}</dd>
    <dt>ZIP</dt><dd>{i18n.t('settings.engine_zip')}</dd>
  </dl>
  <p class="small faint" style="margin:-8px 0 18px">{i18n.t('settings.no_wasm')}</p>

  <h3 class="small" style="margin:0 0 8px;font:700 11px var(--mono);letter-spacing:.06em;text-transform:uppercase;color:var(--muted)">
    {i18n.t('nav.language')}
  </h3>
  <label class="sr" for="lang-select">{i18n.t('nav.language')}</label>
  <select
    id="lang-select"
    class="select"
    value={locale}
    onchange={(e) => onLocale((e.currentTarget as HTMLSelectElement).value)}
  >
    {#each LOCALES as l (l)}
      <option value={l}>{LOCALE_NAMES[l] ?? l}</option>
    {/each}
  </select>

  <h3 class="small" style="margin:18px 0 8px;font:700 11px var(--mono);letter-spacing:.06em;text-transform:uppercase;color:var(--muted)">
    {i18n.t('settings.ui_style')}
  </h3>
  <label class="sr" for="ui-style">{i18n.t('settings.ui_style')}</label>
  <select id="ui-style" class="select" value={uiStyle} onchange={(e) => setUiStyle((e.currentTarget as HTMLSelectElement).value)}>
    <option value="hop">HOP</option>
    <option value="clean">{i18n.t('settings.ui_clean')}</option>
  </select>
  <p class="small faint" style="margin:6px 0 0">{i18n.t('settings.ui_hint')}</p>

  <p class="small muted" style="margin:16px 0 0">{i18n.t('privacy.network', { n: networkCount })}</p>
  <p class="small faint" style="margin:4px 0 20px">{i18n.t('privacy.network_note')}</p>

  <button class="tbtn danger-outline" type="button" onclick={(e) => onClearAll(e.currentTarget)}>
    <Icon name="trash" size={16} />{i18n.t('confirm.drop_ok')}
  </button>
  <p class="small faint" style="margin:10px 0 0">{i18n.t('settings.prefs_saved')}</p>
</div>
