// SPDX-License-Identifier: AGPL-3.0-or-later
// CO Web 0.161.0: pure helpers of fast chat loading - merge a delta of the events op (db.php meta/sinceUtc) into the copy
// this browser keeps, decide when the copy cannot be trusted (full read), which cached chats to drop, and where the
// rendered window of a long chat starts. No browser APIs here (node selftest: chatDelta.selftest.ts).
import type { ChatEvent } from './types';

export interface EventsMeta { count: number; maxSeq: number; syncedUtc: string }

export function parseMeta(x: unknown): EventsMeta | null {
  if (!x || typeof x !== 'object') return null;
  const m = x as Record<string, unknown>;
  if (typeof m.count !== 'number' || typeof m.maxSeq !== 'number' || typeof m.syncedUtc !== 'string') return null;
  return { count: m.count, maxSeq: m.maxSeq, syncedUtc: m.syncedUtc };
}

export const bySeq = (a: ChatEvent, b: ChatEvent) => a.sequence - b.sequence || a.eventId.localeCompare(b.eventId);

// The copy with the delta applied (a changed row replaces the old one by eventId), in chat order.
// The same list when nothing differs (the 5 s overlap of the server always repeats the newest rows).
export function mergeDelta(all: ChatEvent[], delta: ChatEvent[]): ChatEvent[] {
  if (!delta.length) return all;
  const byId = new Map<string, ChatEvent>();
  for (const e of all) byId.set(e.eventId, e);
  let changed = false;
  for (const e of delta) {
    if (typeof e?.eventId !== 'string') continue;
    const old = byId.get(e.eventId);
    if (old && JSON.stringify(old) === JSON.stringify(e)) continue;
    byId.set(e.eventId, e);
    changed = true;
  }
  return changed ? [...byId.values()].sort(bySeq) : all;
}

// The merged copy matches the database only when it has as many rows (a deleted row or a write the delta missed
// shows here) and its newest message is the database's newest.
export function deltaTrusted(merged: ChatEvent[], meta: EventsMeta): boolean {
  if (merged.length !== meta.count) return false;
  const max = merged.reduce((m, e) => Math.max(m, e.sequence), 0);
  return max === meta.maxSeq;
}

export interface CacheEntryInfo { key: string; at: number; chars: number }
export interface CacheLimits { maxEntries: number; maxChars: number; maxAgeMs: number }

// Keys to drop: older than maxAgeMs since last opened, then the least recently opened beyond maxEntries or maxChars.
export function evictions(entries: CacheEntryInfo[], lim: CacheLimits, now: number): string[] {
  const out: string[] = [];
  const keep: CacheEntryInfo[] = [];
  for (const e of [...entries].sort((a, b) => b.at - a.at)) {
    if (now - e.at > lim.maxAgeMs) out.push(e.key);
    else keep.push(e);
  }
  let chars = 0;
  keep.forEach((e, i) => {
    chars += e.chars;
    if (i >= lim.maxEntries || (i > 0 && chars > lim.maxChars)) out.push(e.key);
  });
  return out;
}

// Index of the first rendered message of a long chat: the newest `size` messages, moved back to the user message that
// starts the turn so an answer is never shown without its question.
export function windowStart(list: { type: string }[], size: number): number {
  let i = Math.max(0, list.length - size);
  while (i > 0 && list[i].type !== 'user_message') i--;
  return i;
}

// A jump to message #seq (links, agreements, quotes) first asks the open chat to render it when it is above the window.
export const REVEAL_EVENT = 'co:reveal-msg';
export function revealMessage(seq: number): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(REVEAL_EVENT, { detail: seq }));
}
