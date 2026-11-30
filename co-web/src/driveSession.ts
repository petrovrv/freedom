// SPDX-License-Identifier: AGPL-3.0-or-later
// 0.154.0: Drive work that was started for one Google account must not touch the caches of the next one. Every asynchronous
// operation takes a guard at its start and calls it after each await and before it writes to a cache, retries or resets
// (SessionChanged ends it quietly). Also: which Drive errors mean "this remembered id is stale" - and which only mean "not now".

export class SessionChanged extends Error {
  constructor() { super('The Google account changed while this was running.'); }
}

/** The account generation: it goes up whenever the signed-in account (or nobody) differs from the one seen before. */
export class SessionTracker {
  acct = '';
  gen = 0;
  private readonly read: () => string;
  constructor(read: () => string) { this.read = read; }
  /** True when the account changed since the last call. */
  sync(): boolean {
    const now = this.read();
    if (now === this.acct) return false;
    this.acct = now;
    this.gen++;
    return true;
  }
  guard(): () => void {
    this.sync();
    const g = this.gen;
    return () => { this.sync(); if (g !== this.gen) throw new SessionChanged(); };
  }
}

/** A remembered id is stale only when Drive says "not found" (or a permission refusal that is not a rate or quota limit);
 * a network failure, a 5xx, a limit or an expired token says nothing about the id and the cache stays. */
export function isStaleError(e: unknown): boolean {
  const x = e as { status?: unknown; message?: unknown } | null;
  if (!x || typeof x.status !== 'number') return false;
  if (x.status === 404) return true;
  return x.status === 403 && !/rate|quota|limit/i.test(String(x.message ?? ''));
}
