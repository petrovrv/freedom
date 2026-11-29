// SPDX-License-Identifier: AGPL-3.0-or-later
// F16b-3 (SPEC §3.4a п. 1.3c, 9a): the visiting-card chip of an aiwb:// address in message text and in the Explorer.
// Pure parts: finding bare addresses in text, what a chip shows for the card the server returned (obj_get decides the level:
// the chip shows what came, nothing more), and the page cache that asks the server once per address with a few requests
// at a time.

import { normalizeAddr } from './objAddr.ts';

/** The card as obj_get returns it (objstore-lib.php co_obj_describe); only what the chip and the card view use. */
export interface ObjCardData {
  addr: string;
  kind: string;
  fn: string;
  status: 'live' | 'tombstone' | 'closed';
  level: number;
  note?: string;
  place?: { addr: string; kind: string; fn: string; status: string };
  abstract?: { text: string; by?: string; state?: string; tainted?: boolean; stale?: boolean }[];
  born?: string | null;
  died?: string | null;
  reason?: string | null;
  redirect_to?: { addr: string; kind: string; fn: string; status: string };
}

export interface ChipView {
  cls: 'live' | 'closed' | 'stone' | 'neutral' | 'loading';
  icon: string;
  label: string;
  /** hover text: always the address the author wrote */
  title: string;
}

// A bare address: up to a space, a quote, an angle bracket or a bracket; trailing sentence punctuation is not part of it
const BARE = /aiwb:\/\/[^\s<>"'`()[\]{}]+/gi;
const TRAIL = /[.,;:!?]+$/;
const MAX_CHIPS = 50;

export interface TextPart { text: string; addr?: string }

/** Splits text into plain parts and valid addresses (at most MAX_CHIPS; the rest stays text). */
export function splitAddrs(text: string): TextPart[] {
  const out: TextPart[] = [];
  let last = 0;
  let n = 0;
  for (const m of text.matchAll(BARE)) {
    if (n >= MAX_CHIPS) break;
    const raw = m[0].replace(TRAIL, '');
    try { normalizeAddr(raw); } catch { continue; }
    const at = m.index ?? 0;
    if (at > last) out.push({ text: text.slice(last, at) });
    out.push({ text: raw, addr: raw });
    last = at + raw.length;
    n++;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out.length ? out : [{ text }];
}

export function cardIcon(kind: string): string {
  return kind === 'chat' || kind === 'message' ? '💬' : kind === 'project' ? '📁' : '📇';
}

export const ICON_CLOSED = '🔒';
export const ICON_STONE = '🪦';
export const ICON_NEUTRAL = '◻';

/** '#26 · title' (the fn of a message card) → the number part */
function msgNo(fn: string): string {
  const m = /^(#\d+)/.exec(fn);
  return m ? m[1] : fn;
}

/**
 * What the chip shows. `card` undefined = still loading; null = level 0 or no such address (one neutral plate: no name,
 * type or place - SPEC §3.4a п. 1.3c). `written` is the text the author wrote (title of the chip).
 */
export function chipView(written: string, card: ObjCardData | null | undefined): ChipView {
  if (card === undefined) return { cls: 'loading', icon: ICON_NEUTRAL, label: 'object', title: written };
  if (card === null) return { cls: 'neutral', icon: ICON_NEUTRAL, label: 'object', title: written };
  if (card.status === 'closed') return { cls: 'closed', icon: ICON_CLOSED, label: card.fn, title: written };
  if (card.status === 'tombstone') return { cls: 'stone', icon: ICON_STONE, label: card.fn, title: written };
  const place = card.place?.fn;
  // a message: the chat it is in, then its number ("💬 Chat title › #26"); a chat: its project
  const label = card.kind === 'message' && place ? `${place} › ${msgNo(card.fn)}` : place ? `${card.fn} › ${place}` : card.fn;
  return { cls: 'live', icon: cardIcon(card.kind), label, title: written };
}

/** May a click open the object itself (live, full access)? Otherwise it shows the card within the reader's level. */
export function canOpen(card: ObjCardData | null | undefined): boolean {
  return !!card && card.status === 'live' && card.level >= 4;
}

/** Cache key of an address: its normalized form (the same object written two ways is one request). */
export function cacheKey(addr: string): string {
  try { return normalizeAddr(addr); } catch { return addr; }
}

export type Fetcher = (addr: string) => Promise<ObjCardData | null>;

/**
 * Page cache of cards: one request per address (concurrent askers share it), at most `limit` requests in flight, results
 * kept for `ttlMs`. The fetcher answers null for level 0 and for a missing address alike.
 */
export class CardCache {
  private done = new Map<string, { card: ObjCardData | null; at: number }>();
  private pending = new Map<string, Promise<ObjCardData | null>>();
  private waiting: (() => void)[] = [];
  private running = 0;
  private subs = new Set<() => void>();
  private fetcher: Fetcher;
  private limit: number;
  private ttlMs: number;
  private now: () => number;
  constructor(fetcher: Fetcher, limit = 4, ttlMs = 60_000, now: () => number = Date.now) {
    this.fetcher = fetcher;
    this.limit = limit;
    this.ttlMs = ttlMs;
    this.now = now;
  }

  /** The cached card: undefined = not known yet (or expired), null = no card. */
  peek(addr: string): ObjCardData | null | undefined {
    const e = this.done.get(cacheKey(addr));
    return e && this.now() - e.at < this.ttlMs ? e.card : undefined;
  }

  get(addr: string): Promise<ObjCardData | null> {
    const key = cacheKey(addr);
    const hit = this.peek(addr);
    if (hit !== undefined) return Promise.resolve(hit);
    const p = this.pending.get(key);
    if (p) return p;
    const q = this.slot().then(async () => {
      try {
        const card = await this.fetcher(addr);
        this.done.set(key, { card, at: this.now() });
        return card;
      } catch {
        this.done.set(key, { card: null, at: this.now() });
        return null;
      } finally {
        this.running--;
        this.pending.delete(key);
        this.waiting.shift()?.();
        this.subs.forEach((f) => f());
      }
    });
    this.pending.set(key, q);
    return q;
  }

  subscribe(f: () => void): () => void {
    this.subs.add(f);
    return () => { this.subs.delete(f); };
  }

  private slot(): Promise<void> {
    if (this.running < this.limit) { this.running++; return Promise.resolve(); }
    return new Promise((res) => this.waiting.push(() => { this.running++; res(); }));
  }
}
