// SPDX-License-Identifier: AGPL-3.0-or-later
// F15.4 (SPEC §3.6b п. 4): two virtual folders of the Explorer root and the desk - 📥 Inbox (the chats that have no project yet,
// each with a hint "move to <project>" that moves it by one tap; the move is the one of F15.2) and 🕘 Recent (the list of this
// browser, the same cards as the ▭ panel; a shortcut there brings no context). Both show the data, they hold no copy.
import { useCallback, useEffect, useRef, useState } from 'react';
import { categorize } from './errors';
import { useInterval } from './hooks';
import { RecentList, type RecentCard } from './NavStrip';
import { hintFor, inboxChats, type GuessProject } from './projectGuess';
import type { Chat, Project } from './types';
import { formatLocal } from './util';
import { listChats } from './workbench';

const POLL_MS = 60000;

export function IncomingPage({ own, inbox, pool, onMove, onOpenChat }: {
  /** the folders are the signed-in person's own */
  own: boolean;
  /** the Inbox project of this environment; none yet = nothing was ever put there */
  inbox: Project | undefined;
  /** the projects a chat may go to (own, writable, not archived), with the words that identify them */
  pool: GuessProject[];
  onMove: (chat: Chat, projectId: string) => Promise<void>;
  onOpenChat: (projectId: string, chatId: string) => void;
}) {
  const [chats, setChats] = useState<Chat[] | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const current = useRef(inbox?.projectId);
  current.current = inbox?.projectId;
  const load = useCallback(() => {
    const p = inbox;
    if (!p) { setChats([]); return; }
    void listChats(p).then((l) => { if (current.current === p.projectId) { setChats(inboxChats(l)); setErr(''); } })
      .catch((e) => { if (current.current === p.projectId) setErr(categorize(e).message); });
  }, [inbox]);
  useEffect(() => { if (own) load(); }, [own, load]);
  useInterval(load, POLL_MS, own);
  if (!own) return <div className="svc-page"><p className="muted">No such folder.</p></div>;
  const titleOf = (id: string) => pool.find((x) => x.id === id)?.title || id;
  const move = async (c: Chat, pid: string) => {
    setBusy(c.chatId);
    setErr('');
    try { await onMove(c, pid); load(); } catch (e) { setErr(categorize(e).message); } finally { setBusy(''); }
  };
  return (
    <div className="svc-page">
      <h2 className="svc-title"><span aria-hidden="true">📥</span> Inbox</h2>
      <p className="muted small">Chats that have no project yet. Move each to its project (one tap on the hint, or choose another); a chat takes the context of its new project from its next message on.</p>
      {err && <p className="error-text small" role="alert">{err}</p>}
      {chats === null && <p className="muted small">Loading…</p>}
      {chats !== null && chats.length === 0 && <p className="muted">Nothing here. A message written on the desk without a clear project lands here.</p>}
      <ul className="svc-list">
        {(chats || []).map((c) => {
          const hint = hintFor(c, pool);
          return (
            <li key={c.chatId} className="svc-row">
              <div className="svc-main">
                <button type="button" className="linklike svc-name" onClick={() => inbox && onOpenChat(inbox.projectId, c.chatId)} title="Open the chat">{c.title || 'New chat'}</button>
                <span className="svc-when muted small">{formatLocal(c.updatedUtc)}</span>
              </div>
              <div className="svc-actions">
                {hint && <button type="button" className="btn tiny primary" disabled={busy === c.chatId} onClick={() => void move(c, hint)} title="Move the chat to this project">Move to “{titleOf(hint)}”</button>}
                <select value="" disabled={busy === c.chatId || !pool.length} aria-label={`Move “${c.title}” to…`} onChange={(e) => { if (e.target.value) void move(c, e.target.value); }}>
                  <option value="">{hint ? 'Other…' : 'Move to…'}</option>
                  {pool.filter((x) => x.id !== hint).map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}
                </select>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function RecentPage({ own, cards, onOpen, onRemove, onClear }: {
  own: boolean; cards: RecentCard[]; onOpen: (c: RecentCard) => void; onRemove: (c: RecentCard) => void; onClear: () => void;
}) {
  if (!own) return <div className="svc-page"><p className="muted">No such folder.</p></div>;
  return (
    <div className="svc-page">
      <h2 className="svc-title"><span aria-hidden="true">🕘</span> Recent</h2>
      <p className="muted small">What you opened lately on this device, chats, folders, projects and apps mixed. A shortcut here brings no context.</p>
      {cards.length > 0 && <p><button type="button" className="btn tiny" onClick={onClear}>Clear all</button></p>}
      {cards.length === 0 && <p className="muted">Nothing opened yet on this device.</p>}
      <RecentList cards={cards} onOpen={onOpen} onRemove={onRemove} />
    </div>
  );
}
