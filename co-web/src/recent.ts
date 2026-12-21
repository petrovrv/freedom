// SPDX-License-Identifier: AGPL-3.0-or-later
// F17a.1 (SPEC §3.6c п. 1.6, 4.3): "Recent" - chats, apps, folders, projects and Settings tiles mixed, the freshest first,
// kept per device (this browser; not synchronized), at most 20. It takes over the old co.recentApps (F14e.1) the first
// time. Which of them are alive is the live-app stack of appStack.ts (3 on a phone, 5 on a computer): a chat is not in
// that limit. Pure logic: node src/desk.selftest.ts.
import { deskAddr, type Target, targetOf } from './desk.ts';
import type { AppRef } from './appStack.ts';

export type RecentKind = 'chat' | 'project' | 'app' | 'folder' | 'setting';
export interface RecentItem {
  addr: string;
  kind: RecentKind;
  /** the name when it was opened; shown until the live name (chat list, module list) is known */
  title: string;
  icon?: string;
  /** the shell route to open it again (a chat: /e/<env>/p/<project>/c/<chat>); absent: opened by its address */
  path?: string;
  t: number;
}

export const RECENT_MAX = 20;
export const RECENT_KEY = 'co.recent.v2';
const OLD_KEY = 'co.recentApps';

const KINDS: RecentKind[] = ['chat', 'project', 'app', 'folder', 'setting'];

export function parseRecents(raw: string | null): RecentItem[] {
  if (!raw) return [];
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(v)) return [];
  const out: RecentItem[] = [];
  for (const x of v as Record<string, unknown>[]) {
    if (!x || typeof x.addr !== 'string' || !KINDS.includes(x.kind as RecentKind) || typeof x.t !== 'number') continue;
    const path = typeof x.path === 'string' && x.path.startsWith('/') && !x.path.startsWith('//') ? x.path : undefined;
    out.push({ addr: x.addr, kind: x.kind as RecentKind, title: typeof x.title === 'string' ? x.title.slice(0, 120) : '',
      ...(typeof x.icon === 'string' && x.icon.length <= 8 ? { icon: x.icon } : {}), ...(path ? { path } : {}), t: x.t });
    if (out.length >= RECENT_MAX) break;
  }
  return out;
}

/** The item goes to the front (one entry per address); the list keeps RECENT_MAX. */
export function touchRecent(list: RecentItem[], item: RecentItem): RecentItem[] {
  return [item, ...list.filter((x) => x.addr !== item.addr)].slice(0, RECENT_MAX);
}

export const dropRecent = (list: RecentItem[], addr: string): RecentItem[] => list.filter((x) => x.addr !== addr);

/** The old list of recent apps (F14e.1, newest first) as items of the new one, in the same order. */
export function fromOldApps(old: AppRef[], now: number): RecentItem[] {
  return old.slice(0, RECENT_MAX).map((a, i) => ({ addr: deskAddr.app(a.env, a.moduleId, a.pageId), kind: 'app' as const, title: '', t: now - i }));
}

/** 0.157.0: the list belongs to one signed-in account of one environment: a title of a chat is a private thing. */
export const recentKey = (email: string, env: string): string => `${RECENT_KEY}.${encodeURIComponent(email.trim().toLowerCase())}.${encodeURIComponent(env)}`;

/** The lists of earlier versions (one per browser, owner unknown) are not handed to anybody: they are removed. */
export function purgeLegacyRecents(): void {
  try { localStorage.removeItem(RECENT_KEY); localStorage.removeItem(OLD_KEY); } catch { /* private mode */ }
}

export function loadRecents(key: string): RecentItem[] {
  try {
    purgeLegacyRecents();
    return parseRecents(localStorage.getItem(key));
  } catch { return []; }
}

export function saveRecents(key: string, list: RecentItem[]): void {
  try { localStorage.setItem(key, JSON.stringify(list.slice(0, RECENT_MAX))); } catch { /* private mode */ }
}

