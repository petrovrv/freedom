// SPDX-License-Identifier: AGPL-3.0-or-later
// node src/desk.selftest.ts - the desk of F17a.1: pins, order per device class, merge by address, the default desk and the
// migration, the browser copy with its conflicts and offline edits (a fake server), Recent and the routes of the shell.
import {
  addPin, blankDesk, defaultDesk, deskAddr, deviceClass, isPinned, mergeDesk, migrateDesk, movePin, ordered, parseDesk, pinTaskbar,
  removePin, setPinText, storedHasPages, targetOf, PINS_MAX, TASKBAR_MAX, type Desk,
} from './desk.ts';
import { addScreen, addWidget, findItem, fitPins, GRID, isFree, moveItem, PAGES_MAX, removeItem, removeScreen, resizeItem, setItemCfg, wrap, type DeskScreen } from './deskPages.ts';
import { allWidgets, deskSeed, limitsOf } from './deskWidgets.ts';
import { DeskStore, DESK_BYTES_MAX, deskBytes, lostMessage, parseStored, type DeskApi, type PutResult, type Stored } from './deskStore.ts';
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
  ok('recent: a failed read gives the live name from the current lists or the neutral plate; a denial stays "object" even when a list still knows it',
    recentShown(chatItem, { label: 'Live name' }, null, true).label === 'Live name' && recentShown(chatItem, null, null, true).label === ''
    && recentShown(chatItem, null, null, true).icon !== '◻' && shown(null, { label: 'Live name' }) === 'object');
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

