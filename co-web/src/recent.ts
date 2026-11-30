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

export function loadRecents(now = Date.now()): RecentItem[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (raw !== null) return parseRecents(raw);
    const old = localStorage.getItem(OLD_KEY);
    if (!old) return [];
    const list = fromOldApps(parseOld(old), now);
    saveRecents(list);
    return list;
  } catch { return []; }
}

function parseOld(raw: string): AppRef[] {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.flatMap((r: Record<string, unknown>) => typeof r?.env === 'string' && typeof r.moduleId === 'string' && typeof r.pageId === 'string'
      ? [{ env: r.env, moduleId: r.moduleId, pageId: r.pageId }] : []) : [];
  } catch { return []; }
}

export function saveRecents(list: RecentItem[]): void {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, RECENT_MAX))); } catch { /* private mode */ }
}

// ---- which object a page of the shell is ----

/** Service folders the shell shows (10e; F15.4 adds recent and incoming = the Inbox); `waiting` is the inbox, the others are /folder/<id>. */
export const SERVICE_FOLDERS = ['waiting', 'recent', 'incoming', 'schedule', 'watchers', 'system'];

/** The shell's own routes: /e/<env> (the desk), /explorer, /settings, /inbox, /folder/<id>, /m/<module>/<page>, /p/<project>[/c/<chat>]. */
export type Place =
  | { view: 'desk' }
  | { view: 'explorer'; projectId?: string }
  | { view: 'settings' }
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
    case 'settings': return { addr: deskAddr.coreApp(env, 'settings'), kind: 'app' };
    case 'inbox': return { addr: deskAddr.folder(env, 'waiting'), kind: 'folder' };
    case 'folder': return { addr: deskAddr.folder(env, p.id), kind: 'folder' };
    case 'app': return { addr: deskAddr.app(env, p.moduleId, p.pageId), kind: 'app' };
    case 'project': return { addr: deskAddr.project(projectEnv(p.projectId), p.projectId), kind: 'project' };
    case 'chat': return { addr: deskAddr.chat(projectEnv(p.projectId), p.chatId), kind: 'chat' };
    default: return null;
  }
}

/** What opening an address does in the shell: a route, the family room, a Settings panel (null: ask the server, a chat). */
export type OpenPlan =
  | { to: string }
  | { panel: 'family' | 'system' }
  | { modules: string | null }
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
      return target.id === 'system' ? { panel: 'system' } : target.id === 'modules' ? { modules: null } : target.id.startsWith('module.') ? { modules: target.id.slice(7) } : null;
    case 'folder': return target.id === 'waiting' ? { to: `/e/${e}/inbox` } : SERVICE_FOLDERS.includes(target.id) ? { to: `/e/${e}/folder/${encodeURIComponent(target.id)}` } : null;
    case 'project': return { to: `/e/${e}/explorer?p=${encodeURIComponent(target.projectId)}` };
    case 'chat': return { chat: target.chatId };
  }
}

export const planOfAddr = (addr: string, env: string): OpenPlan => planOpen(targetOf(addr, env), env);

// ---- the left drawer (SPEC §3.6c п. 7): off by default, a switch in ☰ ----

const DRAWER_KEY = 'co.drawer';
export function readDrawerOn(): boolean {
  try { return localStorage.getItem(DRAWER_KEY) === '1'; } catch { return false; }
}
export function writeDrawerOn(on: boolean): void {
  try { localStorage.setItem(DRAWER_KEY, on ? '1' : '0'); } catch { /* private mode */ }
}
