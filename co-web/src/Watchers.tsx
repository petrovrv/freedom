// SPDX-License-Identifier: AGPL-3.0-or-later
// F15.3 (SPEC §3.6b п. 7-8): the one interface the core gives every watcher of every module. In the tray: a dot with the colour of
// the status (green / yellow / red / grey for paused); a click opens the short menu Status / Schedule / Reports / Pause /
// Open chat. The folder "Watchers" (aiwb://<env>/co/folder/watchers) is a page with the list and the reports tab. The chat of
// a watcher is only for talking to it - its reports are not chat messages. The text of a report comes from outside (a mailbox,
// a web page): it is shown as plain text, never as markup.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { dbWatcherPause, dbWatcherReports, dbWatchers } from './dbapi';
import { useInterval } from './hooks';
import { applyOverrides, dotTitle, menuOf, parseReports, parseWatchers, scheduleText, STATUS_COLOR, STATUS_LABEL, watcherKey as key, whenText, worstStatus,
  type MenuKey, type PauseOverride, type WReport, type Watcher } from './watcherModel';

const POLL_MS = 60000;
const IDLE_POLL_MS = 5 * 60000;
const TRAY_MAX = 4;
/** how long the person's own pause of a schedule watcher is shown before the server must have seen schedules.json */
const OVERRIDE_MS = 5 * 60000;

/** Pause or resume one watcher: a module's through the server, a schedule's by its switch in schedules.json (the shell
 *  writes it on Drive). Returns an error to show, or null. */
export type SchedulePause = (w: Watcher, paused: boolean) => Promise<string | null>;

export interface WatcherState {
  list: Watcher[];
  refresh: () => Promise<void>;
  /** remember the person's own pause until the server shows it */
  hold: (w: Watcher, paused: boolean) => void;
}

/** The watchers of this person, refreshed every minute while the page is visible (no poll when there are no modules with
 *  watchers and no project has a watcher schedule). */
export function useWatchers(enabled: boolean, hasWatchers: boolean): WatcherState {
  const [list, setList] = useState<Watcher[]>([]);
  const [over, setOver] = useState<ReadonlyMap<string, PauseOverride>>(() => new Map());
  const refresh = useCallback(async () => {
    const j = await dbWatchers();
    if (j) setList(parseWatchers(j));
  }, []);
  const hold = useCallback((w: Watcher, paused: boolean) => {
    setOver((m) => new Map(m).set(key(w), { paused, until: Date.now() + OVERRIDE_MS }));
  }, []);
  const schedules = list.some((w) => w.kind === 'schedule');
  useEffect(() => { if (enabled) void refresh(); }, [enabled, hasWatchers, refresh]);
  // with none yet the list is still asked now and then: a schedule marked "watcher": true later shows up without a reload
  useInterval(() => { void refresh(); }, hasWatchers || schedules ? POLL_MS : IDLE_POLL_MS, enabled);
  // a module switched off may still be in the last answer: its watchers go with it; schedule watchers come from projects
  const shown = hasWatchers ? list : list.filter((w) => w.kind === 'schedule');
  return { list: applyOverrides(shown, over, Date.now()), refresh, hold };
}

/** One pause switch for the tray and the page. */
async function togglePause(w: Watcher, st: Pick<WatcherState, 'refresh' | 'hold'>, onSchedulePause: SchedulePause): Promise<void> {
  if (w.kind === 'schedule') {
    const err = await onSchedulePause(w, !w.paused);
    if (err) window.alert(`Could not switch the schedule: ${err}`);
    else st.hold(w, !w.paused);
    return;
  }
  const r = await dbWatcherPause(w.module, w.id, !w.paused);
  if ('error' in r) window.alert(`Could not change the watcher: ${r.error}`);
  await st.refresh();
}

function Dot({ status }: { status: Watcher['status'] }) {
  return <span className="watcher-dot" style={{ background: STATUS_COLOR[status] }} aria-hidden="true" />;
}

