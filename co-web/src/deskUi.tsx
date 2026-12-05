// SPDX-License-Identifier: AGPL-3.0-or-later
import { SkinGlyph } from './SkinGlyph';
// F17a.1 (SPEC §3.6c п. 3.4): the one menu of an icon - the same on the desk, in "All", in Recent and (later) the taskbar:
// Open · Pin to the desk / Remove from the desk · Pin to the taskbar / Unpin · Properties · Copy link. It opens with a right click, a long press, ⋮ or
// Shift+F10 (the Menu key); the icon itself is a Tile. No module and no kind is known here: callers give the items.
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type TouchEvent } from 'react';
import { createPortal } from 'react-dom';

export interface MenuItem { label: string; onPick: () => void; hint?: string; danger?: boolean }

/** What the shell offers the icons: opening an address, pinning, Properties, the link. Everything goes by address. */
export interface NavCtx {
  env: string;
  open: (addr: string) => void;
  /** a route of the shell already known (a chat found by the search): no round trip, so a choice in an overlay can replace its history entry */
  openPath: (to: string) => void;
  pinned: (addr: string) => boolean;
  pin: (addr: string, on: boolean) => void;
  properties: (addr: string) => void;
  copyLink: (addr: string) => void;
  /** F17a.2: the taskbar (a wide window): is it pinned there, pin / unpin (absent: no such item in the menu) */
  taskbarPinned?: (addr: string) => boolean;
  pinTaskbar?: (addr: string, on: boolean) => void;
}

/** The items of the menu of an icon. `closed`: the reader has less than full access - only what is allowed then. */
export function menuItems(ctx: NavCtx, addr: string, o: { closed?: boolean; request?: () => void; pinnable?: boolean } = {}): MenuItem[] {
  const pinned = ctx.pinned(addr);
  const out: MenuItem[] = [];
  if (!o.closed) out.push({ label: 'Open', onPick: () => ctx.open(addr) });
  if (o.request) out.push({ label: 'Ask for access', onPick: o.request });
  if (pinned) out.push({ label: 'Remove from the desk', onPick: () => ctx.pin(addr, false) });
  else if (!o.closed && o.pinnable !== false) out.push({ label: 'Pin to the desk', onPick: () => ctx.pin(addr, true) });
  if (ctx.pinTaskbar && ctx.taskbarPinned) {
    if (ctx.taskbarPinned(addr)) out.push({ label: 'Unpin from the taskbar', onPick: () => ctx.pinTaskbar!(addr, false) });
    else if (!o.closed && o.pinnable !== false) out.push({ label: 'Pin to the taskbar', onPick: () => ctx.pinTaskbar!(addr, true) });
  }
  if (!o.closed) out.push({ label: 'Properties', hint: 'Alt+Enter', onPick: () => ctx.properties(addr) });
  if (!o.closed) out.push({ label: 'Copy link', onPick: () => ctx.copyLink(addr) });
  return out;
}

export function IconMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const back = useRef<Element | null>(document.activeElement);
  useEffect(() => {
    ref.current?.querySelector('button')?.focus();
    const el = back.current;
    return () => { if (el instanceof HTMLElement && el.isConnected) el.focus(); };
  }, []);
  const onKey = (e: KeyboardEvent) => {
    const btns = [...(ref.current?.querySelectorAll('button') || [])];
    const i = btns.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); onClose(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); btns[(i + (e.key === 'ArrowDown' ? 1 : btns.length - 1)) % btns.length]?.focus(); }
  };
  const left = Math.max(4, Math.min(x, window.innerWidth - 220));
  const top = Math.max(4, Math.min(y, window.innerHeight - 40 - items.length * 34));
  return createPortal(
    <div className="co-overlay icon-menu-scrim" onClick={onClose} onContextMenu={(e) => { e.preventDefault(); onClose(); }}>
      <div ref={ref} className="icon-menu" role="menu" style={{ left, top }} onClick={(e) => e.stopPropagation()} onKeyDown={onKey}>
        {items.map((it) => (
          <button key={it.label} type="button" role="menuitem" className={it.danger ? 'danger' : ''}
            onClick={() => { onClose(); it.onPick(); }}>
            <span>{it.label}</span>{it.hint && <kbd>{it.hint}</kbd>}
          </button>
        ))}
      </div>
    </div>,
    document.body,
  );
}

