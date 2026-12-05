// SPDX-License-Identifier: AGPL-3.0-or-later
// CO Web 0.170.0 (SPEC §3.6c п. 12): the desk as pages of a grid, as on an Android phone. Pages go round like a
// cylinder (after the last comes the first): a swipe, the wheel or the touchpad, the arrow keys and PageUp/PageDown, the
// dots. Edit mode (✎, or a long press): an item is dragged to a free place (also onto the next page: hold it at the edge),
// a widget is resized by its handles within the limits of its type, nothing overlaps; + Widget opens the picker,
// + Page adds a page, × removes. The keyboard does the same: arrows move, Shift+arrows resize, PageUp/PageDown move to the
// page before / after, Delete removes, Esc ends editing. Every change goes through onEdit (desk.ts / deskPages.ts) and so
// to the server (desk_put).
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as RKeyboardEvent, type PointerEvent as RPointerEvent, type ReactNode,
  type TouchEvent as RTouchEvent, type WheelEvent as RWheelEvent } from 'react';
import { withPages, type Desk, type DeviceClass } from './desk';
import {
  addScreen, addWidget, findItem, findSpot, GRID, isFree, limitsFor, moveItem, PAGES_MAX, removeItem, removeScreen, resizeItem, wrap,
  type DeskItem, type DeskScreen,
} from './deskPages';
import { limitsOf, type WidgetSpec } from './deskWidgets';
import { SkinGlyph } from './SkinGlyph';

const LONG_PRESS_MS = 500;
const EDGE_PX = 28;
const EDGE_HOLD_MS = 650;
const WHEEL_STEP = 60;
const WHEEL_REST_MS = 450;

type Edge = 'e' | 's' | 'se';
interface Drag {
  id: string; mode: 'move' | 'resize'; edge?: Edge; pointerId: number;
  /** where the pointer took the item, in cells from its corner */
  grabX: number; grabY: number;
  x: number; y: number; w: number; h: number; page: number; valid: boolean; moved: boolean;
  startX: number; startY: number; px: number; py: number; cw: number; ch: number;
}

const typing = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
};

/** A scrollable element between the target and the desk that can still scroll in the wheel's direction. */
function scrollsInside(target: EventTarget | null, stop: Element, dy: number): boolean {
  for (let el = target as HTMLElement | null; el && el !== stop; el = el.parentElement) {
    const s = getComputedStyle(el);
    if (/(auto|scroll)/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 1) {
      if (dy > 0 ? el.scrollTop + el.clientHeight < el.scrollHeight - 1 : el.scrollTop > 0) return true;
    }
  }
  return false;
}

export interface DeskGridProps {
  desk: Desk;
  cls: DeviceClass;
  specs: WidgetSpec[];
  onEdit: (fn: (d: Desk) => Desk) => void;
  /** the content of a pin item (the tile of DeskPage) and its name */
  renderPin: (item: DeskItem) => ReactNode;
  pinLabel: (addr: string) => string;
  /** the content of a widget whose type is known */
  renderWidget: (item: DeskItem, spec: WidgetSpec) => ReactNode;
  removePin: (addr: string) => void;
  /** CO Web asks to start editing (the menu of a tile: "Edit the desk") */
  editRequest?: number;
}

