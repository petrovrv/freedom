// SPDX-License-Identifier: AGPL-3.0-or-later
// CO Web 0.170.0 (SPEC §3.6c п. 12): the pages of the desk - pure logic. Per device class a list of pages (at most 12,
// turned round like a cylinder: after the last comes the first), each a grid of 4×6 cells on a phone and 8×6 on a
// computer. An item is a pin (1×1, the address of one of the desk's pins) or a widget {id, type, x, y, w, h, cfg?} of the
// core (deskWidgets.ts) or of a module ("<module>/<widget>", manifest slot ui.widget). Items stay inside the grid and
// never overlap. The server checks the same (co-agent/web/agent/desk-lib.php co_desk_clean_pages).
// No React, no network: node src/desk.selftest.ts.

export type Cls = 'phone' | 'pc';
export type CfgValue = string | number | boolean;
export interface DeskItem { id: string; type: string; x: number; y: number; w: number; h: number; addr?: string; cfg?: Record<string, CfgValue> }
export interface DeskScreen { id: string; items: DeskItem[] }
export interface DeskPages { phone: DeskScreen[]; pc: DeskScreen[] }
export interface Limits { min: [number, number]; max: [number, number] }
/** The size limits of a widget type (undefined: not known here - any size inside the grid). */
export type LimitsOf = (type: string) => Limits | undefined;
/** A widget to put on a new desk: its type and size. */
export interface SeedWidget { type: string; w: number; h: number }
/** The first pages of a device class: widgets before the pins, the pins (in the order of the old desk), widgets after. */
export interface SeedLayout { before: SeedWidget[]; after: SeedWidget[] }

export const GRID: Record<Cls, { cols: number; rows: number }> = { phone: { cols: 4, rows: 6 }, pc: { cols: 8, rows: 6 } };
export const PAGES_MAX = 12;
export const ITEMS_MAX = 40;
export const CFG_KEYS = 8;
export const CFG_TEXT = 2000;
const ID_RE = /^[a-z0-9-]{1,24}$/;
const TYPE_RE = /^(?:pin|[a-z]{1,20}|[a-z0-9][a-z0-9-]{0,62}\/[A-Za-z0-9_-]{1,40})$/;
const KEY_RE = /^[A-Za-z][A-Za-z0-9_]{0,23}$/;

/** A new id not in `taken` (items and pages; [a-z0-9-], at most 24). */
export function newId(prefix: string, taken: Set<string>): string {
  for (;;) {
    const id = (prefix + Math.random().toString(36).slice(2, 10)).slice(0, 24);
    if (!taken.has(id)) { taken.add(id); return id; }
  }
}

const idsOf = (screens: DeskScreen[]): Set<string> => new Set(screens.flatMap((s) => [s.id, ...s.items.map((i) => i.id)]));

/** The limits of a type on a device class: the width never over the grid, the smallest never over the largest. */
export function limitsFor(type: string, cls: Cls, of: LimitsOf): Limits {
  const { cols, rows } = GRID[cls];
  if (type === 'pin') return { min: [1, 1], max: [1, 1] };
  const l = of(type) ?? { min: [1, 1], max: [cols, rows] };
  const maxW = Math.min(cols, l.max[0]);
  const maxH = Math.min(rows, l.max[1]);
  return { min: [Math.min(l.min[0], maxW), Math.min(l.min[1], maxH)], max: [maxW, maxH] };
}

/** Is the box inside the grid and free (but for the item `ignore`)? */
export function isFree(screen: DeskScreen, cls: Cls, x: number, y: number, w: number, h: number, ignore = ''): boolean {
  const { cols, rows } = GRID[cls];
  if (x < 0 || y < 0 || w < 1 || h < 1 || x + w > cols || y + h > rows) return false;
  return !screen.items.some((i) => i.id !== ignore && x < i.x + i.w && i.x < x + w && y < i.y + i.h && i.y < y + h);
}

