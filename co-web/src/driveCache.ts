// SPDX-License-Identifier: AGPL-3.0-or-later
// 0.154.0: what CO Web remembers of the Drive tree between visits (ids of the root, of the skeleton folders and of the project folders).
// Everything is kept per Google account (the signed-in e-mail) and, for project folders, per environment and root; nothing is
// shared between accounts, and everything of every account goes at sign-out. Pure over a Storage-like object (selftest: driveCache.selftest.ts).

export interface Store {
  readonly length: number;
  key(i: number): string | null;
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

const PREFIXES = ['co.drive.', 'co.projfolders.'];
export const foldersKey = (acct: string) => `co.drive.folders.v2.${acct}`;
export const rootKey = (acct: string) => `co.drive.root.v2.${acct}`;
export const projKey = (acct: string, env: string) => `co.projfolders.v2.${acct}.${env}`;

export interface RootRecord { id: string; owner: string }

function json(st: Store, k: string): unknown {
  try { return JSON.parse(st.getItem(k) || 'null'); } catch { return null; }
}
function put(st: Store, k: string, v: unknown) {
  try { st.setItem(k, JSON.stringify(v)); } catch { /* private mode */ }
}

export function readRoot(st: Store, acct: string): RootRecord | null {
  if (!acct) return null;
  const o = json(st, rootKey(acct)) as Partial<RootRecord> | null;
  return o && typeof o.id === 'string' && o.id ? { id: o.id, owner: typeof o.owner === 'string' ? o.owner : '' } : null;
}
export function writeRoot(st: Store, acct: string, r: RootRecord) { if (acct) put(st, rootKey(acct), r); }

export function readFolders(st: Store, acct: string): Record<string, string> {
  const o = acct ? json(st, foldersKey(acct)) : null;
  const out: Record<string, string> = {};
  if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) if (typeof v === 'string') out[k] = v;
  return out;
}
export function writeFolders(st: Store, acct: string, m: Record<string, string>) { if (acct) put(st, foldersKey(acct), m); }

/** Project folder ids of one environment; {} when they were made under another root than `rootId`. */
export function readProjectFolders(st: Store, acct: string, env: string, rootId: string): Record<string, string> {
  const o = acct && rootId ? json(st, projKey(acct, env)) as { root?: string; map?: Record<string, unknown> } | null : null;
  const out: Record<string, string> = {};
  if (o && o.root === rootId && o.map && typeof o.map === 'object') for (const [k, v] of Object.entries(o.map)) if (typeof v === 'string') out[k] = v;
  return out;
}
export function writeProjectFolders(st: Store, acct: string, env: string, rootId: string, map: Record<string, string>) {
  if (acct && rootId) put(st, projKey(acct, env), { root: rootId, map });
}

function keysWith(st: Store, test: (k: string) => boolean): string[] {
  const out: string[] = [];
  for (let i = 0; i < st.length; i++) { const k = st.key(i); if (k && test(k)) out.push(k); }
  return out;
}
const mine = (acct: string) => (k: string) => k === foldersKey(acct) || k === rootKey(acct) || k.startsWith(`co.projfolders.v2.${acct}.`);

/** One account's folders, root and project maps (a stale id found: the walk starts again). */
export function clearAccount(st: Store, acct: string) {
  for (const k of keysWith(st, mine(acct))) st.removeItem(k);
}
/** Every account's keys, and the unscoped ones of the first build (sign-out). */
export function clearAll(st: Store) {
  for (const k of keysWith(st, (k) => PREFIXES.some((p) => k.startsWith(p)))) st.removeItem(k);
}
/** Keys written before the account scoping: never read, dropped. */
export function purgeLegacy(st: Store) {
  for (const k of keysWith(st, (k) => k === 'co.drive.folders.v1' || k === 'co.drive.root.v1' || (k.startsWith('co.projfolders.') && !k.startsWith('co.projfolders.v2.')))) st.removeItem(k);
}