// ---- CO Web 0.170.0: pages of the desk (deskPages.ts), widgets (deskWidgets.ts) ----
{
  const P = (n: string) => deskAddr.chat(E, `CHAT-P${n}`);
  const old = { pins: [P('1'), P('2'), P('3')].map((addr) => ({ addr })), taskbar: [], layout: { pc: [P('3'), P('1'), P('2')], phone: [] }, rev: 7 };
  const up = parseDesk(old)!;
  const pc0 = up.pages.pc[0].items;
  ok('an old desk gets pages: Recent and Search first, the pins after them in the order of the class', pc0.filter((i) => i.type !== 'pin').map((i) => i.type).join() === 'recent,search'
    && pc0.filter((i) => i.type === 'pin').map((i) => i.addr).join() === [P('3'), P('1'), P('2')].join() && storedHasPages(old) === false && storedHasPages(up) === true);
  ok('the seeded pages are the same on every parse (ids by position)', JSON.stringify(parseDesk(old)!.pages) === JSON.stringify(up.pages));
  const fits = (s: DeskScreen[], cls: 'pc' | 'phone') => s.every((p) => p.items.every((i, k) => isFree({ id: p.id, items: p.items.filter((_, j) => j !== k) }, cls, i.x, i.y, i.w, i.h)));
  ok('seeded pages stay inside the grid and do not overlap', fits(up.pages.pc, 'pc') && fits(up.pages.phone, 'phone') && up.pages.phone.every((p) => p.items.every((i) => i.x + i.w <= 4)));
  // a module's default widget comes after Recent and Search; Grunge Home puts its categories on the first page
  const mod = { id: 'agenda', version: '1', title: 'Agenda', description: 'd', enabled: true, standard: true, permissions: [], uiOps: [], personal: null,
    ui: [{ slot: 'ui.widget', id: 'next', entry: 'ui/w.html', title: 'Next', size: { min: [2, 1] as [number, number], max: [8, 6] as [number, number], default: [4, 2] as [number, number] }, default: true },
      { slot: 'ui.widget', id: 'bad', entry: 'ui/w.html', title: 'Bad', size: { min: [0, 1] as [number, number], max: [8, 6] as [number, number], default: [4, 2] as [number, number] } }] };
  const specs = allWidgets([mod]);
  ok('module widgets from the manifest (a bad size left out); a switched-off one or one off for the person is none', specs.filter((s) => s.module).map((s) => s.type).join() === 'agenda/next'
    && !allWidgets([{ ...mod, enabled: false }]).some((s) => s.module) && !allWidgets([{ ...mod, personal: { about: '', mode: 'off', question: '' } }]).some((s) => s.module));
  const g = parseDesk(old, deskSeed(specs, 'grunge'))!;
  ok('Grunge Home: Recent, Search, the module default and the categories on the first page, the pins after', g.pages.pc[0].items.map((i) => i.type).join() === 'recent,search,agenda/next,projects'
    && g.pages.pc[1].items.every((i) => i.type === 'pin') && g.pages.pc[1].items.length === 3);
  ok('the amber Home adds the categories after the pins', parseDesk(old, deskSeed(specs, 'amber'))!.pages.pc[0].items.at(-1)?.type === 'projects');
  // edits
  let s = up.pages.pc;
  const clock = addWidget(s, 'pc', 'clock', [2, 1], limitsOf(specs), 0)!;
  ok('a widget goes on the first free place of the page', clock.page === 0 && findItem(clock.screens, clock.id)!.item.w === 2);
  s = clock.screens;
  const at = findItem(s, clock.id)!.item;
  ok('moving onto another item is refused, onto free cells done', moveItem(s, 'pc', clock.id, 0, 0, 0) === null && !!moveItem(s, 'pc', clock.id, 0, 6, 5));
  ok('resize within the limits of the type only (the clock up to 4×3)', resizeItem(s, 'pc', clock.id, 5, 1, limitsOf(specs)) === null
    && (at.x + 3 > 8 || !!resizeItem(moveItem(s, 'pc', clock.id, 0, 4, 3) ?? s, 'pc', clock.id, 4, 3, limitsOf(specs))));
  const two = addScreen(s, 0)!;
  ok('+ page after the current one; an item moves onto it; the page goes and its pins come back on other pages', two.page === 1 && two.screens.length === s.length + 1
    && !!moveItem(two.screens, 'pc', clock.id, 1, 0, 0));
  const pinId = s[0].items.find((i) => i.type === 'pin')!.id;
  const moved = moveItem(two.screens, 'pc', pinId, 1, 3, 3)!;
  const gone = fitPins(removeScreen(moved, 1), 'pc', up.pins.map((p) => p.addr));
  ok('a removed page keeps the desk\'s pins (fitPins puts them on free cells)', gone.flatMap((p) => p.items).filter((i) => i.type === 'pin').length === 3);
  ok('the cylinder: after the last page the first, before the first the last', wrap(3, 3) === 0 && wrap(-1, 3) === 2 && wrap(5, 1) === 0);
  let full: DeskScreen[] = [{ id: 'a', items: [] }];
  for (let i = 0; i < 13; i++) { const r = addScreen(full, full.length - 1); if (r) full = r.screens; }
  ok('12 pages at most', full.length === PAGES_MAX && addScreen(full, 0) === null);
  // pins and pages follow each other
  const d1 = (addPin(up, P('4')) as { desk: Desk }).desk;
  ok('a new pin gets a free cell on both classes', [d1.pages.pc, d1.pages.phone].every((ss) => ss.some((p) => p.items.some((i) => i.addr === P('4')))));
  const d2 = removePin(d1, P('1'));
  ok('a removed pin leaves the pages', ![...d2.pages.pc, ...d2.pages.phone].some((p) => p.items.some((i) => i.addr === P('1'))));
  ok('parse drops overlaps, items outside the grid, pins not on the desk and repeated pins', (() => {
    const raw = { ...old, pages: { pc: [{ id: 'pg0', items: [{ id: 'a', type: 'recent', x: 0, y: 0, w: 4, h: 3 }, { id: 'b', type: 'clock', x: 3, y: 2, w: 2, h: 1 },
      { id: 'c', type: 'clock', x: 7, y: 0, w: 2, h: 1 }, { id: 'd', type: 'pin', addr: P('9'), x: 5, y: 5, w: 1, h: 1 },
      { id: 'e', type: 'pin', addr: P('1'), x: 6, y: 5, w: 1, h: 1 }, { id: 'f', type: 'pin', addr: P('1'), x: 7, y: 5, w: 1, h: 1 }] }], phone: [] } };
    const x = parseDesk(raw)!;
    const ids = x.pages.pc[0].items.map((i) => i.id);
    return ids.includes('a') && !ids.includes('b') && !ids.includes('c') && !ids.includes('d') && ids.includes('e') && !ids.includes('f')
      && x.pages.pc.flatMap((p) => p.items).filter((i) => i.type === 'pin').length === 3 && x.pages.phone.length >= 1;
  })());
  // merge: my pages win when only I changed them, theirs otherwise; my new pin gets a cell either way
  const base = { ...up, rev: 7 };
  const mine = { ...base, pages: { ...base.pages, pc: addScreen(base.pages.pc, 0)!.screens } };
  const theirs = { ...(addPin(base, P('5')) as { desk: Desk }).desk, rev: 8 };
  const m = mergeDesk(base, mine, theirs);
  ok('merge: my new page stays when they changed only the pins, their pin gets a cell', m.pages.pc.length === mine.pages.pc.length && m.pages.pc.some((p) => p.items.some((i) => i.addr === P('5'))));
  const theirs2 = { ...base, pages: { ...base.pages, pc: removeItem(base.pages.pc, base.pages.pc[0].items[0].id) }, rev: 8 };
  const both = mergeDesk(base, mine, theirs2);
  ok('merge: both changed the pages - their removal and my new page both stand', both.pages.pc.length === base.pages.pc.length + 1
    && !both.pages.pc.some((p) => p.items.some((i) => i.id === base.pages.pc[0].items[0].id)));
  // a note edited here while another device moved another widget: both stay
  const withNote = { ...base, pages: { ...base.pages, pc: addWidget(base.pages.pc, 'pc', 'note', [2, 2], limitsOf(specs), 0)!.screens } };
  const noteId = withNote.pages.pc.flatMap((p) => p.items).find((i) => i.type === 'note')!.id;
  const myNote = { ...withNote, pages: { ...withNote.pages, pc: setItemCfg(withNote.pages.pc, noteId, { text: 'buy milk' }) } };
  const searchId = withNote.pages.pc[0].items.find((i) => i.type === 'search')!.id;
  const theirMove = { ...withNote, pages: { ...withNote.pages, pc: resizeItem(withNote.pages.pc, 'pc', searchId, 2, 1, limitsOf(specs))! }, rev: 8 };
  const nm = mergeDesk(withNote, myNote, theirMove);
  const all = nm.pages.pc.flatMap((p) => p.items);
  ok('merge: my note text and their resize of another widget both stay', all.find((i) => i.id === noteId)?.cfg?.text === 'buy milk' && all.find((i) => i.id === searchId)?.w === 2);
  // the other way round: I resized the empty note, they saved its text - their text stays
  const myResize = { ...withNote, pages: { ...withNote.pages, pc: resizeItem(withNote.pages.pc, 'pc', noteId, 1, 1, limitsOf(specs))! } };
  const theirText = { ...withNote, pages: { ...withNote.pages, pc: setItemCfg(withNote.pages.pc, noteId, { text: 'call mum' }) }, rev: 8 };
  const rt = mergeDesk(withNote, myResize, theirText).pages.pc.flatMap((p) => p.items).find((i) => i.id === noteId);
  ok('merge: my resize of a note does not erase the text they saved', rt?.cfg?.text === 'call mum' && rt?.w === 1);
  const myClear = { ...myNote, rev: 8 };
  const cleared = mergeDesk(myNote, { ...myNote, pages: { ...myNote.pages, pc: setItemCfg(myNote.pages.pc, noteId, {}) } },
    { ...myClear, pages: { ...myClear.pages, pc: resizeItem(myClear.pages.pc, 'pc', searchId, 2, 1, limitsOf(specs))! } }).pages.pc.flatMap((p) => p.items).find((i) => i.id === noteId);
  ok('merge: a note I cleared stays cleared', cleared !== undefined && cleared.cfg === undefined);
  // a full desk (12 pages): my new note and their new clock want the last free cell - my note is not dropped
  const fullPages: DeskScreen[] = Array.from({ length: PAGES_MAX }, (_, p) => ({ id: `f${p}`, items: Array.from({ length: 40 }, (_, i) => ({ id: `c${p}x${i}`, type: 'clock', x: i % 8, y: Math.floor(i / 8), w: 1, h: 1 })) }));
  const fb = { ...blankDesk(), pages: { phone: [{ id: 'pg0', items: [] }], pc: fullPages }, rev: 3 };
  const lastPage = (d: typeof fb, item: DeskScreen['items'][number]) => ({ ...d, pages: { ...d.pages, pc: d.pages.pc.map((p, i) => (i === 0 ? { ...p, items: [...p.items.slice(0, 39), item] } : p)) } });
  const fMine = lastPage(fb, { id: 'mynote', type: 'note', x: 7, y: 4, w: 1, h: 1, cfg: { text: 'keep me' } });
  const fTheirs = { ...lastPage(fb, { id: 'theirclock', type: 'clock', x: 7, y: 4, w: 1, h: 1 }), rev: 4 };
  const fLost: DeskScreen['items'] = [];
  const fm = mergeDesk(fb, fMine, fTheirs, fLost).pages.pc.flatMap((p) => p.items);
  ok('merge on a full desk: their saved clock stays, my note that has no place is handed back (not dropped silently)',
    fm.some((i) => i.id === 'theirclock') && fLost.length === 1 && fLost[0].cfg?.text === 'keep me' && /keep me/.test(lostMessage(fLost)));
  ok('merged pages never overlap', fits(nm.pages.pc, 'pc') && fits(both.pages.pc, 'pc'));
  ok('note text in cfg: control and format characters (refused by the server) taken out, lines and the emoji joiner kept', setItemCfg(s, clock.id, { text: 'a\nb' }).flatMap((p) => p.items).find((i) => i.id === clock.id)?.cfg?.text === 'a\nb'
    && setItemCfg(s, clock.id, { text: 'a\u0001\u200b\u202eb\u{1F468}\u200d\u{1F469}' }).flatMap((p) => p.items).find((i) => i.id === clock.id)?.cfg?.text === 'ab\u{1F468}\u200d\u{1F469}');
  ok('the grids: 8×6 and 4×6', GRID.pc.cols === 8 && GRID.pc.rows === 6 && GRID.phone.cols === 4 && GRID.phone.rows === 6);
}

