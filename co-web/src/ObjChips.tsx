// SPDX-License-Identifier: AGPL-3.0-or-later
// F16b-3 (SPEC §3.4a п. 1.3c, 9a): the visiting-card chip of an aiwb:// address, the common card (also for
// [[card aiwb://…]]) and the popup a chip opens when the object itself may not be opened. All data is what obj_get returned
// for this reader; level 0 and a missing address are one neutral plate.
import { Fragment, useEffect, useState } from 'react';
import { addrCardFields } from './messageCards';
import { dbObjAccessRequest, dbObjAccessStatus, dbObjLinkOpen } from './dbapi';
import { accessText, canAsk, canRequestAccess, cleanNote, NOTE_MAX, type AccessState } from './objAccess';
import { chipView, canOpen, splitAddrs, type CardVia, type ChipView, type ObjCardData } from './objChip';
import { copyObjLink } from './objLink';
import { activateChip, cardCache, hideCard, openObject, typesCache, useShownCard } from './objOpen';
import { isModuleAddr, kindView, uiLang, type ObjTypes } from './objTypes';

/** The card of an address: undefined while loading, null = level 0 or missing. */
export function useCard(addr: string, via?: CardVia): ObjCardData | null | undefined {
  const [card, setCard] = useState<ObjCardData | null | undefined>(() => cardCache.peek(addr, via));
  const chatId = via?.chatId;
  const seq = via?.seq;
  useEffect(() => {
    let gone = false;
    const v = chatId !== undefined && seq !== undefined ? { chatId, seq } : undefined;
    setCard(cardCache.peek(addr, v));
    void cardCache.get(addr, v).then((c) => { if (!gone) setCard(c); });
    // a card forgotten after a grant (cardCache.invalidate) is read again
    let era = cardCache.era;
    const off = cardCache.subscribe(() => {
      const c = cardCache.peek(addr, v);
      // another account: what this component shows is the previous one's card - gone at once, then read again
      if (era !== cardCache.era) { era = cardCache.era; setCard(c); }
      if (c === undefined) void cardCache.get(addr, v).then((x) => { if (!gone) setCard(x); });
      else if (!gone) setCard(c);
    });
    // a card that failed to load (network, server error) is asked again after a short while
    const again = setInterval(() => {
      if (!gone && cardCache.failed(addr, v) && cardCache.peek(addr, v) === undefined) void cardCache.get(addr, v).then((x) => { if (!gone) setCard(x); });
    }, 6000);
    return () => { gone = true; off(); clearInterval(again); };
  }, [addr, chatId, seq]);
  return card;
}

/** The kinds and link types of the modules, read once per session and only for a module's address (the core's need none). */
export function useKindTypes(addr: string): ObjTypes | null | undefined {
  const wanted = isModuleAddr(addr);
  const [types, setTypes] = useState<ObjTypes | null | undefined>(() => (wanted ? typesCache.peek() : undefined));
  useEffect(() => {
    if (!wanted) return;
    let gone = false;
    setTypes(typesCache.peek());
    void typesCache.get().then((t) => { if (!gone) setTypes(t); });
    return () => { gone = true; };
  }, [wanted]);
  return types;
}

function ChipBody({ v }: { v: ChipView }) {
  return (
    <>
      <span className="obj-chip-icon" aria-hidden="true">{v.icon}</span>
      <span className="obj-chip-label">{v.label}</span>
    </>
  );
}

/** The chip of one address; `title` shows the address the author wrote. */
export function ObjChip({ addr, from }: { addr: string; from?: string }) {
  const v = chipView(addr, useCard(addr), useKindTypes(addr));
  return (
    <button type="button" className={`obj-chip ${v.cls}`} title={v.title} onClick={() => { void dbObjLinkOpen(addr); void activateChip(addr, from); }}>
      <ChipBody v={v} />
    </button>
  );
}

/** Plain text (a user's message, a property) with the bare addresses drawn as chips. */
export function ObjText({ text }: { text: string }) {
  const parts = splitAddrs(text);
  return <>{parts.map((p, i) => <Fragment key={i}>{p.addr ? <ObjChip addr={p.addr} /> : p.text}</Fragment>)}</>;
}

