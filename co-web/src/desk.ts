// SPDX-License-Identifier: AGPL-3.0-or-later
// F17a.1 (SPEC §3.6c): the desk of an environment - pure logic. A pin is {addr, title?, icon?} (not an object: no address
// of its own); the set is one per environment (kv env/<env> desk on the server, user ops desk_get / desk_put), the order
// is per device class (phone / pc). The default desk of a new environment, the one-time migration of an existing one (the
// old tiles of ▦ and the projects), the merge of two copies by address (adding and removing beat reordering) and the
// addresses of apps, Settings tiles and service folders (aiwb://<env>/<module>/app/<id>, co/setting/<id>, co/folder/<id>).
// CO Web 0.170.0: the desk also has pages per device class (deskPages.ts): a grid with pins and widgets, turned round like a
// cylinder; a desk stored without pages gets them here (the old pins in their order, the widgets of the seed).
// No React, no network: node src/desk.selftest.ts.
import { formatAddr, normalizeAddr, parseAddr } from './objAddr.ts';
import { fitPins, mergeScreens, parseScreens, seedScreens, type DeskItem, type DeskPages, type LimitsOf, type SeedLayout } from './deskPages.ts';

export interface Pin { addr: string; title?: string; icon?: string }
export type DeviceClass = 'phone' | 'pc';
export interface Desk {
  pins: Pin[];
  /** addresses on the taskbar (F17a.2; kept here so that the stored shape is complete from the start) */
  taskbar: string[];
  layout: { phone: string[]; pc: string[] };
  /** CO Web 0.170.0: the pages of each device class (pins and widgets on a grid) */
  pages: DeskPages;
  /** the revision of the copy on the server this one was made from (0 = none yet) */
  rev: number;
}

export const PINS_MAX = 60;
export const TASKBAR_MAX = 12;
export const TITLE_MAX = 40;
export const ICON_MAX = 8;
/** The desk is for a phone below this width (the same border as the live-app limit of F14e.1). */
export const PHONE_MAX_WIDTH = 760;
export const DESK_DRAFT_PROJECTS = 6;

export const deviceClass = (narrow: boolean): DeviceClass => (narrow ? 'phone' : 'pc');

export const blankDesk = (): Desk => ({ pins: [], taskbar: [], layout: { phone: [], pc: [] }, pages: { phone: [{ id: 'pg0', items: [] }], pc: [{ id: 'pg0', items: [] }] }, rev: 0 });

/** What a desk without pages gets on its first pages, per device class, and the size limits of the widget types. */
export interface PageSeed { layout: (cls: DeviceClass) => SeedLayout; limits: LimitsOf }
/** The seed when the caller knows nothing better: Recent chats and Search of the core. */
export const CORE_SEED: PageSeed = {
  layout: (cls) => (cls === 'pc' ? { before: [{ type: 'recent', w: 4, h: 3 }, { type: 'search', w: 4, h: 1 }], after: [] }
    : { before: [{ type: 'search', w: 4, h: 1 }, { type: 'recent', w: 4, h: 2 }], after: [] }),
  limits: () => undefined,
};

const CLASSES: DeviceClass[] = ['phone', 'pc'];
const normOrNull = (a: string): string | null => { try { return normalizeAddr(a); } catch { return null; } };

/** The desk with pages that hold exactly its pins (a new pin on a free cell, a removed one gone). */
export function withPages(d: Desk): Desk {
  const pages = { ...d.pages };
  for (const c of CLASSES) pages[c] = fitPins(d.pages[c] ?? [], c, ordered(d, c).map((p) => p.addr));
  return { ...d, pages };
}

/** Did the stored copy have pages for both device classes? (A copy without them is upgraded and sent once.) */
export const storedHasPages = (raw: unknown): boolean => {
  const p = (raw as { pages?: Record<string, unknown> } | null)?.pages;
  return !!p && Array.isArray(p.phone) && Array.isArray(p.pc);
};

// ---- addresses of what the core shows ----

const mk = (env: string, module: string, type: string, id: string): string => formatAddr({ env, module, path: [{ type, id }] });
export const deskAddr = {
  /** an app of a module (a ui.page with app: true) */
  app: (env: string, moduleId: string, pageId: string) => mk(env, moduleId, 'app', pageId),
  /** an app of the core: explorer, family, settings */
  coreApp: (env: string, id: string) => mk(env, 'co', 'app', id),
  setting: (env: string, id: string) => mk(env, 'co', 'setting', id),
  folder: (env: string, id: string) => mk(env, 'co', 'folder', id),
  chat: (env: string, id: string) => mk(env, 'co', 'chat', id),
  project: (env: string, id: string) => mk(env, 'co', 'project', id),
};