/** The first free place of a w×h box on a page, row by row (null: none). */
export function findSpot(screen: DeskScreen, cls: Cls, w: number, h: number): { x: number; y: number } | null {
  if (screen.items.length >= ITEMS_MAX) return null;
  const { cols, rows } = GRID[cls];
  for (let y = 0; y + h <= rows; y++) for (let x = 0; x + w <= cols; x++) if (isFree(screen, cls, x, y, w, h)) return { x, y };
  return null;
}

/**
 * Puts an item (without a place) on the first page from `start` on where it fits; a new page at the end when none has room
 * (up to 12). null: the desk is full.
 */
export function placeItem(screens: DeskScreen[], cls: Cls, item: Omit<DeskItem, 'x' | 'y'>, start = 0, pageId?: string): { screens: DeskScreen[]; page: number } | null {
  const order = [...screens.keys()].slice(start).concat([...screens.keys()].slice(0, start));
  for (const i of order) {
    const at = findSpot(screens[i], cls, item.w, item.h);
    if (at) return { screens: screens.map((s, j) => (j === i ? { ...s, items: [...s.items, { ...item, ...at }] } : s)), page: i };
  }
  if (screens.length >= PAGES_MAX) return null;
  const id = pageId ?? newId('pg', idsOf(screens));
  return { screens: [...screens, { id, items: [{ ...item, x: 0, y: 0 }] }], page: screens.length };
}

// ---- parse ----

const cleanCfg = (v: unknown): Record<string, CfgValue> | undefined => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out: Record<string, CfgValue> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(0, CFG_KEYS)) {
    if (!KEY_RE.test(k)) continue;
    if (typeof x === 'string') {
      // the same characters desk-lib.php refuses (control and format ones; line breaks, tabs and the joiner of emoji stay)
      const t = x.replace(/[\u0000-\u0008\u000b-\u001f\u007f]|(?!\u200d)\p{Cf}/gu, '');
      if (Array.from(t).length <= CFG_TEXT) out[k] = t;
    }
    else if (typeof x === 'boolean' || (typeof x === 'number' && Number.isFinite(x))) out[k] = x;
  }
  return Object.keys(out).length ? out : undefined;
};

const int = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) ? v : null);

/**
 * The pages of one class as stored; malformed items, overlaps, pins not on the desk and repeated pins are dropped.
 * `norm` normalizes an address (null: not one). null: not a list of pages.
 */
export function parseScreens(raw: unknown, cls: Cls, pins: Set<string>, norm: (a: string) => string | null): DeskScreen[] | null {
  if (!Array.isArray(raw)) return null;
  const out: DeskScreen[] = [];
  const taken = new Set<string>();
  const pinned = new Set<string>();
  for (const p of raw.slice(0, PAGES_MAX) as Record<string, unknown>[]) {
    if (!p || typeof p !== 'object') continue;
    const id = typeof p.id === 'string' && ID_RE.test(p.id) && !taken.has(p.id) ? p.id : newId('pg', taken);
    taken.add(id);
    const screen: DeskScreen = { id, items: [] };
    for (const it of (Array.isArray(p.items) ? p.items : []) as Record<string, unknown>[]) {
      if (!it || typeof it !== 'object' || screen.items.length >= ITEMS_MAX) continue;
      const type = typeof it.type === 'string' && TYPE_RE.test(it.type) ? it.type : '';
      const [x, y, w, h] = [int(it.x), int(it.y), int(it.w), int(it.h)];
      if (!type || x === null || y === null || w === null || h === null) continue;
      if (typeof it.id !== 'string' || !ID_RE.test(it.id) || taken.has(it.id)) continue;
      const item: DeskItem = { id: it.id, type, x, y, w, h };
      if (type === 'pin') {
        const a = typeof it.addr === 'string' ? norm(it.addr) : null;
        if (!a || !pins.has(a) || pinned.has(a) || w !== 1 || h !== 1) continue;
        item.addr = a;
      }
      const cfg = cleanCfg(it.cfg);
      if (cfg) item.cfg = cfg;
      if (!isFree(screen, cls, x, y, w, h)) continue;
      taken.add(it.id);
      if (item.addr) pinned.add(item.addr);
      screen.items.push(item);
    }
    out.push(screen);
  }
  return out;
}

