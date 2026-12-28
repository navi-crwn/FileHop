/* Who is signed in, if anyone. The converter never needs this: a guest has the
   whole app. It only decides what the account control in the topbar shows.

   The Go server answers /api/v1/me; the static dev servers (vite, tools/serve.mjs)
   answer with the HTML shell instead, which is read as "sign-in not set up" and
   hides the control, so the standalone build keeps working unchanged. */

import { parseAnnouncements, type Announcement } from './announcements';
import { parseFamily } from './feedback';

export interface Account {
  ready: boolean;
  sso: boolean;
  signedIn: boolean;
  stale: boolean;
  name: string;
  email: string;
  hubUrl: string;
  /** the running release, for the Feedback link (the form asks which version the person used) */
  version: string;
  logoutUrl: string;
  /** "Save to PixelHop" is available: PixelHop's address and the largest file it takes; null when off */
  pixelhop: { url: string; max: number } | null;
  /** the family notices the hub has live for this app (a member only); empty means no card */
  announcements: Announcement[];
  /** the HOP apps this installation's hub lists, at the addresses it gives (empty without a hub) */
  family: { slug: string; url: string }[];
}

export const account: Account = $state({
  ready: false,
  sso: false,
  signedIn: false,
  stale: false,
  name: '',
  email: '',
  hubUrl: '',
  version: '',
  logoutUrl: '',
  pixelhop: null,
  announcements: [],
  family: []
});

/** What the server said: a member, a guest, or nothing that settles it (no answer, or a session the hub cannot vouch
    for just now, `stale`). Only "guest" means signed out. */
export type Who = 'member' | 'guest' | 'unknown';

/** Tells one account from another in this browser, without writing the address down: what is kept with a file that was
    added while signed in (cyrb53; crypto.subtle is missing on plain http). */
export function accountMark(email: string): string {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (const ch of email.trim().toLowerCase()) {
    const c = ch.codePointAt(0)!;
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return 'a' + (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/** `again`: asked before on this page. An answer that settles nothing then leaves everything as it is. */
export async function loadAccount(again = false): Promise<Who> {
  try {
    const res = await fetch('/api/v1/me', { headers: { accept: 'application/json' }, credentials: 'same-origin' });
    if (!res.ok || !(res.headers.get('content-type') ?? '').includes('application/json')) return 'unknown';
    const me = await res.json();
    if (again && me.stale === true) return 'unknown';
    account.sso = me.sso === true;
    account.signedIn = me.signed_in === true;
    account.stale = me.stale === true;
    account.name = typeof me.name === 'string' ? me.name : '';
    account.email = typeof me.email === 'string' ? me.email : '';
    account.hubUrl = typeof me.hub_url === 'string' ? me.hub_url : '';
    account.version = typeof me.version === 'string' ? me.version : '';
    account.logoutUrl = typeof me.logout_url === 'string' ? me.logout_url : '';
    account.announcements = account.signedIn ? parseAnnouncements(me.announcements) : [];
    account.family = parseFamily(me.family);
    const px = me.pixelhop;
    account.pixelhop = account.signedIn && px && typeof px.url === 'string' && typeof px.max === 'number' ? { url: px.url, max: px.max } : null;
    return account.signedIn ? 'member' : account.sso && !account.stale ? 'guest' : 'unknown';
  } catch {
    return 'unknown'; // offline or no server: the page works as for a guest
  } finally {
    account.ready = true;
  }
}

/** Two letters for the avatar circle; no remote picture (COEP would block it anyway). */
export function initials(name: string, email: string): string {
  const src = (name || email.split('@')[0] || '?').trim();
  const parts = src.split(/[\s._-]+/).filter(Boolean);
  const letters = parts.length > 1 ? parts[0][0] + parts[1][0] : src.slice(0, 2);
  return letters.toUpperCase();
}

/** The sign-in error code the server put in ?auth=, removed from the address bar once read. */
export function takeAuthError(): string | null {
  const url = new URL(location.href);
  const code = url.searchParams.get('auth');
  if (!code) return null;
  url.searchParams.delete('auth');
  history.replaceState(null, '', url.pathname + url.search + url.hash);
  return ['expired', 'invalid', 'suspended', 'failed', 'cookies', 'hub'].includes(code) ? code : 'failed';
}

/** True when this page load is the return from the hub (?_rc=1); the mark is removed from the address bar. */
export function takeRecheckMark(): boolean {
  const url = new URL(location.href);
  if (!url.searchParams.has('_rc')) return false;
  url.searchParams.delete('_rc');
  history.replaceState(null, '', url.pathname + url.search + url.hash);
  return true;
}

/** One quiet trip through the hub for a session it has not vouched for lately (page load only, never repeated). */
export function recheckQuietly(next: string): void {
  location.replace('/auth/sso?prompt=none&next=' + encodeURIComponent(next));
}
