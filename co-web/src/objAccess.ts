// SPDX-License-Identifier: AGPL-3.0-or-later
// F16b-4 (SPEC §3.4a п. 9a.7): a request for access to a closed object. Pure parts: when the card offers the button and
// what each state of a request says. The server decides everything (obj_access_request / obj_access_status): level 0 and a
// missing address are the one not_found, so the button exists only on a card of level 2 and above.

import type { ObjCardData } from './objChip.ts';

/** The note a person may add: at most this many characters (the server cuts it the same way). */
export const NOTE_MAX = 300;

export type AccessStatus = 'none' | 'pending' | 'declined' | 'granted';

/** The answer of obj_access_status / obj_access_request as the client keeps it. */
export interface AccessState {
  /** false = refused (error says why) */
  ok: boolean;
  status: AccessStatus;
  error?: 'declined' | 'rate_limited' | 'no_copy_holder' | 'not_found' | 'failed';
  retryAfterUtc?: string;
  expiresUtc?: string;
}

/** The closed door of a live chat or project at level 2 or 3 (the owner raised it for me) offers "Request access". */
export function canRequestAccess(card: ObjCardData | null | undefined): boolean {
  return !!card && card.status === 'closed' && card.level >= 2 && (card.kind === 'chat' || card.kind === 'project');
}

/** The note as the server will keep it: one line, trimmed, at most NOTE_MAX characters. */
export function cleanNote(s: string): string {
  const t = s.replace(/\s+/g, ' ').trim();
  const chars = [...t];
  return chars.length > NOTE_MAX ? chars.slice(0, NOTE_MAX).join('') : t;
}

const day = (iso: string | undefined): string => (iso ? iso.slice(0, 10) : '');

/** One line for a state; '' = nothing to say (the button is offered). `sent` = the request was just made from this card. */
export function accessText(s: AccessState | null, sent = false): string {
  if (!s) return '';
  if (!s.ok) {
    if (s.error === 'declined') return `Declined. Try again after ${day(s.retryAfterUtc)}.`;
    if (s.error === 'rate_limited') return 'Too many requests today. Try again later.';
    if (s.error === 'no_copy_holder') return 'Nobody keeps a copy of this object, so there is no one to ask.';
    if (s.error === 'not_found') return 'This request is not possible.';
    return 'The request was not sent. Try again.';
  }
  if (s.status === 'pending') return sent ? 'Sent. You will see the answer here.' : `Pending: waiting for an answer${s.expiresUtc ? ` until ${day(s.expiresUtc)}` : ''}.`;
  if (s.status === 'declined') return `Declined. Try again after ${day(s.retryAfterUtc)}.`;
  if (s.status === 'granted') return 'Granted: you can open it now.';
  return '';
}

/** May the person type a new request now (nothing pending, no waiting time, nothing granted)? */
export function canAsk(s: AccessState | null): boolean {
  if (!s) return true;
  if (!s.ok) return s.error === 'failed' || s.error === 'rate_limited';
  return s.status === 'none';
}

/** The answer of the server (obj_access_status / obj_access_request) read into AccessState; anything else is no state. */
export function readStatus(j: unknown): AccessState | null {
  const o = j as { ok?: unknown; status?: unknown; error?: unknown; retryAfterUtc?: unknown; expiresUtc?: unknown } | null;
  if (!o || typeof o !== 'object') return null;
  const extra = {
    ...(typeof o.retryAfterUtc === 'string' ? { retryAfterUtc: o.retryAfterUtc } : {}),
    ...(typeof o.expiresUtc === 'string' ? { expiresUtc: o.expiresUtc } : {}),
  };
  if (o.ok === false && typeof o.error === 'string') {
    const known = ['declined', 'rate_limited', 'no_copy_holder', 'not_found'];
    return { ok: false, status: 'none', error: (known.includes(o.error) ? o.error : 'failed') as AccessState['error'], ...extra };
  }
  if (typeof o.status !== 'string' || !['none', 'pending', 'declined', 'granted'].includes(o.status)) return null;
  return { ok: true, status: o.status as AccessStatus, ...extra };
}