/**
 * Pages that hold exactly the desk's pins: pin items of pins that are gone are dropped, pins with no item are put on the
 * first free cell (from the first page on; new pages at the end), and there is always one page at least.
 */
export function fitPins(screens: DeskScreen[], cls: Cls, pins: string[]): DeskScreen[] {
  const have = new Set(pins);
  let out = screens.map((s) => ({ ...s, items: s.items.filter((i) => i.type !== 'pin' || (i.addr !== undefined && have.has(i.addr))) }));
  if (!out.length) out = [{ id: 'pg0', items: [] }];
  const placed = new Set(out.flatMap((s) => s.items.flatMap((i) => (i.addr ? [i.addr] : []))));
  const taken = idsOf(out);
  for (const a of pins) {
    if (placed.has(a)) continue;
    const r = placeItem(out, cls, { id: newId('p', taken), type: 'pin', w: 1, h: 1, addr: a });
    if (!r) break;
    out = r.screens;
  }
  return out;
}

/**
 * The first pages of a desk that had none (the old desk, or a new one): the widgets of the seed, the pins in their order,
 * the widgets after. Ids are given by position, so two devices that seed the same desk make the same pages.
 */
export function seedScreens(cls: Cls, pins: string[], seed: SeedLayout, of: LimitsOf): DeskScreen[] {
  let out: DeskScreen[] = [{ id: 'pg0', items: [] }];
  let n = 0;
  const put = (item: Omit<DeskItem, 'x' | 'y'>) => {
    const r = placeItem(out, cls, item, 0, `pg${out.length}`);
    if (r) out = r.screens;
  };
  const widget = (s: SeedWidget) => {
    const l = limitsFor(s.type, cls, of);
    put({ id: `w${n++}`, type: s.type, w: Math.max(l.min[0], Math.min(l.max[0], s.w)), h: Math.max(l.min[1], Math.min(l.max[1], s.h)) });
  };
  seed.before.forEach(widget);
  pins.forEach((a, i) => put({ id: `p${i}`, type: 'pin', w: 1, h: 1, addr: a }));
  seed.after.forEach(widget);
  return out;
}

// ---- edits (null: not possible there) ----

const find = (screens: DeskScreen[], id: string): { page: number; item: DeskItem } | null => {
  for (let p = 0; p < screens.length; p++) { const item = screens[p].items.find((i) => i.id === id); if (item) return { page: p, item }; }
  return null;
};
export const findItem = find;

/** Moves an item to (x, y) of a page (the same or another one). */
export function moveItem(screens: DeskScreen[], cls: Cls, id: string, page: number, x: number, y: number): DeskScreen[] | null {
  const at = find(screens, id);
  if (!at || page < 0 || page >= screens.length) return null;
  const { item } = at;
  const target = page === at.page ? screens[page] : { ...screens[page], items: screens[page].items };
  if (page !== at.page && target.items.length >= ITEMS_MAX) return null;
  if (!isFree(target, cls, x, y, item.w, item.h, id)) return null;
  return screens.map((s, j) => {
    let items = j === at.page ? s.items.filter((i) => i.id !== id) : s.items;
    if (j === page) items = [...items, { ...item, x, y }];
    return items === s.items ? s : { ...s, items };
  });
}

/** Another size of a widget (its corner at the top left stays), within the limits of its type. */
export function resizeItem(screens: DeskScreen[], cls: Cls, id: string, w: number, h: number, of: LimitsOf): DeskScreen[] | null {
  const at = find(screens, id);
  if (!at) return null;
  const l = limitsFor(at.item.type, cls, of);
  if (w < l.min[0] || h < l.min[1] || w > l.max[0] || h > l.max[1]) return null;
  if (!isFree(screens[at.page], cls, at.item.x, at.item.y, w, h, id)) return null;
  return screens.map((s, j) => (j === at.page ? { ...s, items: s.items.map((i) => (i.id === id ? { ...i, w, h } : i)) } : s));
}

