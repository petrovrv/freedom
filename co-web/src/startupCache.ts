// SPDX-License-Identifier: AGPL-3.0-or-later
import type { Chat, Project } from './types';
import type { HostDirs, Root } from './workbench';
export interface StartupSnapshot { root: Root | null; hosts: Record<string, HostDirs> | null; projects: Project[] | null; chats: Chat[] | null; chatsPid: string | null }
const prefix = 'co.startup.v1.';
export const startupKey = (account: string, env: string) => prefix + encodeURIComponent(account) + '.' + encodeURIComponent(env);
// vNEXT: objects restored from the snapshot (possibly days old) carry cacheAt, which survives {...copies}; a write of
// chat metadata then re-reads chat.json first. cacheAt is never written to Drive or the database.
export const isRestoredCopy = (o: object) => typeof (o as { cacheAt?: unknown }).cacheAt === 'number';

export function readStartup(store: Pick<Storage, 'getItem'>, account: string, env: string, now = Date.now()): StartupSnapshot | null {
  try {
    const v = JSON.parse(store.getItem(startupKey(account, env)) || 'null');
    if (!v || now - v.at > 7 * 86400_000 || v.at > now || v.account !== account || v.env !== env) return null;
    const d = v.data as StartupSnapshot;
    if (!d || (d.root && (typeof d.root.id !== 'string' || d.root.acct !== account)) || !Array.isArray(d.projects) || !Array.isArray(d.chats)) return null;
    if (!d.projects.every(p => typeof p.projectId === 'string' && typeof p.folderId === 'string') || !d.chats.every(c => c.projectId === d.chatsPid && typeof c.chatId === 'string' && typeof c.folderId === 'string')) return null;
    for (const o of [...d.projects, ...d.chats]) (o as { cacheAt?: number }).cacheAt = v.at;
    return d;
  } catch { return null; }
}
export function writeStartup(store: Pick<Storage, 'setItem'>, account: string, env: string, data: StartupSnapshot) {
  if (!account || !env || !data.projects) return;
  // vNEXT: on the desk no project is open (chats null): the list of projects is still worth keeping, with no chats
  const d = data.chats ? data : { ...data, chats: [], chatsPid: null };
  // vNEXT: objects still carrying cacheAt are the restored snapshot: it keeps its own age (the 7-day limit must still hit it)
  let at = Date.now();
  for (const o of [...(d.projects || []), ...(d.chats || [])]) { const c = (o as { cacheAt?: unknown }).cacheAt; if (typeof c === 'number' && c < at) at = c; }
  try { store.setItem(startupKey(account, env), JSON.stringify({ account, env, at, data: d })); } catch { /* quota/private mode */ }
}
export function clearStartup(store: Storage) {
  try { for (let i = store.length - 1; i >= 0; i--) { const k = store.key(i); if (k?.startsWith(prefix)) store.removeItem(k); } } catch { /* private mode */ }
}
// vNEXT: another person signed in on this device: the snapshots of every other account go (shared PC, no sign-out in between)
export function clearStartupExcept(store: Storage, account: string) {
  const keep = prefix + encodeURIComponent(account) + '.';
  try { for (let i = store.length - 1; i >= 0; i--) { const k = store.key(i); if (k?.startsWith(prefix) && !k.startsWith(keep)) store.removeItem(k); } } catch { /* private mode */ }
}
// vNEXT: the access token auth.ts kept in sessionStorage. null = nothing usable, 'foreign' = an account this
// installation does not allow (any more), token null = the account is known but the token is too close to expiry.
export interface SavedSession { auth: { email: string; homeEnv: string; owner: boolean; expiresAt: number }; token: string | null }
export const TOKEN_MARGIN_MS = 300_000;
// CO Desktop (hasDesktop) always asks the desktop for the token: its account may have changed under a reload.
export function savedSession(raw: string | null, allow: Record<string, { env: string; owner: boolean }>, now: number, hasDesktop = false): SavedSession | 'foreign' | null {
  if (hasDesktop) return null;
  let v: { auth?: { status?: unknown; email?: unknown; homeEnv?: unknown; expiresAt?: unknown }; token?: unknown } | null;
  try { v = JSON.parse(raw || 'null'); } catch { return 'foreign'; }
  const a = v?.auth;
  if (!a || a.status !== 'signed_in' || typeof a.email !== 'string') return null;
  const entry = allow[a.email];
  if (!entry || entry.env !== a.homeEnv) return 'foreign';
  const expiresAt = typeof a.expiresAt === 'number' && Number.isFinite(a.expiresAt) ? a.expiresAt : 0;
  const live = typeof v!.token === 'string' && v!.token !== '' && expiresAt - now > TOKEN_MARGIN_MS;
  return { auth: { email: a.email, homeEnv: entry.env, owner: entry.owner, expiresAt }, token: live ? v!.token as string : null };
}
// vNEXT: the browser reuses the kept session at once and checks it against /auth/token.php in the background
export const sameAccount = (restored: string, replyEmail: unknown) => String(replyEmail || '').toLowerCase() === restored.toLowerCase();