/** A button "Copy link" that says "Copied" for a moment. */
export function CopyLinkButton({ addr, className = 'link small', label = 'Copy link' }: { addr: string; className?: string; label?: string }) {
  const [state, setState] = useState<'' | 'ok' | 'fail'>('');
  return (
    <button type="button" className={className} title="Copies the https link and the aiwb:// address"
      onClick={() => void copyObjLink(addr).then((ok) => { setState(ok ? 'ok' : 'fail'); setTimeout(() => setState(''), 1500); })}>
      {state === 'ok' ? 'Copied' : state === 'fail' ? 'Not copied' : label}
    </button>
  );
}

/**
 * F16b-4 (SPEC §3.4a п. 9a.7): "Request access" on the closed door of a card of level 2+ (the owner raised it for me), with
 * an optional note. Sent / Pending / Declined (try again after the date) / Granted (the card is read again). No button below
 * level 2: this component is mounted only for a card that canRequestAccess.
 */
const STATUS_TTL_MS = 30000;
const statusCache = new Map<string, { at: number; p: Promise<AccessState | null> }>();
/** One obj_access_status per address within the TTL, however many chips of it are mounted (as cardCache does for cards). */
function accessStatus(addr: string): Promise<AccessState | null> {
  const hit = statusCache.get(addr);
  if (hit && Date.now() - hit.at < STATUS_TTL_MS) return hit.p;
  const p = dbObjAccessStatus(addr);
  const entry = { at: Date.now(), p };
  statusCache.set(addr, entry);
  // a failed request must not sit in the cache for the TTL
  p.catch(() => { if (statusCache.get(addr) === entry) statusCache.delete(addr); });
  return p;
}

export function AccessRequest({ addr }: { addr: string }) {
  const [state, setState] = useState<AccessState | null>(null);
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  useEffect(() => {
    let gone = false;
    setState(null); setSent(false); setAsking(false);
    void accessStatus(addr).then((s) => { if (!gone && s) setState(s); });
    return () => { gone = true; };
  }, [addr]);
  const send = () => {
    setBusy(true);
    void dbObjAccessRequest(addr, cleanNote(note)).then((s) => {
      setBusy(false); setState(s); setSent(true); setAsking(false);
      statusCache.delete(addr);
      if (s.ok && s.status === 'granted') cardCache.invalidate(addr);
    });
  };
  const text = accessText(state, sent);
  return (
    <div className="obj-access small">
      {text && <div className={`obj-access-state${state?.ok === false ? ' bad' : ''}`}>{text}</div>}
      {canAsk(state) && !asking && <button type="button" className="btn small" disabled={busy} onClick={() => setAsking(true)}>Request access</button>}
      {canAsk(state) && asking && (
        <form className="obj-access-form" onSubmit={(e) => { e.preventDefault(); send(); }}>
          <textarea value={note} maxLength={NOTE_MAX} rows={2} placeholder="Note for the owner (optional)" aria-label="Note for the owner"
            onChange={(e) => setNote(e.target.value)} />
          <div className="obj-access-buttons">
            <button type="submit" className="btn small primary" disabled={busy}>Send request</button>
            <button type="button" className="btn small ghost" disabled={busy} onClick={() => setAsking(false)}>Cancel</button>
          </div>
        </form>
      )}
      {state?.ok && state.status === 'granted' && <button type="button" className="link small" onClick={() => cardCache.invalidate(addr)}>Refresh the card</button>}
    </div>
  );
}

