// SPDX-License-Identifier: AGPL-3.0-or-later
// 10e (SPEC §3.6b "служебные папки", §3.6c): the service folders of the Explorer root and of the desk - ⏳ Waiting for you
// (the inbox, InboxView), ⏰ Schedule, 🛡 Watchers, ⚙️ System. A folder is a query to the data each time, never a copy:
// Schedule = the site's own tasks and the services of modules (server op folder_get) + schedules.json of the projects (Drive);
// Watchers = until F15.3 the same services, marked; System = what a new agent session starts from (Instincts, Reflexes, the
// General context, Corrections, Dossier, Memory, rules of modules) to view, and to edit by the level of rights the server gives.
import { useCallback, useEffect, useRef, useState } from 'react';
import { describeCron } from './Schedules';
import { INSTINCTS } from './contextLevels';
import { dbDossierGet, dbFolderCounts, dbFolderGet, type FolderCounts, type FolderData, type FolderItem } from './dbapi';
import { findChild, getJson, getText, updateContent } from './drive';
import { categorize } from './errors';
import type { ModuleInfo } from './extBridge';
import { folderBadge, scheduleRows, type ProjectSchedule, type ScheduleRow } from './folders';
import { useInterval } from './hooks';
import { lazyView } from './lazyView';
const EnvProfileEditor = lazyView(async () => { const m = await import('./Properties'); return { default: m.EnvProfileEditor }; });
import type { DossierRow } from './secretaryHints';
import type { Project } from './types';
import { formatLocal } from './util';

const POLL_COUNTS_MS = 60000;

/** The counters of the folders (Schedule, Watchers, System) for the badges; Waiting has its own (the inbox). */
export function useFolderCounts(enabled: boolean): { counts: FolderCounts | null; refresh: () => void } {
  const [counts, setCounts] = useState<FolderCounts | null>(null);
  const refresh = useCallback(() => { void dbFolderCounts().then((c) => { if (c) setCounts(c); }); }, []);
  useEffect(() => { if (enabled) refresh(); }, [enabled, refresh]);
  useInterval(refresh, POLL_COUNTS_MS, enabled);
  return { counts, refresh };
}

/** The folders (F15.4: Inbox and Recent are drawn by the shell itself, see IncomingFolder.tsx) as tiles at the top of the Explorer root, next to the projects, each with its counter. */
export function ExplorerServiceFolders({ counts, waiting, onOpen }: { counts: FolderCounts | null; waiting: number; onOpen: (id: string) => void }) {
  const tiles: { id: string; icon: string; label: string; n: number }[] = [
    { id: 'waiting', icon: '⏳', label: 'Waiting for you', n: waiting },
    { id: 'incoming', icon: '📥', label: 'Inbox', n: 0 },
    { id: 'recent', icon: '🕘', label: 'Recent', n: 0 },
    { id: 'schedule', icon: '⏰', label: 'Schedule', n: counts?.schedule ?? 0 },
    { id: 'watchers', icon: '🛡', label: 'Watchers', n: counts?.watchers ?? 0 },
    { id: 'system', icon: '⚙️', label: 'System', n: counts?.system ?? 0 },
  ];
  return (
    <div className="svc-folders" role="group" aria-label="Service folders">
      {tiles.map((t) => (
        <button key={t.id} type="button" className="svc-tile" onClick={() => onOpen(t.id)} title={`${t.label}: a folder that shows the data, not a copy`}>
          <span className="svc-icon" aria-hidden="true">{t.icon}</span>
          <span className="svc-label">{t.label}</span>
          {folderBadge(t.n) && <span className="badge unread">{folderBadge(t.n)}</span>}
        </button>
      ))}
    </div>
  );
}

interface PageProps {
  env: string;
  /** the folders of this environment are the person's own (env is their home environment) */
  own: boolean;
  id: string;
  projects: Project[];
  modules: ModuleInfo[];
  rootId: string;
  /** when the chat last moved (the result of a scheduled chat); null = unknown */
  chatUpdated: (chatId: string) => string | null;
  onOpenChat: (projectId: string, chatId: string) => void;
  onProperties: (projectId: string) => void;
  onInbox: () => void;
}

