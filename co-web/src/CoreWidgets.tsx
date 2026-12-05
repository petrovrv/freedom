// SPDX-License-Identifier: AGPL-3.0-or-later
// CO Web 0.170.0 (SPEC §3.6c п. 12): the core's widgets of the desk - Recent chats (one query, recent_chats), Search over
// projects and chats (search_chats), Projects by category, Note (kept in the desk, on every device) and Clock. Each draws
// itself in the box the person gave it (w×h cells); the skin styles them (Grunge: taped scraps, grunge.css).
import { useEffect, useMemo, useRef, useState } from 'react';
import { SkinGlyph } from './SkinGlyph';
import { dbRecentChats, dbSearchChats, type DbChatHit, type DbRecentChat } from './dbapi';
import { categoryOf, homeProjects, readCategories, saveCategory } from './projectCategories';
import type { CfgValue } from './deskPages';
import type { Project } from './types';

export interface WidgetCtx {
  env: string;
  projects: Project[] | null;
  openChat: (projectId: string, chatId: string) => void;
  openProject: (projectId: string) => void;
}

const RECENT_MS = 60_000;

/** Visible and not hidden behind another tab: a widget polls only then. */
function useVisibleTick(ms: number): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') setN((x) => x + 1); }, ms);
    const vis = () => { if (document.visibilityState === 'visible') setN((x) => x + 1); };
    document.addEventListener('visibilitychange', vis);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', vis); };
  }, [ms]);
  return n;
}

const when = (iso: string | null): string => {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  const today = new Date();
  return d.toDateString() === today.toDateString()
    ? d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
};

export function RecentWidget({ ctx, h }: { ctx: WidgetCtx; h: number }) {
  const [rows, setRows] = useState<DbRecentChat[] | null>(null);
  const [state, setState] = useState('Loading chats…');
  const [retry, setRetry] = useState(0);
  const tick = useVisibleTick(RECENT_MS);
  const limit = Math.min(30, Math.max(3, h * 2 + 1));
  useEffect(() => {
    let live = true;
    dbRecentChats(limit).then((r) => {
      if (!live) return;
      if (r === null) { setState('Recent chats unavailable.'); return; }
      setRows(r);
      setState(r.length ? '' : 'No chats yet.');
    }).catch(() => { if (live) setState('Recent chats unavailable.'); });
    return () => { live = false; };
  }, [ctx.env, limit, tick, retry]);
  return (
    <section className="dw dw-recent home-postit recent-patch" aria-label="Recent chats">
      <h2><SkinGlyph icon="🕘" /> Recent chats</h2>
      {state && <p className="dw-state" role="status">{state} {state.includes('unavailable') && <button type="button" className="link patch-retry" onClick={() => setRetry((x) => x + 1)}>Retry</button>}</p>}
      <div className="dw-scroll">
        {(rows || []).map((c) => (
          <button type="button" className="dw-row patch-chat" key={c.projectId + '/' + c.chatId} onClick={() => ctx.openChat(c.projectId, c.chatId)}>
            <SkinGlyph icon="💬" />
            <span className="dw-row-text">{c.title || 'Untitled chat'}<small>{c.projectTitle}{c.updatedUtc ? ' · ' + when(c.updatedUtc) : ''}</small></span>
          </button>
        ))}
      </div>
    </section>
  );
}