function StatusLines({ w, now }: { w: Watcher; now: number }) {
  return (
    <div className="watcher-lines">
      <div><Dot status={w.status} /> <b>{STATUS_LABEL[w.status]}</b>{w.overdue && ' - the next run is late'}{w.running && ' - running now'}</div>
      {w.summary && <div>{w.summary}</div>}
      {w.kind === 'schedule' && <div className="muted">Schedule of the project {w.projectTitle || w.projectId}; the first line of each answer gives the state.</div>}
      <div className="muted">Last run: {whenText(w.lastUtc, now)} · next: {w.nextUtc ? whenText(w.nextUtc, now) : 'not announced'}</div>
    </div>
  );
}

function ScheduleLines({ w }: { w: Watcher }) {
  return (
    <div className="watcher-lines">
      <div>{scheduleText(w.schedule)}</div>
      {w.command && <div className="muted"><code>{w.command}</code></div>}
    </div>
  );
}

/** The tray: one dot per watcher (up to four, then +N which opens the folder); the menu opens under the dot. */
export function WatcherTray({ env, list, refresh, hold, onOpenChat, onSchedulePause }: WatcherState & {
  env: string; onOpenChat: (w: Watcher) => void; onSchedulePause: SchedulePause;
}) {
  const navigate = useNavigate();
  const [open, setOpen] = useState<string | null>(null);
  const [view, setView] = useState<'status' | 'schedule' | null>(null);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const [trayMax, setTrayMax] = useState(() => window.innerWidth <= 600 ? 1 : TRAY_MAX);
  useEffect(() => { const changed = () => setTrayMax(window.innerWidth <= 600 ? 1 : TRAY_MAX);
    window.addEventListener('resize', changed); return () => window.removeEventListener('resize', changed); }, []);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (box.current && !box.current.contains(e.target as Node)) { setOpen(null); setView(null); } };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(null); setView(null); } };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  if (!list.length) return null;
  const now = Date.now();
  const shown = list.slice(0, trayMax);
  const w = open ? list.find((x) => key(x) === open) : undefined;
  const folder = () => navigate(`/e/${encodeURIComponent(env)}/folder/watchers`);
  const pick = async (k: MenuKey) => {
    if (!w) return;
    if (k === 'status' || k === 'schedule') { setView(k); return; }
    if (k === 'reports') { setOpen(null); navigate(`/e/${encodeURIComponent(env)}/folder/watchers?w=${encodeURIComponent(key(w))}`); return; }
    if (k === 'chat') { setOpen(null); onOpenChat(w); return; }
    setBusy(true);
    await togglePause(w, { refresh, hold }, onSchedulePause);
    setBusy(false);
    setOpen(null);
  };
  return (
    <div className="watcher-tray" ref={box}>
      {shown.map((x) => (
        <button key={key(x)} type="button" className="watcher-btn" title={dotTitle(x, now)} aria-label={dotTitle(x, now)}
          aria-haspopup="menu" aria-expanded={open === key(x)} onClick={() => { setView(null); setOpen(open === key(x) ? null : key(x)); }}>
          <span aria-hidden="true">{x.icon}</span><Dot status={x.status} />
        </button>
      ))}
      {list.length > trayMax && <button type="button" className="watcher-btn" title="All watchers" onClick={folder}>+{list.length - trayMax}</button>}
      {w && (
        <div className="watcher-pop" role="menu" aria-label={w.title}>
          <div className="watcher-pop-head">{w.icon} {w.title}</div>
          {view === 'status' && <StatusLines w={w} now={now} />}
          {view === 'schedule' && <ScheduleLines w={w} />}
          {menuOf(w).map((m) => (
            <button key={m.key} type="button" role="menuitem" disabled={busy} className={view === m.key ? 'active' : ''} onClick={() => void pick(m.key)}>{m.label}</button>
          ))}
          <button type="button" role="menuitem" onClick={() => { setOpen(null); folder(); }}>All watchers…</button>
        </div>
      )}
    </div>
  );
}