export default function DeskGrid({ desk, cls, specs, onEdit, renderPin, pinLabel, renderWidget, removePin, editRequest }: DeskGridProps) {
  const screens = desk.pages[cls];
  const n = screens.length;
  const { cols, rows } = GRID[cls];
  const storeKey = `co.deskPage.${cls}`;
  const [page, setPage] = useState(() => {
    // storage may be denied by the browser's policy: the first page then
    try { const v = Number(sessionStorage.getItem(storeKey)); return Number.isInteger(v) && v >= 0 ? v : 0; } catch { return 0; }
  });
  const cur = wrap(page, n);
  const screen: DeskScreen | undefined = screens[cur];
  const [dir, setDir] = useState<'' | 'next' | 'prev'>('');
  const [editing, setEditing] = useState(false);
  const [drag, setDragState] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const setDrag = (d: Drag | null) => { dragRef.current = d; setDragState(d); };
  const [sheet, setSheet] = useState(false);
  const [say, setSay] = useState('');
  const [swipeX, setSwipeX] = useState(0);
  const grid = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const lp = useRef<{ t: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
  const swallowClick = useRef(false);
  const edgeTimer = useRef<{ side: number; t: ReturnType<typeof setTimeout> } | null>(null);
  const wheel = useRef({ sum: 0, rest: 0 });
  const swipe = useRef<{ x: number; y: number; on: boolean } | null>(null);
  const focusAfter = useRef('');
  const limOf = limitsOf(specs);
  const curRef = useRef(cur);
  curRef.current = cur;

  useEffect(() => { try { sessionStorage.setItem(storeKey, String(cur)); } catch { /* private mode */ } }, [cur, storeKey]);
  useEffect(() => { if (editRequest) setEditing(true); }, [editRequest]);
  useEffect(() => { if (!editing) { setSheet(false); setDrag(null); } }, [editing]);
  useLayoutEffect(() => {
    if (!focusAfter.current) return;
    const el = root.current?.querySelector<HTMLElement>(`[data-item="${focusAfter.current}"]`);
    focusAfter.current = '';
    el?.focus();
  });

  const go = (to: number, d: 'next' | 'prev') => {
    if (n <= 1) return;
    const i = wrap(to, n);
    setDir(d);
    setPage(i);
    setSay(`Page ${i + 1} of ${n}`);
  };
  const next = () => go(curRef.current + 1, 'next');
  const prev = () => go(curRef.current - 1, 'prev');

  /** Applies a change of the pages of this device class; false (and a word for the screen reader) when it is not possible. */
  const change = (fn: (s: DeskScreen[]) => DeskScreen[] | null, done: string, refused: string): boolean => {
    if (!fn(screens)) { setSay(refused); return false; }
    onEdit((d) => { const r = fn(d.pages[cls]); return r ? withPages({ ...d, pages: { ...d.pages, [cls]: r } }) : d; });
    setSay(done);
    return true;
  };

  const specOf = (type: string) => specs.find((s) => s.type === type);
  const labelOf = (it: DeskItem) => (it.type === 'pin' ? pinLabel(it.addr || '') : specOf(it.type)?.title || 'Widget');
  const where = (it: { x: number; y: number; w: number; h: number }) => `column ${it.x + 1}, row ${it.y + 1}${it.w * it.h > 1 ? `, ${it.w} by ${it.h}` : ''}`;

  // ---- pointer: long press, drag, resize ----

  const cellOf = (px: number, py: number) => {
    const r = grid.current!.getBoundingClientRect();
    const cw = r.width / cols, ch = r.height / rows;
    return { cx: (px - r.left) / cw, cy: (py - r.top) / ch, cw, ch, r };
  };

  // the pointer is followed on the window: the grid of a page is drawn anew when the page turns under a dragged item
  const live = useRef({ move: (_e: PointerEvent) => {}, up: (_e: PointerEvent) => {} });
  const unlisten = useRef<() => void>(() => {});
  useEffect(() => () => unlisten.current(), []);
  const begin = (item: DeskItem, mode: 'move' | 'resize', edge: Edge | undefined, px: number, py: number, pointerId: number) => {
    if (!grid.current) return;
    const { cx, cy, cw, ch } = cellOf(px, py);
    unlisten.current();
    const mv = (e: PointerEvent) => live.current.move(e);
    const up = (e: PointerEvent) => live.current.up(e);
    const cancel = (e: PointerEvent) => { if (dragRef.current?.pointerId === e.pointerId) { stopEdge(); setDrag(null); unlisten.current(); } };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    unlisten.current = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', cancel); unlisten.current = () => {}; };
    setDrag({ id: item.id, mode, edge, pointerId, grabX: cx - item.x, grabY: cy - item.y, x: item.x, y: item.y, w: item.w, h: item.h,
      page: curRef.current, valid: true, moved: false, startX: px, startY: py, px, py, cw, ch });
  };

  const onItemDown = (e: RPointerEvent<HTMLDivElement>, item: DeskItem) => {
    if (e.button !== 0) return;
    if (editing) { e.preventDefault(); begin(item, 'move', undefined, e.clientX, e.clientY, e.pointerId); return; }
    // a long press on a tile by touch is its menu (deskUi Tile); by mouse and on widgets it starts editing
    if (e.pointerType === 'touch' && item.type === 'pin') return;
    const x = e.clientX, y = e.clientY, id = e.pointerId;
    clearPress();
    lp.current = { x, y, t: setTimeout(() => {
      lp.current = null;
      swallowClick.current = true;
      setEditing(true);
      try { navigator.vibrate?.(15); } catch { /* not supported */ }
      begin(item, 'move', undefined, x, y, id);
    }, LONG_PRESS_MS) };
  };
  const clearPress = () => { if (lp.current) { clearTimeout(lp.current.t); lp.current = null; } };
  const onEmptyDown = (e: RPointerEvent<HTMLDivElement>) => {
    if (editing || e.button !== 0 || e.target !== e.currentTarget) return;
    clearPress();
    const x = e.clientX, y = e.clientY;
    lp.current = { x, y, t: setTimeout(() => { lp.current = null; setEditing(true); setSay('Editing the desk'); }, LONG_PRESS_MS) };
  };

  const stopEdge = () => { if (edgeTimer.current) { clearTimeout(edgeTimer.current.t); edgeTimer.current = null; } };

  const track = (d: Drag, px: number, py: number): Drag => {
    const { cx, cy } = cellOf(px, py);
    const moved = d.moved || Math.hypot(px - d.startX, py - d.startY) > 5;
    const target = screens[d.page] ?? screen;
    if (!target) return d;
    if (d.mode === 'move') {
      const x = Math.max(0, Math.min(cols - d.w, Math.round(cx - d.grabX)));
      const y = Math.max(0, Math.min(rows - d.h, Math.round(cy - d.grabY)));
      const it = findItem(screens, d.id)?.item;
      const room = d.page === findItem(screens, d.id)?.page || target.items.length < 40;
      return { ...d, x, y, px, py, moved, valid: !!it && room && isFree(target, cls, x, y, d.w, d.h, d.id) };
    }
    const at = findItem(screens, d.id);
    if (!at) return d;
    const l = limitsFor(at.item.type, cls, limOf);
    const w = d.edge === 's' ? at.item.w : Math.max(l.min[0], Math.min(l.max[0], Math.round(cx - at.item.x)));
    const h = d.edge === 'e' ? at.item.h : Math.max(l.min[1], Math.min(l.max[1], Math.round(cy - at.item.y)));
    return { ...d, w, h, px, py, moved, valid: isFree(screens[at.page], cls, at.item.x, at.item.y, w, h, d.id) };
  };

  const onGridMove = (e: RPointerEvent<HTMLDivElement>) => {
    if (lp.current && Math.hypot(e.clientX - lp.current.x, e.clientY - lp.current.y) > 8) clearPress();
  };
  const onMove = (e: PointerEvent) => {
    const d = dragRef.current;
    if (!d || e.pointerId !== d.pointerId) return;
    let nd = track(d, e.clientX, e.clientY);
    if (d.mode === 'move' && grid.current && n > 1) {
      // held at the left or right edge: the page turns and the item goes along
      const r = grid.current.getBoundingClientRect();
      const side = e.clientX < r.left + EDGE_PX ? -1 : e.clientX > r.right - EDGE_PX ? 1 : 0;
      if (!side) stopEdge();
      else if (!edgeTimer.current || edgeTimer.current.side !== side) {
        stopEdge();
        edgeTimer.current = { side, t: setTimeout(() => {
          edgeTimer.current = null;
          const dd = dragRef.current;
          if (!dd) return;
          const to = wrap(curRef.current + side, n);
          go(to, side > 0 ? 'next' : 'prev');
          setDrag(track({ ...dd, page: to }, dd.px, dd.py));
        }, EDGE_HOLD_MS) };
      }
    }
    setDrag(nd);
  };

  const onUp = (e: PointerEvent) => {
    clearPress();
    const d = dragRef.current;
    if (!d || e.pointerId !== d.pointerId) return;
    stopEdge();
    setDrag(null);
    unlisten.current();
    if (!d.moved) return;
    const at = findItem(screens, d.id);
    if (!at) return;
    const label = labelOf(at.item);
    if (!d.valid) { setSay(`${label}: no room there`); return; }
    if (d.mode === 'move') change((s) => moveItem(s, cls, d.id, d.page, d.x, d.y), `${label} moved to ${d.page !== at.page ? `page ${d.page + 1}, ` : ''}${where(d)}`, `${label}: no room there`);
    else change((s) => resizeItem(s, cls, d.id, d.w, d.h, limOf), `${label}: ${d.w} by ${d.h}`, `${label}: no room for that size`);
  };

  live.current = { move: onMove, up: onUp };

  // ---- keyboard ----

  const onItemKey = (e: RKeyboardEvent<HTMLDivElement>, it: DeskItem) => {
    if (e.target !== e.currentTarget) return;
    const label = labelOf(it);
    const dx = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    const dy = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (dx || dy) {
      e.preventDefault();
      e.stopPropagation();
      focusAfter.current = it.id;
      if (e.shiftKey) {
        if (it.type === 'pin') { setSay('A shortcut is one cell'); return; }
        change((s) => resizeItem(s, cls, it.id, it.w + dx, it.h + dy, limOf), `${label}: ${it.w + dx} by ${it.h + dy}`, `${label}: cannot be that size here`);
      } else {
        const x = it.x + dx, y = it.y + dy;
        change((s) => moveItem(s, cls, it.id, cur, x, y), `${label}: ${where({ ...it, x, y })}`, `${label}: no room there`);
      }
      return;
    }
    if (e.key === 'PageDown' || e.key === 'PageUp') {
      e.preventDefault();
      e.stopPropagation();
      if (n <= 1) { setSay('There is one page'); return; }
      const to = wrap(cur + (e.key === 'PageDown' ? 1 : -1), n);
      const spot = findSpot(screens[to], cls, it.w, it.h);
      if (!spot) { setSay(`${label}: no room on page ${to + 1}`); return; }
      focusAfter.current = it.id;
      if (change((s) => moveItem(s, cls, it.id, to, spot.x, spot.y), `${label} moved to page ${to + 1}, ${where({ ...it, ...spot })}`, `${label}: no room on page ${to + 1}`)) {
        go(to, e.key === 'PageDown' ? 'next' : 'prev');
      }
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); remove(it); return; }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setEditing(false); setSay('Editing finished'); }
  };

  const remove = (it: DeskItem) => {
    const label = labelOf(it);
    if (it.type === 'pin' && it.addr) { removePin(it.addr); setSay(`${label} removed from the desk`); return; }
    change((s) => removeItem(s, it.id), `${label} removed`, '');
  };

  const onRootKey = (e: RKeyboardEvent<HTMLDivElement>) => {
    if (e.defaultPrevented || typing(e.target) || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'Escape' && editing) { e.preventDefault(); setEditing(false); setSay('Editing finished'); return; }
    if ((e.target as HTMLElement).closest?.('.dw')) return;
    if (e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); next(); }
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); prev(); }
  };

  // ---- wheel and swipe ----

  const onWheel = (e: RWheelEvent<HTMLDivElement>) => {
    if (dragRef.current || n <= 1 || e.ctrlKey) return;
    const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY);
    const delta = horizontal ? e.deltaX : e.shiftKey ? e.deltaY : e.deltaY;
    if (!horizontal && scrollsInside(e.target, e.currentTarget, e.deltaY)) return;
    const now = Date.now();
    const w = wheel.current;
    if (now < w.rest) { w.rest = now + WHEEL_REST_MS; return; }
    w.sum += delta;
    if (Math.abs(w.sum) >= WHEEL_STEP) {
      if (w.sum > 0) next(); else prev();
      w.sum = 0;
      w.rest = now + WHEEL_REST_MS;
    }
  };
  const onTouchStart = (e: RTouchEvent) => { if (!editing && e.touches.length === 1) swipe.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, on: false }; };
  const onTouchMove = (e: RTouchEvent) => {
    const s = swipe.current;
    if (!s || n <= 1) return;
    const dx = e.touches[0].clientX - s.x, dy = e.touches[0].clientY - s.y;
    if (!s.on && Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.3) { s.on = true; clearPress(); }
    if (s.on) setSwipeX(dx);
  };
  const onTouchEnd = (e: RTouchEvent) => {
    const s = swipe.current;
    swipe.current = null;
    if (!s?.on) return;
    const dx = e.changedTouches[0].clientX - s.x;
    const width = root.current?.clientWidth || 360;
    setSwipeX(0);
    if (Math.abs(dx) > Math.min(90, width * 0.2)) { if (dx < 0) next(); else prev(); }
  };

  // ---- edit actions ----

  const addPage = () => {
    const r = addScreen(screens, cur);
    if (!r) { setSay(`The desk holds ${PAGES_MAX} pages at most`); return; }
    onEdit((d) => { const x = addScreen(d.pages[cls], cur); return x ? withPages({ ...d, pages: { ...d.pages, [cls]: x.screens } }) : d; });
    setDir('next');
    setPage(r.page);
    setSay(`Page ${r.page + 1} added`);
  };
  const dropPage = () => {
    if (n <= 1 || !screen) return;
    const widgets = screen.items.filter((i) => i.type !== 'pin').length;
    const pins = screen.items.length - widgets;
    if (screen.items.length && !window.confirm(`Delete page ${cur + 1}?${widgets ? ` Its ${widgets} widget${widgets > 1 ? 's go' : ' goes'}.` : ''}${pins ? ` Its ${pins} shortcut${pins > 1 ? 's move' : ' moves'} to free places on the other pages.` : ''}`)) return;
    const at = cur;
    onEdit((d) => withPages({ ...d, pages: { ...d.pages, [cls]: removeScreen(d.pages[cls], at) } }));
    setPage(Math.max(0, at - 1));
    setSay(`Page ${at + 1} deleted`);
  };
  const addOne = (spec: WidgetSpec) => {
    const r = addWidget(screens, cls, spec.type, spec.def, limOf, cur);
    setSheet(false);
    if (!r) { setSay('The desk is full'); return; }
    onEdit((d) => {
      const x = addWidget(d.pages[cls], cls, spec.type, spec.def, limOf, cur);
      if (!x) return d;
      // the id the screen reader and the focus follow is the one made here
      const pages = x.screens.map((s) => ({ ...s, items: s.items.map((i) => (i.id === x.id ? { ...i, id: r.id } : i)) }));
      return withPages({ ...d, pages: { ...d.pages, [cls]: pages } });
    });
    if (r.page !== cur) { setDir('next'); setPage(r.page); }
    focusAfter.current = r.id;
    setSay(`${spec.title} added${r.page !== cur ? ` on page ${r.page + 1}` : ''}`);
  };

  // ---- drawing ----

  const dragged = drag ? findItem(screens, drag.id) : null;
  const items = screen?.items ?? [];
  const known = (it: DeskItem) => it.type === 'pin' || !!specOf(it.type);

  return (
    <div ref={root} className={`desk-pager${editing ? ' is-editing' : ''}`} onKeyDown={onRootKey} onWheel={onWheel}
      onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd} onTouchCancel={() => { swipe.current = null; setSwipeX(0); }}
      onClickCapture={(e) => {
        if (swallowClick.current) { swallowClick.current = false; e.preventDefault(); e.stopPropagation(); }
      }}
      onContextMenu={(e) => { if (editing && !(e.target as HTMLElement).closest('[data-desk-ctl]')) e.preventDefault(); }}>
      <div className="desk-stage">
        <div ref={grid} key={`${screen?.id}:${cur}`} className={`desk-grid8 cls-${cls}${dir ? ' slide-' + dir : ''}`} role="list"
          aria-label={`Desk, page ${cur + 1} of ${n}`} style={{ ['--cols' as string]: cols, ['--rows' as string]: rows, transform: swipeX ? `translateX(${swipeX}px)` : undefined }}
          onPointerDown={onEmptyDown} onPointerMove={onGridMove} onPointerUp={clearPress} onPointerCancel={clearPress}>
          {items.filter(known).map((it) => {
            const spec = it.type === 'pin' ? undefined : specOf(it.type);
            const label = labelOf(it);
            const lifted = drag?.id === it.id && drag.mode === 'move' && drag.moved;
            const sizing = drag?.id === it.id && drag.mode === 'resize';
            return (
              <div key={it.id} data-item={it.id} role="listitem"
                className={`desk-item ${it.type === 'pin' ? 'is-pin' : 'is-widget'} t-${it.type.replace(/[^a-z0-9-]/gi, '-')}${lifted ? ' lifted' : ''}${sizing ? ' sizing' : ''}`}
                style={{ gridColumn: `${it.x + 1} / span ${it.w}`, gridRow: `${it.y + 1} / span ${it.h}` }}
                tabIndex={editing ? 0 : undefined}
                aria-label={editing ? `${label}, ${where(it)}. Arrows move, Shift and arrows resize, Page Up or Down to another page, Delete removes.` : undefined}
                onKeyDown={editing ? (e) => onItemKey(e, it) : undefined}
                onPointerDown={(e) => onItemDown(e, it)}>
                <div className="desk-item-body" inert={editing || undefined}>
                  {it.type === 'pin' ? renderPin(it) : spec ? renderWidget(it, spec) : null}
                </div>
                {editing && <div className="desk-shield" aria-hidden="true" />}
                {editing && (
                  <button type="button" data-desk-ctl className="desk-x" aria-label={`Remove ${label}`} title="Remove"
                    onPointerDown={(e) => e.stopPropagation()} onClick={() => remove(it)}>×</button>
                )}
                {editing && it.type !== 'pin' && (['e', 's', 'se'] as Edge[]).map((edge) => (
                  <span key={edge} data-desk-ctl className={`desk-h desk-h-${edge}`} aria-hidden="true" title="Drag to resize"
                    onPointerDown={(e) => { e.stopPropagation(); e.preventDefault(); begin(it, 'resize', edge, e.clientX, e.clientY, e.pointerId); }} />
                ))}
              </div>
            );
          })}
          {drag && drag.moved && drag.page === cur && (
            <div className={`desk-ghost ${drag.valid ? 'ok' : 'bad'}`} aria-hidden="true"
              style={{ gridColumn: `${drag.x + 1} / span ${drag.w}`, gridRow: `${drag.y + 1} / span ${drag.h}` }} />
          )}
          {editing && !items.length && <div className="desk-empty-page muted small" aria-hidden="true">An empty page: + Widget, or drag something here.</div>}
        </div>
        {drag && drag.mode === 'move' && drag.moved && dragged && (
          <div className="desk-avatar" aria-hidden="true"
            style={{ left: drag.px - drag.grabX * drag.cw, top: drag.py - drag.grabY * drag.ch, width: dragged.item.w * drag.cw, height: dragged.item.h * drag.ch }}>
            <span>{labelOf(dragged.item)}</span>
          </div>
        )}
      </div>
      <div className="desk-bar">
        <div className="desk-bar-side" />
        {n > 1 ? (
          <div className="desk-dots" aria-label="Pages of the desk">
            <button type="button" className="desk-turn" aria-label="Previous page" onClick={prev}>‹</button>
            {screens.map((s, i) => (
              <button key={s.id} type="button" className={`desk-dot${i === cur ? ' on' : ''}`} aria-label={`Page ${i + 1} of ${n}`} aria-current={i === cur ? 'page' : undefined}
                onClick={() => go(i, i > cur ? 'next' : 'prev')} />
            ))}
            <button type="button" className="desk-turn" aria-label="Next page" onClick={next}>›</button>
          </div>
        ) : <div className="desk-dots" />}
        <div className="desk-bar-side desk-tools">
          {editing ? (
            <>
              <button type="button" className="btn small" onClick={() => setSheet(true)}>+ Widget</button>
              <button type="button" className="btn small" onClick={addPage} disabled={n >= PAGES_MAX}>+ Page</button>
              {n > 1 && <button type="button" className="btn small ghost" onClick={dropPage}>Delete page</button>}
              <button type="button" className="btn small primary" onClick={() => { setEditing(false); setSay('Editing finished'); }}>Done</button>
            </>
          ) : (
            <button type="button" className="icon-btn desk-edit" aria-label="Edit the desk" title="Edit the desk: move, resize, add widgets and pages (or a long press)"
              onClick={() => { setEditing(true); setSay('Editing the desk. Tab to an item, arrows move it.'); }}><SkinGlyph icon="✎" /></button>
          )}
        </div>
      </div>
      <div className="sr-only" role="status" aria-live="polite">{say}</div>
      {sheet && <WidgetPicker specs={specs} cls={cls} onPick={addOne} onClose={() => setSheet(false)} />}
    </div>
  );
}