export function ServiceFolderPage(p: PageProps) {
  // folders are the signed-in person's own (the server answers for their environment only): another environment's address is not found
  const known = ['schedule', 'watchers', 'system'].includes(p.id) && p.own;
  const [data, setData] = useState<FolderData | null | undefined>(undefined);
  const [stale, setStale] = useState(false);
  // a failed refresh keeps the last good answer (and the editors mounted under it); only a first load without one shows "not available"
  const current = useRef(p.id);
  current.current = p.id;
  const load = useCallback(() => {
    const id = p.id;
    void dbFolderGet(id).then((d) => {
      if (current.current !== id) return;   // a late answer of the folder opened before

      setStale(d === null);
      setData((old) => (d === null && old ? old : d));
    });
  }, [p.id]);
  useEffect(() => { setData(undefined); setStale(false); if (known) load(); }, [p.id, known, load]);
  useInterval(load, POLL_COUNTS_MS, known);
  if (!known) return <div className="svc-page"><p className="muted">No such folder.</p></div>;
  if (data === undefined) return <div className="svc-page"><p className="muted small">Loading…</p></div>;
  if (data === null) return <div className="svc-page"><p className="muted">This folder is not available (the server did not answer or it is not for you).</p></div>;
  return (
    <div className="svc-page">
      <h2 className="svc-title"><span aria-hidden="true">{data.icon}</span> {data.title}</h2>
      {data.hint && <p className="muted small">{data.hint}</p>}
      {stale && <p className="error-text small">The server did not answer the last refresh; this is the earlier state.</p>}
      {p.id === 'schedule' && <ScheduleList {...p} items={data.items} />}
      {p.id === 'watchers' && <WatcherList items={data.items} />}
      {p.id === 'system' && <SystemList {...p} items={data.items} />}
    </div>
  );
}

// ---- Schedule ----

// the schedules.json of the projects change rarely and each read is two Drive calls: kept for a minute, per set of projects
const SCHEDULE_CACHE_MS = 60000;
const scheduleCache = new Map<string, { at: number; rows: ProjectSchedules[] }>();

interface ProjectSchedules { projectId: string; title: string; schedules: ProjectSchedule[] }