/** What a card of the object says (ObjCardData, the part used here): undefined = not read yet, null = no access or missing. */
export type RecentCardState = { status?: string; level?: number; fn?: string; photo?: string; place?: { kind?: string; fn?: string } } | null | undefined;

/** Chats and projects may be private or secret: their remembered title is never shown, the name comes from the current card
 * (obj_get) - not read yet: nothing; closed, gone or no access: the card's own placeholder. Apps, folders and Settings keep theirs. */
export function recentShown(item: RecentItem, known: { label?: string; icon?: string } | null, card: RecentCardState, failed = false): { label: string; icon: string } {
  const icon = known?.icon || item.icon || '▫';
  if (item.kind !== 'chat' && item.kind !== 'project') return { label: known?.label || item.title, icon };
  if (card === undefined) return { label: known?.label || '', icon };
  // 0.174.2: a card that failed to load (network, 429/5xx on a phone) is not "no access"; and a chat or project in the
  // account's own current lists (known) is open to it - its live name, never the remembered one, stands for the card
  if (card === null) return known?.label ? { label: known.label, icon } : failed ? { label: '', icon } : { label: 'object', icon: '◻' };
  if (card.status === 'closed') return { label: card.fn || 'object', icon: '🔒' };
  if (card.status === 'tombstone') return { label: card.fn || 'object', icon: '🪦' };
  return { label: card.fn || known?.label || '', icon: card.photo || icon };
}

// ---- which object a page of the shell is ----

/** Service folders the shell shows (10e; F15.4 adds recent and incoming = the Inbox); `waiting` is the inbox, the others are /folder/<id>. */
export const SERVICE_FOLDERS = ['waiting', 'recent', 'incoming', 'schedule', 'watchers', 'system'];

/** The shell's own routes: /e/<env> (the desk), /explorer, /settings, /inbox, /folder/<id>, /m/<module>/<page>, /p/<project>[/c/<chat>]. */
export type Place =
  | { view: 'desk' }
  | { view: 'explorer'; projectId?: string }
  /** F17a.6: Settings, its folders System and Modules, a section of System, the window of a module */
  | { view: 'settings'; folder?: 'system' | 'modules'; item?: string }
  | { view: 'inbox' }
  | { view: 'folder'; id: string }
  | { view: 'app'; moduleId: string; pageId: string }
  | { view: 'project'; projectId: string }
  | { view: 'chat'; projectId: string; chatId: string }
  | { view: 'other' };

export function placeOf(pathname: string, search: string, env: string): Place {
  const m = /^\/e\/([^/]+)(\/.*)?$/.exec(pathname);
  if (!m || decodeURIComponent(m[1]) !== env) return { view: 'other' };
  const rest = (m[2] || '').replace(/\/$/, '');
  if (!rest) return { view: 'desk' };
  const seg = rest.slice(1).split('/').map((s) => { try { return decodeURIComponent(s); } catch { return ''; } });
  if (seg[0] === 'explorer' && seg.length === 1) {
    const p = new URLSearchParams(search).get('p');
    return p ? { view: 'explorer', projectId: p } : { view: 'explorer' };
  }
  if (seg[0] === 'settings' && seg.length === 1) return { view: 'settings' };
  if (seg[0] === 'settings' && (seg[1] === 'system' || seg[1] === 'modules') && seg.length <= 3) {
    if (seg.length === 2) return { view: 'settings', folder: seg[1] as 'system' | 'modules' };
    if (/^[a-z0-9][a-z0-9._-]{0,63}$/.test(seg[2])) return { view: 'settings', folder: seg[1] as 'system' | 'modules', item: seg[2] };
  }
  if (seg[0] === 'inbox' && seg.length === 1) return { view: 'inbox' };
  if (seg[0] === 'folder' && seg.length === 2 && /^[a-z][a-z0-9-]{0,30}$/.test(seg[1])) return seg[1] === 'waiting' ? { view: 'inbox' } : { view: 'folder', id: seg[1] };
  if (seg[0] === 'm' && seg.length === 3 && seg[1] && seg[2]) return { view: 'app', moduleId: seg[1], pageId: seg[2] };
  if (seg[0] === 'p' && seg.length === 2 && seg[1]) return { view: 'project', projectId: seg[1] };
  if (seg[0] === 'p' && seg[2] === 'c' && seg.length === 4 && seg[1] && seg[3]) return { view: 'chat', projectId: seg[1], chatId: seg[3] };
  return { view: 'other' };
}