/** + Widget: the widgets the person may add, each with a small picture of its default size. */
function WidgetPicker({ specs, cls, onPick, onClose }: { specs: WidgetSpec[]; cls: DeviceClass; onPick: (s: WidgetSpec) => void; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.querySelector<HTMLElement>('button')?.focus();
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); onClose(); } };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const { cols } = GRID[cls];
  return (
    <>
      <div className="app-menu-scrim" onClick={onClose} />
      <div ref={box} className="widget-picker" role="dialog" aria-modal="true" aria-label="Add a widget">
        <div className="wp-head"><b>Add a widget</b><button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>×</button></div>
        <div className="wp-list">
          {specs.map((s) => {
            const w = Math.min(cols, s.def[0]), h = s.def[1];
            return (
              <button type="button" key={s.type} className="wp-item" onClick={() => onPick(s)} aria-label={`${s.title}, ${w} by ${h}: ${s.description}`}>
                <span className={`wp-preview wp-${s.module ? 'module' : s.type}`} style={{ aspectRatio: `${w} / ${h}` }} aria-hidden="true">
                  <span className="wp-icon"><SkinGlyph icon={s.icon} fallback="star" /></span>
                  <span className="wp-lines"><i /><i /><i /></span>
                </span>
                <span className="wp-text"><b>{s.title}</b><small>{s.description}</small><small className="muted">{w}×{h}{s.module ? ` · ${s.module.m.title}` : ''}</small></span>
              </button>
            );
          })}
        </div>
      </div>
    </>
  );
}
