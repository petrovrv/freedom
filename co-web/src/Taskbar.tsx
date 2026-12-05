import { SkinGlyph } from './SkinGlyph';
// SPDX-License-Identifier: AGPL-3.0-or-later
// F17a.2 (SPEC §3.6c п. 6): the taskbar of a wide window, at the bottom: ⌂ · ▦ All · the pinned (up to 12) · a separator · the
// recent ones that are not pinned (the living ones with a dot) · on the right ▭ and the tray (the tray itself is the one of the
// header, laid over the free place at the right by CSS, so that a narrower window moves it back without reloading it). The
// open object is lit; Alt+1...9 open the first nine. Every icon has the one menu of deskUi.tsx; what an icon shows comes
// from the card the server gives this reader, as on the desk (a shortcut gives no access).
import { type Info, kindIcon } from './deskItems';
import { Glyph, menuItems, useIconMenu, type MenuItem, type NavCtx } from './deskUi';
import { canRequestAccess } from './objAccess';
import { FullscreenButton } from './FullscreenButton';
import { useCard } from './ObjChips';
import { showCard } from './objOpen';
import type { TaskbarEntry, TaskbarMode } from './taskbarPlan';
import { ALT_SLOTS } from './taskbarPlan';

export interface TaskbarProps {
  mode: Exclude<TaskbarMode, 'none'>;
  pinned: TaskbarEntry[];
  recent: TaskbarEntry[];
  ctx: NavCtx;
  info: (addr: string) => Info | null;
  /** the name and icon Recent remembered, for an address whose card is not there yet */
  remembered: (addr: string) => { title: string; icon?: string } | undefined;
  count: (addr: string) => string;
  hereAddr?: string;
  live: Set<string>;
  atDesk: boolean;
  allOpen: boolean;
  recentsOpen: boolean;
  /** something waits (the dot of ▦ All) */
  dot: boolean;
  onDesk: () => void;
  onAll: () => void;
  onRecents: () => void;
  onMove: (addr: string, delta: number) => void;
}

function Item({ e, slot, p, menu }: { e: TaskbarEntry; slot: number; p: TaskbarProps; menu: ReturnType<typeof useIconMenu> }) {
  const card = useCard(e.addr);
  const info = p.info(e.addr);
  const mem = p.remembered(e.addr);
  const live = !!card && card.status === 'live' && card.level >= 4;
  let icon = info?.icon || mem?.icon || '◻';
  let label = info?.label || mem?.title || '…';
  let look: 'live' | 'closed' | 'stone' | 'neutral' = 'live';
  if (card === null) { look = 'neutral'; icon = '◻'; label = 'object'; }
  else if (card && card.status === 'closed') { look = 'closed'; icon = '🔒'; label = card.fn; }
  else if (card && card.status === 'tombstone') { look = 'stone'; icon = '🪦'; label = card.fn; }
  else if (card) { icon = (card as { photo?: string }).photo || info?.icon || mem?.icon || kindIcon(card.kind); label = card.fn || label; }
  const badge = live ? p.count(e.addr) : '';
  const img = look === 'live' ? info?.img : undefined;
  const items = (): MenuItem[] => {
    if (!live) {
      const out: MenuItem[] = [];
      if (canRequestAccess(card)) out.push({ label: 'Ask for access', onPick: () => showCard(e.addr) });
      if (e.pinned) out.push({ label: 'Unpin from the taskbar', onPick: () => p.ctx.pinTaskbar?.(e.addr, false) });
      return out;
    }
    const base = menuItems(p.ctx, e.addr);
    return e.pinned ? [...base, { label: 'Move earlier', onPick: () => p.onMove(e.addr, -1) }, { label: 'Move later', onPick: () => p.onMove(e.addr, 1) }] : base;
  };
  const here = p.hereAddr === e.addr;
  const alive = p.live.has(e.addr);
  const title = `${label}${slot < ALT_SLOTS ? ` (Alt+${slot + 1})` : ''}${look === 'closed' ? ' - no access' : look === 'stone' ? ' - gone' : ''}`;
  return (
    <button type="button" className={`tb-item ${look}${here ? ' here' : ''}`} title={title} aria-label={label} aria-current={here ? 'page' : undefined}
      {...menu.trigger(items)}
      onClick={() => (live ? p.ctx.open(e.addr) : card === undefined ? undefined : showCard(e.addr))}>
      <span className="tb-icon" aria-hidden="true"><Glyph icon={icon} img={img} />{badge && <span className="launcher-badge">{badge}</span>}{alive && <span className="tb-live" />}</span>
      {p.mode === 'full' && <span className="tb-label">{label}</span>}
    </button>
  );
}

export default function Taskbar(p: TaskbarProps) {
  const menu = useIconMenu();
  return (
    <nav className={`taskbar tb-${p.mode}`} aria-label="Taskbar">
      <button type="button" className={`tb-item tb-fixed${p.atDesk ? ' here' : ''}`} title="Desk (Alt+Shift+D)" aria-label="Desk" aria-current={p.atDesk ? 'page' : undefined} onClick={p.onDesk}>
        <span className="tb-icon" aria-hidden="true"><SkinGlyph icon={"\u2302"} /></span>
      </button>
      <button type="button" className={`tb-item tb-fixed${p.allOpen ? ' here' : ''}`} title="All: search, apps, projects, folders, Settings (Ctrl+K)" aria-label="All" aria-haspopup="dialog" aria-expanded={p.allOpen} onClick={p.onAll}>
        <span className="tb-icon" aria-hidden="true"><SkinGlyph icon={"\u25a6"} />{p.dot && <span className="launcher-dot" />}</span>
      </button>
      <div className="tb-items" role="list">
        {p.pinned.map((e, i) => <div key={e.addr} role="listitem" className="tb-cell"><Item e={e} slot={i} p={p} menu={menu} /></div>)}
        {p.pinned.length > 0 && p.recent.length > 0 && <span className="tb-sep" role="separator" />}
        {p.recent.map((e, i) => <div key={e.addr} role="listitem" className="tb-cell"><Item e={e} slot={p.pinned.length + i} p={p} menu={menu} /></div>)}
      </div>
      <button type="button" className={`tb-item tb-fixed${p.recentsOpen ? ' here' : ''}`} title="Recent (Alt+Shift+R)" aria-label="Recent" aria-expanded={p.recentsOpen} onClick={p.onRecents}>
        <span className="tb-icon" aria-hidden="true"><SkinGlyph icon={"\u25f7"} /></span><span className="tb-label">Recent</span>
      </button>
      <FullscreenButton className="tb-item tb-fixed" />
      <div className="tb-tray-slot" aria-hidden="true" />
      {menu.node}
    </nav>
  );
}