export function SearchWidget({ ctx, h }: { ctx: WidgetCtx; h: number }) {
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<DbChatHit[]>([]);
  const [state, setState] = useState('');
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLElement>(null);
  const q = query.trim();
  useEffect(() => {
    let live = true;
    setHits([]);
    if (!q) { setState(''); return; }
    setState('Searching chats…');
    const t = setTimeout(() => {
      dbSearchChats(ctx.env, q.split(/\s+/).slice(0, 10), 30, q).then((rows) => {
        if (!live) return;
        const found = (rows || []).filter((r) => r.score > 0 || r.title.toLocaleLowerCase().includes(q.toLocaleLowerCase()));
        setHits(found);
        setState(rows === null ? 'Chat search unavailable. Try again.' : found.length ? '' : 'No matching chats.');
      }).catch(() => { if (live) setState('Chat search unavailable. Try again.'); });
    }, 300);
    return () => { live = false; clearTimeout(t); };
  }, [q, ctx.env]);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  const projects = q ? homeProjects(ctx.projects).filter((p) => p.title.toLocaleLowerCase().includes(q.toLocaleLowerCase())).slice(0, 6) : [];
  // a short widget shows its results in a sheet over the desk, a tall one inside itself
  const inline = h >= 3;
  const results = q && (inline || open) ? (
    <div className={inline ? 'dw-results' : 'dw-results dw-pop'} role="region" aria-label="Search results">
      {projects.map((p) => (
        <button type="button" className="dw-row" key={'p/' + p.projectId} onClick={() => ctx.openProject(p.projectId)}>
          <SkinGlyph icon="📁" fallback="galaxy" /><span className="dw-row-text">{p.title}<small>project</small></span>
        </button>
      ))}
      {hits.map((c) => (
        <button type="button" className="dw-row" key={c.projectId + '/' + c.chatId} onClick={() => ctx.openChat(c.projectId, c.chatId)}>
          <SkinGlyph icon="💬" />
          <span className="dw-row-text">{c.title || 'Untitled chat'}
            <small>{ctx.projects?.find((p) => p.projectId === c.projectId)?.title || c.projectId}{c.matches[0] ? ' · ' + c.matches[0].slice(0, 140) : ''}</small></span>
        </button>
      ))}
      <p className="dw-state" role="status">{state}</p>
    </div>
  ) : null;
  return (
    <section ref={box} className={`dw dw-search home-postit search-patch${h < 2 ? ' dw-flat' : ''}`} aria-label="Search projects and chats">
      {h >= 2 && <h2><SkinGlyph icon="🔎" /> Find a chat <span className="patch-period">all projects</span></h2>}
      <input type="search" value={query} placeholder="Search projects and chats" aria-label="Search projects and chats"
        onChange={(e) => { setQuery(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)}
        onKeyDown={(e) => { if (e.key === 'Escape') { if (query) setQuery(''); else (e.target as HTMLInputElement).blur(); setOpen(false); } }} />
      {results}
    </section>
  );
}

export function ProjectsWidget({ ctx }: { ctx: WidgetCtx }) {
  const [types, setTypes] = useState(() => readCategories(ctx.env));
  const [filter, setFilter] = useState('');
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    setTypes(readCategories(ctx.env));
    const f = (e: StorageEvent) => { if (e.key === null || e.key.startsWith('co.projectTypes.')) setTypes(readCategories(ctx.env)); };
    window.addEventListener('storage', f);
    return () => window.removeEventListener('storage', f);
  }, [ctx.env]);
  const visible = homeProjects(ctx.projects);
  const cats = useMemo(() => [...new Set(visible.map((p) => categoryOf(p, types)))].sort((a, b) => a.localeCompare(b)), [visible, types]);
  const shown = cats.filter((c) => !filter || c === filter);
  return (
    <section className="dw dw-projects" aria-label="Projects by category">
      <div className="dw-head">
        <h2><SkinGlyph icon="🗂" /> Projects</h2>
        {cats.length > 1 && <select aria-label="Category" value={filter} onChange={(e) => setFilter(e.target.value)}><option value="">All</option>{cats.map((c) => <option key={c}>{c}</option>)}</select>}
        <button type="button" className="link small" aria-pressed={editing} onClick={() => setEditing(!editing)}>{editing ? 'Done' : 'Categories'}</button>
      </div>
      {error && <p role="alert" className="error-text small">{error}</p>}
      {ctx.projects === null ? <p className="dw-state" role="status">Loading projects…</p> : !visible.length ? <p className="dw-state">No projects yet.</p> : null}
      <div className="dw-scroll">
        {shown.map((cat) => {
          const rows = visible.filter((p) => categoryOf(p, types) === cat).sort((a, b) => a.title.localeCompare(b.title));
          return (
            <section className="dw-group" key={cat} aria-label={`${cat} projects`}>
              <h3>{cat}<span className="muted"> {rows.length}</span></h3>
              <div className="dw-tiles">
                {rows.map((p) => (
                  <div className="dw-tile" key={p.projectId}>
                    <button type="button" onClick={() => ctx.openProject(p.projectId)} title={p.title}><SkinGlyph icon="📁" fallback="galaxy" /><span>{p.title}</span></button>
                    {editing && <input aria-label={`Category of ${p.title}`} maxLength={40} defaultValue={cat}
                      onBlur={(e) => { const n = saveCategory(ctx.env, types, p.projectId, e.target.value); if (n) { setTypes(n); setError(''); } else setError('Could not save categories on this device.'); }}
                      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />}
                  </div>
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </section>
  );
}

export function NoteWidget({ cfg, onCfg }: { cfg?: Record<string, CfgValue>; onCfg: (cfg: Record<string, CfgValue>) => void }) {
  const stored = typeof cfg?.text === 'string' ? cfg.text : '';
  const [text, setText] = useState(stored);
  const dirty = useRef(false);
  // the latest text and save, for the flush when the widget goes away (a page turned before the pause ended)
  const latest = useRef({ text, stored, onCfg });
  latest.current = { text, stored, onCfg };
  useEffect(() => () => {
    const l = latest.current;
    if (dirty.current && l.text !== l.stored) { dirty.current = false; l.onCfg(l.text ? { text: l.text } : {}); }
  }, []);
  // another device changed the note: shown unless I am typing in it
  useEffect(() => { if (!dirty.current) setText(stored); }, [stored]);
  useEffect(() => {
    if (!dirty.current) return;
    const t = setTimeout(() => { dirty.current = false; if (text !== stored) onCfg(text ? { text } : {}); }, 900);
    return () => clearTimeout(t);
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <section className="dw dw-note home-postit" aria-label="Note">
      <textarea value={text} maxLength={2000} placeholder="A note…" aria-label="Note"
        onChange={(e) => { dirty.current = true; setText(e.target.value); }}
        onBlur={() => { if (dirty.current) { dirty.current = false; if (text !== stored) onCfg(text ? { text } : {}); } }} />
    </section>
  );
}

export function ClockWidget({ w, h }: { w: number; h: number }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 10_000);
    return () => clearInterval(t);
  }, []);
  return (
    <section className={`dw dw-clock${w * h <= 1 ? ' dw-tiny' : ''}`} aria-label="Clock">
      <time className="dw-time" dateTime={now.toISOString()}>{now.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</time>
      {(w > 1 || h > 1) && <span className="dw-date">{now.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}</span>}
    </section>
  );
}
