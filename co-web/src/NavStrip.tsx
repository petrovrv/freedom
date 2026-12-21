// SPDX-License-Identifier: AGPL-3.0-or-later
import { SkinGlyph } from './SkinGlyph';
// F17a.1 (SPEC §3.6c п. 4): the strip "← | ⌂ | ▭ | name" over any open object (chat, app, folder, Settings) and the Recent
// panel behind ▭: cards of chats, apps, folders, projects and Settings mixed, the freshest first, the living ones marked;
// ✕ removes one from the list (an app is unloaded), "Clear all" empties it.
import { useEffect } from 'react';
import { useHistoryOverlay } from './navHistory';
import { recentShown, type RecentCardState, type RecentItem } from './recent';
import { useCard } from './ObjChips';
import { cardCache } from './objOpen';
import { FullscreenButton } from './FullscreenButton';
import { Glyph } from './deskUi';

export function NavStrip({ title, icon, img, atDesk, dot, onBack, onForward, backEnabled, forwardEnabled, onDesk, onRecents, recentsOpen, projectLink }: {
  onForward: () => void; backEnabled: boolean; forwardEnabled: boolean;
  /** F17a.3: an open app that is for a project (or chat): "💬 Project" opens it */
  projectLink?: { label: string; onOpen: () => void };
  title: string; icon?: string; /** F17a.7 */ img?: string; atDesk: boolean; /** something waits (the dot of ▦ All is on ⌂ too) */ dot?: boolean; onBack: () => void; onDesk: () => void; onRecents: () => void; recentsOpen: boolean;
}) {
  return (
    <div className="app-bar nav-strip">
      <button type="button" className="app-bar-back" title="Back (Esc, Alt+←)" aria-label="Back" disabled={!backEnabled} onClick={onBack}><span aria-hidden="true">←</span></button>
      <button type="button" className="app-bar-back" title="Forward (Alt+→)" aria-label="Forward" disabled={!forwardEnabled} onClick={onForward}><span aria-hidden="true">→</span></button>
      <button type="button" className={`nav-desk${atDesk ? ' here' : ''}`} title="Desk (Alt+Shift+D)" aria-label="Desk" aria-current={atDesk ? 'page' : undefined} onClick={onDesk}><SkinGlyph icon={"\u2302"} />{dot && <span className="launcher-dot" aria-hidden="true" />}</button>
      <button type="button" className={`nav-recent${recentsOpen ? ' here' : ''}`} title="Recent (Alt+Shift+R)" aria-label="Recent" aria-expanded={recentsOpen} onClick={onRecents}><SkinGlyph icon={"\u25ad"} /></button>
      <span className="app-bar-title">
        {(icon || img) && <span className="app-bar-icon" aria-hidden="true"><Glyph icon={icon || ''} img={img} /></span>}
        <span className="app-bar-name">{title}</span>
      </span>
      {projectLink && (
        <button type="button" className="nav-project" title={`Open the project of this app: ${projectLink.label}`} aria-label={`Project: ${projectLink.label}`} onClick={projectLink.onOpen}><SkinGlyph icon="💬" /> Project</button>
      )}
      <FullscreenButton className="nav-full" />
    </div>
  );
}

export interface RecentCard { item: RecentItem; label: string; icon: string; /** F17a.7 */ img?: string; kindLabel: string; /** 0.174.2: the project a chat is in (from the current lists), shown after the kind */ where?: string; live: boolean; here: boolean; badge: string }

/** The row of Recent. A chat or a project is named by its current card, never by the title remembered when it was opened. */
function RecentRowShown({ c, card, failed, onOpen, onRemove }: { c: RecentCard; card: RecentCardState; failed?: boolean; onOpen: (c: RecentCard) => void; onRemove: (c: RecentCard) => void }) {
  const shown = recentShown(c.item, { label: c.label, icon: c.icon }, card, failed);
  // the project of a chat: the card's place (live, with the reader's rights), else the current lists
  const place = card && card.status === 'live' ? card.place : undefined;
  const where = c.item.kind !== 'chat' || (card === null && !failed) || (card && card.status !== 'live') ? '' : (place?.kind === 'project' ? place.fn : '') || c.where || '';
  return (
    <li className={`recent-card${c.here ? ' here' : ''}`}>
      <button type="button" className="recent-open" onClick={() => onOpen(c)} title={shown.label}>
        <span className="tile-icon" aria-hidden="true"><Glyph icon={shown.icon} img={c.img} />{c.badge && <span className="launcher-badge">{c.badge}</span>}</span>
        <span className="recent-text"><span className="recent-label">{shown.label || '…'}</span><span className="muted small recent-sub">{c.kindLabel}{where ? ` · ${where}` : ''}{c.live ? ' · live' : ''}</span></span>
        {c.live && <span className="live-dot" aria-label="Alive" title="Kept alive in the background" />}
      </button>
      <button type="button" className="recent-x" aria-label={`Remove ${shown.label} from Recent`} title="Remove from the list" onClick={() => onRemove(c)}>✕</button>
    </li>
  );
}
function RecentRowObj(p: { c: RecentCard; onOpen: (c: RecentCard) => void; onRemove: (c: RecentCard) => void }) {
  const card = useCard(p.c.item.addr);
  return <RecentRowShown {...p} card={card as RecentCardState} failed={card === null && cardCache.failed(p.c.item.addr)} />;
}

/** The cards of Recent: the panel (▭) and the folder page (F15.4) show the same list. */
export function RecentList({ cards, onOpen, onRemove }: { cards: RecentCard[]; onOpen: (c: RecentCard) => void; onRemove: (c: RecentCard) => void }) {
  return (
    <ul className="recent-cards">
      {cards.map((c) => (c.item.kind === 'chat' || c.item.kind === 'project'
        ? <RecentRowObj key={c.item.addr} c={c} onOpen={onOpen} onRemove={onRemove} />
        : <RecentRowShown key={c.item.addr} c={c} card={undefined} onOpen={onOpen} onRemove={onRemove} />))}
    </ul>
  );
}

export function RecentsPanel({ open, cards, onClose, onOpen, onRemove, onClear }: {
  open: boolean; cards: RecentCard[]; onClose: () => void; onOpen: (c: RecentCard) => void; onRemove: (c: RecentCard) => void; onClear: () => void;
}) {
  useHistoryOverlay(open, onClose);
  useEffect(() => {
    if (!open) return;
    const f = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('.icon-menu-scrim')) { e.preventDefault(); onClose(); } };
    window.addEventListener('keydown', f);
    return () => window.removeEventListener('keydown', f);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="co-overlay all-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="all-pop recents-pop" role="dialog" aria-label="Recent">
        <div className="all-head">
          <b className="recents-title">Recent</b>
          <span className="spacer" />
          {cards.length > 0 && <button type="button" className="btn tiny" onClick={onClear}>Clear all</button>}
          <button type="button" className="launcher-close" aria-label="Close" onClick={onClose}>×</button>
        </div>
        <div className="all-body">
          {cards.length === 0 && <div className="muted small pad">Nothing opened yet on this device.</div>}
          <RecentList cards={cards} onOpen={onOpen} onRemove={onRemove} />
        </div>
      </div>
    </div>
  );
}
