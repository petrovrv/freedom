// SPDX-License-Identifier: AGPL-3.0-or-later
// F16b-3 (SPEC §3.4a п. 1.3c): the https mirror of an object address, https://<site>/o/#<env>/<module>/<type>/<id>…, for
// phones and messengers. The address stands after '#', so neither the server nor link-preview bots get it. The mirror is
// the canonical aiwb:// address without the scheme (objAddr.ts, nothing is parsed twice); the address's own #fragment
// separator is written %23. A '#' or '%' inside a segment is already %23 / %25 there, which would be taken for the
// separator, so in the mirror the '%' of these two tokens is escaped once more (%2523, %2525); every other escape stays
// as in the address, and our own ids (unreserved characters) are never touched.

import { normalizeAddr } from './objAddr.ts';

const PREFIX = 'aiwb://';

/** The mirror hash (without '#') of an address; throws when the address is not valid. */
export function mirrorHash(addr: string): string {
  const canon = normalizeAddr(addr);
  const body = canon.slice(PREFIX.length);
  const hashAt = body.indexOf('#'); // a literal '#' is only the fragment separator: segments encode theirs
  const head = hashAt >= 0 ? body.slice(0, hashAt) : body;
  const frag = hashAt >= 0 ? body.slice(hashAt + 1) : undefined;
  const esc = (s: string) => s.replace(/%(23|25)/g, '%25$1');
  return esc(head) + (frag !== undefined ? '%23' + esc(frag) : '');
}

/** https://<origin>/o/#… */
export function mirrorUrl(origin: string, addr: string): string {
  return `${origin.replace(/\/+$/, '')}/o/#${mirrorHash(addr)}`;
}

/** The canonical aiwb:// address of a mirror hash (with or without the leading '#'); null when it is not a valid address. */
export function addrFromHash(hash: string): string | null {
  const h = hash.replace(/^#/, '');
  if (!h || h.length > 6200) return null;
  let head = '';
  let frag: string | undefined;
  for (let i = 0; i < h.length; ) {
    if (h[i] !== '%') {
      (frag === undefined ? (head += h[i]) : (frag += h[i]));
      i++;
      continue;
    }
    const t = h.slice(i, i + 3);
    if (!/^%[0-9A-Fa-f]{2}$/.test(t)) return null;
    const esc = /^%25(23|25)/i.exec(h.slice(i, i + 5)); // %2523, %2525: an escaped %23 / %25 of a segment
    if (esc) {
      const lit = '%' + esc[1];
      if (frag === undefined) head += lit; else frag += lit;
      i += 5;
    } else if (t.toUpperCase() === '%23') {
      if (frag !== undefined) return null; // the fragment is encoded: a second separator cannot be
      frag = '';
      i += 3;
    } else {
      if (frag === undefined) head += t; else frag += t;
      i += 3;
    }
  }
  try {
    return normalizeAddr(PREFIX + head + (frag !== undefined ? '#' + frag : ''));
  } catch {
    return null;
  }
}

/** What "Copy link" puts into the clipboard as text/plain: the mirror, then the address (SPEC §3.4a п. 1.3c). */
export function linkText(origin: string, addr: string): string {
  return `${mirrorUrl(origin, addr)}\n${normalizeAddr(addr)}`;
}

// The mirror hash is kept over the sign-in redirect (login.php sends the browser back to '/', the hash is gone)
const PENDING_KEY = 'co.objMirror';

/** Remembers the hash of a /o/ page opened before sign-in. */
export function rememberMirrorHash(pathname: string, hash: string, store: Pick<Storage, 'setItem'> | undefined = safeSession()): void {
  if (!store || !/^\/o\/?$/.test(pathname) || hash.length < 2) return;
  try { store.setItem(PENDING_KEY, hash); } catch { /* private mode: the hash stays in the address bar */ }
}

/** The remembered hash, once (it is removed). */
export function takeMirrorHash(store: Pick<Storage, 'getItem' | 'removeItem'> | undefined = safeSession()): string | null {
  if (!store) return null;
  try {
    const h = store.getItem(PENDING_KEY);
    store.removeItem(PENDING_KEY);
    return h;
  } catch {
    return null;
  }
}

function safeSession(): Storage | undefined {
  try { return typeof sessionStorage === 'undefined' ? undefined : sessionStorage; } catch { return undefined; }
}