// ---- conflicts keep what I made (Codex review): no common base, a full desk, a reload ----
{
  const P = (n: string) => deskAddr.chat(E, `CHAT-Q${n}`);
  const specs = allWidgets([]);
  // a first desk made offline here (base null) while another device made the server desk: my note stays
  const theirs0 = { ...parseDesk({ pins: [{ addr: P('1') }], taskbar: [], layout: { pc: [], phone: [] } })!, rev: 1 };
  const mine0 = parseDesk({ pins: [{ addr: P('1') }], taskbar: [], layout: { pc: [], phone: [] } })!;
  const add = addWidget(mine0.pages.pc, 'pc', 'note', [2, 2], limitsOf(specs), 0)!;
  const mine1 = { ...mine0, pages: { ...mine0.pages, pc: setItemCfg(add.screens, add.id, { text: 'offline note' }) } };
  const m0 = mergeDesk(null, mine1, theirs0).pages.pc.flatMap((p) => p.items);
  ok('no common base: my offline note goes on top of their desk, no item doubled', m0.some((i) => i.id === add.id && i.cfg?.text === 'offline note')
    && m0.filter((i) => i.type === 'recent').length === 1);
  // the notice of what did not fit survives a reload of the page and goes only when closed
  const api = new Fake();
  const fullPages: DeskScreen[] = Array.from({ length: PAGES_MAX }, (_, p) => ({ id: `f${p}`, items: Array.from({ length: 40 }, (_, i) => ({ id: `k${p}x${i}`, type: 'clock', x: i % 8, y: Math.floor(i / 8), w: 1, h: 1 })) }));
  const fb: Desk = { ...blankDesk(), pages: { phone: [{ id: 'pg0', items: [] }], pc: fullPages }, rev: 1 };
  api.desk = fb;
  const st = mem({ server: fb, local: fb, dirty: false, auto: false });
  const store = new DeskStore(api, st, () => null);
  const swap = (d: Desk, item: DeskScreen['items'][number]) => ({ ...d, pages: { ...d.pages, pc: d.pages.pc.map((p, i) => (i === 0 ? { ...p, items: [...p.items.slice(0, 39), item] } : p)) } });
  api.desk = { ...swap(fb, { id: 'theirs1', type: 'clock', x: 7, y: 4, w: 1, h: 1 }), rev: 2 };
  store.edit((d) => swap(d, { id: 'mine1', type: 'note', x: 7, y: 4, w: 1, h: 1, cfg: { text: 'do not lose' } }));
  await store.flush();
  ok('a full desk: their clock is on the server, my note text is in the notice', JSON.stringify(api.desk).includes('theirs1') && /do not lose/.test(store.getSnapshot().notice));
  const st2 = mem(st.get());
  const again = new DeskStore(api, st2, () => null);
  ok('the notice survives a reload', /do not lose/.test(again.getSnapshot().notice));
  again.dismissNotice();
  ok('closed: gone, also after the next reload', again.getSnapshot().notice === '' && new DeskStore(api, mem(st2.get()), () => null).getSnapshot().notice === '');
}