export type Target =
  | { kind: 'app'; moduleId: string; pageId: string }
  | { kind: 'coreApp'; id: string }
  | { kind: 'setting'; id: string }
  | { kind: 'folder'; id: string }
  | { kind: 'chat'; chatId: string }
  | { kind: 'project'; projectId: string };

/**
 * What an address points at in the shell (null: not ours, not one of these). Apps, Settings tiles and folders are the
 * own environment's only; a project or chat shared with me keeps the address of its owner's environment, so for those two
 * any environment is accepted (the server decides what the reader may do with it).
 */
export function targetOf(addr: string, env: string): Target | null {
  let a;
  try { a = parseAddr(addr); } catch { return null; }
  if (a.installation || a.version !== undefined || a.fragment !== undefined || a.path.length !== 1) return null;
  const { type, id } = a.path[0];
  if (a.env !== env && !(a.module === 'co' && (type === 'chat' || type === 'project'))) return null;
  if (a.module === 'co') {
    if (type === 'app') return { kind: 'coreApp', id };
    if (type === 'setting') return { kind: 'setting', id };
    if (type === 'folder') return { kind: 'folder', id };
    if (type === 'chat') return { kind: 'chat', chatId: id };
    if (type === 'project') return { kind: 'project', projectId: id };
    return null;
  }
  return type === 'app' ? { kind: 'app', moduleId: a.module, pageId: id } : null;
}

const same = (a: string, b: string): boolean => {
  try { return normalizeAddr(a) === normalizeAddr(b); } catch { return a === b; }
};
const key = (a: string): string => { try { return normalizeAddr(a); } catch { return a; } };

// ---- parse (what the server or the browser store gave) ----

const text = (v: unknown, max: number): string | undefined => {
  if (typeof v !== 'string') return undefined;
  const s = v.trim();
  // control, markup and format characters (bidi overrides, zero width) are refused; the zero width joiner of emoji stays
  return s && Array.from(s).length <= max && !/[\u0000-\u001f<>]|(?!‍)\p{Cf}/u.test(s) ? s : undefined;
};

function parseList(v: unknown, max: number): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const x of v) {
    if (typeof x !== 'string') continue;
    let k: string;
    try { k = normalizeAddr(x); } catch { continue; }
    if (!seen.has(k)) { seen.add(k); out.push(k); }
  }
  return out.slice(0, max);
}

/**
 * A desk as stored (anything malformed is dropped; the layouts are made to list every pin once). null: not a desk. A class
 * without pages gets the first pages of `seed`.
 */
export function parseDesk(raw: unknown, seed: PageSeed = CORE_SEED): Desk | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== 'object' || !Array.isArray(r.pins)) return null;
  const pins: Pin[] = [];
  const seen = new Set<string>();
  for (const p of r.pins as Record<string, unknown>[]) {
    if (!p || typeof p.addr !== 'string') continue;
    let addr: string;
    try { addr = normalizeAddr(p.addr); } catch { continue; }
    if (seen.has(addr) || pins.length >= PINS_MAX) continue;
    seen.add(addr);
    const title = text(p.title, TITLE_MAX);
    const icon = text(p.icon, ICON_MAX);
    pins.push({ addr, ...(title ? { title } : {}), ...(icon ? { icon } : {}) });
  }
  const lay = (r.layout ?? {}) as Record<string, unknown>;
  const fit = (v: unknown): string[] => {
    const l = parseList(v, PINS_MAX).filter((a) => seen.has(a));
    return [...l, ...pins.map((p) => p.addr).filter((a) => !l.includes(a))];
  };
  const rev = typeof r.rev === 'number' && Number.isInteger(r.rev) && r.rev >= 0 ? r.rev : 0;
  const d: Desk = { pins, taskbar: parseList(r.taskbar, TASKBAR_MAX), layout: { phone: fit(lay.phone), pc: fit(lay.pc) }, pages: { phone: [], pc: [] }, rev };
  const rawPages = (r.pages ?? {}) as Record<string, unknown>;
  for (const c of CLASSES) {
    d.pages[c] = parseScreens(rawPages[c], c, seen, normOrNull) ?? seedScreens(c, d.layout[c], seed.layout(c), seed.limits);
  }
  return withPages(d);
}

// ---- reading and editing ----

/** The pins in the order of a device class. */
export function ordered(d: Desk, cls: DeviceClass): Pin[] {
  const by = new Map(d.pins.map((p) => [p.addr, p] as const));
  const out: Pin[] = [];
  for (const a of d.layout[cls]) { const p = by.get(a); if (p) { out.push(p); by.delete(a); } }
  return [...out, ...by.values()];
}

export const isPinned = (d: Desk | null, addr: string): boolean => !!d && d.pins.some((p) => same(p.addr, addr));

export type EditResult = { desk: Desk } | { error: string };

