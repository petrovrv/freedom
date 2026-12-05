import { SkinGlyph } from './SkinGlyph';
// SPDX-License-Identifier: AGPL-3.0-or-later
// F17a.1 (SPEC §3.6c п. 3): "All" (was the launcher ▦). A big panel over the centre on a computer, the whole screen on a
// phone. At the top the search (Ctrl+K, with the cursor in it at once): projects and chats by title (also typed in the
// other keyboard layout), apps, Settings tiles and service folders; below, the sections Apps · Projects · Folders ·
// Settings. Chats are reached through the Explorer and the search - there is no list of all chats. Every icon has the
// one menu (deskUi.tsx); the lists are what the reader's own lists hold, the card of the server decides on the desk.
import { useEffect, useMemo, useRef, useState } from 'react';
import { deskAddr } from './desk';
import { CORE_APPS, CORE_FOLDERS, settingTiles, type Info } from './deskItems';
import { menuItems, Tile, useIconMenu, type NavCtx } from './deskUi';
import { quickJump, swapLayout } from './explorerTree';
import { shellApps, type ModuleInfo } from './extBridge';
import { useHistoryOverlay } from './navHistory';
import type { Chat, Project } from './types';

export interface AllProps {
  open: boolean;
  onClose: () => void;
  ctx: NavCtx;
  modules: ModuleInfo[];
  projects: Project[];
  chatsOf: (projectId: string) => Chat[] | null;
  loadAll: () => void;
  count: (addr: string) => string;
  /** an app that is new for this person (not pinned, not seen before) */
  isNew: (addr: string) => boolean;
  /** the contextual tiles of Settings: this chat, this project */
  here: { chat: boolean; project: boolean };
  onSettingsPanel: (kind: 'chat' | 'project') => void;
  family: boolean;
}

interface Entry { addr: string; icon: string; img?: string; label: string; title?: string; kind: Info['kind']; where?: string; tag?: string; path?: string }

const has = (label: string, q: string) => {
  const l = label.toLowerCase();
  return l.includes(q) || l.includes(swapLayout(q));
};

