// SPDX-License-Identifier: AGPL-3.0-or-later
import { maskCodeBlocks } from './literalCode.ts';
// 0.138.0 ext/1 ui.messageCard: an agent's answer may hold [[card <module>/<card> id=<opaque id>]] lines; the core shows
// the module's card page (a sandboxed iframe) there instead. The marker carries only a reference (e.g. a Gmail draft
// id), never the content: the page reads that itself (mail: end-to-end encrypted from the home server). Markers are cut
// only from finished agent answers of the person's own writable chats (ChatView), never from the shared Markdown
// component (quotes, imported or user text keep them as text), and never inside code.

import { marked } from 'marked';
import type { ModuleInfo, ModuleUi } from './extBridge';
import { normalizeAddr } from './objAddr.ts';
import { cardIcon, ICON_CLOSED, ICON_STONE, type ObjCardData } from './objChip.ts';

// the whole text of a top-level paragraph (marked.lexer), nothing else in it
const CARD_TEXT = /^\[\[card ([a-z0-9][a-z0-9-]{1,40})\/([a-z0-9][a-z0-9-]{0,40}) id=([A-Za-z0-9_-]{1,128})\]\]$/;
// F16b-3: [[card aiwb://<address>]] - the core's own visiting card of an object, drawn for the reader's level (SPEC §3.4a п. 9a)
const ADDR_CARD_TEXT = /^\[\[card (aiwb:\/\/[^\s\]]{1,1900})\]\]$/;
export const MAX_CARDS = 3;

export interface ModuleCardRef { module: string; card: string; id: string }
export interface AddrCardRef { addr: string }
export type CardRef = ModuleCardRef | AddrCardRef;
export const isAddrCard = (c: CardRef): c is AddrCardRef => 'addr' in c;

/**
 * The cards of an answer (in order, duplicates once, at most MAX_CARDS) and its text without their markers. Uses the
 * Markdown lexer of the chat renderer (marked, GFM) and looks only at top-level paragraph tokens whose text is exactly
 * one marker; lists, quotes, code, HTML (comments too) and tables are never entered. The rest keeps its raw text.
 */
export function extractCards(text: string): { text: string; cards: CardRef[] } {
  let tokens: { type: string; raw: string; text?: string }[];
  try { tokens = marked.lexer(text, { gfm: true, breaks: false }) as unknown as typeof tokens; } catch { return { text, cards: [] }; }
  const cards: CardRef[] = [];
  const seen = new Set<string>();
  let dropped = false;
  const kept = tokens.map((t) => {
    const para = t.type === 'paragraph' ? (t.text ?? '').trim() : '';
    const c = para ? CARD_TEXT.exec(para) : null;
    const a = para && !c ? ADDR_CARD_TEXT.exec(para) : null;
    if ((!c && !a) || !/^ {0,3}\[\[card /.test(t.raw)) return t.raw;
    let ref: CardRef;
    let key: string;
    if (c) {
      ref = { module: c[1], card: c[2], id: c[3] };
      key = `${c[1]}/${c[2]}/${c[3]}`;
    } else {
      try { key = normalizeAddr(a![1]); } catch { return t.raw; } // not an address: stays as text
      ref = { addr: key };
    }
    if (seen.has(key)) { dropped = true; return ''; }
    if (cards.length >= MAX_CARDS) return t.raw; // over the limit: stays visible as text
    seen.add(key);
    cards.push(ref);
    dropped = true;
    return '';
  });
  if (!dropped) return { text, cards };
  const literal = maskCodeBlocks(kept.join(''));
  return { text: literal.restore(literal.text.replace(/\n{3,}/g, '\n\n').trim()), cards };
}

/** The page that shows a card: an enabled module that declares a ui.messageCard with that id; null = text fallback. */
export function cardPage(modules: ModuleInfo[], ref: ModuleCardRef): { m: ModuleInfo; ui: ModuleUi } | null {
  const m = modules.find((x) => x.id === ref.module);
  const ui = m?.enabled ? m.ui.find((u) => u.slot === 'ui.messageCard' && u.id === ref.card) : undefined;
  return m && ui ? { m, ui } : null;
}

/**
 * Whether cards may show live in a chat: only the person's own writable chat, and only after the sharing lookup for
 * exactly this chat came back with no shares and `restricted: false` (R2: no shared ancestor, no restricted job;
 * `checked` = the key it was made for); unknown, failed, stale or an older server without `restricted` = no. A child
 * chat (branch, side question, subtask) gets no cards: R2 does not see a family room among its ancestors.
 */
export function cardsLive(o: { readOnly: boolean; shared: boolean; family: boolean; draft: boolean; child: boolean; shareRole?: string; checked: string | null; key: string }): boolean {
  return !o.readOnly && !o.shared && !o.family && !o.draft && !o.child && !o.shareRole && o.checked === o.key;
}

/** The key a sharing lookup confirms cards for: only an answer with no shares and an explicit `restricted: false`. */
export function cardsCheckKey(info: { shares: unknown[]; projectShares: unknown[]; restricted?: boolean }, shareRole: string | undefined, key: string): string | null {
  return !shareRole && info.shares.length === 0 && info.projectShares.length === 0 && info.restricted === false ? key : null;
}

export interface AddrCardFields {
  icon: string;
  kind: string;
  fn: string;
  /** what the card is (from metadata), from level 3 */
  note?: string;
  /** the secretary's summary of a chat with its marks, level 4 only */
  abstract?: { text: string; marks: string[] };
  /** closed door / stone line */
  state?: string;
}

/**
 * What the common card of an address shows at the reader's level (SPEC §3.4a п. 9a): kind, fn and icon from level 1
 * (the closed door and the stone have their own mark), the note from 3, the abstract (marked proposed / stale / tainted)
 * at 4. The server already cuts the card to the level; the client keeps to it as well. null = level 0 or no such address.
 */
export function addrCardFields(card: ObjCardData | null | undefined): AddrCardFields | null {
  if (card?.status === 'remote') return { icon: '◻', kind: '', fn: 'объект другой установки', state: 'Эта установка ещё не подключена' };
  if (!card || card.level < 1) return null;
  const f: AddrCardFields = {
    icon: card.status === 'closed' ? ICON_CLOSED : card.status === 'tombstone' ? ICON_STONE : cardIcon(card.kind),
    kind: card.kind,
    fn: card.fn,
  };
  if (card.status === 'closed') f.state = 'Closed door: you may see this name only';
  else if (card.status === 'tombstone') f.state = ['Deleted', card.died ? card.died.slice(0, 10) : '', card.reason ? '(' + card.reason + ')' : ''].filter(Boolean).join(' ');
  if (card.level >= 3 && card.note) f.note = card.note;
  const ab = card.level >= 4 ? card.abstract?.[0] : undefined;
  if (ab?.text) {
    const marks: string[] = [];
    if (ab.state === 'proposed') marks.push('proposed');
    if (ab.stale) marks.push('stale');
    if (ab.tainted) marks.push('tainted');
    f.abstract = { text: ab.text, marks };
  }
  return f;
}
