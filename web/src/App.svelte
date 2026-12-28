<script lang="ts">
  import { onMount, tick } from 'svelte';
  import Icon from './lib/components/Icon.svelte';
  import JobCard from './lib/components/JobCard.svelte';
  import FormatRing from './lib/components/FormatRing.svelte';
  import SettingsDrawer from './lib/components/SettingsDrawer.svelte';
  import { modal } from './lib/modal';
  import { i18n, guessLocale, chooseLocale, withLang, actionLabel, LOCALES, LOCALE_NAMES } from './lib/i18n/index.svelte';
  import { getPref, setPref } from './lib/util/prefs';
  import { Queue } from './lib/store/queue.svelte';
  import { fileOf, snapshotJobs, saveQueue, loadQueue, holdList, forgetLists, forgetAccountFiles, unsavedResults } from './lib/store/persist';
  import { Pool, hardwareSlots } from './lib/core/pool';
  import { detectFile } from './lib/core/detect';
  import { targetsFor, actionDef, isAbsorbed, mergeCarrier, mergeMembers, hasTarget, allToChoices, allToAction, allToEligible } from './lib/core/actions';
  import type { ActionId, Category, Job } from './lib/core/types';
  import { download, safeFileName, freeName } from './lib/util/format';
  import { confirmAction } from './lib/util/confirm';
  import { zipSync } from 'fflate';
  import Announcement from './lib/components/Announcement.svelte';
  import { feedbackUrl, hubBase } from './lib/feedback';
  import { account, accountMark, loadAccount, type Who, initials, takeAuthError, takeRecheckMark, recheckQuietly } from './lib/account.svelte';

  /* The other HOP apps, in family order, with the names and marks the family manifest (hop-assets apps.json)
     gives. Their addresses are never written here: the server reads them from this installation's hub
     (account.family, from /api/v1/me), so a self-hosted family links to itself. No hub, no family list. */
  const FAMILY = [
    { slug: 'hub', name: 'HOP ID', mark: '/hop-id-mark.png' },
    { slug: 'linkhop', name: 'LinkHop', mark: '/hop-marks/linkhop.svg' },
    { slug: 'biohop', name: 'BioHop', mark: '/hop-marks/biohop.svg' },
    { slug: 'pixelhop', name: 'PixelHop', mark: '/hop-marks/pixelhop.svg' },
    { slug: 'notehop', name: 'NoteHop', mark: '/hop-marks/notehop.svg' },
    { slug: 'payhop', name: 'PayHop', mark: '/hop-marks/payhop.svg' }
  ];
  const family = $derived(
    FAMILY.flatMap(app => {
      const url = account.family.find(f => f.slug === app.slug)?.url;
      return url ? [{ ...app, url }] : [];
    })
  );

  /* Signed in through the hub, another app opens through the hub's launcher (/apps/{slug}),
     which signs the person in there too; the bare address would land them signed out in an
     app they have not used yet. Signed out, the app's own address is the right one. */
  function familyHref(app: (typeof family)[number]): string {
    if (!account.signedIn || !account.hubUrl) return app.url;
    const hub = account.hubUrl.replace(/\/+$/, '');
    return app.slug === 'hub' ? `${hub}/dashboard` : `${hub}/apps/${app.slug}`;
  }

  /* ------------------------------------------------------------------ state */

  /* /dashboard is the same app for someone signed in with HOP ID: the workspace
     without the marketing page, inside the family's dashboard chrome. The server
     only serves it to a verified session; this is the page's own check. */
  const dash = typeof location !== 'undefined' && location.pathname.replace(/\/+$/, '') === '/dashboard';
  /* /send is the other half of the app: a file straight from one device to another. It sits in the
     same chrome as the dashboard, but needs no account, so guests get it too. */
  // an address that is no page: the server answers 404 and marks the page (internal/app/pages.go)
  const missing = typeof document !== 'undefined' && !!document.querySelector('meta[name="filehop-missing"]');
  const sendPage = typeof location !== 'undefined' && location.pathname.replace(/\/+$/, '') === '/send';
  let navOpen = $state(false);
  /* The Feedback link opens the HOP ID form in a new tab. With no hub address (a stand-alone install) it is empty and
     nothing is drawn: no link in the footers, no sentence under Privacy. The screen name is fixed per route (feedback.ts). */
  const feedback = $derived(feedbackUrl(account.hubUrl, typeof location !== 'undefined' ? location.pathname : '/', account.version));
  const feedbackHub = $derived(hubBase(account.hubUrl));
  const feedbackNote = $derived(i18n.t('privacy.feedback').split('{link}'));
  /* Where the logo, Convert and the main button of /send lead: a signed-in person's dashboard, a visitor's home page. */
  const home = $derived(dash || (account.ready && account.signedIn) ? '/dashboard' : '/');

  let locale = $state(guessLocale());
  let settingsOpen = $state(false);
  let langOpen = $state(false);
  let langBtn = $state<HTMLButtonElement>();
  let langList = $state<HTMLElement>();
  const langCode = (l: string) => l.split('-')[0].toUpperCase();

  function openLang() {
    langOpen = true;
    queueMicrotask(() => (langList?.querySelector<HTMLElement>('[aria-selected="true"]') ?? langList?.querySelector<HTMLElement>('[role="option"]'))?.focus());
  }
  function closeLang(refocus = false) {
    langOpen = false;
    if (refocus) langBtn?.focus();
  }
  function pickLang(l: string) {
    locale = l as typeof locale;
    chooseLocale(locale);
    closeLang(true);
  }
  function onLangKey(e: KeyboardEvent) {
    const items = [...(langList?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length]?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length]?.focus(); }
    else if (e.key === 'Home') { e.preventDefault(); items[0]?.focus(); }
    else if (e.key === 'End') { e.preventDefault(); items[items.length - 1]?.focus(); }
    else if (e.key === 'Tab') closeLang();
  }
  let licensesOpen = $state(false);
  let toast = $state('');
  let dragging = $state(false);
  let sender = $state<{ add(files: File[]): boolean }>(); // the Send page
  let dragPoint = $state({ x: 0, y: 0 });
  let dragCategory = $state<Category | null>(null);
  let dragExt = $state('');
  let dragCount = $state(0);
  let maxWorkers = $state(0);
  let batterySaver = $state(false);
  /* keep the list across a reload (IndexedDB, this browser only); on unless switched off in Settings */
  let keepQueue = $state(true);
  let restoring = true;
  let networkCount = $state(0);
  let version = $state(0);
  let toastTimer: number | undefined;
  let fileInput: HTMLInputElement;
  let acctEl = $state<HTMLDetailsElement | undefined>();

  const pool = new Pool();
  const queue = new Queue(pool, { onChange: () => bump(), member: () => (account.ready ? account.signedIn && accountMark(account.email) : undefined) });

  function bump() { version++; }

  // read the version so every derived below re-runs when the queue changes
  const jobs = $derived.by(() => { void version; return [...queue.jobs]; });
  const groups = $derived.by(() => {
    void version;
    const map = new Map<Category, Job[]>();
    for (const j of queue.jobs) {
      const list = map.get(j.det.category) ?? [];
      list.push(j);
      map.set(j.det.category, list);
    }
    // a stable, sensible order: pictures first, then documents, then the rest
    const order: Category[] = ['image', 'pdf', 'data', 'text', 'archive', 'font', 'media', 'unknown'];
    return order.filter(c => map.has(c)).map(c => ({ cat: c, items: map.get(c)! }));
  });
  const doneCount = $derived.by(() => { void version; return queue.jobs.filter(j => j.status === 'done').length; });
  const totalCount = $derived.by(() => { void version; return queue.jobs.length; });
  const running = $derived.by(() => { void version; return queue.jobs.some(j => j.status === 'running'); });
  /* "Convert all to…": offered when the files still to convert are of two kinds or more (one kind has its group's chips) */
  const allTo = $derived.by(() => {
    void version;
    const open = queue.jobs.filter(allToEligible);
    return new Set(open.map(j => j.det.category)).size > 1 ? allToChoices(queue.jobs) : [];
  });
  const allToTotal = $derived.by(() => { void version; return queue.jobs.filter(allToEligible).length; });

  /* ------------------------------------------------------- language + theme */

  // loading a dictionary is async; the state object swaps it in and every t() repaints.
  // The tab title follows too, so a bookmark made in Japanese does not read English.
  $effect(() => {
    void i18n.load(locale).then(() => {
      document.title = i18n.t(dash ? 'dash.title' : sendPage ? 'send.title' : missing ? 'missing.title' : 'app.title');
    });
  });

  // Japanese and Chinese put no space after their punctuation, and their text wraps
  // between any two characters, which left a lone character hanging after the comma.
  // There the accent phrase starts on its own line; every other language has a space.
  const heroBreak = $derived(/[、，。]$/.test(i18n.t('hero.h1_pre')));

  let theme = $state<'dark' | 'light'>(readTheme());

  // The family cookie hop_theme first (any other value there means the system setting), then this app's
  // old key, then the system setting: the order public/theme.js used before the first paint.
  function readTheme(): 'dark' | 'light' {
    const family = getPref('hop_theme');
    if (family === 'light' || family === 'dark') return family;
    if (family === null) {
      try {
        const t = localStorage.getItem('hop-theme');
        if (t === 'light' || t === 'dark') return t;
      } catch { /* ignore */ }
    }
    return matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }

  /* The family colour palette: classic | mist | sand, in the hop_palette cookie (theme.js applies it before paint). */
  let palette = $state<'classic' | 'mist' | 'sand'>(
    document.documentElement.dataset.palette === 'mist' ? 'mist' : document.documentElement.dataset.palette === 'sand' ? 'sand' : 'classic'
  );
  function pickPalette(v: 'classic' | 'mist' | 'sand') {
    const root = document.documentElement;
    root.classList.add('pal-swap');
    if (v === 'classic') delete root.dataset.palette; else root.dataset.palette = v;
    palette = v;
    setPref('hop_palette', v); // classic is written too, so a choice made elsewhere is overridden
    setTimeout(() => root.classList.remove('pal-swap'), 80);
  }

  function toggleTheme() {
    theme = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = theme;
    setPref('hop_theme', theme); // every HOP app follows it
    try { localStorage.setItem('hop-theme', theme); } catch { /* ignore */ }
  }

  $effect(() => {
    document.documentElement.dataset.theme = theme;
  });

  /* -------------------------------------------------------------- settings */

  function loadPrefs() {
    try {
      const raw = localStorage.getItem('filehop-prefs');
      if (!raw) return;
      const p = JSON.parse(raw) as { maxWorkers?: number; battery?: boolean; keep?: boolean };
      if (typeof p.maxWorkers === 'number') maxWorkers = p.maxWorkers;
      if (typeof p.battery === 'boolean') batterySaver = p.battery;
      if (typeof p.keep === 'boolean') keepQueue = p.keep;
    } catch { /* first visit */ }
  }

  function savePrefs() {
    try {
      localStorage.setItem('filehop-prefs', JSON.stringify({ maxWorkers, battery: batterySaver, keep: keepQueue }));
    } catch { /* ignore */ }
  }

  $effect(() => {
    loadPrefs();
  });

  $effect(() => {
    pool.reconfigure({ maxWorkers, batterySaver });
    savePrefs();
  });

  // the settings are the browser's, not the tab's: a change in another tab holds here too
  function onStorage(e: StorageEvent) {
    if (e.key === 'filehop-prefs') loadPrefs();
    if (e.key === MEMBER && e.newValue !== (inUse || null)) void recheck(); // another tab saw a sign-out, or another account
  }

  /* The kept list (persist.ts): this tab's own is put back on load and written again within 300 ms of every change;
     it goes when the list is empty or the setting is off. Nothing is written before the old list is read, and
     /send, which shows no list, never writes one: it would replace the kept list with an empty one. */
  let saveTimer: number | undefined;
  let kept = true; // false: a reload would lose this list (setting off, over the size limit, no storage)
  $effect(() => {
    void version;
    void keepQueue;
    if (restoring || sendPage || saveTimer) return; // one that is waiting takes this change along: progress never puts it off
    saveTimer = window.setTimeout(async () => {
      saveTimer = undefined;
      const keep = keepQueue;
      const list = keep ? snapshotJobs(inUse === undefined ? queue.jobs : queue.jobs.filter(fileOf(inUse))) : [];
      kept = (await saveQueue(list)) && list.length === (keep ? queue.jobs.length : 0);
    }, 300);
  });

  onMount(() => {
    const who = askWho();
    void (async () => {
      if (!keepQueue) await forgetLists();
      else if (sendPage) await holdList();
      else {
        let saved = await loadQueue();
        // files of an account are shown only once it is clear that it has not signed out since, and that no other is in use
        if (saved.some(s => s.acct) && (await who) !== 'unknown') saved = saved.filter(fileOf(inUse ?? false));
        const back = queue.restore(saved);
        if (back.length) showToast(i18n.t('toast.restored', { n: back.length }));
      }
      restoring = false;
      bump();
    })();
  });

  /** "Keep my list after a reload": switched off, nothing stays stored, of this tab or any other. */
  function setKeep(v: boolean) {
    keepQueue = v;
    if (!v) void forgetLists();
  }

  // results that were never downloaded would be lost: ask before the page goes away
  function onBeforeUnload(e: BeforeUnloadEvent) {
    if (unsavedResults(queue.jobs) > 0 || ((!keepQueue || !kept) && queue.jobs.length > 0)) {
      e.preventDefault();
      e.returnValue = '';
    }
  }

  // who is signed in (HOP ID); a guest keeps the whole app
  let asked: Promise<Who> | undefined;
  /** The first question to the server on this page, asked once. */
  const askWho = () => (asked ??= loadAccount().then(who => settle(who, false)));

  /* After signing out, or once another account is in use, nothing of the account stays: not its name, not the files
     added while signed in, not their kept copy. That holds for this page when Back brings it out of the browser's cache, and for every other open tab.
     Files a guest added stay, and an answer that settles nothing ("unknown") changes nothing. */
  const MEMBER = 'filehop-member'; // localStorage: the account in use here (accountMark); a change tells the other tabs
  let inUse = $state<string | false>(); // the same, as the server said last; false: a guest. Files of any other account are not stored

  async function settle(who: Who, wasMember: boolean, cameBack = false): Promise<Who> {
    if (who === 'unknown') return who;
    const now = who === 'member' && accountMark(account.email);
    const same = inUse === now;
    inUse = now;
    for (const j of queue.jobs) j.acct ??= now;
    try { if (now) localStorage.setItem(MEMBER, now); else localStorage.removeItem(MEMBER); } catch { /* storage blocked: the other tabs ask when they are looked at */ }
    if (now) {
      if (same) return who;
      // another account is another person: here a result that was not downloaded goes too
      const others = queue.jobs.filter(j => !fileOf(now)(j));
      for (const j of others) queue.remove(j);
      if (others.length) { bump(); showToast(i18n.t('account.switched')); }
      await forgetAccountFiles(now);
      return who;
    }
    // Leaving with such a result was confirmed already, so a page that came back keeps none.
    const stays = (j: Job) => !cameBack && (j.status === 'running' || unsavedResults([j]) > 0);
    const files = queue.jobs.filter(j => j.acct);
    const staying = files.some(stays); // another tab signed out, but a result here was not downloaded and exists nowhere else
    for (const j of files) if (!stays(j)) queue.remove(j);
    bump();
    if (staying && wasMember) showToast(i18n.t('account.signed_out'));
    if (!staying && dash) location.replace(wasMember ? '/' : '/auth/sso?next=%2Fdashboard'); // the dashboard is for an account
    await forgetAccountFiles(false);
    return who;
  }

  let asking: Promise<unknown> | undefined;
  function recheck(cameBack = false): Promise<unknown> {
    const wasMember = account.signedIn;
    if (!wasMember && !queue.jobs.some(j => j.acct)) return Promise.resolve();
    return (asking ??= loadAccount(true).then(who => settle(who, wasMember, cameBack)).finally(() => { asking = undefined; }));
  }

  onMount(() => {
    const look = () => { if (!document.hidden) void recheck(); };
    const cover = (on: boolean) => { document.documentElement.style.visibility = on ? 'hidden' : ''; };
    // the browser may keep this page for the Back button: it goes covered, and is uncovered when the server has answered
    const leave = () => { if (account.signedIn || queue.jobs.some(j => j.acct)) cover(true); };
    const back = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      const late = setTimeout(() => cover(false), 4000); // no answer is not a sign-out
      // a question already on its way (the page became visible) knows nothing about coming back: ask after it
      void Promise.resolve(asking).then(() => recheck(true)).finally(() => { clearTimeout(late); cover(false); });
    };
    addEventListener('focus', look);
    document.addEventListener('visibilitychange', look);
    addEventListener('pagehide', leave);
    addEventListener('pageshow', back);
    return () => {
      removeEventListener('focus', look);
      document.removeEventListener('visibilitychange', look);
      removeEventListener('pagehide', leave);
      removeEventListener('pageshow', back);
    };
  });

  onMount(() => {
    const justBack = takeRecheckMark();
    void askWho().then(() => {
      // a session the hub has not vouched for lately: ask it once, quietly, on this page load only
      // (never when files are queued or a conversion runs: leaving the page would drop them; the next load checks)
      if (!dash && !justBack && account.stale && queue.jobs.length === 0 && !running) recheckQuietly('/');
    });
    const code = takeAuthError();
    if (code) showToast(i18n.t('auth.err_' + code));
  });

  // the dashboard is for a signed-in account: a session the hub has not vouched for lately goes through the hub and back
  $effect(() => {
    if (dash && account.ready && account.stale) location.replace('/auth/sso?next=%2Fdashboard');
  });

  // count the network requests this tab makes, so the claim is checkable
  $effect(() => {
    if (typeof PerformanceObserver === 'undefined') return;
    try {
      const obs = new PerformanceObserver((list) => {
        networkCount += list.getEntries().length;
      });
      obs.observe({ type: 'resource', buffered: true });
      return () => obs.disconnect();
    } catch {
      return;
    }
  });

  /* --------------------------------------------------------------- helpers */

  function showToast(msg: string, ms = 2200) {
    toast = msg;
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => (toast = ''), ms);
  }

  /* ------------------------------------------------------------- add files */

  async function addFiles(files: File[]) {
    if (!files.length) return;
    if (sendPage) {
      // here they go to the other device, never into the list of the converter
      if (!sender?.add(files)) showToast(i18n.t('send.connect_first'), 6000);
      return;
    }
    const wasEmpty = queue.jobs.length === 0;
    let unreadable = 0;
    const added = await queue.add(files, n => (unreadable = n));
    bump();
    // on the home page the queue appears under the hero: bring it into view the first time
    if (wasEmpty && added.length && !dash && !sendPage) {
      await tick();
      document.getElementById('convert')?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    }
    if (added.length + unreadable === files.length && unreadable) {
      showToast(i18n.t('toast.unreadable', { n: unreadable }), 6000);
    } else if (!added.length) {
      showToast(i18n.t('toast.limit', { added: 0, total: files.length }));
    } else if (added.length < files.length) {
      // the 50-file cap is a product rule, not a browser limit: say it plainly
      showToast(i18n.t('toast.limit', { added: added.length, total: files.length }));
    } else {
      showToast(i18n.t('toast.added', { n: added.length }));
    }
  }

  function pickFiles() {
    fileInput?.click();
  }

  function onInputChange(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    void addFiles([...(input.files ?? [])]);
    input.value = '';
  }

  /* ---------------------------------------------------------------- drop */

  let dragDepth = 0;

  function onDragEnter(e: DragEvent) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth++;
    dragging = true;
    dragPoint = { x: e.clientX, y: e.clientY };
    void previewDrag(e.dataTransfer);
  }

  function onDragOver(e: DragEvent) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    dragPoint = { x: e.clientX, y: e.clientY };
  }

  function onDragLeave(e: DragEvent) {
    if (!hasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dragging = false;
    void e;
  }

  async function onDrop(e: DragEvent) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    dragging = false;
    dragCategory = null;
    const files = [...(e.dataTransfer?.files ?? [])];
    await addFiles(files);
  }

  function hasFiles(e: DragEvent): boolean {
    const t = e.dataTransfer;
    if (!t) return false;
    // some browsers report "Files", others "files"
    return [...t.types].some(x => x.toLowerCase() === 'files');
  }

  let previewTimer: number | undefined;
  async function previewDrag(dt: DataTransfer | null) {
    if (!dt || sendPage) return; // Send has no formats to choose from
    clearTimeout(previewTimer);
    previewTimer = window.setTimeout(async () => {
      // reading the first item's name is allowed during drag; the bytes are not
      const item = dt.items?.[0];
      if (!item || item.kind !== 'file') return;
      const probe = item.getAsFile();
      if (!probe) return;
      dragCount = dt.items.length;
      const d = await detectFile(probe);
      dragCategory = d.category;
      dragExt = d.ext;
    }, 90);
  }

  function pickFromRing(id: ActionId, files: File[]) {
    dragging = false;
    const cat = dragCategory;
    dragCategory = null;
    if (files.length) {
      // the ring item took the drop: add the files and set the chosen target
      void (async () => {
        const added = await queue.add(files, n => showToast(i18n.t('toast.unreadable', { n }), 6000));
        for (const j of added) {
          queue.setAction(j, id);
        }
        bump();
      })();
      return;
    }
    if (cat) queue.setActionForCategory(cat, id);
    bump();
  }

  /* ----------------------------------------------------------- clipboard */

  function onPaste(e: ClipboardEvent) {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (const it of items) {
      if (it.kind === 'file') {
        const f = it.getAsFile();
        if (f) {
          // a pasted screenshot has no name; give it one the encoders accept
          const named = f.name && f.name !== 'image.png'
            ? f
            : new File([f], `pasted-${stamp()}.png`, { type: f.type || 'image/png' });
          files.push(named);
        }
      }
    }
    if (files.length) {
      e.preventDefault();
      void addFiles(files);
    }
  }

  function stamp(): string {
    const d = new Date();
    return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`;
  }

  /* --------------------------------------------------------------- run */

  async function runAll() {
    await queue.runAll();
    bump();
  }

  /** "Convert all to…": every file that can become the format gets it; the others keep their own choice. */
  function applyAllTo(sel: HTMLSelectElement) {
    const format = sel.value;
    sel.value = '';
    const choice = allTo.find(c => c.format === format);
    if (!choice) return;
    let changed = 0;
    const open = queue.jobs.filter(allToEligible);
    for (const j of open) {
      const id = allToAction(j, format);
      if (!id) continue;
      if (j.action !== id) queue.setAction(j, id);
      changed++;
    }
    bump();
    const def = actionDef(choice.label);
    const name = def ? actionLabel(def) : format.toUpperCase();
    const kept = open.length - changed;
    showToast(kept > 0 ? i18n.t('queue.all_to_some', { format: name, n: changed, kept }) : i18n.t('queue.all_to_done', { format: name, n: changed }));
  }

  async function runOne(job: Job) {
    await queue.runOne(job);
    bump();
  }

  /* Drop one file. With the keyboard on its X, focus moves to the X of the next row (the previous one
     when it was the last), and to the add button when the list is now empty. No confirmation: it is one file. */
  async function removeJob(job: Job) {
    const xs = () => [...document.querySelectorAll<HTMLElement>('.card [data-rm]')];
    const at = xs().indexOf(document.activeElement as HTMLElement);
    queue.remove(job);
    bump();
    if (at < 0) return;
    await tick();
    const rest = xs();
    (rest[at] ?? rest[at - 1] ?? document.querySelector<HTMLElement>('.topbar .tbtn.primary'))?.focus();
  }

  function downloadOne(job: Job) {
    if (!job.result) return;
    download(job.result.blob, queue.outName(job));
    job.downloaded = true;
  }

  async function downloadAll() {
    const done = queue.jobs.filter(j => j.status === 'done' && j.result);
    if (!done.length) return;
    if (done.length === 1) {
      downloadOne(done[0]);
      return;
    }
    const tree: Record<string, Uint8Array> = {};
    const used = new Set<string>();
    for (const j of done) {
      tree[freeName(safeFileName(queue.outName(j)), used)] = new Uint8Array(await j.result!.blob.arrayBuffer());
    }
    let zipped: Uint8Array;
    try {
      zipped = zipSync(tree, { level: 6 });
    } catch { // no room for one big archive: each file can still be saved on its own
      showToast(i18n.t('toast.zip_failed'), 6000);
      return;
    }
    for (const j of done) j.downloaded = true;
    download(new Blob([zipped as unknown as BlobPart], { type: 'application/zip' }), `filehop-${stamp()}.zip`);
  }

  /* Both clearing actions throw results away for good, so both ask first. An empty
     queue has nothing to lose and is not asked about. */
  async function clearAll(anchor?: Element | null) {
    if (queue.jobs.length > 0) {
      const yes = await confirmAction({
        title: i18n.t('confirm.drop_title'),
        message: i18n.t('confirm.drop_body', { n: queue.jobs.length }),
        ok: i18n.t('confirm.drop_ok'),
        danger: true,
        anchor
      });
      if (!yes) return false;
    }
    queue.clearAll();
    void saveQueue([]); // at once, and on /send too, where this tab's kept list is not on screen
    bump();
    showToast(i18n.t('privacy.cleared'));
    return true;
  }

  // the same statuses queue.clearFinished() removes: failed and stopped cards go too
  const finishedCount = $derived(jobs.filter(j => j.status === 'done' || j.status === 'error' || j.status === 'canceled' || j.status === 'merged').length);
  async function clearFinished(anchor?: Element | null) {
    const n = finishedCount;
    if (n === 0) return;
    const yes = await confirmAction({
      title: i18n.t('confirm.clear_title'),
      message: i18n.t('confirm.clear_body', { n }),
      ok: i18n.t('queue.clear_done'),
      anchor
    });
    if (!yes) return;
    queue.clearFinished();
    bump();
  }

  /* --------------------------------------------------- group-level helpers */

  /** Every conversion one of these files offers. The files of a group can differ (a CSV and a JSON), and a
      target is only set on the files it fits. ZIP, GZIP and checksums for all are in "Convert all to". */
  function groupTargets(items: Job[]): ActionId[] {
    return [...new Set(items.flatMap(j => targetsFor(j.det.category, j.det.ext)))];
  }

  /* ------------------------------------------------------------- merge */

  // the PDFs that could join a merge (not running), and the members still waiting for it, in page order
  const mergeRunning = $derived.by(() => { void version; return mergeCarrier(queue.jobs)?.status === 'running'; });
  const mergeable = $derived.by(() => { void version; return mergeRunning ? [] : queue.mergeCandidates(); });
  const mergeOrder = $derived.by(() => { void version; return mergeRunning ? [] : queue.mergeOrder(); });
  const runnable = $derived.by(() => { void version; return queue.jobs.some(j => j.status === 'queued' && hasTarget(j)); });
  let dragFrom = $state<number | null>(null);
  let dragOver = $state<number | null>(null);

  function startMerge() { queue.startMerge(); bump(); }
  function stopMerge() { queue.stopMerge(); bump(); }
  function moveMerge(job: Job, to: number) { queue.moveInMerge(job, to); bump(); }
  async function runMerge() {
    const c = mergeCarrier(queue.jobs);
    if (c) await runOne(c);
  }
  function onMergeDragStart(e: DragEvent, i: number) {
    dragFrom = i;
    e.dataTransfer?.setData('text/plain', String(i));
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
  }
  // only a row of this list: files dropped here go to the page, which adds them
  function onMergeDragOver(e: DragEvent, i: number) {
    if (dragFrom === null) return;
    e.preventDefault();
    e.stopPropagation();
    dragOver = i;
  }
  function onMergeDrop(e: DragEvent, i: number) {
    if (dragFrom === null) return;
    e.preventDefault();
    e.stopPropagation();
    const job = mergeOrder[dragFrom];
    if (job) moveMerge(job, i);
    dragFrom = null;
    dragOver = null;
  }

  function groupExt(group: { items: Job[] }): string {
    return group.items[0]?.det.ext ?? '';
  }

  function handleAction(job: Job, id: ActionId) {
    queue.setAction(job, id);
    bump();
  }

  function handleOpt(job: Job, key: string, value: number | string) {
    queue.setOpt(job, key, value);
    bump();
  }

  /* --------------------------------------------------------- account menu */

  /* The menu is a <details>, which only closes on its own summary. On a phone the
     header is sticky, so an open menu would cover the page until the avatar is
     tapped again: Escape, a tap outside and scrolling close it as well. */
  function closeAccountMenu() {
    if (acctEl?.open) acctEl.open = false;
  }

  function onPointerDown(e: PointerEvent) {
    if (acctEl?.open && !acctEl.contains(e.target as Node)) acctEl.open = false;
    if (langOpen && !(e.target as HTMLElement).closest?.('.lang')) langOpen = false;
  }

  /* While the settings drawer or the licenses dialog is open the page behind does not
     scroll, so a swipe on the panel does not move the page under it. */
  $effect(() => {
    document.body.classList.toggle('modal-open', settingsOpen || licensesOpen);
  });

  /* ------------------------------------------------------------- keyboard */

  function onKeydown(e: KeyboardEvent) {
    const target = e.target as HTMLElement | null;
    const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'o' && !typing) {
      e.preventDefault();
      pickFiles();
    }
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      void runAll();
    }
    if (e.key === 'Escape') {
      // a family dialog on top takes Escape for itself; what is under it stays open
      if (document.querySelector('dialog.hop-dialog[open]')) return;
      settingsOpen = false;
      licensesOpen = false;
      navOpen = false;
      dragging = false;
      closeAccountMenu();
      if (langOpen) { e.preventDefault(); closeLang(true); }
    }
  }
</script>

<svelte:window
  ondragover={onDragOver}
  ondrop={onDrop}
  ondragenter={onDragEnter}
  ondragleave={onDragLeave}
  onpaste={onPaste}
  onkeydown={onKeydown}
  onpointerdown={onPointerDown}
  onbeforeunload={onBeforeUnload}
  onstorage={onStorage}
  onscroll={closeAccountMenu}
/>

<a class="skip" href="#main">{i18n.t('nav.skip')}</a>

<!-- one file picker for every Add/Choose button, outside the queue so the home page can hide an empty queue -->
<input
  bind:this={fileInput}
  class="filepicker"
  type="file"
  multiple
  onchange={onInputChange}
/>

{#snippet tools()}
    {#if sendPage}
      <a class="tbtn primary" href={home}><Icon name="refresh" size={17} /><span class="tlabel">{i18n.t('send.convert')}</span></a>
    {:else}
    <button class="tbtn primary" type="button" onclick={pickFiles}>
      <Icon name="plus" size={17} /><span class="tlabel">{i18n.t('nav.add')}</span>
    </button>
    {/if}

    <div class="lang">
      <button
        bind:this={langBtn}
        class="tbtn lang-btn"
        type="button"
        aria-haspopup="listbox"
        aria-expanded={langOpen}
        aria-label={i18n.t('nav.language')}
        title={LOCALE_NAMES[locale] ?? locale}
        onclick={() => (langOpen ? closeLang() : openLang())}
      >
        <Icon name="net" size={16} /><span>{langCode(locale)}</span>
      </button>
      {#if langOpen}
        <ul class="lang-list" role="listbox" aria-label={i18n.t('nav.language')} bind:this={langList} onkeydown={onLangKey}>
          {#each LOCALES as l (l)}
            <li role="option" tabindex="-1" aria-selected={l === locale} lang={l} onclick={() => pickLang(l)} onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pickLang(l); } }}>
              <span>{LOCALE_NAMES[l] ?? l}</span><code>{langCode(l)}</code>
            </li>
          {/each}
        </ul>
      {/if}
    </div>

    <button class="tbtn icon" type="button" onclick={toggleTheme} aria-label={i18n.t('nav.theme')} title={i18n.t('nav.theme')}>
      <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={17} />
    </button>

    {#if account.ready && account.signedIn}
      <details class="acct" bind:this={acctEl}>
        <summary class="tbtn" aria-label={i18n.t('account.menu')} title={account.email || account.name}>
          <span class="avatar" aria-hidden="true">{initials(account.name, account.email)}</span>
          <span class="acct-name">{account.name || account.email}</span>
        </summary>
        <div class="acct-menu">
          <p class="small muted">{i18n.t('account.signed_in_as')}<br /><strong>{account.email || account.name}</strong></p>
          <button class="acct-item" type="button" onclick={() => { closeAccountMenu(); settingsOpen = true; }}><Icon name="gear" size={15} />{i18n.t('nav.settings')}</button>
          {#if !dash}<a href="/dashboard">{i18n.t('dash.nav')}</a>{/if}
          {#if account.hubUrl}<a href={account.hubUrl}>{i18n.t('account.hop_id')}</a>{/if}
          <a href={account.logoutUrl || '/auth/sso/logout'}>{i18n.t('account.sign_out')}</a>
        </div>
      </details>
    {:else if account.ready && account.sso}
      <a class="tbtn signin" href="/auth/sso?next=%2F" title={i18n.t('account.sign_in')}>{i18n.t('account.sign_in')}</a>
    {/if}
{/snippet}

{#snippet workspace()}
      <section class="queue" aria-labelledby="queue-h">
        <div class="queue-head">
          <h2 id="queue-h">
            {i18n.t('queue.title')}
            {#if totalCount > 0}<span class="count">{totalCount}</span>{/if}
          </h2>
          <span class="spacer"></span>
          {#if totalCount > 0}
            {#if allTo.length}
              <label class="all-to">
                <select class="select" data-all-to aria-label={i18n.t('queue.all_to')} onchange={(e) => applyAllTo(e.currentTarget)} disabled={running}>
                  <option value="">{i18n.t('queue.all_to')}</option>
                  {#each allTo as c (c.format)}
                    {@const d = actionDef(c.label)}
                    <option value={c.format}>{d ? actionLabel(d) : c.format} · {i18n.t('queue.all_to_count', { n: c.count, total: allToTotal })}</option>
                  {/each}
                </select>
              </label>
            {/if}
            <button class="tbtn secondary" type="button" onclick={runAll} disabled={running || !runnable}>
              <Icon name="play" size={16} />{i18n.t('queue.run_all')}
            </button>
            {#if doneCount > 1}
              <button class="tbtn" type="button" onclick={downloadAll}>
                <Icon name="download" size={16} />{i18n.t('queue.download_all')}
              </button>
            {/if}
            <button class="tbtn" type="button" onclick={(e) => clearFinished(e.currentTarget)} disabled={!finishedCount}>
              {i18n.t('queue.clear_done')}
            </button>
          {/if}
        </div>

        {#if totalCount === 0}
          <p class="queue-empty">{i18n.t('queue.empty')}<button class="tbtn primary empty-add" type="button" onclick={pickFiles}><Icon name="plus" size={17} />{i18n.t('nav.add')}</button></p>
        {:else}
          {#each groups as g (g.cat)}
            <div class="group">
              <div class="group-head">
                <h3>{i18n.t('group.' + g.cat)} · {g.items.length}</h3>
                {#if g.items.length > 1}
                  <div class="chips">
                    {#each groupTargets(g.items) as t (t)}
                      {@const d = actionDef(t)}
                      {#if d}
                        <button
                          type="button"
                          class="chip"
                          onclick={() => { queue.setActionForCategory(g.cat, t); bump(); }}
                          title={i18n.t('group.all_to') + ' ' + actionLabel(d)}
                        >{actionLabel(d)}</button>
                      {/if}
                    {/each}
                  </div>
                {/if}
              </div>

              {#if g.cat === 'pdf' && mergeOrder.length === 0 && mergeable.length > 1}
                <div class="merge-offer">
                  <button class="tbtn secondary" type="button" data-merge-start onclick={startMerge}>
                    <Icon name="pdf" size={16} />{i18n.t('merge.start', { n: mergeable.length })}
                  </button>
                  <span class="small muted">{i18n.t('merge.start_hint')}</span>
                </div>
              {:else if g.cat === 'pdf' && mergeOrder.length > 0}
                <section class="merge-panel" aria-labelledby="merge-h">
                  <div class="merge-panel-head">
                    <h4 id="merge-h">{i18n.t('merge.title', { n: mergeOrder.length })}</h4>
                    <span class="small muted">{i18n.t('merge.order_hint')}</span>
                  </div>
                  <ol class="merge-order">
                    {#each mergeOrder as m, i (m.id)}
                      <li
                        draggable="true"
                        class:over={dragOver === i && dragFrom !== i}
                        ondragstart={(e) => onMergeDragStart(e, i)}
                        ondragover={(e) => onMergeDragOver(e, i)}
                        ondragleave={() => { if (dragOver === i) dragOver = null; }}
                        ondrop={(e) => onMergeDrop(e, i)}
                        ondragend={() => { dragFrom = null; dragOver = null; }}
                      >
                        <span class="grip" aria-hidden="true">⋮⋮</span>
                        <span class="n">{i + 1}</span>
                        <span class="mname" title={m.name}>{m.name}</span>
                        <button class="mini icon" type="button" disabled={i === 0 || running} onclick={() => moveMerge(m, i - 1)} aria-label={i18n.t('merge.up', { name: m.name })} title={i18n.t('merge.up', { name: m.name })}>↑</button>
                        <button class="mini icon" type="button" disabled={i === mergeOrder.length - 1 || running} onclick={() => moveMerge(m, i + 1)} aria-label={i18n.t('merge.down', { name: m.name })} title={i18n.t('merge.down', { name: m.name })}>↓</button>
                      </li>
                    {/each}
                  </ol>
                  {#if mergeOrder.length < 2}
                    <p class="small muted">{i18n.t('merge.need_two')}</p>
                  {/if}
                  <div class="merge-actions">
                    <button class="tbtn secondary" type="button" data-merge-run onclick={runMerge} disabled={mergeOrder.length < 2 || running}>
                      <Icon name="play" size={16} />{i18n.t('merge.run', { n: mergeOrder.length })}
                    </button>
                    <button class="tbtn" type="button" onclick={stopMerge} disabled={running}>{i18n.t('merge.stop')}</button>
                  </div>
                </section>
              {/if}

              {#each g.items as job (job.id)}
                <JobCard
                  {job}
                  pdfCount={g.items.length}
                  absorbed={isAbsorbed(job, queue.jobs)}
                  mergeBusy={mergeCarrier(queue.jobs)?.status === 'running'}
                  mergeNames={job.action === 'pdf:merge' && !isAbsorbed(job, queue.jobs) ? mergeMembers(queue.jobs).map(j => j.name) : []}
                  onAction={(id) => handleAction(job, id)}
                  onAgain={(id) => { queue.again(job, id); bump(); }}
                  onOpt={(k, v) => handleOpt(job, k, v)}
                  onRun={() => runOne(job)}
                  onPassword={(password) => { void queue.unlock(job, password).then(bump); }}
                  onCancel={() => { queue.cancel(job); bump(); }}
                  onRemove={() => removeJob(job)}
                  onDownload={() => downloadOne(job)}
                />
              {/each}
            </div>
          {/each}
        {/if}
      </section>
{/snippet}

{#snippet dropzone()}
        <div
          class="zone"
          class:over={dragging}
          role="button"
          tabindex="0"
          aria-label="{i18n.t('drop.title')}. {i18n.t('drop.hint').replace('{kbd}', 'Ctrl/⌘ V')}"
          onclick={pickFiles}
          onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pickFiles(); } }}
        >
          <div class="halo"></div>
          <div class="zicon"><Icon name="upload" size={26} /></div>
          <h2>{i18n.t('drop.title')}</h2>
          <p>
            {@html i18n.t('drop.hint').replace('{kbd}', '<kbd>Ctrl/⌘ V</kbd>')}
          </p>
        </div>
{/snippet}

{#if dash || sendPage}
<div class="shell" class:open={navOpen}>
  <aside class="shell-side" id="shell-side" aria-label="FileHop">
    <a class="shell-brand" href={home}>
      <img src="/mark.svg" alt="" width="26" height="26" />
      <span class="hop-name hop-name-filehop">FileHop</span>
    </a>
    <nav class="shell-nav" aria-label="FileHop">
      <a href={home} aria-current={dash ? 'page' : undefined}><Icon name="refresh" size={18} />{i18n.t('dash.convert')}</a>
      <a href={withLang('/send')} aria-current={sendPage ? 'page' : undefined}><Icon name="upload" size={18} />{i18n.t('send.nav')}</a>
      <a href={withLang('/changelog')}><Icon name="text" size={18} />{i18n.t('footer.changelog')}</a>
    </nav>
    {#if family.length}
      <p class="shell-label">{i18n.t('footer.family')}</p>
      <nav class="shell-nav" aria-label={i18n.t('footer.family')}>
        {#each family as app (app.slug)}
          <a href={familyHref(app)} rel="noopener"><img src={app.mark} alt="" width="18" height="18" />{app.name}</a>
        {/each}
      </nav>
    {/if}
    {#if dash}
      <div class="shell-pal" role="group" aria-label={i18n.t('palette.label')}>
        <p class="shell-label">{i18n.t('palette.label')}</p>
        <div class="pal-row">
          {#each ['classic', 'mist', 'sand'] as const as v (v)}
            <button type="button" aria-pressed={palette === v} onclick={() => pickPalette(v)}><i class="sw-{v}"></i><span>{i18n.t('palette.' + v)}</span></button>
          {/each}
        </div>
      </div>
    {/if}
    <nav class="shell-side-foot" aria-label={i18n.t('footer.support')}>
      <ul>
        {#if feedbackHub}<li><a href="{feedbackHub}/help" rel="noopener">{i18n.t('footer.help')}</a></li>{/if}
        {#if feedback}<li><a href={feedback} target="_blank" rel="noopener">{i18n.t('footer.feedback')}</a></li>{/if}
        {#if feedbackHub}<li><a href="{feedbackHub}/terms" rel="noopener">{i18n.t('footer.terms')}</a></li>{/if}
        <li><a href="/#privacy">{i18n.t('footer.privacy')}</a></li>
        <li><a href={withLang('/changelog')}>{i18n.t('footer.changelog')}</a></li>
        <li><a href="https://github.com/navi-crwn/FileHop" rel="noopener">GitHub</a></li>
        {#if feedbackHub}<li><a href="{feedbackHub}/announcements" rel="noopener">{i18n.t('announce.title')}</a></li>{/if}
      </ul>
    </nav>
    {#if feedbackHub}
      <a class="ft-part" href={feedbackHub} rel="noopener">
        <img src="/hop-id-mark.png" alt="" width="20" height="20" />
        <span>{#each i18n.t('footer.part_of').split('{name}') as part, i}{#if i > 0}<b>HEL.ink</b>{/if}{part}{/each}</span>
      </a>
    {/if}
  </aside>
  {#if navOpen}<div class="shell-scrim" onclick={() => (navOpen = false)} role="presentation"></div>{/if}

  <div class="shell-body">
    <header class="topbar shell-top">
      <button class="tbtn icon shell-burger" type="button" aria-label={i18n.t('dash.menu')} aria-controls="shell-side" aria-expanded={navOpen} onclick={() => (navOpen = !navOpen)}>
        <Icon name={navOpen ? 'close' : 'menu'} size={17} />
      </button>
      {#if sendPage}<p class="shell-title">{i18n.t('send.nav')}</p>{:else}<h1 class="shell-title">{i18n.t('dash.convert')}</h1>{/if}
      <span class="spacer"></span>
      {@render tools()}
    </header>

    <main id="main" class="shell-main">
      {#if sendPage}
        {#await import('./lib/send/Send.svelte') then m}<m.default bind:this={sender} />{/await}
      {:else}
      <Announcement />
      <div class="dash-grid">
        <div class="dash-work">
          {@render dropzone()}
          {@render workspace()}
        </div>
        <div class="dash-side">
          <section class="dash-card" aria-labelledby="sendcard-h">
            <h2 id="sendcard-h">{i18n.t('dash.send_card_h')}</h2>
            <p class="acc-note">{i18n.t('dash.send_card_p')}</p>
            <a class="tbtn" href={withLang('/send')}><Icon name="upload" size={17} />{i18n.t('send.nav')}</a>
          </section>
          <section class="dash-card" aria-labelledby="acc-h">
            <h2 id="acc-h">{i18n.t('dash.account')}</h2>
            {#if account.ready && account.signedIn}
              <div class="acc-id">
                <span class="dash-avatar" aria-hidden="true">{initials(account.name, account.email)}</span>
                <div class="acc-who"><strong>{account.name || account.email}</strong>{#if account.name && account.email}<span class="small muted">{account.email}</span>{/if}</div>
              </div>
            {/if}
            <p class="acc-note"><Icon name="shield" size={16} />{i18n.t('dash.never_uploaded')}</p>
            <span class="counter"><Icon name="net" size={14} />{i18n.t('privacy.network', { n: networkCount })}</span>
            {#if account.hubUrl}<a class="tbtn" href={account.hubUrl} rel="noopener">{i18n.t('account.hop_id')}</a>{/if}
          </section>
        </div>
      </div>
      {/if}
    </main>
  </div>
</div>
{/if}

{#if !dash && !sendPage}
<div class="app">
  <header class="topbar">
    <span class="brand">
      <img src="/mark.svg" alt="" width="26" height="26" />
      <span class="hop-name hop-name-filehop">FileHop</span>
    </span>

    <span class="spacer"></span>

    <a class="tbtn topnav-send" href={withLang('/send')}><Icon name="upload" size={17} /><span class="tlabel">{i18n.t('send.nav')}</span></a>

    {@render tools()}
  </header>

  <main id="main">
    <div class="wrap">
      {#if missing}<p class="missing" role="status"><Icon name="alert" size={17} />{i18n.t('missing.body')}</p>{/if}
      <section class="hero">
        <div class="hero-copy">
          <span class="eyebrow"><i></i>{i18n.t('hero.eyebrow')}</span>
          <h1>{i18n.t('hero.h1_pre')}{#if heroBreak}<br />{:else}{' '}{/if}<em class="acc">{i18n.t('hero.h1_accent')}</em></h1>
          <p class="lead">{i18n.t('hero.lead')}</p>
          <div class="cta">
            <button class="tbtn secondary lg" type="button" onclick={pickFiles}>
              <Icon name="upload" size={17} />{i18n.t('hero.cta')}
            </button>
            <button class="tbtn ghost" type="button" onclick={() => (settingsOpen = true)}>
              <Icon name="gear" size={17} />{i18n.t('nav.settings')}
            </button>
          </div>
          <p class="proof"><Icon name="shield" size={15} />{i18n.t('hero.proof')}</p>
        </div>

        <div class="hero-side">
        <figure class="hero-art" aria-hidden="true">
          <picture><source srcset="/hop-home/home/filehop-dark.webp" media="(prefers-color-scheme: dark)"><img src="/hop-home/home/filehop-light.webp" alt="" width="200" height="200" /></picture>
          <canvas data-hop-hero="filehop"></canvas>
        </figure>
        {@render dropzone()}
        </div>
      </section>

      {#if totalCount > 0}
        <!-- the converter, right under the drop zone: the explanations of the page come after it -->
        <div class="converter" id="convert">
          {@render workspace()}
        </div>
      {/if}

      <section class="sec two-things" aria-labelledby="two-h">
        <h2 id="two-h">{i18n.t('home.two_title')}</h2>
        <div class="things">
          <article class="thing">
            <h3><Icon name="refresh" size={16} />{i18n.t('home.two_convert_h')}</h3>
            <p>{i18n.t('home.two_convert_p')}</p>
          </article>
          <article class="thing">
            <h3><Icon name="upload" size={16} />{i18n.t('home.two_send_h')}</h3>
            <p>{i18n.t('home.two_send_p')}</p>
            <ol class="thing-steps">
              <li>{i18n.t('home.two_send_s1')}</li>
              <li>{i18n.t('home.two_send_s2')}</li>
              <li>{i18n.t('home.two_send_s3')}</li>
            </ol>
            <a class="tbtn secondary" href={withLang('/send')}>{i18n.t('send.nav')}<Icon name="arrow" size={16} /></a>
          </article>
        </div>
      </section>

      <section class="sec" aria-labelledby="how-h">
        <h2 id="how-h">{i18n.t('how.title')}</h2>
        <div class="steps">
          <article class="step">
            <span class="n">01</span>
            <h3>{i18n.t('how.s1_h')}</h3>
            <p>{i18n.t('how.s1_p')}</p>
          </article>
          <article class="step">
            <span class="n">02</span>
            <h3>{i18n.t('how.s2_h')}</h3>
            <p>{i18n.t('how.s2_p')}</p>
          </article>
          <article class="step">
            <span class="n">03</span>
            <h3>{i18n.t('how.s3_h')}</h3>
            <p>{i18n.t('how.s3_p')}</p>
          </article>
        </div>
      </section>

      <section class="sec" id="features" aria-labelledby="fmt-h">
        <h2 id="fmt-h">{i18n.t('formats.title')}</h2>
        <div class="hop-bento fmts">
          <article class="fmt" data-spot data-scene><h3><Icon name="image" size={16} />{i18n.t('formats.images')}</h3><p>{i18n.t('formats.images_v')}</p><div class="sc sc-img" aria-hidden="true"><i class="a">PNG</i><i class="b">WebP</i></div></article>
          <article class="fmt" data-spot data-scene><h3><Icon name="pdf" size={16} />{i18n.t('formats.pdf')}</h3><p>{i18n.t('formats.pdf_v')}</p><div class="sc sc-pdf" aria-hidden="true"><i></i><i></i><i></i></div></article>
          <article class="fmt" data-spot data-scene><h3><Icon name="data" size={16} />{i18n.t('formats.data')}</h3><p>{i18n.t('formats.data_v')}</p><div class="sc sc-data" aria-hidden="true"><i class="a">a,b,c</i><i class="b">&#123;&#125;</i></div></article>
          <article class="fmt" data-spot data-scene><h3><Icon name="text" size={16} />{i18n.t('formats.text')}</h3><p>{i18n.t('formats.text_v')}</p><div class="sc sc-text" aria-hidden="true"><i class="a"># md</i><i class="b">H</i></div></article>
          <article class="fmt" data-spot data-scene><h3><Icon name="archive" size={16} />{i18n.t('formats.archive')}</h3><p>{i18n.t('formats.archive_v')}</p><div class="sc sc-zip" aria-hidden="true"><i class="bar"></i></div></article>
          <article class="fmt" data-spot data-scene><h3><Icon name="hash" size={16} />{i18n.t('formats.hash')}</h3><p>{i18n.t('formats.hash_v')}</p><div class="sc sc-hash" aria-hidden="true"><i>9f2c</i><i>e41a</i><i>07bd</i></div></article>
          <article class="fmt soon" data-spot data-span="6"><h3><Icon name="alert" size={16} />{i18n.t('formats.soon')}</h3><p></p></article>
        </div>
      </section>

      <section class="sec" id="privacy">
        <div class="privacy-card">
          <h2>{i18n.t('privacy.title')}</h2>
          <p>{i18n.t('privacy.body')}</p>
          {#if feedbackHub}<p id="feedbackNote">{feedbackNote[0]}<a href="{feedbackHub}/privacy" rel="noopener">{i18n.t('privacy.feedback_link')}</a>{feedbackNote[1] ?? ''}</p>{/if}
          <p>{i18n.t('privacy.kept')}</p>
          <span class="counter"><Icon name="net" size={14} />{i18n.t('privacy.network', { n: networkCount })}</span>
          <p class="small faint" style="margin-top:10px">{i18n.t('privacy.network_note')}</p>
          <button class="tbtn danger-outline" type="button" style="margin-top:14px" onclick={(e) => clearAll(e.currentTarget)}>
            <Icon name="trash" size={16} />{i18n.t('confirm.drop_ok')}
          </button>
        </div>
      </section>

      <footer class="ft">
        {#if feedbackHub}
          <a class="ft-part" href={feedbackHub} rel="noopener">
            <img src="/hop-id-mark.png" alt="" width="20" height="20" />
            <span>{#each i18n.t('footer.part_of').split('{name}') as part, i}{#if i > 0}<b>HEL.ink</b>{/if}{part}{/each}</span>
          </a>
        {/if}
        <div class="ft-grid">
          <div class="ft-col ft-brand">
            <b><img src="/mark.svg" alt="" width="20" height="20" /><span class="hop-name hop-name-filehop">FileHop</span></b>
            <p>{i18n.t('footer.note')}</p>
          </div>
          <div class="ft-col">
            <h2 class="ft-h">{i18n.t('footer.support')}</h2>
            <nav aria-label={i18n.t('footer.support')}>
              <a href={withLang('/send')}>{i18n.t('send.nav')}</a>
              <a href={withLang('/changelog')}>{i18n.t('footer.changelog')}</a>
              <a href="https://github.com/navi-crwn/FileHop" rel="noopener">{i18n.t('footer.source')}</a>
              {#if feedback}<a href={feedback} target="_blank" rel="noopener">{i18n.t('footer.feedback')}</a>{/if}
              <button class="ft-link" type="button" data-settings onclick={() => (settingsOpen = true)}>{i18n.t('nav.settings')}</button>
            </nav>
          </div>
          <div class="ft-col">
            <h2 class="ft-h">{i18n.t('footer.policies')}</h2>
            <nav aria-label={i18n.t('footer.policies')}>
              <a href="#privacy">{i18n.t('footer.privacy')}</a>
              {#if feedbackHub}<a href="{feedbackHub}/terms" rel="noopener">{i18n.t('footer.terms')}</a>{/if}
              <button class="ft-link" type="button" onclick={() => (licensesOpen = true)}>{i18n.t('footer.licenses')}</button>
            </nav>
          </div>
          {#if family.length}
            <div class="ft-col">
              <h2 class="ft-h">{i18n.t('footer.family')}</h2>
              <nav aria-label={i18n.t('footer.family')}>
                {#each family as app (app.slug)}
                  <a href={familyHref(app)} rel="noopener"><img src={app.mark} alt="" width="16" height="16" />{app.name}</a>
                {/each}
              </nav>
            </div>
          {/if}
        </div>
        <p class="ft-copy">© 2026 navi-crwn · MIT License</p>
      </footer>
    </div>
  </main>
</div>
{/if}

{#if dragging && dragCategory}
  <FormatRing
    x={dragPoint.x}
    y={dragPoint.y}
    category={dragCategory}
    ext={dragExt}
    count={dragCount}
    queuedPdfs={queue.jobs.filter(j => j.det.category === 'pdf').length}
    onPick={pickFromRing}
  />
{/if}

{#if settingsOpen}
  <SettingsDrawer
    {locale}
    onLocale={(l) => { locale = l as typeof locale; chooseLocale(locale); }}
    {maxWorkers}
    autoWorkers={hardwareSlots()}
    {batterySaver}
    {keepQueue}
    onKeep={setKeep}
    onWorkers={(n) => (maxWorkers = n)}
    onBattery={(v) => (batterySaver = v)}
    {networkCount}
    onClearAll={async (at) => { if (await clearAll(at)) settingsOpen = false; }}
    onClose={() => (settingsOpen = false)}
  />
{/if}

{#if licensesOpen}
  <dialog class="dlg-in" aria-labelledby="lic-h" tabindex="-1" use:modal={() => (licensesOpen = false)}>
    <div class="dhead" style="display:flex;justify-content:space-between;align-items:center;gap:10px">
      <h2 id="lic-h">{i18n.t('licenses.title')}</h2>
      <button class="tbtn icon ghost" type="button" onclick={() => (licensesOpen = false)} aria-label={i18n.t('licenses.close')}>
        <Icon name="close" size={17} />
      </button>
    </div>
    <p class="small muted">{i18n.t('licenses.body')}</p>
    <ul>
      <li><b>pdf.js</b> 6.5, Apache-2.0, Mozilla</li>
      <li><b>PDFium JBIG2</b> (BSD-3-Clause), <b>OpenJPEG</b> (BSD-2-Clause) and <b>qcms</b> (MIT), via pdf.js, images in PDFs</li>
      <li><b>Foxit standard PDF fonts</b> (via pdf.js), BSD-3-Clause, PDFium</li>
      <li><b>Liberation Sans</b> 2.1.5, <a href="/vendor/pdfjs/standard_fonts/LICENSE_LIBERATION" target="_blank" rel="noopener">SIL OFL 1.1</a>, Google and Red Hat</li>
      <li><b>pdf-lib</b> 1.17, MIT</li>
      <li><b>fflate</b> 0.8, MIT</li>
      <li><b>hash-wasm</b> 4, MIT</li>
      <li><b>marked</b> 18, MIT</li>
      <li><b>papaparse</b> 5, MIT</li>
      <li><b>yaml</b> 2, ISC</li>
      <li><b>libheif</b> (libheif-js 1.23), LGPL-3.0, reads HEIC</li>
      <li><b>libjxl</b> (jSquash 1.3), BSD-3-Clause and Apache-2.0, JPEG XL</li>
      <li><b>UTIF.js</b> (utif2 4.1), MIT, reads TIFF</li>
      <li><b>gifenc</b> 1.0, MIT</li>
      <li><b>read-excel-file</b> 9, MIT, reads Excel workbooks</li>
      <li><b>qrcode-generator</b> 2, MIT, draws the code on the Send page</li>
      <li><b>Svelte</b> 5, MIT</li>
      <li><b>Inter, Instrument Serif, JetBrains Mono</b>, SIL OFL 1.1</li>
    </ul>
    <p class="small faint" style="margin-top:12px">{i18n.t('licenses.no_agpl')}</p>
    <p class="small faint">{i18n.t('licenses.lgpl')}</p>
  </dialog>
{/if}

{#if toast}
  <div class="toast" role="status" aria-live="polite">{toast}</div>
{/if}
