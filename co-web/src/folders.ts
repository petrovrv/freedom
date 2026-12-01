// SPDX-License-Identifier: AGPL-3.0-or-later
// 10e (SPEC §3.6b, service folders): the pure part - the next run of a cron line, the words for a period, the rows of the
// Schedule folder made of the three sources (the site's tasks and the services of modules from the server, the schedules.json
// of the projects from Drive) and the counter of a folder. No React, no network: node src/folders.selftest.ts.
import type { FolderItem } from './dbapi.ts';

export interface ScheduleRow {
  key: string;
  title: string;
  /** where it comes from: the site's cron, a module's service, a schedule of a project */
  source: 'site' | 'module' | 'project';
  /** the period in words */
  when: string;
  state: 'on' | 'off';
  /** the next run (cron lines only) and the last one the data knows, ISO */
  next: string | null;
  last: string | null;
  projectId?: string;
  chatId?: string | null;
  note?: string;
}

// ---- cron ----

interface Fields { min: Set<number>; hour: Set<number>; dom: Set<number>; mon: Set<number>; dow: Set<number>; domStar: boolean; dowStar: boolean }

function field(src: string, lo: number, hi: number): Set<number> | null {
  const out = new Set<number>();
  for (const part of src.split(',')) {
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part);
    if (!m) return null;
    const step = m[2] === undefined ? 1 : Number(m[2]);
    if (!(step >= 1)) return null;
    let a = lo;
    let b = hi;
    if (m[1] !== '*') {
      const r = m[1].split('-').map(Number);
      a = r[0];
      b = r.length > 1 ? r[1] : m[2] === undefined ? r[0] : hi;
    }
    if (a < lo || b > hi || a > b) return null;
    for (let v = a; v <= b; v += step) out.add(v);
  }
  return out;
}

export function parseCron(cron: string): Fields | null {
  const f = cron.trim().split(/\s+/);
  if (f.length !== 5) return null;
  const min = field(f[0], 0, 59);
  const hour = field(f[1], 0, 23);
  const dom = field(f[2], 1, 31);
  const mon = field(f[3], 1, 12);
  const dow0 = field(f[4], 0, 7);
  if (!min || !hour || !dom || !mon || !dow0) return null;
  const dow = new Set([...dow0].map((d) => d % 7));
  return { min, hour, dom, mon, dow, domStar: f[2] === '*', dowStar: f[4] === '*' };
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function partsIn(t: number, tz: string | undefined): { min: number; hour: number; dom: number; mon: number; dow: number } {
  const key = tz || '';
  let f = fmtCache.get(key);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat('en-US', { timeZone: tz || undefined, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', weekday: 'short' });
    } catch {
      f = new Intl.DateTimeFormat('en-US', { hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', weekday: 'short' });
    }
    fmtCache.set(key, f);
  }
  const p: Record<string, string> = {};
  for (const x of f.formatToParts(new Date(t))) p[x.type] = x.value;
  const dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday);
  return { min: Number(p.minute), hour: Number(p.hour) % 24, dom: Number(p.day), mon: Number(p.month), dow };
}

/** The next minute after `from` that a cron line (5 fields; the day of month and the day of week as in cron) fires in the time zone, within a year
 * (366 days, so monthly and yearly lines have one too); null when it is none of that. A wrong month, day or hour is skipped an hour at a time. */
export function nextRun(cron: string, from: Date, tz?: string): Date | null {
  const f = parseCron(cron);
  if (!f) return null;
  const start = Math.floor(from.getTime() / 60000) * 60000 + 60000;
  const end = start + 366 * 86400000;
  for (let t = start; t < end;) {
    const p = partsIn(t, tz);
    const d = f.dom.has(p.dom);
    const w = f.dow.has(p.dow);
    const day = f.mon.has(p.mon) && (f.domStar || f.dowStar ? d && w : d || w);
    if (!day || !f.hour.has(p.hour)) { t += 3600000 - p.min * 60000; continue; }   // to the next full hour of the zone
    if (f.min.has(p.min)) return new Date(t);
    t += 60000;
  }
  return null;
}

/** ISO-8601 period (PT15M, PT1H, P1D, PT1H30M) in words; the text itself when it is none of these. */
export function describeEvery(every: string): string {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(every.trim());
  if (!m || !m.slice(1).some((x) => x)) return every;
  const parts: string[] = [];
  if (m[1]) parts.push(`${m[1]} d`);
  if (m[2]) parts.push(`${m[2]} h`);
  if (m[3]) parts.push(`${m[3]} min`);
  if (m[4]) parts.push(`${m[4]} s`);
  return parts.length === 1 && parts[0] === '1 d' ? 'daily' : `every ${parts.join(' ')}`;
}

// ---- the rows ----

/** A schedule of a project (projects/<id>/schedules.json) and where its last result is: the chat "⏰ <title>". */
export interface ProjectSchedule { id: string; title?: string; enabled: boolean; cron: string; timezone?: string; chatId?: string | null; watcher?: boolean }

export function scheduleRows(
  items: FolderItem[],
  projects: { projectId: string; title: string; schedules: ProjectSchedule[] }[],
  chatUpdated: (chatId: string) => string | null,
  now: Date,
  describe: (cron: string) => string,
): ScheduleRow[] {
  const rows: ScheduleRow[] = [];
  for (const it of items) {
    if (it.kind === 'site') rows.push({ key: it.id, title: it.title, source: 'site', when: it.every || '', state: 'on', next: null, last: it.last || null });
    else if (it.kind === 'service' && it.serviceKind !== 'daemon') {
      const next = it.cron ? nextRun(it.cron, now) : null;
      const when = it.cron ? describe(it.cron) : it.every ? describeEvery(it.every) : '';
      const note = [it.watcher ? '🛡 watcher' : '', it.windowsTask ? `Windows task ${it.windowsTask}` : ''].filter(Boolean).join(' · ');
      rows.push({ key: it.id, title: it.title, source: 'module', when, state: it.state === 'off' ? 'off' : 'on', next: next ? next.toISOString() : null, last: it.last || null, ...(note ? { note } : {}) });
    }
  }
  for (const p of projects) {
    for (const s of p.schedules) {
      const next = s.enabled ? nextRun(s.cron, now, s.timezone) : null;
      rows.push({
        key: `project/${p.projectId}/${s.id}`, title: `${p.title}: ${s.title || s.id}`, source: 'project', when: describe(s.cron), state: s.enabled ? 'on' : 'off',
        next: next ? next.toISOString() : null, last: s.chatId ? chatUpdated(s.chatId) : null, projectId: p.projectId, chatId: s.chatId ?? null,
        ...(s.watcher === true ? { note: '🛡 watcher' } : {}),
      });
    }
  }
  // what runs first at the top; switched off at the end, the rest by title
  return rows.sort((a, b) => (a.state === b.state ? 0 : a.state === 'on' ? -1 : 1) || (a.next && b.next ? a.next.localeCompare(b.next) : a.next ? -1 : b.next ? 1 : a.title.localeCompare(b.title)));
}

/** The counter of a folder: a number for the badge, '' for none (SPEC §3.6c: 99+ at most). */
export function folderBadge(n: number | undefined): string {
  return n && n > 0 ? (n > 99 ? '99+' : String(n)) : '';
}