export default function AllPanel(p: AllProps) {
  const { open, ctx } = p;
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const inp = useRef<HTMLInputElement>(null);
  const menu = useIconMenu();
  const close = () => { setQ(''); p.onClose(); };
  useHistoryOverlay(open, close);
  useEffect(() => {
    if (!open) return;
    setQ('');
    setSel(0);
    p.loadAll();
    const t = setTimeout(() => inp.current?.focus(), 30);
    return () => clearTimeout(t);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open) return;
    const f = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('.icon-menu-scrim')) return;
      e.preventDefault();
      if (q) setQ(''); else close();
    };
    window.addEventListener('keydown', f);
    return () => window.removeEventListener('keydown', f);
  }, [open, q]); // eslint-disable-line react-hooks/exhaustive-deps

  // Explorer, Family, the apps of the modules in the order of the module list, Settings last (as the old tiles of ▦)
  const core = (id: string): Entry => ({ addr: deskAddr.coreApp(ctx.env, id), ...CORE_APPS[id], kind: 'app' });
  const apps: Entry[] = useMemo(() => [
    core('explorer'), ...(p.family ? [core('family')] : []),
    ...shellApps(p.modules).map((a): Entry => ({ addr: deskAddr.app(ctx.env, a.m.id, a.ui.id), icon: a.icon, img: a.img, label: a.label, title: a.ui.title || a.m.description || a.label, kind: 'app' })),
    core('settings'),
  ].map((e) => (p.isNew(e.addr) ? { ...e, tag: 'new' } : e)), [p.modules, p.family, ctx.env, p.isNew]); // eslint-disable-line react-hooks/exhaustive-deps
  const projects: Entry[] = p.projects.filter((x) => !x.family && !x.inbox && !x.archived)
    .map((x) => ({ addr: deskAddr.project(x.environmentId || ctx.env, x.projectId), icon: '📁', label: x.title || x.projectId, kind: 'project' as const }));
  const folders: Entry[] = Object.entries(CORE_FOLDERS).map(([id, f]) => ({ addr: deskAddr.folder(ctx.env, id), ...f, kind: 'folder' as const }));
  const settings: Entry[] = settingTiles(ctx.env, p.modules).map((s) => ({ addr: s.addr, icon: s.icon, img: s.img, label: s.label, title: s.title, kind: 'setting' as const }));

  const envOfProject = (pid: string) => p.projects.find((x) => x.projectId === pid)?.environmentId || ctx.env;
  const query = q.trim().toLowerCase();
  const hits: Entry[] = useMemo(() => {
    if (!query) return [];
    const local = [...apps, ...folders, ...settings].filter((e) => has(e.label, query));
    const found = quickJump(query, p.projects, p.chatsOf, 20).map((h): Entry => h.chatId
      ? { addr: deskAddr.chat(envOfProject(h.projectId), h.chatId), icon: '💬', label: h.title, kind: 'chat', where: h.where, path: `/e/${encodeURIComponent(ctx.env)}/p/${encodeURIComponent(h.projectId)}/c/${encodeURIComponent(h.chatId)}` }
      : { addr: deskAddr.project(envOfProject(h.projectId), h.projectId), icon: '📁', label: h.title, kind: 'project' });
    return [...local, ...found];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, apps, p.projects, p.chatsOf, ctx.env]);
  useEffect(() => setSel(0), [query]);

  if (!open) return null;
  // a choice closes "All" first; a chat from the search goes by its route at once (an overlay's history entry is replaced)
  const choose = (e: Entry) => { close(); if (e.path) ctx.openPath(e.path); else ctx.open(e.addr); };
  const entryCtx = (e: Entry): NavCtx => ({ ...ctx, open: () => choose(e), properties: (a) => { close(); ctx.properties(a); } });
  const tile = (e: Entry, i?: number) => (
    <Tile key={e.addr} icon={e.icon} img={e.img} label={e.label} title={e.title ?? e.label} tag={e.tag} badge={p.count(e.addr)} menu={menu}
      here={i !== undefined && i === sel} items={() => menuItems(entryCtx(e), e.addr)} onOpen={() => choose(e)} />
  );
  const section = (title: string, list: Entry[], extra?: React.ReactNode) => (
    <section className="all-section" key={title}>
      <h3>{title}</h3>
      <div className="tile-grid">{list.map((e) => tile(e))}{extra}</div>
    </section>
  );
  const ctxTile = (key: string, icon: string, label: string, title: string, on: () => void) => (
    <div key={key} className="tile live"><button type="button" className="tile-main" title={title} onClick={() => { close(); on(); }}>
      <span className="tile-icon" aria-hidden="true"><SkinGlyph icon={icon} fallback="star" /></span><span className="tile-label">{label}</span></button></div>
  );
  return (
    <div className="co-overlay all-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="all-pop" role="dialog" aria-label="All">
        <div className="all-head">
          <input ref={inp} className="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search… (Ctrl+K)" title="Search projects, chats, apps and settings"
            aria-label="Search" onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(hits.length - 1, s + 1)); }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
              else if (e.key === 'Enter' && hits[sel]) { e.preventDefault(); choose(hits[sel]); }
            }} />
          <button type="button" className="launcher-close" aria-label="Close" onClick={close}>×</button>
        </div>
        <div className="all-body">
          {query ? (
            hits.length ? (
              <ul className="all-hits" role="listbox" aria-label="Results">
                {hits.map((e, i) => (
                  <li key={e.addr} role="option" aria-selected={i === sel} className={i === sel ? 'sel' : ''} onMouseEnter={() => setSel(i)}>
                    <button type="button" onClick={() => choose(e)} {...menu.trigger(() => menuItems(entryCtx(e), e.addr))}>
                      <span className="ex-icon" aria-hidden="true"><SkinGlyph icon={e.icon} fallback="star" /></span>
                      <span className="ex-title">{e.label}</span>
                      <span className="ex-where">{e.where || e.kind}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : <div className="muted small pad">Nothing found.</div>
          ) : (
            <>
              {section('Apps', apps)}
              {section('Projects', projects)}
              {section('Folders', folders)}
              {section('Settings', settings, [
                p.here.chat && ctxTile('chat', 'ⓘ', 'Chat properties', 'Permissions, device, modes, context of the folders, sharing, rename, move, delete (Alt+Enter)', () => p.onSettingsPanel('chat')),
                p.here.project && ctxTile('project', '📁', 'Project properties', 'Instructions, memory, context for its chats, schedules, sharing, files', () => p.onSettingsPanel('project')),
              ])}
            </>
          )}
        </div>
        {menu.node}
      </div>
    </div>
  );
}
