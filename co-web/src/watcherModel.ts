// SPDX-License-Identifier: AGPL-3.0-or-later
// F15.3 (SPEC §3.6b п. 7-8, watchers-lib.php): the watchers of the person's environment as the tray, the menu and the reports
// tab show them. Pure functions: what the server sent (checked defensively), the colour, the words, the menu.

export type WStatus = 'ok' | 'warn' | 'fail' | 'paused' | 'none';
const STATUSES: WStatus[] = ['ok', 'warn', 'fail', 'paused', 'none'];

export interface Watcher {
  /** 'module' = provides.watchers of a module (it reports itself); 'schedule' = a schedule of a project with "watcher": true
   *  (module is "@<project id>", the state comes from the answers in its chat, the pause is its switch in schedules.json) */
  kind: 'module' | 'schedule';
  module: string;
  id: string;
  /** schedule watchers: the project, its title and the chat Bridge runs it in (null before the first run) */
  projectId?: string;
  projectTitle?: string;
  chatId?: string | null;
  /** schedule watchers: a run has started and its answer is not there yet */
  running?: boolean;
  title: string;
  icon: string;
  /** 'every PT10M' | 'cron 0 7 * * *' | '' - from the module's own service */
  schedule: string;
  command: string;
  /** the module has a persistent chat to talk to */
  chat: boolean;
  status: WStatus;
  paused: boolean;
  overdue: boolean;
  lastUtc: string | null;
  nextUtc: string | null;
  summary: string;
  reports: number;
}

export interface WReport { utc: string; status: 'ok' | 'warn' | 'fail'; summary: string; text: string }

export const STATUS_COLOR: Record<WStatus, string> = { ok: '#2e9e5b', warn: '#d9a400', fail: '#d64545', paused: '#8a8f98', none: '#b8bcc4' };
export const STATUS_LABEL: Record<WStatus, string> = { ok: 'OK', warn: 'Warning', fail: 'Failed', paused: 'Paused', none: 'No run yet' };

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const time = (v: unknown): string | null => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : null);

/** The list of watchers an answer of watchers_list holds; anything that is not a well-formed row is left out. */
export function parseWatchers(j: unknown): Watcher[] {
  const rows = j && typeof j === 'object' && Array.isArray((j as { watchers?: unknown }).watchers) ? (j as { watchers: unknown[] }).watchers : [];
  const out: Watcher[] = [];
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    const x = r as Record<string, unknown>;
    const kind = x.kind === 'schedule' ? 'schedule' : 'module';
    const module = str(x.module, kind === 'schedule' ? 101 : 64);
    const id = str(x.id, 32);
    if (!module || !id || (kind === 'schedule') !== module.startsWith('@')) continue;
    const sched = kind === 'schedule'
      ? { projectId: module.slice(1), projectTitle: str(x.projectTitle, 80), chatId: str(x.chatId, 60) || null, running: x.running === true }
      : {};
    out.push({
      kind, module, id, ...sched, title: str(x.title, 60) || id, icon: str(x.icon, 8) || '🛡', schedule: str(x.schedule, 60), command: str(x.command, 120),
      chat: x.chat === true, status: STATUSES.includes(x.status as WStatus) ? (x.status as WStatus) : 'none', paused: x.paused === true,
      overdue: x.overdue === true, lastUtc: time(x.lastUtc), nextUtc: time(x.nextUtc), summary: str(x.summary, 200),
      reports: typeof x.reports === 'number' ? Math.max(0, Math.floor(x.reports)) : 0,
    });
  }
  return out;
}

/** The reports of watcher_reports (newest first); the text stays what it came as - the caller shows it as plain text. */
export function parseReports(j: unknown): WReport[] {
  const rows = j && typeof j === 'object' && Array.isArray((j as { reports?: unknown }).reports) ? (j as { reports: unknown[] }).reports : [];
  const out: WReport[] = [];
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    const x = r as Record<string, unknown>;
    const utc = time(x.utc);
    if (!utc) continue;
    out.push({ utc, status: x.status === 'warn' || x.status === 'fail' ? x.status : 'ok', summary: str(x.summary, 200), text: str(x.text, 8000) });
  }
  return out;
}

