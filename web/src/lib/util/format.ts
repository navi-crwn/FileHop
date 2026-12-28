import { i18n } from '../i18n/index.svelte';

export function fmtSize(bytes: number): string {
  const b = i18n.t('size.b');
  if (!Number.isFinite(bytes) || bytes < 0) return `0 ${b}`;
  if (bytes < 1024) return `${bytes} ${b}`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} ${i18n.t('size.kb')}`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} ${i18n.t('size.mb')}`;
  const gb = mb / 1024;
  return `${gb < 10 ? gb.toFixed(2) : gb.toFixed(1)} ${i18n.t('size.gb')}`;
}

/** A size limit, rounded down so a file of exactly this size still works. */
export function fmtLimit(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${fmtNum(Math.floor((mb / 1024) * 10) / 10, i18n.locale)} ${i18n.t('size.gb')}`;
  return `${mb >= 100 ? Math.floor(mb / 10) * 10 : Math.floor(mb)} ${i18n.t('size.mb')}`;
}

export function fmtPct(v: number): string {
  return `${Math.round(Math.abs(v) * 100)}%`;
}

export function fmtNum(n: number, locale: string): string {
  try {
    return new Intl.NumberFormat(locale).format(n);
  } catch {
    return String(n);
  }
}

export function safeFileName(name: string): string {
  // keep the extension, strip what file systems dislike
  const clean = name
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  const ext = /\.[^. ]{1,10}$/.exec(clean)?.[0] ?? '';
  return clean.length > 180 ? clean.slice(0, 180 - ext.length) + ext : clean || 'file';
}

/** A name that is not in `used` yet, and adds it: a.json, a-1.json, a-2.json. Capitals make no difference on Windows and macOS. */
export function freeName(name: string, used: Set<string>): string {
  const dot = name.lastIndexOf('.') > 0 ? name.lastIndexOf('.') : name.length;
  let free = name;
  for (let i = 1; used.has(free.toLowerCase()); i++) free = `${name.slice(0, dot)}-${i}${name.slice(dot)}`;
  used.add(free.toLowerCase());
  return free;
}

export function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeFileName(name);
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  // give the browser a moment to start the write before revoking
  setTimeout(() => URL.revokeObjectURL(url), 20_000);
}
