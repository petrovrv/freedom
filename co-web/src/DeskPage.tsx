// SPDX-License-Identifier: AGPL-3.0-or-later
// F17a.1 (SPEC §3.6c п. 1.3, 1.4, 2.3): the desk (Home). Every shortcut is an address with a visiting card, drawn by what
// the server says for this reader on every show: level 4 - icon, name, counter, one tap opens; 1-3 - a plate 🔒 / 🪦 with
// the name; 0 and a missing address - one neutral plate "object" (only the person's own title stays). A shortcut gives no
// access. Order per device class (drag, or the menu); at the bottom the line of a new chat.
import { useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { type Desk, type DeviceClass, type Pin, movePin, ordered, setPinText } from './desk';
import { kindIcon, type Info } from './deskItems';
import { menuItems, Tile, useIconMenu, type MenuItem, type NavCtx } from './deskUi';
import { canRequestAccess } from './objAccess';
import { useCard } from './ObjChips';
import { showCard } from './objOpen';
import { INBOX_ID, type Guess } from './projectGuess';

export interface NewChatProject { id: string; title: string }

function DeskTile({ pin, ctx, info, count, menu, onEdit, onMove, drag }: {
  pin: Pin; ctx: NavCtx; info: Info | null; count: string; menu: ReturnType<typeof useIconMenu>;
  onEdit: (fn: (d: Desk) => Desk) => void; onMove: (delta: number) => void; drag: NonNullable<Parameters<typeof Tile>[0]['draggable']>;
}) {
  const card = useCard(pin.addr);
  let look: 'live' | 'closed' | 'stone' | 'neutral' | 'loading' = 'live';
  let icon = pin.icon || info?.icon || '◻';
  let label = pin.title || info?.label || '…';
  let badge = '';
  const live = !!card && card.status === 'live' && card.level >= 4;
  if (card === undefined) look = info ? 'live' : 'loading';
  else if (card === null) { look = 'neutral'; icon = '◻'; label = pin.title || 'object'; }
  else if (card.status === 'closed') { look = 'closed'; icon = '🔒'; label = card.fn; }
  else if (card.status === 'tombstone') { look = 'stone'; icon = '🪦'; label = card.fn; }
  else {
    icon = pin.icon || (card as { photo?: string }).photo || info?.icon || kindIcon(card.kind);
    label = pin.title || card.fn;
    badge = count;
  }
  const img = !pin.icon && (look === 'live' || look === 'loading') ? info?.img : undefined;
  const rename = () => {
    const t = window.prompt('Name on the desk (up to 40 characters; empty = the name of the object)', pin.title ?? '');
    if (t === null) return;
    const r = setPinText({ pins: [pin], taskbar: [], layout: { phone: [], pc: [] }, rev: 0 }, pin.addr, t, pin.icon ?? '');
    if ('error' in r) { window.alert(r.error); return; }
    onEdit((d) => (setPinText(d, pin.addr, t, pin.icon ?? '') as { desk: Desk }).desk);
  };
  const reicon = () => {
    const i = window.prompt('Icon (one emoji; empty = the icon of the object)', pin.icon ?? '');
    if (i === null) return;
    const r = setPinText({ pins: [pin], taskbar: [], layout: { phone: [], pc: [] }, rev: 0 }, pin.addr, pin.title ?? '', i);
    if ('error' in r) { window.alert(r.error); return; }
    onEdit((d) => (setPinText(d, pin.addr, pin.title ?? '', i) as { desk: Desk }).desk);
  };
  const items = (): MenuItem[] => {
    if (!live) {
      const out: MenuItem[] = [];
      if (canRequestAccess(card)) out.push({ label: 'Ask for access', onPick: () => showCard(pin.addr) });
      if (card === null) out.push({ label: 'Rename…', onPick: rename });
      out.push({ label: 'Remove from the desk', onPick: () => ctx.pin(pin.addr, false) });
      return out;
    }
    const base = menuItems(ctx, pin.addr);
    const at = base.findIndex((x) => x.label === 'Remove from the desk');
    const mine: MenuItem[] = [{ label: 'Rename…', onPick: rename }, { label: 'Icon…', onPick: reicon }, { label: 'Move earlier', onPick: () => onMove(-1) }, { label: 'Move later', onPick: () => onMove(1) }];
    return at < 0 ? [...base, ...mine] : [...base.slice(0, at), ...mine, ...base.slice(at)];
  };
  return (
    <Tile icon={icon} img={img} label={label} look={look} badge={live ? badge : ''} menu={menu} items={items} draggable={drag}
      title={live ? label : look === 'closed' ? `${label} (no access)` : look === 'stone' ? `${label} (gone)` : label}
      onOpen={() => (live ? ctx.open(pin.addr) : card === undefined ? undefined : showCard(pin.addr))} />
  );
}

/** F15.4 (SPEC §3.6b п. 4): the line of a new chat. The project is guessed from the words as they are typed (projectGuess.ts, no model),
 * shown and changeable before sending; without a clear winner the chat goes to the Inbox with the best guess as a hint. */
function NewChatRow({ projects, guess, start }: { projects: NewChatProject[]; guess: (text: string) => Guess | null; start: (projectId: string, text: string) => Promise<void> }) {
  const [pid, setPid] = useState(() => {
    const last = localStorage.getItem('co.deskProject') || '';
    return projects.some((p) => p.id === last) ? last : projects[0]?.id ?? '';
  });
  // the person's own choice for the message being written ('' = the guess decides)
  const [pick, setPick] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const t = text.trim();
  const g = useMemo(() => (t ? guess(t) : null), [t, guess]);
  const titleOf = (id: string) => projects.find((p) => p.id === id)?.title || id;
  const known = (id: string) => id === INBOX_ID || projects.some((p) => p.id === id);
  const remembered = projects.some((p) => p.id === pid) ? pid : projects[0]?.id ?? '';
  // no words yet: the project of the last chat; words: the clear winner, else the Inbox
  const auto = !t ? remembered : g?.confident ? g.projectId : INBOX_ID;
  const chosen = pick && known(pick) ? pick : auto;
  const hint = t && chosen === INBOX_ID && g ? g.projectId : '';
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!chosen || busy) return;
    setBusy(true);
    setErr('');
    try {
      await start(chosen, t);
      if (chosen !== INBOX_ID) { try { localStorage.setItem('co.deskProject', chosen); } catch { /* private mode */ } setPid(chosen); }
      setText('');
      setPick('');
    } catch (x) {
      // the text stays, so the person can send it again
      setErr(x instanceof Error ? x.message : 'Could not start the chat.');
    } finally {
      setBusy(false);
    }
  };
  if (!projects.length) return null;
  return (
    <form className="desk-new" onSubmit={submit}>
      <select value={chosen} disabled={busy} onChange={(e) => setPick(e.target.value)} aria-label="Project of the new chat" title="Project of the new chat">
        {projects.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
        <option value={INBOX_ID}>📥 Inbox (decide later)</option>
      </select>
      <input value={text} onChange={(e) => setText(e.target.value)} disabled={busy} placeholder="New chat: write a message…" aria-label="New chat message" />
      <button type="submit" className="btn primary" disabled={busy} title={t ? 'Start the chat with this message' : 'Open a new chat'}>{t ? 'Send' : 'New chat'}</button>
      {err && <div className="desk-new-hint error-text small" role="alert">{err}</div>}
      {t && !err && (
        <div className="desk-new-hint muted small" role="status">
          {chosen === INBOX_ID
            ? `Goes to the Inbox${hint ? ` — looks like “${titleOf(hint)}”; you can move it there in one tap` : ''}`
            : pick ? `Goes to “${titleOf(chosen)}”` : `Looks like “${titleOf(chosen)}” — change it in the list if not`}
        </div>
      )}
    </form>
  );
}