// ---- the 64 KB limit of the server: an edit over it is not taken, the note text goes to the notice; a refused put keeps it too ----
{
  const api = new Fake();
  const d0: Desk = { ...blankDesk(), rev: 1 };
  api.desk = d0;
  const st = mem({ server: d0, local: d0, dirty: false, auto: false });
  const store = new DeskStore(api, st, () => null);
  const notes = (n: number, text: string) => (d: Desk): Desk => ({ ...d, pages: { ...d.pages, pc: [{ id: 'pg0', items: Array.from({ length: n }, (_, i) => ({ id: `n${i}`, type: 'note', x: i % 8, y: Math.floor(i / 8), w: 1, h: 1, cfg: { text: text + i } })) }] } });
  store.edit(notes(40, 'z'.repeat(1990)));
  await store.flush();
  ok('an edit that makes the desk over 64 KB is not taken; the notice keeps its text', api.desk!.rev === 1 && store.getSnapshot().desk!.pages.pc[0].items.length === 0
    && store.getSnapshot().notice.includes('z'.repeat(1990)) && deskBytes(notes(40, 'z'.repeat(1990))(d0)) > DESK_BYTES_MAX);
  store.dismissNotice();
  api.refuse = 'desk is too big';
  store.edit(notes(1, 'refused text '));
  await store.flush();
  ok('a put refused for good: the server copy comes back, the note text is in the notice', store.getSnapshot().desk!.pages.pc[0].items.length === 0 && store.getSnapshot().notice.includes('refused text 0'));
}