/** The common card of an address, by the reader's level (also the body of the popup). */
export function ObjCardView({ addr, inline, via }: { addr: string; inline?: boolean; via?: CardVia }) {
  const card = useCard(addr, via);
  const types = useKindTypes(addr);
  const f = addrCardFields(card);
  if (card === undefined) return <div className={`obj-card${inline ? ' inline' : ''} muted small`} title={addr}>Loading the card…</div>;
  if (!f || !card) {
    return <div className={`obj-card${inline ? ' inline' : ''} neutral muted small`} title={addr}>◻ Object <code className="addr">{addr}</code></div>;
  }
  return (
    <div className={`obj-card${inline ? ' inline' : ''} ${card.status}`} title={addr}>
      <div className="obj-card-head"><span aria-hidden="true">{card.status === 'live' ? kindView(addr, types, uiLang()).icon ?? f.icon : f.icon}</span> <b>{f.fn}</b> <span className="muted small">{card.status === 'remote' ? '' : kindView(addr, types, uiLang()).title ?? f.kind}</span></div>
      {f.state && <div className="muted small">{f.state}</div>}
      {card.place && <div className="muted small">in {card.place.fn}</div>}
      {f.note && <div className="small">{f.note}</div>}
      {f.abstract && (
        <div className="obj-card-abstract small">
          {f.abstract.marks.length > 0 && <span className="tag">{f.abstract.marks.join(' · ')}</span>}{' '}
          {f.abstract.text}
        </div>
      )}
      {canRequestAccess(card) && <AccessRequest addr={addr} />}
      <div className="obj-card-actions">
        {canOpen(card) && <button type="button" className="link small" onClick={() => void openObject(addr)}>Open</button>}
        <CopyLinkButton addr={addr} />
      </div>
    </div>
  );
}

/** The popup a click on a chip opens when the object is not opened (closed door, stone, no access). Mounted once in App. */
export function ObjPopupHost() {
  const addr = useShownCard();
  useEffect(() => {
    if (!addr) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') hideCard(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [addr]);
  if (!addr) return null;
  return (
    <div className="obj-popup-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) hideCard(); }}>
      <div className="obj-popup" role="dialog" aria-label="Object card">
        <ObjCardView addr={addr} />
        <div className="obj-popup-close"><button type="button" className="btn" onClick={hideCard}>Close</button></div>
      </div>
    </div>
  );
}

// ---- chips in rendered Markdown (HTML string): text nodes are split after the sanitizer, buttons are painted from the cache ----

const SKIP = /^(A|CODE|PRE|BUTTON|SCRIPT|STYLE|TEXTAREA)$/;

function paint(btn: HTMLElement): void {
  const addr = btn.dataset.addr || '';
  const v = chipView(addr, cardCache.peek(addr), typesCache.peek());
  btn.className = `obj-chip ${v.cls}`;
  btn.title = v.title;
  btn.replaceChildren();
  const i = document.createElement('span');
  i.className = 'obj-chip-icon';
  i.setAttribute('aria-hidden', 'true');
  i.textContent = v.icon;
  const l = document.createElement('span');
  l.className = 'obj-chip-label';
  l.textContent = v.label;
  btn.append(i, l);
}

/** Replaces the bare addresses in the text nodes of `root` (outside links and code) with chip buttons; returns a cleanup. */
export function paintChips(root: HTMLElement): () => void {
  const nodes: Text[] = [];
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => {
      if (!n.nodeValue || !n.nodeValue.includes('aiwb://')) return NodeFilter.FILTER_REJECT;
      for (let p = n.parentElement; p && p !== root; p = p.parentElement) {
        if (SKIP.test(p.tagName) || p.classList.contains('katex')) return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  for (let n = w.nextNode(); n; n = w.nextNode()) nodes.push(n as Text);
  let gone = false;
  for (const node of nodes) {
    const parts = splitAddrs(node.nodeValue || '');
    if (!parts.some((p) => p.addr)) continue;
    const frag = document.createDocumentFragment();
    for (const p of parts) {
      if (!p.addr) { frag.append(p.text); continue; }
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.addr = p.addr;
      paint(b);
      frag.append(b);
      const a = p.addr;
      void cardCache.get(a).then(async () => {
        if (isModuleAddr(a)) await typesCache.get();
        if (!gone && b.isConnected) paint(b);
      });
    }
    node.replaceWith(frag);
  }
  return () => { gone = true; };
}

/** Click handler for a container painted by paintChips. */
export function onChipClick(e: { target: EventTarget | null; preventDefault: () => void }): void {
  const b = (e.target as HTMLElement | null)?.closest?.('button.obj-chip[data-addr]') as HTMLElement | null;
  if (!b) return;
  e.preventDefault();
  void activateChip(b.dataset.addr || '');
}