/** A new widget of its default size (or smaller down to its least when the page is crowded) on `page` or the next with room. */
export function addWidget(screens: DeskScreen[], cls: Cls, type: string, size: [number, number], of: LimitsOf, page = 0): { screens: DeskScreen[]; page: number; id: string } | null {
  const l = limitsFor(type, cls, of);
  const id = newId('w', idsOf(screens));
  const w0 = Math.max(l.min[0], Math.min(l.max[0], size[0]));
  const h0 = Math.max(l.min[1], Math.min(l.max[1], size[1]));
  // the default size first, then smaller ones on this page, then the default anywhere
  for (let h = h0; h >= l.min[1]; h--) for (let w = w0; w >= l.min[0]; w--) {
    const at = screens[page] ? findSpot(screens[page], cls, w, h) : null;
    if (at) return { screens: screens.map((s, j) => (j === page ? { ...s, items: [...s.items, { id, type, w, h, ...at }] } : s)), page, id };
  }
  const r = placeItem(screens, cls, { id, type, w: w0, h: h0 }, page);
  return r ? { ...r, id } : null;
}

export function removeItem(screens: DeskScreen[], id: string): DeskScreen[] {
  return screens.map((s) => (s.items.some((i) => i.id === id) ? { ...s, items: s.items.filter((i) => i.id !== id) } : s));
}

export function setItemCfg(screens: DeskScreen[], id: string, cfg: Record<string, CfgValue>): DeskScreen[] {
  const c = cleanCfg(cfg);
  return screens.map((s) => ({ ...s, items: s.items.map((i) => {
    if (i.id !== id) return i;
    const { cfg: _old, ...rest } = i;
    void _old;
    return c ? { ...rest, cfg: c } : rest;
  }) }));
}

/** An empty page after `after` (null: 12 already). */
export function addScreen(screens: DeskScreen[], after: number): { screens: DeskScreen[]; page: number } | null {
  if (screens.length >= PAGES_MAX) return null;
  const at = Math.max(0, Math.min(screens.length, after + 1));
  const s = { id: newId('pg', idsOf(screens)), items: [] };
  return { screens: [...screens.slice(0, at), s, ...screens.slice(at)], page: at };
}

/** A page goes with its widgets; its pins stay on the desk and move to free cells of the other pages (fitPins). */
export function removeScreen(screens: DeskScreen[], page: number): DeskScreen[] {
  if (screens.length <= 1 || page < 0 || page >= screens.length) return screens;
  return screens.filter((_, j) => j !== page);
}

/** The page after / before `i` on the cylinder. */
export const wrap = (i: number, n: number): number => (n <= 0 ? 0 : ((i % n) + n) % n);

// ---- two copies ----

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * The pages of one class after a conflict: mine when only I changed them since the copy both started from, else theirs
 * (the pins I added are put on free cells afterwards by fitPins). Pin items of pins that only one side added or removed
 * do not count as a change of the pages: a pin pinned on another device must not undo my new page.
 */
export function mergeScreens(base: DeskScreen[] | undefined, mine: DeskScreen[], theirs: DeskScreen[], common?: Set<string>, cls: Cls = 'pc', lost?: DeskItem[]): DeskScreen[] {
  const strip = (s: DeskScreen[]) => (common ? s.map((p) => ({ ...p, items: p.items.filter((i) => i.type !== 'pin' || (i.addr !== undefined && common.has(i.addr))) })) : s);
  const b = base && strip(base);
  const mineChanged = !b || !sameJson(b, strip(mine));
  const theirsChanged = !b || !sameJson(b, strip(theirs));
  if (!b) return mergeItems([], mine, theirs, cls, lost);
  if (!mineChanged) return theirs;
  if (!theirsChanged) return mine;
  return mergeItems(base!, mine, theirs, cls, lost);
}