// ---- a note I edited while another device removed it: the text is handed back; a long notice survives a reload whole ----
{
  const specs = allWidgets([]);
  const b0 = { ...parseDesk({ pins: [], taskbar: [], layout: { pc: [], phone: [] } })!, rev: 1 };
  const a0 = addWidget(b0.pages.pc, 'pc', 'note', [2, 2], limitsOf(specs), 0)!;
  const base = { ...b0, pages: { ...b0.pages, pc: setItemCfg(a0.screens, a0.id, { text: 'old' }) } };
  const mine = { ...base, pages: { ...base.pages, pc: setItemCfg(base.pages.pc, a0.id, { text: 'edited here' }) } };
  const recentId = base.pages.pc[0].items.find((i) => i.type === 'recent')!.id;
  const theirs = { ...base, pages: { ...base.pages, pc: resizeItem(removeItem(base.pages.pc, a0.id), 'pc', recentId, 3, 3, limitsOf(specs))! }, rev: 2 };
  const lost: DeskScreen['items'] = [];
  const m = mergeDesk(base, mine, theirs, lost);
  ok('their removal stands, my edited note text is handed back', !m.pages.pc.some((p) => p.items.some((i) => i.id === a0.id)) && lost[0]?.cfg?.text === 'edited here');
  const long = 'x'.repeat(30000);
  ok('a long notice is kept whole by the browser copy', parseStored(JSON.stringify({ local: base, server: base, dirty: false, auto: false, notice: long })).notice === long);
}

if (fail) throw new Error(`desk selftest: ${fail} failed`);
console.log('ALL OK');
