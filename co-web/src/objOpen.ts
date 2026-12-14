// SPDX-License-Identifier: AGPL-3.0-or-later
// F16b-3 (SPEC §3.4a п. 1.3c, 9a): the page-wide card cache, "show the card" and "open the object" for an aiwb:// address.
// Opening is the same as everywhere else: an address is only the way to the CO route, the server decides per level what a
// card says (obj_get) and a chat or project route loads with the usual rights; the object opens only on full access (4).

import { useSyncExternalStore } from 'react';
import { onAuth } from './auth';
import { dbObjGet, dbObjLinkOpen, dbObjLinkUse, dbObjTypes } from './dbapi';
import { coAddr, formatAddr, parseAddr } from './objAddr';
import { CardCache, canOpen, type ObjCardData } from './objChip';
import { TypesCache } from './objTypes';
import { revealMessage } from './chatDelta';

/** One cache per page: a chip asks once per address, a few requests at a time. */
export const cardCache = new CardCache((addr, via) => dbObjGet(addr, via) as Promise<ObjCardData | null>);

// 0.157.0: a card is read with the rights of the signed-in account: another account starts with an empty cache
let cardAcct: string | null = null;
onAuth((a) => {
  const now = a.status === 'signed_in' ? `${a.email}|${a.homeEnv}` : '';
  if (cardAcct !== null && now !== cardAcct) cardCache.clear();
  cardAcct = now;
});

/** Descriptions of kinds and link types from the modules: one request per session, asked only when a module's card shows up. */
export const typesCache = new TypesCache(dbObjTypes);

// ---- the card popup (a click on a chip that does not open the object) ----

let shown: string | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((f) => f());

export function showCard(addr: string): void { shown = addr; emit(); }
export function hideCard(): void { shown = null; emit(); }
export function useShownCard(): string | null {
  return useSyncExternalStore((f) => { listeners.add(f); return () => { listeners.delete(f); }; }, () => shown);
}

// ---- opening ----

type Navigate = (to: string, opts?: { replace?: boolean }) => void;
let nav: Navigate | null = null;
let myEnv = '';

/** App registers the router's navigate and the signed-in environment (opened objects live under /e/<env>). */
export function registerObjNav(navigate: Navigate | null, env: string): void { nav = navigate; myEnv = env; }

/** The CO route of an address whose card is at full access; null when the address is not a CO chat, message or project. */
export async function routeOf(addr: string): Promise<{ path: string; seq?: number } | null> {
  let a;
  try { a = parseAddr(addr); } catch { return null; }
  if (a.module !== 'co' || a.installation) return null;
  const [first, second] = a.path;
  if (first.type === 'project' && a.path.length === 1) return { path: `/e/${myEnv}/p/${encodeURIComponent(first.id)}` };
  if (first.type !== 'chat' || (a.path.length === 2 && second.type !== 'msg') || a.path.length > 2) return null;
  const chatAddr = formatAddr({ env: a.env, module: 'co', path: [{ type: 'chat', id: first.id }] });
  const chat = await cardCache.get(chatAddr);
  if (!canOpen(chat) || !chat?.place) return null;
  let pid: string | undefined;
  try {
    const p = parseAddr(chat.place.addr);
    pid = p.module === 'co' && p.path.length === 1 && p.path[0].type === 'project' ? p.path[0].id : undefined;
  } catch { /* no project: no route */ }
  if (!pid) return null;
  const path = `/e/${myEnv}/p/${encodeURIComponent(pid)}/c/${encodeURIComponent(first.id)}`;
  if (a.path.length === 1) return { path };
  const seq = Number(second.id);
  return Number.isInteger(seq) && seq > 0 ? { path, seq } : { path };
}

/** Opens the object when the reader has full access to it (and the route is known); false = nothing was opened. */
export async function openObject(addr: string, opts?: { replace?: boolean; linkSource?: string }): Promise<boolean> {
  if (!nav || !myEnv) return false;
  const card = await cardCache.get(addr);
  if (!canOpen(card)) return false;
  const r = await routeOf(addr);
  if (!r || !nav) return false;
  const from = opts?.linkSource ? null : openChatAddr();
  if (from && from !== addr.split('/msg/')[0]) void dbObjLinkUse(from, addr.split('/msg/')[0]);
  void dbObjLinkOpen(addr);
  nav(r.path, opts);
  if (r.seq) scrollToMessage(r.seq);
  return true;
}

/** F16c: the address of the chat the person is looking at (route /e/<env>/p/<project>/c/<chat>), or null - the "from" of a click through a link. */
function openChatAddr(): string | null {
  const m = /^\/e\/([^/]+)\/p\/[^/]+\/c\/([^/?#]+)/.exec(typeof location === 'undefined' ? '' : location.pathname);
  if (!m) return null;
  try { return coAddr.chat(decodeURIComponent(m[1]), decodeURIComponent(m[2])) ?? null; } catch { return null; }
}

function scrollToMessage(seq: number): void {
  let tries = 0;
  const t = setInterval(() => {
    const el = document.querySelector(`.msg[data-seq="${seq}"]`);
    if (el) { el.scrollIntoView({ block: 'center' }); clearInterval(t); } else if (++tries > 40) clearInterval(t);
    else revealMessage(seq); // 0.161.0: above the rendered window of a long chat (asked again while the chat loads)
  }, 150);
}

/** A click on a chip: opens at full access, otherwise shows the card within the reader's level. */
export async function activateChip(addr: string, from?: string): Promise<void> {
  if (from) void dbObjLinkUse(from, addr);
  if (!(await openObject(addr, from ? { linkSource: from } : undefined))) showCard(addr);
}
