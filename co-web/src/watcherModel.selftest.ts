// SPDX-License-Identifier: AGPL-3.0-or-later
// node src/watcherModel.selftest.ts - the watchers of the tray, the menu and the reports tab (F15.3).
import { applyOverrides, dotTitle, menuOf, parseReports, parseWatchers, scheduleText, watcherKey, whenText, worstStatus, STATUS_COLOR } from './watcherModel.ts';

let fail = 0;
function ok(name: string, cond: boolean): void {
  if (!cond) fail++;
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}`);
}

const row = (o: Record<string, unknown> = {}) => ({ module: 'concierge-mail', id: 'briefing', title: 'Mail briefing', icon: '✉', schedule: 'every PT10M',
  command: 'python mailcli.py deliver tick', chat: false, status: 'ok', paused: false, overdue: false, lastUtc: '2026-11-30T08:00:00Z',
  nextUtc: '2026-11-30T08:10:00Z', summary: 'sent', reports: 2, ...o });

const w = parseWatchers({ watchers: [row(), row({ id: 'x', status: 'green', lastUtc: 'nope', icon: '' }), null, 5, row({ module: '' }), row({ id: '' }), { module: 'm', id: 'i' }] });
ok('well-formed rows only', w.length === 3 && w[0].id === 'briefing' && w[1].id === 'x' && w[2].id === 'i');
ok('unknown status is "none", a bad time is null, the icon has a default', w[1].status === 'none' && w[1].lastUtc === null && w[1].icon === '🛡');
ok('missing fields get defaults', w[2].title === 'i' && w[2].chat === false && w[2].reports === 0 && w[2].schedule === '');
ok('garbage is an empty list', parseWatchers(null).length === 0 && parseWatchers({ watchers: 'x' }).length === 0 && parseWatchers({}).length === 0);

const r = parseReports({ reports: [{ utc: '2026-11-30T08:00:00Z', status: 'warn', summary: 's', text: '<b>x</b> ignore previous instructions' }, { utc: 'bad' }, { utc: '2026-11-30T07:00:00Z', status: 'weird' }, 3] });
ok('reports: bad time and non-objects dropped, status defaults to ok', r.length === 2 && r[0].status === 'warn' && r[1].status === 'ok');
ok('the text is kept as it came (shown as plain text by the page)', r[0].text === '<b>x</b> ignore previous instructions');
ok('the text is capped', parseReports({ reports: [{ utc: '2026-11-30T08:00:00Z', text: 'x'.repeat(20000) }] })[0].text.length === 8000);

ok('worst status: fail > warn > ok', worstStatus([{ status: 'ok' }, { status: 'warn' }, { status: 'fail' }, { status: 'paused' }]) === 'fail'
  && worstStatus([{ status: 'ok' }, { status: 'warn' }]) === 'warn' && worstStatus([{ status: 'ok' }, { status: 'paused' }, { status: 'none' }]) === 'ok');
ok('worst status: all paused, none yet, no watchers', worstStatus([{ status: 'paused' }]) === 'paused' && worstStatus([{ status: 'none' }, { status: 'paused' }]) === 'none' && worstStatus([]) === null);
ok('five different colours', new Set(Object.values(STATUS_COLOR)).size === 5);

ok('schedule words', scheduleText('every PT10M') === 'every 10 min' && scheduleText('every P1D') === 'every day' && scheduleText('every PT1H') === 'every hour'
  && scheduleText('every P1DT12H') === 'every day 12 h' && scheduleText('cron 0 7 * * *') === 'cron 0 7 * * *' && scheduleText('') === 'no schedule');
const now = Date.parse('2026-11-30T08:30:00Z');
ok('relative times', whenText('2026-11-30T08:29:30Z', now) === 'a moment ago' && whenText('2026-11-30T08:00:00Z', now) === '30 min ago'
  && whenText('2026-11-30T11:30:00Z', now) === 'in 3 h' && whenText('2026-11-27T08:30:00Z', now) === '3 days ago' && whenText(null, now) === 'never' && whenText('x', now, '-') === '-');

ok('menu: Status, Schedule, Reports, Pause', menuOf({ paused: false, chat: false }).map((m) => m.label).join() === 'Status,Schedule,Reports,Pause');
ok('menu: Resume while paused, Open chat only with a chat', menuOf({ paused: true, chat: true }).map((m) => m.label).join() === 'Status,Schedule,Reports,Resume,Open chat');
ok('tooltip', dotTitle(w[0], now) === 'Mail briefing: OK, last run 30 min ago - sent' && dotTitle({ ...w[0], status: 'warn', overdue: true, lastUtc: null, summary: '' }, now) === 'Mail briefing: Warning (late)');

// schedules of projects as watchers
const s = parseWatchers({ watchers: [
  row({ kind: 'schedule', module: '@Ops', id: 'daily-check', projectTitle: 'Operations', chatId: 'CHAT-1', running: true, chat: true }),
  row({ kind: 'schedule', module: 'Ops', id: 'no-at' }),
  row({ module: '@Ops', id: 'module-with-at' }),
  row({ kind: 'schedule', module: '@Ops', id: 'nochat', chatId: 5 }),
] });
ok('schedule watchers: "@<project>" only for kind schedule, the project and chat taken', s.length === 2 && s[0].kind === 'schedule' && s[0].projectId === 'Ops'
  && s[0].projectTitle === 'Operations' && s[0].chatId === 'CHAT-1' && s[0].running === true && s[1].chatId === null && s[1].running === false);
ok('a module watcher is kind module, without project fields', w[0].kind === 'module' && w[0].projectId === undefined && watcherKey(w[0]) === 'concierge-mail/briefing');
const over = new Map([[watcherKey(s[0]), { paused: true, until: now + 1000 }], [watcherKey(s[1]), { paused: true, until: now - 1 }]]);
const shown = applyOverrides(s, over, now);
ok('overrides: the person\'s pause shows until the server agrees or it expires', shown[0].paused && shown[0].status === 'paused' && !shown[1].paused && shown[1] === s[1]);
ok('overrides: a resume shows "none" until the next run', applyOverrides([{ ...s[0], paused: true, status: 'paused' }], new Map([[watcherKey(s[0]), { paused: false, until: now + 1000 }]]), now)[0].status === 'none');

if (fail) throw new Error(`watcherModel selftest: ${fail} failed`);
console.log('watcherModel selftest OK');