/**
 * Both sides changed the pages: theirs, with my own changes item by item on top (a widget I added that finds no place on a
 * full desk goes to `lost`: the caller tells the person, with the text of a note) - the pages and items I added (on their
 * place when it is free there, else on the first free one), the ones I removed, my cfg (a note) and my moves or sizes
 * where the place is free on their pages. Nothing ever overlaps; what does not fit keeps their place.
 */
function mergeItems(base: DeskScreen[], mine: DeskScreen[], theirs: DeskScreen[], cls: Cls, lost?: DeskItem[]): DeskScreen[] {
  const where = (s: DeskScreen[]) => new Map(s.flatMap((p) => p.items.map((i) => [i.id, { page: p.id, item: i }] as const)));
  const bItems = where(base), mItems = where(mine);
  const basePages = new Set(base.map((p) => p.id));
  const minePages = new Set(mine.map((p) => p.id));
  // pages: theirs without the ones I removed (if they hold nothing new of theirs), then the ones I added
  let out: DeskScreen[] = theirs.filter((p) => minePages.has(p.id) || !basePages.has(p.id) || p.items.some((i) => !bItems.has(i.id)))
    .map((p) => ({ ...p, items: [...p.items] }));
  for (const p of mine) if (!basePages.has(p.id) && !out.some((x) => x.id === p.id) && out.length < PAGES_MAX) out.push({ id: p.id, items: [] });
  const pageIx = (id: string) => out.findIndex((p) => p.id === id);
  // removed by me
  for (const [id] of bItems) if (!mItems.has(id)) out = out.map((p) => ({ ...p, items: p.items.filter((i) => i.id !== id) }));
  for (const [id, m] of mItems) {
    const b = bItems.get(id);
    if (b && sameJson(b, m)) continue;
    const at = findItem(out, id);
    if (!b) {
      // added by me (a pin item is placed by fitPins afterwards)
      if (at || m.item.type === 'pin') continue;
      const pi = pageIx(m.page);
      if (pi >= 0 && isFree(out[pi], cls, m.item.x, m.item.y, m.item.w, m.item.h) && out[pi].items.length < ITEMS_MAX) out[pi].items.push({ ...m.item });
      else {
        // anywhere it fits; on a desk too full for it the item is handed back to the caller (lost), never dropped silently
        const r = placeItem(out, cls, m.item, Math.max(0, pi));
        if (r) out = r.screens; else lost?.push({ ...m.item });
      }
      continue;
    }
    // they removed it: a text I changed meanwhile is handed back (lost), the removal stands
    if (!at) { if (!sameJson(b.item.cfg, m.item.cfg) && m.item.cfg) lost?.push({ ...m.item }); continue; }
    let item = at.item;
    // my cfg only when I changed it (a note I cleared is cleared; one I did not touch keeps their text)
    if (!sameJson(b.item.cfg, m.item.cfg)) {
      if (m.item.cfg) item = { ...item, cfg: m.item.cfg };
      else if (item.cfg) { const { cfg: _c, ...rest } = item; void _c; item = rest; }
    }
    out[at.page] = { ...out[at.page], items: out[at.page].items.map((i) => (i.id === id ? item : i)) };
    const geo = (x: DeskItem) => [x.x, x.y, x.w, x.h].join();
    if (geo(b.item) !== geo(m.item) || b.page !== m.page) {
      const pi = pageIx(m.page);
      if (pi >= 0) {
        const moved = { ...item, x: m.item.x, y: m.item.y, w: m.item.w, h: m.item.h };
        const without = out.map((p) => ({ ...p, items: p.items.filter((i) => i.id !== id) }));
        if (isFree(without[pi], cls, moved.x, moved.y, moved.w, moved.h) && (pi === at.page || without[pi].items.length < ITEMS_MAX)) {
          without[pi].items.push(moved);
          out = without;
        }
      }
    }
  }
  return out.length ? out : theirs;
}
