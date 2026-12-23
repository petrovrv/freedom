// SPDX-License-Identifier: AGPL-3.0-or-later
import type { Chat, Project } from './types';
import type { HostDirs, Root } from './workbench';
export interface StartupSnapshot { root: Root | null; hosts: Record<string, HostDirs> | null; projects: Project[] | null; chats: Chat[] | null; chatsPid: string | null }
const prefix = 'co.startup.v1.';
export const startupKey = (account: string, env: string) => prefix + encodeURIComponent(account) + '.' + encodeURIComponent(env);
export function readStartup(store: Pick<Storage, 'getItem'>, account: string, env: string, now = Date.now()): StartupSnapshot | null {
  try {
    const v = JSON.parse(store.getItem(startupKey(account, env)) || 'null');
    if (!v || now - v.at > 7 * 86400_000 || v.at > now || v.account !== account || v.env !== env) return null;
    const d = v.data as StartupSnapshot;
    if (!d || (d.root && (typeof d.root.id !== 'string' || d.root.acct !== account)) || !Array.isArray(d.projects) || !Array.isArray(d.chats)) return null;
    if (!d.projects.every(p => typeof p.projectId === 'string' && typeof p.folderId === 'string') || !d.chats.every(c => c.projectId === d.chatsPid && typeof c.chatId === 'string' && typeof c.folderId === 'string')) return null;
    return d;
  } catch { return null; }
}
export function writeStartup(store: Pick<Storage, 'setItem'>, account: string, env: string, data: StartupSnapshot) {
  if (!account || !env || !data.projects || !data.chats) return;
  try { store.setItem(startupKey(account, env), JSON.stringify({ account, env, at: Date.now(), data })); } catch { /* quota/private mode */ }
}
export function clearStartup(store: Storage) {
  try { for (let i = store.length - 1; i >= 0; i--) { const k = store.key(i); if (k?.startsWith(prefix)) store.removeItem(k); } } catch { /* private mode */ }
}