/** A new shortcut goes to the end of both layouts. */
export function addPin(d: Desk, addr: string, extra: { title?: string; icon?: string } = {}): EditResult {
  let k: string;
  try { k = normalizeAddr(addr); } catch { return { error: 'Not an address.' }; }
  if (d.pins.some((p) => p.addr === k)) return { desk: d };
  if (d.pins.length >= PINS_MAX) return { error: `The desk holds ${PINS_MAX} shortcuts at most.` };
  const title = text(extra.title, TITLE_MAX);
  const icon = text(extra.icon, ICON_MAX);
  return { desk: withPages({ ...d, pins: [...d.pins, { addr: k, ...(title ? { title } : {}), ...(icon ? { icon } : {}) }],
    layout: { phone: [...d.layout.phone, k], pc: [...d.layout.pc, k] } }) };
}

export function removePin(d: Desk, addr: string): Desk {
  const k = key(addr);
  const not = (a: string) => a !== k;
  return withPages({ ...d, pins: d.pins.filter((p) => p.addr !== k), layout: { phone: d.layout.phone.filter(not), pc: d.layout.pc.filter(not) } });
}

/** The desk without these addresses (pins and the taskbar): the ones the server refused to pin. */
export function withoutAddrs(d: Desk, addrs: string[]): Desk {
  const bad = new Set(addrs.map(key));
  const keep = (a: string) => !bad.has(key(a));
  return withPages({ ...d, pins: d.pins.filter((p) => keep(p.addr)), taskbar: d.taskbar.filter(keep),
    layout: { phone: d.layout.phone.filter(keep), pc: d.layout.pc.filter(keep) } });
}

/** The person's own title and icon of a shortcut (empty = back to the object's own). */
export function setPinText(d: Desk, addr: string, title: string, icon: string): EditResult {
  const k = key(addr);
  const t = title.trim();
  const i = icon.trim();
  if (t && !text(t, TITLE_MAX)) return { error: `The title is at most ${TITLE_MAX} characters, without < >.` };
  if (i && !text(i, ICON_MAX)) return { error: `The icon is one emoji (at most ${ICON_MAX} characters).` };
  return { desk: { ...d, pins: d.pins.map((p) => (p.addr === k ? { addr: k, ...(t ? { title: t } : {}), ...(i ? { icon: i } : {}) } : p)) } };
}

/** Moves a shortcut within one device class (the other class keeps its order). */
export function movePin(d: Desk, cls: DeviceClass, addr: string, to: number): Desk {
  const k = key(addr);
  const rest = ordered(d, cls).map((p) => p.addr).filter((a) => a !== k);
  if (!d.pins.some((p) => p.addr === k)) return d;
  rest.splice(Math.max(0, Math.min(rest.length, to)), 0, k);
  return { ...d, layout: { ...d.layout, [cls]: rest } };
}

/** The taskbar (F17a.2) is its own list: a shortcut may be on the desk, on the taskbar, or on both. */
export function pinTaskbar(d: Desk, addr: string, on: boolean): EditResult {
  let k: string;
  try { k = normalizeAddr(addr); } catch { return { error: 'Not an address.' }; }
  const rest = d.taskbar.filter((a) => a !== k);
  if (!on) return { desk: { ...d, taskbar: rest } };
  if (rest.length >= TASKBAR_MAX) return { error: `The taskbar holds ${TASKBAR_MAX} shortcuts at most.` };
  return { desk: { ...d, taskbar: [...rest, k] } };
}

export const isOnTaskbar = (d: Desk | null, addr: string): boolean => !!d && d.taskbar.some((a) => same(a, addr));

// ---- two copies ----

/**
 * The same desk edited on two sides: `base` is the copy both started from (null: none), `mine` my edited copy, `theirs`
 * the copy on the server. By address (SPEC §3.6c п. 1.5): what I added is added, what I removed is removed (adding and
 * removing beat reordering); the order is theirs, my additions go to the end; a title or an icon I changed is mine.
 */