/** The state of one open menu and the handlers that open it (right click, long press, Shift+F10 / Menu key, ⋮). */
export function useIconMenu() {
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const press = useRef<{ t: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
  const swallow = useRef(false);
  const clear = () => { if (press.current) { clearTimeout(press.current.t); press.current = null; } };
  useEffect(() => clear, []);
  const at = (x: number, y: number, items: MenuItem[]) => items.length && setMenu({ x, y, items });
  const trigger = (items: () => MenuItem[]) => ({
    onContextMenu: (e: MouseEvent) => { e.preventDefault(); at(e.clientX, e.clientY, items()); },
    onKeyDown: (e: KeyboardEvent) => {
      if ((e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu') {
        e.preventDefault();
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        at(r.left + 12, r.bottom - 4, items());
      }
    },
    onTouchStart: (e: TouchEvent) => {
      const t = e.touches[0];
      clear();
      press.current = { x: t.clientX, y: t.clientY, t: setTimeout(() => { swallow.current = true; press.current = null; at(t.clientX, t.clientY, items()); }, 520) };
    },
    onTouchMove: (e: TouchEvent) => {
      const t = e.touches[0];
      if (press.current && Math.hypot(t.clientX - press.current.x, t.clientY - press.current.y) > 10) clear();
    },
    onTouchEnd: clear,
    onTouchCancel: clear,
    // the tap that ends a long press must not open the icon
    onClickCapture: (e: MouseEvent) => { if (swallow.current) { swallow.current = false; e.preventDefault(); e.stopPropagation(); } },
  });
  const node = menu ? <IconMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} /> : null;
  return { trigger, node, openAt: at };
}

/** F17a.7: an icon - the picture of a module when there is one (a checked data: svg), else the emoji or letter. */
export function Glyph({ icon, img }: { icon: string; img?: string }) {
  return img ? <span className="glyph-image"><span className="skin-original"><img className="icon-img" src={img} alt="" draggable={false} /></span><SkinGlyph icon={icon} fallback="star" /></span> : <SkinGlyph icon={icon} fallback="star" />;
}

export interface TileProps {
  icon: string;
  /** F17a.7: the picture of a module, drawn instead of icon */
  img?: string;
  label: string;
  /** closed 🔒, stone 🪦, neutral ◻ and the loading state change the look only */
  look?: 'live' | 'closed' | 'stone' | 'neutral' | 'loading';
  badge?: string;
  tag?: string;
  here?: boolean;
  title?: string;
  items: () => MenuItem[];
  onOpen: () => void;
  menu: ReturnType<typeof useIconMenu>;
  draggable?: { onStart: () => void; onOver: () => void; onDrop: () => void; over: boolean };
  children?: ReactNode;
}

/** One icon of the desk, "All" or Recent: a button with its menu (⋮ for those who do not right click). */
export function Tile(p: TileProps) {
  const t = p.menu.trigger(p.items);
  // dragging is for a mouse; on a touch screen a long press is the menu (the browser's own drag would take it)
  const d = p.draggable && window.matchMedia('(pointer: fine)').matches ? p.draggable : undefined;
  return (
    <div className={`tile ${p.look ?? 'live'}${p.here ? ' here' : ''}${d?.over ? ' drop' : ''}`}
      draggable={!!d} onDragStart={d ? (e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', p.label); d.onStart(); } : undefined}
      onDragOver={d ? (e) => { e.preventDefault(); d.onOver(); } : undefined} onDrop={d ? (e) => { e.preventDefault(); d.onDrop(); } : undefined}>
      <button type="button" className="tile-main" title={p.title ?? p.label} {...t} onClick={p.onOpen}>
        <span className="tile-icon" aria-hidden="true"><Glyph icon={p.icon} img={p.img} />{p.badge && <span className="launcher-badge">{p.badge}</span>}</span>
        <span className="tile-label">{p.label}</span>
        {p.tag && <span className="tile-tag">{p.tag}</span>}
      </button>
      <button type="button" className="tile-more" aria-label={`Menu: ${p.label}`} title="Menu (right click, Shift+F10)"
        onClick={(e) => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); p.menu.openAt(r.left, r.bottom, p.items()); }}>⋮</button>
      {p.children}
    </div>
  );
}
