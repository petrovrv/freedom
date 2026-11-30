// SPDX-License-Identifier: AGPL-3.0-or-later
// 10f (CO Web 0.150.0): the page's side of a tap on a push (public/push-open.js is the service worker's). The worker writes
// the target of the tap into the Cache storage; the page takes it when it starts, comes to the front or hears the message,
// then goes there in place and tells the shell to close what lies over the page (All, Recent, a panel, the drawer).
const CACHE = 'co-pending-open';
const KEY = '/__co_open';
const TTL_MS = 2 * 60 * 1000;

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

/** Take (read and delete) the pending target of a tap; '' when there is none or it is old. */
export async function takePending(now = Date.now()): Promise<string> {
  try {
    if (typeof caches === 'undefined') return '';
    const c = await caches.open(CACHE);
    const hit = await c.match(KEY);
    if (!hit) return '';
    await c.delete(KEY);
    return freshPath(await hit.json(), now);
  } catch {
    return '';
  }
}
