// SPDX-License-Identifier: AGPL-3.0-or-later
// node src/desk.selftest.ts - the desk of F17a.1: pins, order per device class, merge by address, the default desk and the
// migration, the browser copy with its conflicts and offline edits (a fake server), Recent and the routes of the shell.
import {
  addPin, blankDesk, defaultDesk, deskAddr, deviceClass, isPinned, mergeDesk, migrateDesk, movePin, ordered, parseDesk, pinTaskbar,
  removePin, setPinText, targetOf, PINS_MAX, TASKBAR_MAX, type Desk,
} from './desk.ts';
import { DeskStore, parseStored, type DeskApi, type PutResult, type Stored } from './deskStore.ts';
import { canGoBack, ESC_TAKERS } from './navHistory.ts';
import { dropRecent, fromOldApps, loadRecents, parseRecents, placeAddr, placeOf, planOfAddr, RECENT_KEY, RECENT_MAX, recentKey, recentShown, saveRecents, touchRecent, type RecentItem } from './recent.ts';

let fail = 0;
function ok(name: string, cond: boolean): void {
  if (!cond) fail++;
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}`);
}
const addrs = (d: Desk, cls: 'phone' | 'pc' = 'pc') => ordered(d, cls).map((p) => p.addr);
const E = 'env-a';
const A = (n: string) => deskAddr.chat(E, `CHAT-${n}`);

// ---- addresses ----
ok('addresses of the core', deskAddr.coreApp(E, 'explorer') === 'aiwb://env-a/co/app/explorer' && deskAddr.app(E, 'smart-home', 'main') === 'aiwb://env-a/smart-home/app/main'
  && deskAddr.setting(E, 'module.x') === 'aiwb://env-a/co/setting/module.x' && deskAddr.folder(E, 'waiting') === 'aiwb://env-a/co/folder/waiting');
ok('target of an address', JSON.stringify(targetOf(deskAddr.app(E, 'smart-home', 'main'), E)) === '{"kind":"app","moduleId":"smart-home","pageId":"main"}'
  && targetOf(deskAddr.coreApp(E, 'family'), E)?.kind === 'coreApp' && targetOf(deskAddr.chat(E, 'CHAT-1'), E)?.kind === 'chat'
  && targetOf(deskAddr.project(E, 'P'), E)?.kind === 'project' && targetOf(deskAddr.setting(E, 'system'), E)?.kind === 'setting' && targetOf(deskAddr.folder(E, 'waiting'), E)?.kind === 'folder');
ok('shared project and chat: the address of the owner env is a target of mine too', targetOf(deskAddr.project('env-b', 'P'), E)?.kind === 'project'
  && targetOf(deskAddr.chat('env-b', 'CHAT-9'), E)?.kind === 'chat' && JSON.stringify(planOfAddr(deskAddr.project('env-b', 'P'), E)) === '{"to":"/e/env-a/explorer?p=P"}'
  && JSON.stringify(planOfAddr(deskAddr.chat('env-b', 'CHAT-9'), E)) === '{"chat":"CHAT-9"}');
ok('another env: app, tile and folder, junk, a message, a module chat: no target', targetOf(deskAddr.coreApp('env-b', 'explorer'), E) === null
  && targetOf(deskAddr.setting('env-b', 'system'), E) === null && targetOf(deskAddr.folder('env-b', 'waiting'), E) === null && targetOf('x', E) === null
  && targetOf(deskAddr.chat(E, 'C') + '/msg/1', E) === null && targetOf('aiwb://env-a/smart-home/thread/1', E) === null);
ok('device class', deviceClass(true) === 'phone' && deviceClass(false) === 'pc');

// ---- editing ----
let d = blankDesk();
for (const n of ['1', '2', '3']) d = (addPin(d, A(n)) as { desk: Desk }).desk;
ok('a new shortcut goes to the end of both layouts', addrs(d).join() === [A('1'), A('2'), A('3')].join() && addrs(d, 'phone').join() === addrs(d).join());
ok('the same address again changes nothing', (addPin(d, A('1')) as { desk: Desk }).desk === d && isPinned(d, 'AIWB://env-a/co/chat/%43HAT-1'));
d = movePin(d, 'phone', A('3'), 0);
ok('order is per device class', addrs(d, 'phone')[0] === A('3') && addrs(d, 'pc')[0] === A('1'));
d = movePin(d, 'pc', A('1'), 99);
ok('move to the end', addrs(d, 'pc').join() === [A('2'), A('3'), A('1')].join());
const t = setPinText(d, A('2'), '  My chat ', '🏠') as { desk: Desk };
ok('own title and icon', t.desk.pins.find((p) => p.addr === A('2'))?.title === 'My chat' && t.desk.pins.find((p) => p.addr === A('2'))?.icon === '🏠');
ok('title over 40 characters, markup, a long icon: refused', 'error' in setPinText(d, A('2'), 'я'.repeat(41), '') && 'error' in setPinText(d, A('2'), '<b>', '') && 'error' in setPinText(d, A('2'), '', '123456789')
  && !('error' in setPinText(d, A('2'), 'я'.repeat(40), '')));
ok('empty title and icon give back the object own', !('title' in (setPinText(t.desk, A('2'), '', '') as { desk: Desk }).desk.pins[1]));
d = removePin(d, A('2'));
ok('removing takes the address out of every list', !isPinned(d, A('2')) && !addrs(d, 'phone').includes(A('2')) && !addrs(d, 'pc').includes(A('2')));
let full = blankDesk();
for (let i = 0; i < PINS_MAX; i++) full = (addPin(full, A(String(i))) as { desk: Desk }).desk;
ok('61st shortcut refused', 'error' in addPin(full, A('x')));
let tb = blankDesk();
for (let i = 0; i < TASKBAR_MAX; i++) tb = (pinTaskbar(tb, A(String(i)), true) as { desk: Desk }).desk;
ok('13th taskbar entry refused, the taskbar needs no desk shortcut, taking one off works', 'error' in pinTaskbar(tb, A('x'), true) && tb.taskbar.length === 12 && !isPinned(tb, A('1'))
  && (pinTaskbar(tb, A('1'), false) as { desk: Desk }).desk.taskbar.length === 11);

// ---- parse ----
const p = parseDesk({ pins: [{ addr: A('1'), title: 'x', icon: '🏠' }, { addr: 'junk' }, { addr: A('1') }, { addr: A('2'), title: '<b>' }, { title: 'no addr' }],
  taskbar: [A('9'), 5, A('9')], layout: { pc: [A('2'), A('7')], phone: 'x' }, rev: 4 })!;
ok('parse drops the malformed, repeats and unknown addresses of a layout; every pin is listed', p.pins.length === 2 && !('title' in p.pins[1]) && p.taskbar.join() === A('9')
  && p.layout.pc.join() === [A('2'), A('1')].join() && p.layout.phone.join() === [A('1'), A('2')].join() && p.rev === 4);
ok('title / icon: bidi override and zero width space refused, the joiner of an emoji kept', 'error' in setPinText(d, A('1'), 'a‮b', '') && 'error' in setPinText(d, A('1'), '', '​')
  && !('error' in setPinText(d, A('1'), '', '\u{1F468}‍\u{1F469}')) && parseDesk({ pins: [{ addr: A('1'), title: 'a‮b' }] })!.pins[0].title === undefined);
ok('not a desk', parseDesk(null) === null && parseDesk({}) === null && parseDesk('x') === null);

// ---- merge by address ----
const base = (() => { let x = blankDesk(); for (const n of ['1', '2', '3']) x = (addPin(x, A(n)) as { desk: Desk }).desk; return { ...x, rev: 1 }; })();
const mineAdd = (addPin(base, A('4')) as { desk: Desk }).desk;
const theirsDel = { ...removePin(base, A('2')), rev: 2 };
const m1 = mergeDesk(base, mineAdd, theirsDel);
ok('my addition and their removal both stand; rev is theirs', addrs(m1).join() === [A('1'), A('3'), A('4')].join() && m1.rev === 2);
const mineDel = removePin(base, A('1'));
const theirsAdd = { ...(addPin(base, A('5')) as { desk: Desk }).desk, rev: 2 };
ok('my removal beats their order and keeps their addition', addrs(mergeDesk(base, mineDel, theirsAdd)).join() === [A('2'), A('3'), A('5')].join());
const mineMove = movePin(base, 'pc', A('3'), 0);
const theirsMove = { ...movePin(base, 'pc', A('2'), 2), rev: 2 };
ok('reordering on both sides: the server order wins, nothing is lost', addrs(mergeDesk(base, mineMove, theirsMove)).join() === addrs(theirsMove).join());
const mineTxt = (setPinText(base, A('1'), 'Mine', '') as { desk: Desk }).desk;
ok('a title I changed is mine', mergeDesk(base, mineTxt, { ...base, rev: 2 }).pins[0].title === 'Mine');
const m2 = mergeDesk(base, (pinTaskbar(base, A('1'), true) as { desk: Desk }).desk, { ...(pinTaskbar(base, A('2'), true) as { desk: Desk }).desk, rev: 2 });
ok('taskbar: both additions', m2.taskbar.join() === [A('2'), A('1')].join());
const withTb = { ...(pinTaskbar(base, A('1'), true) as { desk: Desk }).desk, rev: 1 };
ok('taskbar: an entry I took off stays off', mergeDesk(withTb, base, { ...withTb, rev: 2 }).taskbar.length === 0);
ok('merge without a base keeps both sides', addrs(mergeDesk(null, mineAdd, base)).length === 4);

// ---- the first desk ----
const apps = [{ moduleId: 'smart-home', pageId: 'main' }, { moduleId: 'calendar', pageId: 'app' }];
const def = defaultDesk({ env: E, apps, household: true });
ok('default desk: waiting, explorer, family, apps, settings last; taskbar: explorer', addrs(def).join() === [deskAddr.folder(E, 'waiting'), deskAddr.coreApp(E, 'explorer'), deskAddr.coreApp(E, 'family'),
  deskAddr.app(E, 'smart-home', 'main'), deskAddr.app(E, 'calendar', 'app'), deskAddr.coreApp(E, 'settings')].join() && def.taskbar.join() === deskAddr.coreApp(E, 'explorer') && def.rev === 0);
ok('no family shortcut for a household of one', !addrs(defaultDesk({ env: E, apps: [], household: false })).includes(deskAddr.coreApp(E, 'family')));
const mig = migrateDesk({ env: E, apps, household: true, projects: ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'].map((id) => ({ id, env: E })), recentApps: [{ moduleId: 'calendar', pageId: 'app' }], recentChats: ['CHAT-1', 'CHAT-2', 'CHAT-3', 'CHAT-4'].map((c) => deskAddr.chat(E, c)) });
ok('migration: the old tiles of ▦, six projects, waiting, explorer, settings last', addrs(mig).join() === [deskAddr.folder(E, 'waiting'), deskAddr.coreApp(E, 'explorer'), deskAddr.coreApp(E, 'family'),
  deskAddr.app(E, 'smart-home', 'main'), deskAddr.app(E, 'calendar', 'app'), ...['p1', 'p2', 'p3', 'p4', 'p5', 'p6'].map((x) => deskAddr.project(E, x)), deskAddr.coreApp(E, 'settings')].join());
ok('migration: the taskbar holds the recent apps and three chats', mig.taskbar.join() === [deskAddr.app(E, 'calendar', 'app'), A('1'), A('2'), A('3')].join());
const migShared = migrateDesk({ env: E, apps: [], household: true, projects: [{ id: 'mine', env: E }, { id: 'theirs', env: 'env-b' }], recentChats: [deskAddr.chat('env-b', 'CHAT-9')] });
ok('migration: a shared project and a recent shared chat carry the address of their owner env', addrs(migShared).includes(deskAddr.project('env-b', 'theirs'))
  && !addrs(migShared).includes(deskAddr.project(E, 'theirs')) && migShared.taskbar.join() === deskAddr.chat('env-b', 'CHAT-9'));
ok('migration on a new phone and a PC gives the same set', addrs(mig, 'phone').join() === addrs(mig, 'pc').join());

// ---- the copy in the browser against a fake server ----
class Fake implements DeskApi {
  desk: Desk | null = null;
  down = false;
  refuse = '';
  puts = 0;
  async get() { return this.down ? null : { desk: this.desk }; }
  async put(next: Desk, expect: number): Promise<PutResult> {
    if (this.down) return { error: 'offline' };
    this.puts++;
    if (this.refuse) return { error: this.refuse, fatal: true };
    const rev = this.desk?.rev ?? 0;
    if (expect !== rev) return { conflict: true, desk: this.desk! };
    this.desk = { ...next, rev: rev + 1 };
    return { ok: true, desk: this.desk };
  }
}
const mem = (init?: Stored) => { let s: Stored = init ?? { server: null, local: null, dirty: false, auto: false }; return { load: () => s, save: (x: Stored) => { s = x; }, get: () => s }; };
const tick = () => new Promise((r) => setTimeout(r, 0));
{
  const api = new Fake();
  const st = mem();
  const store = new DeskStore(api, st, () => def);
  await store.load();
  ok('the first desk is built, sent with revision 0 and kept', api.desk?.rev === 1 && store.getSnapshot().desk?.rev === 1 && store.getSnapshot().synced && st.get().dirty === false);
  store.edit((x) => (addPin(x, A('9')) as { desk: Desk }).desk);
  await tick(); await tick();
  ok('an edit is shown at once and reaches the server', isPinned(api.desk, A('9')) && api.desk?.rev === 2 && store.getSnapshot().synced);
  api.down = true;
  store.edit((x) => removePin(x, A('9')));
  await tick(); await tick();
  ok('offline: the edit is shown, kept as waiting, the server has not seen it', !isPinned(store.getSnapshot().desk, A('9')) && !store.getSnapshot().synced && isPinned(api.desk, A('9')) && st.get().dirty);
  // another device pins a chat meanwhile
  api.desk = { ...(addPin(api.desk!, A('8')) as { desk: Desk }).desk, rev: 3 };
  api.down = false;
  await store.load();
  await tick();
  ok('back online: my removal and their addition both stand', !isPinned(api.desk, A('9')) && isPinned(api.desk, A('8')) && store.getSnapshot().synced && api.desk!.rev === 4);
  // a conflict inside a put: the server moved after my last read
  api.desk = { ...(addPin(api.desk!, A('7')) as { desk: Desk }).desk, rev: 5 };
  store.edit((x) => (addPin(x, A('6')) as { desk: Desk }).desk);
  await tick(); await tick(); await tick();
  ok('a 409 is merged by address and sent again', isPinned(api.desk, A('6')) && isPinned(api.desk, A('7')) && api.desk!.rev === 6 && store.getSnapshot().synced);
  // one address of the put is refused (a share withdrawn): only it goes, the other edits are sent again
  const putOnce = api.put.bind(api);
  api.put = async (next, expect) => {
    const bad = next.pins.find((p) => p.addr === A('4'));
    if (bad) return { error: 'cannot pin', fatal: true, rejected: [bad.addr] };
    return putOnce(next, expect);
  };
  store.edit((x) => (addPin(x, A('4')) as { desk: Desk }).desk);
  store.edit((x) => movePin((setPinText(x, A('6'), 'Kept', '') as { desk: Desk }).desk, 'pc', A('6'), 0));
  await tick(); await tick(); await tick();
  ok('a refused address is taken out, the other edits (name, order) still reach the server', !isPinned(api.desk, A('4')) && !isPinned(store.getSnapshot().desk, A('4'))
    && api.desk!.pins.find((p) => p.addr === A('6'))?.title === 'Kept' && api.desk!.layout.pc[0] === A('6') && store.getSnapshot().synced);
  api.put = putOnce;
  api.refuse = 'cannot pin';
  store.edit((x) => (addPin(x, A('5')) as { desk: Desk }).desk);
  await tick(); await tick();
  ok('a refused edit is dropped, the error is shown', !isPinned(store.getSnapshot().desk, A('5')) && store.getSnapshot().error === 'cannot pin' && store.getSnapshot().synced);
}
{
  // two devices make the first desk at once: the one that lost takes the stored one
  const api = new Fake();
  api.desk = { ...blankDesk(), pins: [{ addr: A('1') }], layout: { phone: [A('1')], pc: [A('1')] }, rev: 1 };
  const store = new DeskStore({ get: async () => ({ desk: null }), put: (d, e) => api.put(d, e) }, mem(), () => def);
  await store.load();
  ok('an automatic first desk gives way to the one that is there', addrs(store.getSnapshot().desk!).join() === A('1') && store.getSnapshot().synced && api.desk!.rev === 1);
}
{
  const api = new Fake();
  const store = new DeskStore(api, mem(), () => null);
  await store.load();
  ok('nothing is built until the caller is ready', store.getSnapshot().desk === null && api.puts === 0);
  const off = new Fake();
  off.down = true;
  const s2 = new DeskStore(off, mem(), () => null);
  await s2.load();
  ok('no server and no copy: the error says offline', s2.getSnapshot().desk === null && s2.getSnapshot().error === 'offline');
  const s3 = new DeskStore(off, mem({ server: def, local: def, dirty: false, auto: false }), () => null);
  await s3.load();
  ok('no server, an old copy: it is shown without an error', s3.getSnapshot().desk?.pins.length === def.pins.length && s3.getSnapshot().error === '');
}
ok('stored copy: malformed storage', parseStored('{').local === null && parseStored(null).dirty === false && parseStored('{"local":{"pins":[]},"dirty":true}').dirty === true);

// ---- Recent ----
const it = (n: number, kind: RecentItem['kind'] = 'chat'): RecentItem => ({ addr: A(String(n)), kind, title: `t${n}`, t: n });
let r: RecentItem[] = [];
for (let i = 1; i <= 25; i++) r = touchRecent(r, it(i));
ok('recent: at most 20, the newest first', r.length === RECENT_MAX && r[0].addr === A('25') && r[19].addr === A('6'));
r = touchRecent(r, it(10));
ok('recent: an opened one goes to the front, no duplicate', r[0].addr === A('10') && r.filter((x) => x.addr === A('10')).length === 1 && r.length === 20);
ok('recent: dropping one', dropRecent(r, A('10')).length === 19);
ok('recent: malformed storage and foreign paths', parseRecents('{').length === 0 && parseRecents(null).length === 0
  && parseRecents(JSON.stringify([{ addr: 'a', kind: 'zzz', t: 1 }, { addr: 'a', kind: 'chat', t: 1, path: '//evil' }, { addr: 'b', kind: 'app', t: 2, path: '/e/x' }])).map((x) => x.path).join() === ',/e/x');
const old = fromOldApps([{ env: E, moduleId: 'm1', pageId: 'main' }, { env: E, moduleId: 'm2', pageId: 'main' }], 1000);
ok('the old recent apps come over in order', old.length === 2 && old[0].addr === deskAddr.app(E, 'm1', 'main') && old[0].kind === 'app' && old[0].t > old[1].t);

// ---- routes ----
ok('place: the desk, explorer with a project, settings, inbox, app, project draft, chat', placeOf('/e/env-a', '', E).view === 'desk' && placeOf('/e/env-a/', '', E).view === 'desk'
  && JSON.stringify(placeOf('/e/env-a/explorer', '?p=P1', E)) === '{"view":"explorer","projectId":"P1"}' && placeOf('/e/env-a/settings', '', E).view === 'settings' && placeOf('/e/env-a/inbox', '', E).view === 'inbox'
  && JSON.stringify(placeOf('/e/env-a/m/smart-home/main', '', E)) === '{"view":"app","moduleId":"smart-home","pageId":"main"}' && JSON.stringify(placeOf('/e/env-a/p/P1', '', E)) === '{"view":"project","projectId":"P1"}'
  && JSON.stringify(placeOf('/e/env-a/p/P1/c/CHAT-1', '', E)) === '{"view":"chat","projectId":"P1","chatId":"CHAT-1"}');
ok('place: another environment and unknown routes', placeOf('/e/env-b', '', E).view === 'other' && placeOf('/x/mail/app', '', E).view === 'other' && placeOf('/e/env-a/zzz', '', E).view === 'other' && placeOf('/e/env-a/p/P1/c', '', E).view === 'other');
ok('place address', placeAddr(placeOf('/e/env-a/p/P1/c/CHAT-1', '', E), E)?.addr === deskAddr.chat(E, 'CHAT-1') && placeAddr(placeOf('/e/env-a/explorer', '', E), E)?.addr === deskAddr.coreApp(E, 'explorer')
  && placeAddr(placeOf('/e/env-a/inbox', '', E), E)?.kind === 'folder' && placeAddr(placeOf('/e/env-a', '', E), E) === null);
ok('plan: apps, Explorer, Settings, family, tiles, waiting, a project, a chat', JSON.stringify(planOfAddr(deskAddr.app(E, 'smart-home', 'main'), E)) === '{"to":"/e/env-a/m/smart-home/main"}'
  && JSON.stringify(planOfAddr(deskAddr.coreApp(E, 'explorer'), E)) === '{"to":"/e/env-a/explorer"}' && JSON.stringify(planOfAddr(deskAddr.coreApp(E, 'settings'), E)) === '{"to":"/e/env-a/settings"}'
  && JSON.stringify(planOfAddr(deskAddr.coreApp(E, 'family'), E)) === '{"panel":"family"}' && JSON.stringify(planOfAddr(deskAddr.setting(E, 'system'), E)) === '{"to":"/e/env-a/settings/system"}'
  && JSON.stringify(planOfAddr(deskAddr.setting(E, 'module.photostudio'), E)) === '{"to":"/e/env-a/settings/modules/photostudio"}' && JSON.stringify(planOfAddr(deskAddr.folder(E, 'waiting'), E)) === '{"to":"/e/env-a/inbox"}'
  && JSON.stringify(planOfAddr(deskAddr.project(E, 'P1'), E)) === '{"to":"/e/env-a/explorer?p=P1"}' && JSON.stringify(planOfAddr(deskAddr.chat(E, 'CHAT-1'), E)) === '{"chat":"CHAT-1"}');
// F17a.6 (SPEC §3.6c п. 11): Settings → System and Modules are folders of icons with pages of their own
ok('settings folders: routes, places and addresses both ways', JSON.stringify(planOfAddr(deskAddr.setting(E, 'modules'), E)) === '{"to":"/e/env-a/settings/modules"}'
  && JSON.stringify(planOfAddr(deskAddr.setting(E, 'system.models'), E)) === '{"to":"/e/env-a/settings/system/models"}'
  && planOfAddr(deskAddr.setting(E, 'system.Bad/'), E) === null
  && JSON.stringify(placeOf('/e/env-a/settings/system', '', E)) === '{"view":"settings","folder":"system"}'
  && JSON.stringify(placeOf('/e/env-a/settings/modules/photostudio', '', E)) === '{"view":"settings","folder":"modules","item":"photostudio"}'
  && placeOf('/e/env-a/settings/other', '', E).view === 'other' && placeOf('/e/env-a/settings/modules/a/b', '', E).view === 'other'
  && placeAddr(placeOf('/e/env-a/settings/system/models', '', E), E)?.addr === deskAddr.setting(E, 'system.models')
  && placeAddr(placeOf('/e/env-a/settings/modules', '', E), E)?.addr === deskAddr.setting(E, 'modules')
  && placeAddr(placeOf('/e/env-a/settings/modules/photostudio', '', E), E)?.addr === deskAddr.setting(E, 'module.photostudio')
  && placeAddr(placeOf('/e/env-a/settings', '', E), E)?.addr === deskAddr.coreApp(E, 'settings'));
ok('plan: service folders (10e) have a route, an unknown folder and another environment none', JSON.stringify(planOfAddr(deskAddr.folder(E, 'schedule'), E)) === '{"to":"/e/env-a/folder/schedule"}' && planOfAddr(deskAddr.folder(E, 'nope'), E) === null && placeOf('/e/env-a/folder/system', '', E).view === 'folder' && placeAddr(placeOf('/e/env-a/folder/watchers', '', E), E)?.addr === deskAddr.folder(E, 'watchers') && placeOf('/e/env-a/folder/waiting', '', E).view === 'inbox' && planOfAddr(deskAddr.coreApp('env-b', 'explorer'), E) === null);

// ---- Back ----
ok('back: a page before this one in the history of the shell', canGoBack({ usr: null, key: 'a', idx: 1 }) && !canGoBack({ idx: 0 }) && !canGoBack(null) && !canGoBack({}) && !canGoBack({ idx: '2' }));
ok('esc takers include our overlays and the existing dialogs', ESC_TAKERS.includes('.co-overlay') && ESC_TAKERS.includes('.modal') && ESC_TAKERS.includes('.obj-popup-scrim'));

// ---- K11a review 2026-12: Recent per account, the desk store against another account, a late read, an old server ----
{
  const data = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } };
  const kA = recentKey('alice@x.test', E);
  const kB = recentKey('bob@x.test', E);
  ok('recent: one key per account and per env', kA !== kB && kA !== recentKey('alice@x.test', 'env-b') && recentKey('Alice@X.test', E) === kA);
  data.set(RECENT_KEY, JSON.stringify([{ addr: A('1'), kind: 'chat', title: 'Alice private chat', t: 1 }]));
  data.set('co.recentApps', JSON.stringify([{ env: E, moduleId: 'm', pageId: 'p' }]));
  saveRecents(kA, [{ addr: A('2'), kind: 'chat', title: 'Alice secret', t: 2 }]);
  ok('recent: Bob does not see the list of Alice nor the old shared one, which is removed', loadRecents(kB).length === 0 && !data.has(RECENT_KEY) && !data.has('co.recentApps'));
  ok('recent: Alice gets her own list back after a reload', loadRecents(kA)[0]?.title === 'Alice secret');
  const chatItem: RecentItem = { addr: A('2'), kind: 'chat', title: 'Alice secret', t: 2 };
  const shown = (c: Parameters<typeof recentShown>[2], known: { label?: string } | null = null) => recentShown(chatItem, known, c).label;
  ok('recent: the remembered title of a chat is never shown (card not read, no access, closed, gone)', shown(undefined) === '' && shown(null) === 'object'
    && shown({ status: 'closed', fn: 'Private chat' }) === 'Private chat' && shown({ status: 'tombstone', fn: 'gone' }) === 'gone');
  ok('recent: a live card names the chat; an app keeps its remembered title', shown({ status: 'live', level: 4, fn: 'Now' }) === 'Now'
    && recentShown({ addr: deskAddr.app(E, 'm', 'p'), kind: 'app', title: 'Calendar', t: 1 }, null, undefined).label === 'Calendar');
}
{
  // the account changes while a read and a put are on their way: nothing of the old account goes to the new one
  let acct = 'alice';
  let release: (v: { desk: Desk | null }) => void = () => undefined;
  const server = new Fake();
  const puts: string[] = [];
  const api: DeskApi = {
    get: () => new Promise((res) => { release = res; }),
    put: (d, e) => { puts.push(`${acct}:${d.pins.map((p) => p.title ?? '').join()}`); return server.put(d, e); },
  };
  const mine: Desk = { ...blankDesk(), pins: [{ addr: A('1'), title: 'Alice personal label' }], layout: { phone: [A('1')], pc: [A('1')] }, rev: 1 };
  const store = new DeskStore(api, mem({ server: mine, local: mine, dirty: true, auto: false }), () => def, () => acct);
  const loading = store.load();
  acct = 'bob';
  release({ desk: mine });
  await loading; await tick();
  ok('another account: the late read of the old one sends nothing', puts.length === 0);
  store.edit((x) => removePin(x, A('1')));
  await tick();
  ok('another account: an edit on the old store is refused and sends nothing', puts.length === 0);
  const st2 = new DeskStore(api, mem({ server: mine, local: mine, dirty: true, auto: false }), () => def, () => acct);
  st2.dispose();
  await st2.flush();
  ok('a disposed store sends nothing', puts.length === 0);
}
{
  // a put was confirmed (rev 2) while an older read (rev 1) was still on its way
  const server = new Fake();
  server.desk = { ...blankDesk(), pins: [], layout: { phone: [], pc: [] }, rev: 1 };
  const old = server.desk;
  let release: (v: { desk: Desk | null }) => void = () => undefined;
  let first = true;
  const api: DeskApi = { get: () => (first ? (first = false, new Promise((res) => { release = res; })) : server.get()), put: (d, e) => server.put(d, e) };
  const store = new DeskStore(api, mem({ server: old, local: old, dirty: false, auto: false }), () => def);
  const slow = store.load();
  store.edit((x) => (addPin(x, A('7')) as { desk: Desk }).desk);
  await tick(); await tick();
  ok('late read: the put is confirmed first', store.getSnapshot().desk?.rev === 2 && isPinned(store.getSnapshot().desk, A('7')) && store.getSnapshot().synced);
  release({ desk: old });
  await slow;
  ok('late read: a copy with a lower revision does not take back the confirmed edit', isPinned(store.getSnapshot().desk, A('7')) && store.getSnapshot().desk?.rev === 2 && store.getSnapshot().synced);
  // two reads out of order: the earlier one answers last
  const rel: ((v: { desk: Desk | null }) => void)[] = [];
  const api2: DeskApi = { get: () => new Promise((res) => { rel.push(res); }), put: (d, e) => server.put(d, e) };
  const s2 = new DeskStore(api2, mem(), () => def);
  const l1 = s2.load();
  const l2 = s2.load();
  const newer = { ...server.desk!, rev: 5, pins: [{ addr: A('8') }], layout: { phone: [A('8')], pc: [A('8')] } };
  rel[1]({ desk: newer });
  await l2;
  rel[0]({ desk: { ...newer, rev: 3, pins: [] } });
  await l1;
  ok('two reads out of order: the one started earlier is dropped', s2.getSnapshot().desk?.rev === 5 && isPinned(s2.getSnapshot().desk, A('8')));
}
{
  // a server before the desk API (unknown_op) is not "offline": the local default is shown and nothing is written
  const puts: number[] = [];
  let support = false;
  const server = new Fake();
  const api: DeskApi = { get: async () => (support ? server.get() : { unsupported: true }), put: (d, e) => { puts.push(e); return server.put(d, e); } };
  const store = new DeskStore(api, mem(), () => def);
  await store.load();
  ok('old server: the default desk is shown, the error says unsupported (not offline)', store.getSnapshot().desk?.pins.length === def.pins.length && store.getSnapshot().error === 'unsupported' && puts.length === 0);
  store.edit((x) => (addPin(x, A('4')) as { desk: Desk }).desk);
  await tick(); await tick();
  ok('old server: an edit stays on this device, nothing is sent', isPinned(store.getSnapshot().desk, A('4')) && puts.length === 0);
  support = true;
  await store.load();
  ok('the server learns the desk API: the waiting copy is sent', puts.length > 0 && store.getSnapshot().error === '' && store.getSnapshot().synced);
  const off = new Fake();
  off.down = true;
  const s2 = new DeskStore(off, mem(), () => def);
  await s2.load();
  ok('a server out of reach with no copy is still offline', s2.getSnapshot().error === 'offline');
}

if (fail) throw new Error(`desk selftest: ${fail} failed`);
console.log('ALL OK');