function ScheduleList(p: PageProps & { items: FolderItem[] }) {
  const [proj, setProj] = useState<ProjectSchedules[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const ids = p.projects.filter((x) => !x.family && !x.archived).map((x) => x.projectId + ':' + x.folderId).join(',');
  const projectsRef = useRef(p.projects);
  projectsRef.current = p.projects;
  // while the folder stays open the schedules are read again once the cache has expired
  const [tick, setTick] = useState(0);
  useInterval(() => setTick((t) => t + 1), SCHEDULE_CACHE_MS, true);
  useEffect(() => {
    let off = false;
    setErr(null);
    const hit = scheduleCache.get(ids);
    if (hit && Date.now() - hit.at < SCHEDULE_CACHE_MS) { setProj(hit.rows); return; }
    void (async () => {
      const mine = projectsRef.current.filter((x) => !x.family && !x.archived);
      const out: ProjectSchedules[] = [];
      for (const x of mine) {
        try {
          const f = await findChild(x.folderId, 'schedules.json');
          if (!f) continue;
          const doc = await getJson<{ schedules?: ProjectSchedule[] }>(f.id);
          const list = (doc.schedules ?? []).filter((s) => s && typeof s.id === 'string' && typeof s.cron === 'string');
          if (list.length) out.push({ projectId: x.projectId, title: x.title, schedules: list });
        } catch (e) {
          if (!off) setErr(categorize(e).message);
        }
      }
      scheduleCache.set(ids, { at: Date.now(), rows: out });
      if (!off) setProj(out);
    })();
    return () => { off = true; };
  }, [ids, tick]);
  const rows = scheduleRows(p.items, proj ?? [], p.chatUpdated, new Date(), describeCron);
  const SRC = { site: 'site', module: 'module', project: 'project' } as const;
  return (
    <>
      {proj === null && <p className="muted small">Reading the schedules of the projects…</p>}
      {err && <p className="error-text small">{err}</p>}
      {proj !== null && rows.length === 0 && <p className="muted">Nothing is scheduled. Ask an agent in a chat of a project: «every weekday at 9:00 …» — it writes schedules.json there.</p>}
      <ul className="svc-list">
        {rows.map((r) => <ScheduleItem key={r.key} r={r} src={SRC[r.source]} onOpenChat={p.onOpenChat} />)}
      </ul>
    </>
  );
}

function ScheduleItem({ r, src, onOpenChat }: { r: ScheduleRow; src: string; onOpenChat: (projectId: string, chatId: string) => void }) {
  return (
    <li className={`svc-row${r.state === 'off' ? ' off' : ''}`}>
      <div className="svc-main">
        <span className="svc-name">{r.title}</span>
        <span className="svc-when muted small">{r.when}{r.note ? ` · ${r.note}` : ''}</span>
      </div>
      <div className="svc-side small muted">
        <span className="svc-src">{src}</span>
        <span>{r.state === 'off' ? 'off' : r.next ? `next ${formatLocal(r.next)}` : ''}</span>
        <span title={r.source === 'project' ? 'The time of the last message in the result chat; the schedule does not record its own runs' : undefined}>{r.last ? `${r.source === 'project' ? 'chat active' : 'last'} ${formatLocal(r.last)}` : 'no run recorded'}</span>
        {r.projectId && r.chatId && <button type="button" className="btn tiny" onClick={() => onOpenChat(r.projectId!, r.chatId!)}>Result chat</button>}
      </div>
    </li>
  );
}

// ---- Watchers ----

function WatcherList({ items }: { items: FolderItem[] }) {
  if (!items.length) return <p className="muted">No watchers yet. A module declares them (provides.watchers); a schedule of a project becomes one with "watcher": true in its schedules.json.</p>;
  return (
    <ul className="svc-list">
      {items.map((it) => (
        <li key={it.id} className="svc-row">
          <div className="svc-main">
            <span className="svc-name">{it.icon ? `${it.icon} ` : ''}{it.title}</span>
            <span className="svc-when muted small">{it.state ?? ''}{it.summary ? ` · ${it.summary}` : ''}{it.schedule ? ` · ${it.schedule.startsWith('cron ') ? describeCron(it.schedule.slice(5)) : it.schedule}` : ''}{it.watcherKind === 'schedule' && it.projectTitle ? ` · project ${it.projectTitle}` : ''}</span>
          </div>
        </li>
      ))}
    </ul>
  );
}

// ---- System ----

function SystemList(p: PageProps & { items: FolderItem[] }) {
  const [open, setOpen] = useState<string | null>(null);
  // a view once opened stays mounted (hidden when collapsed): an unsaved edit of CONTEXT.md or the reflexes survives a click on another row
  const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = (id: string) => { setSeen((s) => (s.has(id) ? s : new Set(s).add(id))); setOpen(open === id ? null : id); };
  return (
    <ul className="svc-list">
      {p.items.map((it) => (
        <li key={it.id} className="svc-row col">
          <button type="button" className="svc-head" aria-expanded={open === it.id} onClick={() => toggle(it.id)}>
            <span aria-hidden="true">{it.icon}</span>
            <span className="svc-name">{it.title}</span>
            <span className="muted small">{it.count != null && it.unit ? `${it.count} ${it.unit}` : ''}</span>
            <span className="muted small">{it.canEdit ? (it.edit === 'owner' ? 'you edit (owner)' : 'you edit') : 'view only'}</span>
          </button>
          {it.note && <p className="muted small svc-note">{it.note}</p>}
          {seen.has(it.id) && <div className="svc-view" hidden={open !== it.id}><SystemView item={it} {...p} /></div>}
        </li>
      ))}
    </ul>
  );
}

function SystemView({ item, env, projects, modules, rootId, onProperties, onInbox }: { item: FolderItem } & PageProps) {
  const [msg, setMsg] = useState<string | null>(null);
  switch (item.id) {
    case 'instincts': return <pre className="svc-pre">{INSTINCTS}</pre>;
    case 'reflexes': return <><EnvProfileEditor env={env} onError={setMsg} />{msg && <p className="error-text small">{msg}</p>}</>;
    case 'context': return <ContextFile rootId={rootId} canEdit={!!item.canEdit} />;
    case 'corrections': return <><p className="small">{item.count ? `${item.count} correction${item.count === 1 ? '' : 's'} proposed from your talks wait for a yes or no.` : 'No correction waits.'}</p><button type="button" className="btn" onClick={onInbox}>Open Waiting for you</button></>;
    case 'dossier': return <DossierList env={env} />;
    case 'memory':
      return (
        <ul className="svc-list">
          {projects.filter((x) => !x.family && !x.archived && x.environmentId === env).map((x) => (
            <li key={x.projectId} className="svc-row"><span className="svc-name">{x.title}</span><button type="button" className="btn tiny" onClick={() => onProperties(x.projectId)}>Memory and instructions</button></li>
          ))}
        </ul>
      );
    case 'module-rules': {
      const mods = modules.filter((m) => m.enabled && ((m.context?.length ?? 0) > 0 || (m.modes?.length ?? 0) > 0));
      if (!mods.length) return <p className="muted small">No enabled module adds rules.</p>;
      return (
        <ul className="svc-list">
          {mods.map((m) => (
            <li key={m.id} className="svc-row col">
              <span className="svc-name">{m.title}{m.modes?.length ? ` · ${m.modes.length} mode${m.modes.length === 1 ? '' : 's'}` : ''}</span>
              {(m.context ?? []).map((t, i) => <pre key={i} className="svc-pre">{t}</pre>)}
            </li>
          ))}
        </ul>
      );
    }
    default: return null;
  }
}

// canEdit is the server's word about what this person may do and is only used to show the editor: the write itself goes to Drive
// with the person's own token, so Drive access is what really limits it (the server gives the row to the owner only).
function ContextFile({ rootId, canEdit }: { rootId: string; canEdit: boolean }) {
  const [file, setFile] = useState<{ id: string; text: string } | null | undefined>(undefined);
  const [text, setText] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let off = false;
    void (async () => {
      try {
        const f = await findChild(rootId, 'CONTEXT.md');
        const t = f ? await getText(f.id) : '';
        if (!off) { setFile(f ? { id: f.id, text: t } : null); setText(t); }
      } catch (e) {
        if (!off) { setFile(null); setMsg(categorize(e).message); }
      }
    })();
    return () => { off = true; };
  }, [rootId]);
  if (file === undefined) return <p className="muted small">Loading…</p>;
  if (file === null) return <p className="muted small">{msg || 'CONTEXT.md is not in the workbench folder.'}</p>;
  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      // the file may have been changed elsewhere (an agent): not overwritten
      if ((await getText(file.id)) !== file.text) { setMsg('CONTEXT.md changed since you opened it. Reopen the folder; your text is kept here.'); return; }
      await updateContent(file.id, text, 'text/markdown');
      setFile({ id: file.id, text });
      setMsg('Saved.');
    } catch (e) {
      setMsg(categorize(e).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <textarea className="instr svc-text" rows={14} aria-label="General context" value={text} readOnly={!canEdit} onChange={(e) => setText(e.target.value)} />
      {canEdit && <div><button type="button" className="btn primary" disabled={busy || text === file.text} onClick={() => void save()}>{busy ? 'Saving…' : 'Save'}</button></div>}
      {msg && <p className="muted small">{msg}</p>}
    </>
  );
}

function DossierList({ env }: { env: string }) {
  const [rows, setRows] = useState<DossierRow[] | null>(null);
  useEffect(() => { void dbDossierGet(env).then(setRows).catch(() => setRows([])); }, [env]);
  if (rows === null) return <p className="muted small">Loading…</p>;
  if (!rows.length) return <p className="muted small">The dossier is empty.</p>;
  return (
    <>
      <ul className="svc-list">
        {rows.map((r) => <li key={r.id} className="svc-row"><span className="svc-name">{r.subject}</span><span className="muted small">{r.section} · {r.text}</span></li>)}
      </ul>
      <p className="muted small">Edit rows in the Properties of a project (Dossier).</p>
    </>
  );
}