/** The address a place stands for in Recent and on the strip (the desk and unknown pages: none). */
export function placeAddr(p: Place, env: string, projectEnv: (projectId: string) => string = () => env): { addr: string; kind: RecentKind } | null {
  switch (p.view) {
    case 'explorer': return { addr: p.projectId ? deskAddr.project(projectEnv(p.projectId), p.projectId) : deskAddr.coreApp(env, 'explorer'), kind: p.projectId ? 'project' : 'app' };
    case 'settings':
      if (!p.folder) return { addr: deskAddr.coreApp(env, 'settings'), kind: 'app' };
      if (!p.item) return { addr: deskAddr.setting(env, p.folder), kind: 'setting' };
      return { addr: deskAddr.setting(env, `${p.folder === 'system' ? 'system' : 'module'}.${p.item}`), kind: 'setting' };
    case 'inbox': return { addr: deskAddr.folder(env, 'waiting'), kind: 'folder' };
    case 'folder': return { addr: deskAddr.folder(env, p.id), kind: 'folder' };
    case 'app': return { addr: deskAddr.app(env, p.moduleId, p.pageId), kind: 'app' };
    case 'project': return { addr: deskAddr.project(projectEnv(p.projectId), p.projectId), kind: 'project' };
    case 'chat': return { addr: deskAddr.chat(projectEnv(p.projectId), p.chatId), kind: 'chat' };
    default: return null;
  }
}

/** What opening an address does in the shell: a route, the family room, a page of Settings (null: ask the server, a chat). */
export type OpenPlan =
  | { to: string }
  | { panel: 'family' }
  | { chat: string }
  | null;

export function planOpen(target: Target | null, env: string): OpenPlan {
  const e = encodeURIComponent(env);
  if (!target) return null;
  switch (target.kind) {
    case 'app': return { to: `/e/${e}/m/${encodeURIComponent(target.moduleId)}/${encodeURIComponent(target.pageId)}` };
    case 'coreApp':
      return target.id === 'explorer' ? { to: `/e/${e}/explorer` } : target.id === 'settings' ? { to: `/e/${e}/settings` } : target.id === 'family' ? { panel: 'family' } : null;
    case 'setting':
      // F17a.6: folders of icons and their pages instead of the right panel
      if (target.id === 'system' || target.id === 'modules') return { to: `/e/${e}/settings/${target.id}` };
      if (/^(system|module)\.[a-z0-9][a-z0-9._-]{0,63}$/.test(target.id)) {
        const dot = target.id.indexOf('.');
        return { to: `/e/${e}/settings/${target.id.startsWith('system.') ? 'system' : 'modules'}/${encodeURIComponent(target.id.slice(dot + 1))}` };
      }
      return null;
    case 'folder': return target.id === 'waiting' ? { to: `/e/${e}/inbox` } : SERVICE_FOLDERS.includes(target.id) ? { to: `/e/${e}/folder/${encodeURIComponent(target.id)}` } : null;
    case 'project': return { to: `/e/${e}/explorer?p=${encodeURIComponent(target.projectId)}` };
    case 'chat': return { chat: target.chatId };
  }
}

export const planOfAddr = (addr: string, env: string): OpenPlan => planOpen(targetOf(addr, env), env);
