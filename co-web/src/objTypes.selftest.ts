// SPDX-License-Identifier: AGPL-3.0-or-later
// F16b-5: self-check of the type descriptions (run: npm test, or node src/objTypes.selftest.ts).
import { TypesCache, isModuleAddr, kindOf, kindView, linkLabel, pickTitle, type ObjTypes } from './objTypes.ts';

declare const process: { exitCode?: number };
const failures: string[] = [];
const assert = {
  ok: (v: unknown, what: string) => { if (!v) failures.push(what); },
  equal: (a: unknown, b: unknown, what = 'equal') => { if (a !== b) failures.push(`${what}: ${String(a)} != ${String(b)}`); },
};

const types: ObjTypes = {
  kinds: {
    'demo-objects.note': { module: 'demo-objects', kind: 'demo-objects.note', title: { en: 'Note', ru: 'Заметка' }, icon: '📝', plate: 'generic' },
    'demo-objects.plain': { module: 'demo-objects', kind: 'demo-objects.plain', title: { en: 'Plain' }, icon: null, plate: 'default' },
  },
  linkTypes: {
    'demo.attached': { module: 'demo-objects', base: 'part-of', title: { en: 'attached to', ru: 'приложено к' }, inverseTitle: { en: 'has attachment', ru: 'есть вложение' }, directed: true },
    'same-as': { module: 'co', base: 'same-as', title: { en: 'same as' }, inverseTitle: { en: 'same as' }, directed: false },
    'demo.pair': { module: 'demo-objects', base: null, title: { en: 'pairs with' }, inverseTitle: { en: 'IGNORED' }, directed: false },
  },
};

assert.equal(pickTitle({ en: 'Note', ru: 'Заметка' }, 'ru-RU'), 'Заметка', 'language of the interface, region cut');
assert.equal(pickTitle({ en: 'Note', ru: 'Заметка' }, 'nl'), 'Note', 'no such language: en');
assert.equal(pickTitle({ ru: 'Заметка' }, 'nl'), 'Заметка', 'no en either: any');
assert.equal(pickTitle(undefined), '', 'nothing');

assert.equal(linkLabel('demo.attached', 'out', types), 'attached to', 'outgoing: title');
assert.equal(linkLabel('demo.attached', 'in', types), 'has attachment', 'incoming: inverseTitle');
assert.equal(linkLabel('demo.attached', 'in', types, 'ru'), 'есть вложение', 'incoming, language of the interface');
assert.equal(linkLabel('demo.attached', 'out', types, 'nl'), 'attached to', 'no nl: en');
assert.equal(linkLabel('demo.pair', 'in', types), 'pairs with', 'not directed: the same from both ends');
assert.equal(linkLabel('same-as', 'in', types), 'same as', 'symmetric base type');
assert.equal(linkLabel('other.favourite', 'out', types), 'other.favourite', 'an undescribed type as it is');
assert.equal(linkLabel('demo.attached', 'out', null), 'demo.attached', 'types not loaded: as it is');

assert.equal(kindOf('aiwb://owner/demo-objects/note/7', types)?.plate, 'generic', 'kind of a module address');
assert.equal(kindOf('aiwb://owner/demo-objects/note/7/plain/9', types)?.kind, 'demo-objects.plain', 'the last segment decides');
assert.equal(kindOf('aiwb://owner/co/chat/CHAT-1', types), null, 'the core has no declaration');
assert.equal(kindOf('aiwb://owner/demo-objects/other/1', types), null, 'undeclared kind');
assert.equal(kindOf('not an address', types), null, 'bad address');
assert.equal(kindOf('aiwb://owner/demo-objects/note/7', null), null, 'types not loaded');
assert.equal(kindView('aiwb://owner/demo-objects/note/7', types, 'ru').icon, '📝', 'icon of the kind');
assert.equal(kindView('aiwb://owner/demo-objects/note/7', types, 'ru').title, 'Заметка', 'name of the kind');
assert.ok(kindView('aiwb://owner/demo-objects/plain/7', types).icon === undefined, 'no icon declared: none');
assert.ok(isModuleAddr('aiwb://owner/demo-objects/note/7') && !isModuleAddr('aiwb://owner/co/chat/CHAT-1') && !isModuleAddr('x'), 'only a module address asks for types');

// the cache: one request however many ask, a failure is not kept
let calls = 0;
let fail = true;
const cache = new TypesCache(async () => { calls++; if (fail) throw new Error('down'); return types; });
const a = await Promise.all([cache.get(), cache.get(), cache.get()]);
assert.ok(a.every((x) => x === null) && calls === 1, 'concurrent askers share one request');
assert.equal(cache.peek(), undefined, 'a failed answer is not kept');
fail = false;
assert.equal(await cache.get(), types, 'the next asker tries again');
await cache.get();
assert.equal(calls, 2, 'then one request per session');
assert.equal(cache.peek(), types, 'peek after the answer');

if (failures.length) {
  console.error('objTypes selftest FAILED:\n- ' + failures.join('\n- '));
  process.exitCode = 1;
} else {
  console.log('objTypes selftest ok');
}
