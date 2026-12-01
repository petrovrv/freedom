// SPDX-License-Identifier: AGPL-3.0-or-later
// 10f (CO Web 0.150.0): the page's side of a tap on a push (public/push-open.js is the service worker's). The worker writes
// the target of the tap into the Cache storage; the page takes it when it starts, comes to the front or hears the message,
// then goes there in place and tells the shell to close what lies over the page (All, Recent, a panel, the drawer).
const CACHE = 'co-pending-open';
const KEY_PREFIX = '/__co_open/';   // one key per intent (= public/push-open.js)
const LEGACY_KEY = '/__co_open';
const DIAG_KEY = '/__co_open_diag';
const TTL_MS = 90 * 1000;   // = public/push-open.js

/** Router state of a redirect the shell makes by itself (not the person): it does not cancel a pending push target. */
export const CO_AUTO = { coAuto: true } as const;

/** The event the shell listens to: something was opened from outside (a push), close the overlays. */
export const PUSH_OPEN_EVENT = 'co-push-open';

/** A path of this origin: one leading "/", no "//", no backslash, no control characters, at most 1000 characters. */
export function safePath(p: unknown): string {
  if (typeof p !== 'string' || p.length === 0 || p.length > 1000) return '';
  if (p[0] !== '/' || p[1] === '/' || p.includes('\\') || /[\u0000-\u001f\u007f]/.test(p)) return '';
  return p;
}

/** The record's path when it is fresh and valid, else ''. */
export function freshPath(rec: unknown, now: number): string {
  const r = rec as { path?: unknown; t?: unknown } | null;
  if (!r || typeof r !== 'object' || typeof r.t !== 'number') return '';
  if (now - r.t > TTL_MS || r.t - now > 60 * 1000) return '';
  return safePath(r.path);
}