export function mergeDesk(base: Desk | null, mine: Desk, theirs: Desk, lost?: DeskItem[]): Desk {
  const b = new Map((base?.pins ?? []).map((p) => [p.addr, p] as const));
  const m = new Map(mine.pins.map((p) => [p.addr, p] as const));
  const removed = new Set([...b.keys()].filter((a) => !m.has(a)));
  const pins: Pin[] = [];
  for (const p of theirs.pins) {
    if (removed.has(p.addr)) continue;
    const mp = m.get(p.addr);
    const bp = b.get(p.addr);
    const edited = mp && bp && (mp.title !== bp.title || mp.icon !== bp.icon);
    pins.push(edited ? mp : p);
  }
  const have = new Set(pins.map((p) => p.addr));
  for (const p of mine.pins) if (!have.has(p.addr) && !b.has(p.addr)) { pins.push(p); have.add(p.addr); }
  const keep = (l: string[]) => l.filter((a) => have.has(a));
  const grow = (l: string[]) => [...keep(l), ...pins.map((p) => p.addr).filter((a) => !l.includes(a))];
  // the taskbar: theirs, what I put on it is on it, what I took off stays off
  const tb = new Set(base?.taskbar ?? []);
  const offMine = new Set([...tb].filter((a) => !mine.taskbar.includes(a)));
  const taskbar = [...theirs.taskbar, ...mine.taskbar.filter((a) => !tb.has(a) && !theirs.taskbar.includes(a))].filter((a) => !offMine.has(a)).slice(0, TASKBAR_MAX);
  // the pages: mine when only I changed them, else theirs; then every pin of the result gets its cell
  const inAll = new Set([...b.keys()].filter((a) => m.has(a) && theirs.pins.some((p) => p.addr === a)));
  const pages = { phone: mergeScreens(base?.pages.phone, mine.pages.phone, theirs.pages.phone, inAll, 'phone', lost), pc: mergeScreens(base?.pages.pc, mine.pages.pc, theirs.pages.pc, inAll, 'pc', lost) };
  return withPages({ pins: pins.slice(0, PINS_MAX), taskbar,
    layout: { phone: grow(theirs.layout.phone).slice(0, PINS_MAX), pc: grow(theirs.layout.pc).slice(0, PINS_MAX) }, pages, rev: theirs.rev });
}

// ---- the first desk ----

export interface AppRef { moduleId: string; pageId: string }

export interface DeskSeed {
  env: string;
  /** apps of the enabled modules, in the order of ▦ */
  apps: AppRef[];
  /** more than one person in the household (👪 Family is on the default desk then) */
  household: boolean;
  /** migration only: the projects in the order of the old drawer (the first DESK_DRAFT_PROJECTS become shortcuts); env = the
   *  environment that owns the project (a shared one is not mine), which its address carries */
  projects?: { id: string; env: string }[];
  /** migration only: recent apps of this browser and the addresses of its last chats (the taskbar) */
  recentApps?: AppRef[];
  recentChats?: string[];
  /** CO Web 0.170.0: the widgets of the first pages (default: Recent chats and Search) */
  seed?: PageSeed;
}

const fromAddrs = (addrs: string[], taskbar: string[] = [], seed: PageSeed = CORE_SEED): Desk => {
  const pins: Pin[] = [];
  for (const a of addrs) if (!pins.some((p) => p.addr === a)) pins.push({ addr: a });
  const list = pins.slice(0, PINS_MAX).map((p) => p.addr);
  return { pins: pins.slice(0, PINS_MAX), taskbar: [...new Set(taskbar)].slice(0, TASKBAR_MAX), layout: { phone: list, pc: list },
    pages: { phone: seedScreens('phone', list, seed.layout('phone'), seed.limits), pc: seedScreens('pc', list, seed.layout('pc'), seed.limits) }, rev: 0 };
};

/** SPEC §3.6c п. 2.1: ⏳ Waiting · 🗂 Explorer · 👪 Family (more than one person) · apps of the modules · ⚙ Settings; taskbar: Explorer. */
export function defaultDesk(s: DeskSeed): Desk {
  const e = deskAddr.coreApp(s.env, 'explorer');
  return fromAddrs([
    deskAddr.folder(s.env, 'waiting'), e,
    ...(s.household ? [deskAddr.coreApp(s.env, 'family')] : []),
    ...s.apps.map((a) => deskAddr.app(s.env, a.moduleId, a.pageId)),
    deskAddr.coreApp(s.env, 'settings'),
  ], [e], s.seed);
}

/**
 * SPEC §3.6c п. 2.2, an environment that had no desk: the old tiles of ▦ (👪, the apps, ⚙) in their order, up to six
 * projects in the order of the drawer, ⏳ Waiting, 🗂 Explorer, ⚙ Settings last; the taskbar - the recent apps of this
 * browser and up to three last chats. Nothing is deleted anywhere.
 */
export function migrateDesk(s: DeskSeed): Desk {
  const tiles = [deskAddr.coreApp(s.env, 'family'), ...s.apps.map((a) => deskAddr.app(s.env, a.moduleId, a.pageId))];
  const projects = (s.projects ?? []).slice(0, DESK_DRAFT_PROJECTS).map((p) => deskAddr.project(p.env, p.id));
  const settings = deskAddr.coreApp(s.env, 'settings');
  const taskbar = [...(s.recentApps ?? []).map((a) => deskAddr.app(s.env, a.moduleId, a.pageId)),
    ...(s.recentChats ?? []).slice(0, 3)];
  return fromAddrs([deskAddr.folder(s.env, 'waiting'), deskAddr.coreApp(s.env, 'explorer'), ...tiles, ...projects, settings], taskbar, s.seed);
}