function ReportList({ w }: { w: Watcher }) {
  // the reports are of one watcher (`of`); a refresh that fails keeps what was shown for it and says so; an answer that comes
  // after another watcher was picked (or the page left) is dropped, so it never shows under the wrong name
  const [got, setGot] = useState<{ of: string; reports: WReport[] } | null>(null);
  const [stale, setStale] = useState(false);
  const me = key(w);
  useEffect(() => {
    let live = true;
    void dbWatcherReports(w.module, w.id).then((j) => {
      if (!live) return;
      if (j) { setGot({ of: me, reports: parseReports(j) }); setStale(false); } else setStale(true);
    });
    return () => { live = false; };
  }, [w.module, w.id, me, w.reports, w.lastUtc]);
  const reports = got && got.of === me ? got.reports : null;
  if (reports === null) return <div className="empty">{stale ? 'The reports could not be loaded. They are not updated.' : 'Loading…'}</div>;
  if (!reports.length) return <div className="empty">No reports yet.{stale && ' (not updated)'}</div>;
  return (
    <ul className="watcher-reports">
      {stale && <li className="muted small">Not updated: the server did not answer, these are the reports seen before.</li>}
      {reports.map((r) => (
        <li key={r.utc + r.summary}>
          <div className="watcher-report-head"><Dot status={r.status} /> <b>{new Date(r.utc).toLocaleString()}</b> <span>{r.summary}</span></div>
          {/* text from outside: plain text in a <pre>, never markup */}
          <pre className="watcher-report-text">{r.text}</pre>
        </li>
      ))}
    </ul>
  );
}

/** The folder "Watchers": the list (state, schedule, the menu as buttons) and the Reports tab of the chosen one. */
export function WatchersView({ env, list, refresh, hold, selected, onOpenChat, onSchedulePause }: WatcherState & {
  env: string; selected: string | null; onOpenChat: (w: Watcher) => void; onSchedulePause: SchedulePause;
}) {
  const navigate = useNavigate();
  const [tab, setTab] = useState<'list' | 'reports'>(selected ? 'reports' : 'list');
  const [sel, setSel] = useState<string | null>(selected);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => { setSel(selected); if (selected) setTab('reports'); }, [selected]);
  const now = Date.now();
  const cur = list.find((x) => key(x) === sel) ?? list[0];
  const worst = worstStatus(list);
  const toggle = (w: Watcher) => togglePause(w, { refresh, hold }, onSchedulePause);
  return (
    <div className="inbox watchers-page">
      <div className="inbox-head">
        <h2>🛡 Watchers {worst && <Dot status={worst} />}</h2>
        <div className="inbox-tools" role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'list'} className={tab === 'list' ? 'active' : ''} onClick={() => setTab('list')}>Watchers</button>
          <button type="button" role="tab" aria-selected={tab === 'reports'} className={tab === 'reports' ? 'active' : ''} disabled={!list.length} onClick={() => setTab('reports')}>Reports</button>
        </div>
      </div>
      {!list.length && <div className="empty">No watchers. A module adds them with <code>provides.watchers</code>; a schedule of a project becomes one with <code>"watcher": true</code> in its schedules.json.</div>}
      {tab === 'list' && list.length > 0 && (
        <ul className="inbox-list watcher-list">
          {list.map((w) => (
            <li key={key(w)} className="watcher-row">
              <div className="watcher-row-main">
                <div className="watcher-row-title">{w.icon} <b>{w.title}</b> <Dot status={w.status} /> <span className="muted">{STATUS_LABEL[w.status]}</span></div>
                <StatusLines w={w} now={now} />
                <ScheduleLines w={w} />
              </div>
              <div className="watcher-row-actions">
                <button type="button" onClick={() => { setSel(key(w)); setTab('reports'); navigate(`/e/${encodeURIComponent(env)}/folder/watchers?w=${encodeURIComponent(key(w))}`, { replace: true }); }}>Reports ({w.reports})</button>
                <button type="button" onClick={() => void toggle(w)}>{w.paused ? 'Resume' : 'Pause'}</button>
                {w.chat && <button type="button" onClick={() => onOpenChat(w)}>Open chat</button>}
              </div>
            </li>
          ))}
        </ul>
      )}
      {tab === 'reports' && cur && (
        <div className="watcher-reports-tab">
          <div className="watcher-pick">
            {list.map((w) => (
              <button key={key(w)} type="button" className={key(w) === key(cur) ? 'active' : ''} onClick={() => setSel(key(w))}><Dot status={w.status} /> {w.icon} {w.title}</button>
            ))}
          </div>
          <ReportList w={cur} />
        </div>
      )}
    </div>
  );
}