/** The environment a path of the shell belongs to (/e/<env>/...), '' for any other path. */
export function envOfPath(p: string): string {
  const m = /^\/e\/([^/?#]+)/.exec(p);
  if (!m) return '';
  try { return decodeURIComponent(m[1]); } catch { return m[1]; }
}

/** A pending target of a tap: the record of the worker or the message it sent. `t` is the time of the tap and never restarts. `env` is '' for a push made before the environment travelled with it (legacy). */
export interface Intent { id: string; path: string; t: number; env: string }

const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

/** The worker's record or message as an Intent; null when it is malformed or has no usable id. */
export function toIntent(raw: unknown): Intent | null {
  const r = raw as { id?: unknown; path?: unknown; t?: unknown; env?: unknown } | null;
  if (!r || typeof r !== 'object') return null;
  if (typeof r.id !== 'string' || !ID_RE.test(r.id) || typeof r.t !== 'number' || (r.env !== undefined && typeof r.env !== 'string')) return null;
  const path = safePath(r.path);
  return path ? { id: r.id, path, t: r.t, env: (r.env as string | undefined) ?? '' } : null;
}

/**
 * A message of an old worker has no id and no time: a legacy intent at the time of receipt. A repeat of the same path within 10 s of
 * the first one is that same intent (the same id and time, nothing renewed), so what was handled once stays handled.
 */
export function fromMessage(raw: unknown, now: number, recent: Map<string, Intent>): Intent | null {
  const full = toIntent(raw);
  if (full) return full;
  const r = raw as { id?: unknown; path?: unknown } | null;
  if (!r || typeof r !== 'object' || r.id !== undefined) return null;
  const path = safePath(r.path);
  if (!path) return null;
  const first = recent.get(path);
  if (first && now - first.t < 10_000) return first;
  const i: Intent = { id: `legacy-${now.toString(36)}-${recent.size}`, path, t: now, env: '' };
  recent.set(path, i);
  return i;
}

/** The part of Storage the intent bookkeeping needs (sessionStorage in the page, a map in the selftest). */
export interface Store { getItem(k: string): string | null; setItem(k: string, v: string): void }
const SEEN_KEY = 'co-push-seen';
const CANCEL_KEY = 'co-push-cancel';
const SEEN_MAX = 20;

function sessionStore(): Store | null {
  try { return typeof sessionStorage === 'undefined' ? null : sessionStorage; } catch { return null; }
}

/** Ids of intents that were applied or dropped (a small list, per tab session). */
export function seenIds(store: Store | null = sessionStore()): string[] {
  try {
    const v = JSON.parse(store?.getItem(SEEN_KEY) || '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch { return []; }
}
export function markSeen(id: string, store: Store | null = sessionStore()): void {
  try { store?.setItem(SEEN_KEY, JSON.stringify([...seenIds(store).filter((x) => x !== id), id].slice(-SEEN_MAX))); } catch { /* no storage */ }
}

/** Taps made at or before this time are cancelled (the person went somewhere on their own, signed out, or changed account). */
export function cancelledAt(store: Store | null = sessionStore()): number {
  const n = Number(store?.getItem(CANCEL_KEY));
  return Number.isFinite(n) ? n : 0;
}
export function cancelUntil(now: number, store: Store | null = sessionStore()): void {
  try { store?.setItem(CANCEL_KEY, String(Math.max(now, cancelledAt(store)))); } catch { /* no storage */ }
}

/** The intent is handled: its id is remembered and no tap made at or before its time may be applied after it (A then B: B wins, A never replays). */
export function markHandled(i: Intent, store: Store | null = sessionStore()): void {
  markSeen(i.id, store);
  try { store?.setItem(CANCEL_KEY, String(Math.max(i.t, cancelledAt(store)))); } catch { /* no storage */ }
}

/** The intent a worker put into the query of its neutral entry (`?push=<id>&to=<path>&env=<env>&t=<time>`) when it could not store the record; null when there is none or it is malformed. */
export function urlIntent(search: string): Intent | null {
  const q = new URLSearchParams(search);
  const id = q.get('push'); const to = q.get('to'); const t = q.get('t');
  if (!id || !to || !t || !/^\d{1,16}$/.test(t)) return null;
  return toIntent({ id, path: to, t: Number(t), env: q.get('env') ?? '' });
}

/** The query without the intent's parameters (keeps the others). */
export function stripPushParams(search: string): string {
  const q = new URLSearchParams(search);
  for (const k of ['push', 'to', 'env', 't']) q.delete(k);
  const r = q.toString();
  return r ? `?${r}` : '';
}

/** Keep an intent that came in the url as a record, so that it survives a sign-in that reloads the page; false when it could not be kept. */
export async function storePending(i: Intent): Promise<boolean> {
  try {
    if (typeof caches === 'undefined') return false;
    await (await caches.open(CACHE)).put(KEY_PREFIX + i.id, new Response(JSON.stringify(i), { headers: { 'Content-Type': 'application/json' } }));
    return true;
  } catch {
    return false;
  }
}

const URL_KEY = 'co-push-url';

/** The fallback of storePending: the url intent in sessionStorage (it survives an OAuth return to "/" in the same tab); false when that fails too. */
export function saveUrlIntent(i: Intent, store: Store | null = sessionStore()): boolean {
  try {
    if (!store) return false;
    store.setItem(URL_KEY, JSON.stringify(i));
    return true;
  } catch {
    return false;
  }
}

/** The url intent kept in sessionStorage while it is fresh (a stale or malformed one is emptied). */
export function loadUrlIntent(now = Date.now(), store: Store | null = sessionStore()): Intent | null {
  try {
    const raw = store?.getItem(URL_KEY);
    if (!raw) return null;
    const i = toIntent(JSON.parse(raw));
    if (i && freshPath(i, now)) return i;
    store?.setItem(URL_KEY, '');
  } catch { /* nothing kept */ }
  return null;
}

/** Forget the kept url intent when it is the one with this id (applied, expired, refused or cancelled). */
export function clearUrlIntent(id: string, store: Store | null = sessionStore()): void {
  try {
    const raw = store?.getItem(URL_KEY);
    if (raw && toIntent(JSON.parse(raw))?.id === id) store?.setItem(URL_KEY, '');
  } catch { /* nothing to clear */ }
}

/**
 * What to do with an intent that is to be applied: 'rejected' (not for this account) is neither remembered as handled nor deleted, so the
 * worker, which waits for the record to disappear, still takes its fallback; it is judged once per id (`envRejected`), a repeat gives the
 * same answer without a new judgement. `consume`: the id is remembered, the watermark raised and the record deleted.
 */
export function decideIntent(i: Intent, now: number, homeEnv: string, envRejected: Set<string>, store: Store | null = sessionStore()): { outcome: 'applied' | 'dup' | 'dropped' | 'rejected'; consume: boolean; verdict: Verdict } {
  if (envRejected.has(i.id)) return { outcome: 'rejected', consume: false, verdict: 'env' };
  const v = intentVerdict(i, now, homeEnv, store);
  if (v === 'seen') return { outcome: 'dup', consume: false, verdict: v };
  if (v === 'env') { envRejected.add(i.id); return { outcome: 'rejected', consume: false, verdict: v }; }
  return { outcome: v === 'ok' ? 'applied' : 'dropped', consume: true, verdict: v };
}

export type Verdict = 'ok' | 'env' | 'stale' | 'cancelled' | 'seen';

/**
 * May the intent be applied now? 'env' = it is not for the signed-in account (the worker took `env` from the push itself, whatever the
 * url looks like: a module page /x/... has no environment in it; a path that names another environment is refused too; a legacy intent
 * without `env` is accepted only for a path /e/<env>/... of the signed-in environment, never for /x/... or others); 'stale' = older than
 * 90 s from the tap; 'cancelled' / 'seen' = the person went elsewhere / it was applied before.
 */
export function intentVerdict(i: Intent, now: number, homeEnv: string, store: Store | null = sessionStore()): Verdict {
  if (!homeEnv) return 'env';
  const pe = envOfPath(i.path);
  if (i.env === '' ? pe !== homeEnv : (i.env !== homeEnv || (pe !== '' && pe !== homeEnv))) return 'env';
  if (!freshPath(i, now)) return 'stale';
  if (i.t <= cancelledAt(store)) return 'cancelled';
  if (seenIds(store).includes(i.id)) return 'seen';
  return 'ok';
}

/** The intent's path when it may be applied now, else ''. */
export function usableIntent(i: Intent | null, now: number, homeEnv: string, store: Store | null = sessionStore()): string {
  return i && intentVerdict(i, now, homeEnv, store) === 'ok' ? i.path : '';
}

async function intentKeys(c: Cache): Promise<Request[]> {
  return (await c.keys()).filter((r) => { try { return new URL(r.url).pathname.startsWith(KEY_PREFIX); } catch { return false; } });
}

/**
 * Read (not delete) the pending target of a tap: it must survive a sign-in that reloads the page. Each tap has its own key, so the
 * newest unexpired one is returned and a stale or malformed one is deleted by its own key (a newer tap is never touched).
 */
export async function peekPending(now = Date.now(), store: Store | null = sessionStore()): Promise<Intent | null> {
  try {
    if (typeof caches === 'undefined') return null;
    const c = await caches.open(CACHE);
    await c.delete(LEGACY_KEY);   // the single key of 0.150-0.153: nothing writes it any more
    const mark = cancelledAt(store);
    let best: Intent | null = null;
    for (const req of await intentKeys(c)) {
      let i: Intent | null = null;
      try { const hit = await c.match(req); i = hit ? toIntent(await hit.json()) : null; } catch { i = null; }
      // expired, malformed, or superseded / cancelled (made before the watermark): deleted by its own key
      if (!i || !freshPath(i, now) || i.t <= mark) { await c.delete(req); continue; }
      if (!best || i.t > best.t) best = i;
    }
    return best;
  } catch {
    return null;
  }
}

/** Delete the record of the handled intent (its own key only); with no id every record (sign-out, cancel) and, with `diag`, the worker's diagnostics. */
export async function clearPending(id: string | null = null, diag = false): Promise<void> {
  try {
    if (typeof caches === 'undefined') return;
    const c = await caches.open(CACHE);
    if (id !== null) { if (ID_RE.test(id)) await c.delete(KEY_PREFIX + id); }
    else for (const req of await intentKeys(c)) await c.delete(req);
    if (diag) await c.delete(DIAG_KEY);
  } catch { /* nothing to clear */ }
}

/** K7b: which branch of the worker's notificationclick ran ({branch, t}, no path), for the console line of a test on a phone; none after the record's lifetime. */
export async function readDiag(now = Date.now()): Promise<unknown> {
  try {
    if (typeof caches === 'undefined') return null;
    const c = await caches.open(CACHE);
    const hit = await c.match(DIAG_KEY);
    if (!hit) return null;
    const d = await hit.json() as { branch?: unknown; t?: unknown };
    if (typeof d.t !== 'number' || now - d.t > TTL_MS || d.t - now > 60 * 1000) { await c.delete(DIAG_KEY); return null; }
    return { branch: d.branch, t: d.t };
  } catch {
    return null;
  }
}

/** What the page did with a tap, as the site's log line needs it (tokens only: no path, no chat id; push.php op open_diag whitelists them). */
export interface OpenReport { why: string; outcome: 'applied' | 'dup' | 'dropped' | 'rejected' | 'held'; verdict: Verdict | 'gen' | ''; wbranch?: string; pwa: boolean; v: string }

const reported = new Set<string>();

/** 0.157.1: tell the site what the page did with a tap (once per intent and outcome), so that a test on a phone is visible to the agent. Fire and forget; nothing when signed out (no session: the site answers 403, which is ignored). */
export function reportOpen(id: string, r: OpenReport): void {
  try {
    const key = id + ':' + r.outcome;
    if (reported.has(key) || typeof fetch === 'undefined') return;
    reported.add(key);
    void fetch('/agent/push.php', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CO-Auth': '1' },
      credentials: 'same-origin',
      keepalive: true,
      body: JSON.stringify({ op: 'open_diag', side: 'page', v: r.v, why: r.why, outcome: r.outcome, verdict: r.verdict, wbranch: r.wbranch ?? '', pwa: r.pwa ? '1' : '0' }),
    }).catch(() => undefined);
  } catch { /* diagnostics only */ }
}

/** The branch of the worker's last tap ("focus:message-ok") as one token, '' when none. */
export async function workerBranch(): Promise<string> {
  const d = await readDiag() as { branch?: unknown } | null;
  return typeof d?.branch === 'string' && /^[A-Za-z0-9:_-]{1,40}$/.test(d.branch) ? d.branch : '';
}