export default function DeskPage({ desk, cls, error, ctx, info, count, onEdit, onSwipeUp, newChat, overview }: {
  overview?: ReactNode;
  desk: Desk | null; cls: DeviceClass; error: string; ctx: NavCtx;
  info: (addr: string) => Info | null; count: (addr: string) => string;
  onEdit: (fn: (d: Desk) => Desk) => void;
  /** a swipe up on the desk of a phone opens "All" (SPEC §3.6c п. 3.1) */
  onSwipeUp: () => void;
  newChat: { projects: NewChatProject[]; guess: (text: string) => Guess | null; start: (projectId: string, text: string) => Promise<void> };
}) {
  const menu = useIconMenu();
  const [drag, setDrag] = useState<{ from: string; over: string }>({ from: '', over: '' });
  const pins = desk ? ordered(desk, cls) : [];
  // a swipe up that starts on the desk and is not a scroll of it (the desk is at its end or does not scroll at all)
  const swipe = useRef<{ x: number; y: number } | null>(null);
  return (
    <div className="desk" onTouchStart={(e) => { swipe.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }; }}
      onTouchEnd={(e) => {
        const s = swipe.current;
        swipe.current = null;
        const body = e.currentTarget.querySelector('.desk-body');
        const end = !body || body.scrollHeight - body.clientHeight - body.scrollTop < 4;
        if (s && end && s.y - e.changedTouches[0].clientY > 90 && Math.abs(s.x - e.changedTouches[0].clientX) < 60) onSwipeUp();
      }}>
      <div className="desk-body">
        {overview}
        {!desk && <div className="muted small pad">{error === 'offline' ? 'The desk is not available offline yet.' : 'Loading the desk…'}</div>}
        {desk && error === 'unsupported' && <div className="muted small pad">This server does not keep the desk yet: it is saved on this device only.</div>}
        {desk && pins.length === 0 && <div className="muted small pad">Nothing is pinned. Open ▦ All and pin what you use.</div>}
        <div className="desk-grid" role="list" aria-label="Desk">
          {pins.map((pin, i) => (
            <div key={pin.addr} role="listitem" className="desk-cell">
              <DeskTile pin={pin} ctx={ctx} info={info(pin.addr)} count={count(pin.addr)} menu={menu} onEdit={onEdit}
                onMove={(delta) => onEdit((d) => movePin(d, cls, pin.addr, Math.max(0, i + delta)))}
                drag={{ over: drag.over === pin.addr && drag.from !== pin.addr, onStart: () => setDrag({ from: pin.addr, over: '' }),
                  onOver: () => setDrag((s) => (s.over === pin.addr ? s : { ...s, over: pin.addr })),
                  onDrop: () => { const from = drag.from; setDrag({ from: '', over: '' }); if (from && from !== pin.addr) onEdit((d) => movePin(d, cls, from, i)); } }} />
            </div>
          ))}
        </div>
        {error && error !== 'offline' && <div className="error-text small pad" role="alert">{error}</div>}
        {error === 'offline' && desk && <div className="muted small pad">Offline: the last copy of the desk; changes are kept and sent when the connection is back.</div>}
      </div>
      <NewChatRow projects={newChat.projects} guess={newChat.guess} start={newChat.start} />
      {menu.node}
    </div>
  );
}
