// SPDX-License-Identifier: AGPL-3.0-or-later
// F16b-3 (SPEC §3.4a п. 1.3c, 9a): the visiting-card chip of an aiwb:// address in message text and in the Explorer.
// Pure parts: finding bare addresses in text, what a chip shows for the card the server returned (obj_get decides the level:
// the chip shows what came, nothing more), and the page cache that asks the server once per address with a few requests
// at a time.

import { normalizeAddr } from './objAddr.ts';
import { kindView, uiLang, type ObjTypes } from './objTypes.ts';

/** The card as obj_get returns it (objstore-lib.php co_obj_describe); only what the chip and the card view use. */
export interface ObjCardData {
  addr: string;
  kind: string;
  fn: string;
  status: 'live' | 'tombstone' | 'closed' | 'remote';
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

// A bare address runs to a space, a backtick or an angle bracket. Trailing sentence and closing punctuation (. , ; : ! ? ) ] }
// ' " *) is not part of it - our addresses encode every one of these but '.', and a segment never ends in '.' (an id that
// does must write it %2E). What is left must be written as the address grammar has it (unreserved characters, %XX, / @ #):
// an address with any other character inside (a bracket, a quote, '+'…) is no chip at all, never a shorter address cut off
// at that character, so the chip can not show another object than the one written.
const BARE = /aiwb:\/\/[^\s<>`]+/gi;
const TRAIL = /[.,;:!?)\]}'"*]+$/;
const GRAMMAR = /^aiwb:\/\/[A-Za-z0-9\-._~%/@#]+$/;
const MAX_CHIPS = 50;

export interface TextPart { text: string; addr?: string }

// `inline` and ```fenced``` code (an unclosed fence runs to the end): no chips there
const CODE = /```[\s\S]*?(?:```|$)|`[^`\n]*`/g;

/** Splits text into plain parts and valid addresses (at most MAX_CHIPS; the rest stays text). Code spans are left alone. */
export function splitAddrs(text: string): TextPart[] {
  const out: TextPart[] = [];
  let last = 0;
  let n = 0;
  const code = [...text.matchAll(CODE)].map((m) => [m.index ?? 0, (m.index ?? 0) + m[0].length]);
  for (const m of text.matchAll(BARE)) {
    if (n >= MAX_CHIPS) break;
    const at = m.index ?? 0;
    if (code.some(([a, b]) => at >= a && at < b)) continue;
    const raw = m[0].replace(TRAIL, '');
    if (!GRAMMAR.test(raw)) continue;
    try { normalizeAddr(raw); } catch { continue; }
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
 * type or place - SPEC §3.4a п. 1.3c). `written` is the text the author wrote (title of the chip). `types` (F16b-5): the
 * icon a module declared for its kind, when the card is of a module.
 */
export function chipView(written: string, card: ObjCardData | null | undefined, types?: ObjTypes | null): ChipView {
  if (card === undefined) return { cls: 'loading', icon: ICON_NEUTRAL, label: 'object', title: written };
  if (card === null) return { cls: 'neutral', icon: ICON_NEUTRAL, label: 'object', title: written };
  if (card.status === 'remote') return { cls: 'neutral', icon: ICON_NEUTRAL, label: 'объект другой установки', title: written };
  if (card.status === 'closed') return { cls: 'closed', icon: ICON_CLOSED, label: card.fn, title: written };
  if (card.status === 'tombstone') return { cls: 'stone', icon: ICON_STONE, label: card.fn, title: written };
  const place = card.place?.fn;
  // a message: the chat it is in, then its number ("💬 Chat title › #26"); a chat: its project
  const label = card.kind === 'message' && place ? `${place} › ${msgNo(card.fn)}` : place ? `${card.fn} › ${place}` : card.fn;
  return { cls: 'live', icon: kindView(card.addr, types, uiLang()).icon ?? cardIcon(card.kind), label, title: written };
}

/** May a click open the object itself (live, full access)? Otherwise it shows the card within the reader's level. */
export function canOpen(card: ObjCardData | null | undefined): boolean {
  return !!card && card.status === 'live' && card.level >= 4;
}

/** Cache key of an address: its normalized form (the same object written two ways is one request). */
export function cacheKey(addr: string): string {
  try { return normalizeAddr(addr); } catch { return addr; }
}

/** The message a [[card aiwb://…]] stands in: the server takes it as the reader's lawful path to the plate (SPEC §3.4a п. 9a.2) */
export interface CardVia { chatId: string; seq: number }

/** Cache key of a card request: the address and the message it was asked through (the answer can differ by it). */
export function requestKey(addr: string, via?: CardVia): string {
  return cacheKey(addr) + (via ? ` via ${via.chatId}/${via.seq}` : '');
}

/** How long a failed request is held before the address is asked again. */
export const RETRY_MS = 5_000;
/** Back-off of a card that keeps failing: 5, 10, 20, 40, then 60 s (an outage or a 429 is not hammered). */
export const retryAfter = (fails: number): number => Math.min(60_000, RETRY_MS * 2 ** Math.max(0, fails - 1));

export type Fetcher = (addr: string, via?: CardVia) => Promise<ObjCardData | null>;

/**
 * Page cache of cards: one request per address (concurrent askers share it), at most `limit` requests in flight, results
 * kept for `ttlMs`. The fetcher answers null for level 0 and for a missing address alike.
 */
export class CardCache {
  private done = new Map<string, { card: ObjCardData | null; at: number; failed?: boolean; fails?: number }>();
  private pending = new Map<string, Promise<ObjCardData | null>>();
  private waiting: (() => void)[] = [];
  private running = 0;
  private subs = new Set<() => void>();
  private fetcher: Fetcher;
  private limit: number;
  private ttlMs: number;
  private now: () => number;
  private epoch = 0;
  /** goes up on clear() (another account): what was asked for before it is neither kept nor returned */
  get era(): number { return this.epoch; }
  constructor(fetcher: Fetcher, limit = 4, ttlMs = 60_000, now: () => number = Date.now) {
    this.fetcher = fetcher;
    this.limit = limit;
    this.ttlMs = ttlMs;
    this.now = now;
  }

  /** The cached card: undefined = not known yet (or expired), null = no card. */
  peek(addr: string, via?: CardVia): ObjCardData | null | undefined {
    const e = this.done.get(requestKey(addr, via));
    return e && this.now() - e.at < (e.failed ? retryAfter(e.fails ?? 1) : this.ttlMs) ? e.card : undefined;
  }

  /** Is the last answer for this address a failed request (a network or server error: the neutral plate for RETRY_MS, then asked again)? */
  failed(addr: string, via?: CardVia): boolean {
    return !!this.done.get(requestKey(addr, via))?.failed;
  }

  get(addr: string, via?: CardVia): Promise<ObjCardData | null> {
    const key = requestKey(addr, via);
    const hit = this.peek(addr, via);
    if (hit !== undefined) return Promise.resolve(hit);
    const p = this.pending.get(key);
    if (p) return p;
    const era = this.epoch;
    const q = this.slot().then(async () => {
      try {
        const card = await this.fetcher(addr, via);
        // another account signed in while this was on its way: the card is the previous account's, it is never returned -
        // the address is asked again for the current one
        if (era !== this.epoch) return this.get(addr, via);
        this.done.set(key, { card, at: this.now() });
        return card;
      } catch {
        // a failed request is the neutral plate, but only for RETRY_MS: an outage must not hide every card for a minute
        const fails = (this.done.get(key)?.fails ?? 0) + 1;
        if (era !== this.epoch) return this.get(addr, via);
        this.done.set(key, { card: null, at: this.now(), failed: true, fails });
        return null;
      } finally {
        this.running--;
        if (this.pending.get(key) === q) this.pending.delete(key);
        this.waiting.shift()?.();
        this.subs.forEach((f) => f());
      }
    });
    this.pending.set(key, q);
    return q;
  }

  /** Forgets everything (another account signed in: a card is what the previous one was allowed to see). */
  clear(): void {
    this.epoch++;
    this.done.clear();
    this.pending.clear();
    this.subs.forEach((f) => f());
  }

  /** Forgets every answer for the address (after a share is granted the card must be read again). */
  invalidate(addr: string): void {
    const key = cacheKey(addr);
    for (const k of [...this.done.keys()]) if (k === key || k.startsWith(key + ' via ')) this.done.delete(k);
    this.subs.forEach((f) => f());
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