/** The colour of the tray as a whole: the worst of the watchers that run (paused and not yet run ones do not raise an alarm). */
export function worstStatus(list: Pick<Watcher, 'status'>[]): WStatus | null {
  if (!list.length) return null;
  for (const s of ['fail', 'warn', 'ok'] as const) if (list.some((w) => w.status === s)) return s;
  return list.every((w) => w.status === 'paused') ? 'paused' : 'none';
}

/** 'every PT10M' -> 'every 10 min'; 'every P1D' -> 'every day'; a cron stays as it is. */
export function scheduleText(s: string): string {
  const m = /^every P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(s);
  if (!m) return s || 'no schedule';
  const [d, h, mi, sec] = [m[1], m[2], m[3], m[4]].map((v) => (v ? Number(v) : 0));
  const parts: string[] = [];
  if (d) parts.push(d === 1 ? 'day' : `${d} days`);
  if (h) parts.push(h === 1 ? 'hour' : `${h} h`);
  if (mi) parts.push(`${mi} min`);
  if (sec) parts.push(`${sec} s`);
  return parts.length ? `every ${parts.join(' ')}` : s;
}

/** '5 min ago' / 'in 3 h' / 'never' - relative to now (ms). */
export function whenText(utc: string | null, now: number, never = 'never'): string {
  if (!utc) return never;
  const t = Date.parse(utc);
  if (Number.isNaN(t)) return never;
  const sec = Math.round((t - now) / 1000);
  const a = Math.abs(sec);
  const span = a < 90 ? 'a moment' : a < 5400 ? `${Math.round(a / 60)} min` : a < 129600 ? `${Math.round(a / 3600)} h` : `${Math.round(a / 86400)} days`;
  return sec > 0 ? `in ${span}` : `${span} ago`;
}

export type MenuKey = 'status' | 'schedule' | 'reports' | 'pause' | 'chat';
/** SPEC §3.6b п. 7: the short menu - Status / Schedule / Reports / Pause (Resume) / Open chat (only when the module has one). */
export function menuOf(w: Pick<Watcher, 'paused' | 'chat'>): { key: MenuKey; label: string }[] {
  const m: { key: MenuKey; label: string }[] = [
    { key: 'status', label: 'Status' }, { key: 'schedule', label: 'Schedule' }, { key: 'reports', label: 'Reports' },
    { key: 'pause', label: w.paused ? 'Resume' : 'Pause' },
  ];
  if (w.chat) m.push({ key: 'chat', label: 'Open chat' });
  return m;
}

/** The key of a watcher in the lists and the address bar (?w=). */
export const watcherKey = (w: Pick<Watcher, 'module' | 'id'>): string => `${w.module}/${w.id}`;

/** A pause the person just switched and the server does not show yet (a schedule's switch is a file on Drive the server
 *  reads within a minute or so): until it does, or `until` passes, the list shows the person's choice. */
export interface PauseOverride { paused: boolean; until: number }

export function applyOverrides(list: Watcher[], over: ReadonlyMap<string, PauseOverride>, now: number): Watcher[] {
  return list.map((w) => {
    const o = over.get(watcherKey(w));
    if (!o || o.until < now || o.paused === w.paused) return w;
    return { ...w, paused: o.paused, status: o.paused ? 'paused' : 'none', overdue: false };
  });
}

/** The tooltip of a tray dot. */
export function dotTitle(w: Watcher, now: number): string {
  return `${w.title}: ${STATUS_LABEL[w.status]}${w.overdue ? ' (late)' : ''}${w.lastUtc ? `, last run ${whenText(w.lastUtc, now)}` : ''}${w.summary ? ` - ${w.summary}` : ''}`;
}
