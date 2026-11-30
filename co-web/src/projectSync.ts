// SPDX-License-Identifier: AGPL-3.0-or-later
// 0.154.0: the project list is read twice at start (the database alone, then the Drive listing) and again every minute. A slow
// answer must not wipe what the person did meanwhile (rename, archive, create), nor an older request beat a newer one.
import type { Project } from './types.ts';

export interface Ticket { seq: number; gen: number }

/** A reply is used only when it belongs to the newest request and no edit of the list happened while it was on its way. */
export function replyCurrent(t: Ticket, now: Ticket): boolean {
  return t.seq === now.seq && t.gen === now.gen;
}

/** Applies a result that was asked for under a guard (an account session) only if the guard still holds; true when applied. */
export function applyIfCurrent<T>(chk: () => void, value: T | null, apply: (v: T) => void): boolean {
  try { chk(); } catch { return false; }
  if (value === null) return false;
  apply(value);
  return true;
}

/** The list the person sees may hold a newer revision of a project than a reply that began earlier: the newer one stays. */
export function keepNewer(reply: Project[], shown: Project[] | null): Project[] {
  if (!shown) return reply;
  const mine = new Map(shown.map((p) => [p.projectId, p] as const));
  return reply.map((p) => {
    const s = mine.get(p.projectId);
    return s && s.folderId === p.folderId && (s.updatedUtc || '') > (p.updatedUtc || '') ? s : p;
  });
}
