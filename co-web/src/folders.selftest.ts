// SPDX-License-Identifier: AGPL-3.0-or-later
// node src/folders.selftest.ts - 10e: the next run of a cron line (lists, ranges, steps, the day rule of cron, a time zone), the
// words for a period, the rows of the Schedule folder from its three sources and the counter of a folder.
import { describeEvery, folderBadge, nextRun, parseCron, scheduleRows } from './folders.ts';

let fail = 0;
const ok = (name: string, c: boolean) => { if (!c) fail++; console.log((c ? 'ok   ' : 'FAIL ') + name); };
const iso = (d: Date | null) => (d ? d.toISOString() : null);
const T = new Date('2026-11-30T10:07:30Z'); // a Monday

ok('every hour at :20', iso(nextRun('20 * * * *', T, 'UTC')) === '2026-11-30T10:20:00.000Z');
ok('after the minute, not at it', iso(nextRun('7 10 * * *', T, 'UTC')) === '2026-12-01T10:07:00.000Z');
ok('a step: every 15 minutes', iso(nextRun('*/15 * * * *', T, 'UTC')) === '2026-11-30T10:15:00.000Z');
ok('a list and a range: 9:00 and 17:30 on weekdays', iso(nextRun('0,30 9-17 * * 1-5', T, 'UTC')) === '2026-11-30T10:30:00.000Z');
ok('Sunday only, 05:00 (Sunday is 0 and 7)', iso(nextRun('0 5 * * 0', T, 'UTC')) === '2026-12-06T05:00:00.000Z' && iso(nextRun('0 5 * * 7', T, 'UTC')) === '2026-12-06T05:00:00.000Z');
ok('a time zone: 09:00 in Brussels is 08:00 UTC in winter', iso(nextRun('0 9 * * *', T, 'Europe/Brussels')) === '2026-12-01T08:00:00.000Z');
ok('day of month and day of week both given: either (as in cron)', iso(nextRun('0 0 1 * 1', T, 'UTC')) === '2026-12-01T00:00:00.000Z');
ok('monthly and yearly lines have a next run beyond 8 days', iso(nextRun('0 6 15 * *', T, 'UTC')) === '2026-12-15T06:00:00.000Z' && iso(nextRun('30 8 1 3 *', T, 'Europe/Brussels')) === '2027-03-01T07:30:00.000Z');
ok('not a cron line, a field out of range, a line that never fires: none', nextRun('x', T) === null && nextRun('61 * * * *', T) === null && nextRun('* * 31 2 *', T, 'UTC') === null && parseCron('* * * *') === null);

ok('period in words', describeEvery('PT15M') === 'every 15 min' && describeEvery('PT1H') === 'every 1 h' && describeEvery('P1D') === 'daily' && describeEvery('PT1H30M') === 'every 1 h 30 min' && describeEvery('weekly') === 'weekly' && describeEvery('P') === 'P');
ok('badge', folderBadge(0) === '' && folderBadge(undefined) === '' && folderBadge(3) === '3' && folderBadge(100) === '99+');

const rows = scheduleRows(
  [
    { kind: 'site', id: 'site/db-backup', title: 'Database backup', every: 'daily after 03:00', last: '2026-11-30T03:05:00Z', serviceKind: 'schedule' },
    { kind: 'service', id: 'm/sweep', title: 'M: sweep', serviceKind: 'schedule', cron: '20 * * * *', windowsTask: '\\AIWorkbench\\Sweep', state: 'on' },
    { kind: 'service', id: 'm/hub', title: 'M: hub', serviceKind: 'daemon', state: 'on' },
  ],
  [{ projectId: 'P1', title: 'Home', schedules: [{ id: 'a', title: 'Morning', enabled: true, cron: '0 9 * * 1-5', timezone: 'UTC', chatId: 'CHAT-1' }, { id: 'b', enabled: false, cron: '0 8 * * *' }] }],
  (c) => (c === 'CHAT-1' ? '2026-11-30T09:01:00Z' : null),
  T,
  (c) => c,
);
ok('rows: a daemon is not a schedule', rows.length === 4 && !rows.some((r) => r.key === 'm/hub'));
ok('rows: the next run first, switched off at the end', rows[0].key === 'm/sweep' && rows[1].key === 'project/P1/a' && rows[rows.length - 1].state === 'off');
ok('rows: the last result of a project schedule is its chat\'s, a site task keeps its own', rows.find((r) => r.key === 'project/P1/a')?.last === '2026-11-30T09:01:00Z' && rows.find((r) => r.key === 'site/db-backup')?.last === '2026-11-30T03:05:00Z');
ok('rows: a module names its Windows task', rows.find((r) => r.key === 'm/sweep')?.note === 'Windows task \\AIWorkbench\\Sweep');
const wr = scheduleRows(
  [{ kind: 'service', id: 'm/heat', title: 'M: heat', serviceKind: 'schedule', cron: '0 12 * * *', windowsTask: '\\AIWorkbench\\Heat', state: 'on', watcher: true }],
  [{ projectId: 'P1', title: 'Home', schedules: [{ id: 'w', enabled: true, cron: '0 9 * * *', watcher: true }, { id: 'j', enabled: true, cron: '0 9 * * *' }] }],
  () => null, T, (c) => c,
);
ok('rows: a service or a schedule a watcher stands for is marked, a plain job is not', wr.find((r) => r.key === 'm/heat')?.note === '🛡 watcher · Windows task \\AIWorkbench\\Heat'
  && wr.find((r) => r.key === 'project/P1/w')?.note === '🛡 watcher' && wr.find((r) => r.key === 'project/P1/j')?.note === undefined);

if (fail) throw new Error(`folders selftest: ${fail} failed`);
console.log('ALL OK');
