// SPDX-License-Identifier: AGPL-3.0-or-later
// node src/appLinks.selftest.ts - project <-> app of F17a.3 over the rows obj_links returns: which links give shortcuts and
// the "💬 Project" button, what is only a question in Properties, what "remove" does, what is still to add.
import { appsOfProject, canAnswer, canRemove, currentLinks, isAppFor, notLinked, proposalText, proposedLinks, removeOp, targetsOfApp } from './appLinks.ts';
import { linkLabel, type ObjTypes } from './objTypes.ts';

let fail = 0;
function ok(name: string, cond: boolean): void {
  if (!cond) fail++;
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}`);
}
const APP = 'aiwb://env-a/smart-home/app/home';
const APP2 = 'aiwb://env-a/concierge-mail/app/mail';
const PRJ = 'aiwb://env-a/co/project/P-home';
const CHAT = 'aiwb://env-a/co/chat/CHAT-1';
type R = Parameters<typeof appsOfProject>[0][number];
const row = (o: Partial<R> & { other: R['other'] }): R => ({ id: 'lnk_1', from: APP, to: PRJ, type: 'smart-home.app-for', by: 'module:smart-home', state: 'confirmed', rev: 1, dir: 'in', ...o });
const app = (addr = APP, level = 4, status = 'live') => ({ addr, kind: 'app', fn: 'Home', status, level });
const prj = (addr = PRJ, level = 4, kind = 'project') => ({ addr, kind, fn: 'Smart home', status: 'live', level });

ok('types of links of apps: a module\'s own and the person\'s', isAppFor('smart-home.app-for') && isAppFor('co.app-for') && isAppFor('concierge-mail.app-for')
  && !isAppFor('part-of') && !isAppFor('app-for') && !isAppFor('x.app-for.y') && !isAppFor(''));

// shortcuts in the folder of the project
const rows = [row({ other: app() }), row({ type: 'co.app-for', by: 'person:env-a', other: app(APP2), id: 'lnk_2' }), row({ other: app('aiwb://env-a/calendar/app/app'), state: 'proposed', id: 'lnk_3' }),
  row({ other: app('aiwb://env-a/x/app/y'), state: 'rejected', id: 'lnk_4' }), row({ other: app('aiwb://env-a/x/app/z', 1, 'closed'), id: 'lnk_5' }), row({ other: app(APP), id: 'lnk_6' }),
  row({ type: 'part-of', other: { addr: CHAT, kind: 'chat', fn: 'c', status: 'live', level: 4 }, id: 'lnk_7' })];
ok('shortcuts: confirmed, readable apps, once each, in the order of the links', appsOfProject(rows).join() === [APP, APP2].join());
ok('a proposed, a refused and a closed one give no shortcut; a link of another type neither', !appsOfProject(rows).includes('aiwb://env-a/calendar/app/app')
  && !appsOfProject(rows).includes('aiwb://env-a/x/app/y') && !appsOfProject(rows).includes('aiwb://env-a/x/app/z') && !appsOfProject(rows).includes(CHAT));
ok('an out link is not a shortcut of this object (it is what the object is for)', appsOfProject([row({ dir: 'out', other: prj() })]).length === 0);

// the button in the app
const t = targetsOfApp([row({ dir: 'out', other: prj(CHAT, 4, 'chat') }), row({ dir: 'out', other: prj() , id: 'lnk_8' }), row({ dir: 'out', other: prj('aiwb://env-a/co/project/P-x', 1), id: 'lnk_9' }),
  row({ dir: 'out', other: prj('aiwb://env-a/co/project/P-p', 4), state: 'proposed', id: 'lnk_10' })]);
ok('the button leads to the project first, then to a chat; not to what the reader cannot open or what is only proposed', t.length === 2 && t[0].addr === PRJ && t[1].addr === CHAT);
ok('no link, no button', targetsOfApp([]).length === 0 && targetsOfApp([row({ other: app() })]).length === 0);

// proposed and current
ok('proposed (any type) are the questions; current are the confirmed', proposedLinks(rows).length === 1 && currentLinks(rows).length === 5);
ok('remove: what the reader set is deleted, the other one is refused', removeOp({ mayDelete: true }) === 'delete' && removeOp({ mayDelete: false }) === 'reject' && removeOp({}) === 'reject');
ok('Yes / No only where the server says the reader may decide; Remove where they may delete or decide', canAnswer({ mayDecide: true }) && !canAnswer({ mayDecide: false }) && !canAnswer({})
  && canRemove({ mayDelete: true }) && canRemove({ mayDecide: true }) && !canRemove({ mayDecide: false, mayDelete: false }) && !canRemove({}));
ok('the question names the other end', proposalText(row({ other: prj() }), 'app') === 'Link “Smart home” to this app?' && proposalText(row({ other: app() }), 'target') === 'Link “Home” to this project?');

// what can still be added
const cands = [{ addr: APP, label: 'Home' }, { addr: 'aiwb://env-a/calendar/app/app', label: 'Calendar' }, { addr: 'aiwb://env-a/x/app/y', label: 'Y' }, { addr: 'aiwb://env-a/new/app/n', label: 'New' }];
ok('not linked yet: a proposed one counts as linked (answer it), a refused one may be set again', notLinked(cands, rows).map((c) => c.label).join() === 'Y,New');

// the labels of the link types come from the manifests
const types: ObjTypes = { kinds: {}, linkTypes: { 'smart-home.app-for': { module: 'smart-home', base: 'related', directed: true,
  title: { en: 'App of the project', ru: 'Приложение проекта' }, inverseTitle: { en: 'Project of the app', ru: 'Проект приложения' } } } };
ok('labels: the title from the app end, the inverse one from the project end, the language of the interface, an unknown type as it is',
  linkLabel('smart-home.app-for', 'out', types, 'ru') === 'Приложение проекта' && linkLabel('smart-home.app-for', 'in', types, 'ru') === 'Проект приложения'
  && linkLabel('smart-home.app-for', 'in', types, 'de') === 'Project of the app' && linkLabel('co.app-for', 'out', types, 'en') === 'co.app-for');

if (fail) throw new Error(`appLinks selftest: ${fail} failed`);
console.log('ALL OK');
