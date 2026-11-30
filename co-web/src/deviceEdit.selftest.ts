// SPDX-License-Identifier: AGPL-3.0-or-later
// F17a.4 tail: self-check of the helpers of the Folders / Permissions / Connectors editor (run: npm test).
import { canEdit, editErrorText, parseConnectors, parseFolders, parseGrants, rightsLabel, toggleRight, widens } from './deviceEdit.ts';

declare const process: { exitCode?: number };
const failures: string[] = [];
const assert = {
  ok: (v: unknown, what: string) => { if (!v) failures.push(what); },
  equal: (a: unknown, b: unknown, what = 'equal') => { if (JSON.stringify(a) !== JSON.stringify(b)) failures.push(`${what}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`); },
};

const f = parseFolders([
  { id: 'docs', place: '…\\Docs', rights: ['edit', 'read', 'root'], project: true, rules: [{ path: 'sub', rights: ['read'], same: true }, { rights: [] }, 3] },
  { rights: [] }, 7, null,
]);
assert.equal(f.length, 1, 'bad folder rows are dropped');
assert.equal(f[0].rights, ['read', 'edit'], 'rights keep the column order and drop the unknown');
assert.equal(f[0].rules.length, 1, 'bad rule rows are dropped');
assert.ok(f[0].project && !f[0].system && !f[0].remote, 'flags');
assert.equal(parseFolders('x'), [], 'not a list');

assert.equal(parseGrants([{ id: 'g1', class: 'W', kind: 'Folder', duration: 'Permanent', value: 'a' }, { class: 'W' }]).length, 1, 'grants without id are dropped');
const c = parseConnectors([{ id: 'mail', supported: ['read', 'create'], rights: ['read'], folders: ['a', 5], status: 'ready' }]);
assert.equal(c[0].name, 'mail', 'name falls back to the id');
assert.equal(c[0].folders, ['a'], 'only string folder ids');

assert.equal(toggleRight(['read'], 'delete', true), ['read', 'delete'], 'tick');
assert.equal(toggleRight(['edit', 'read'], 'read', false), ['edit'], 'clear');
assert.equal(toggleRight([], 'create', true), ['create'], 'tick on empty');
assert.ok(widens(['read'], ['read', 'edit']), 'ticking widens');
assert.ok(!widens(['read', 'edit'], ['read']), 'clearing does not');
assert.ok(!widens(['read'], ['read']), 'same does not');

assert.equal(editErrorText(new Error('declined')), 'Declined in the window of CO Desktop.', 'declined');
assert.equal(editErrorText(new Error('weird')), 'Failed: weird', 'unknown error text');
assert.equal(editErrorText(null), 'Failed', 'not an error');
assert.equal(rightsLabel([]), 'none', 'none');
assert.equal(rightsLabel(['read', 'delete']), 'Read, Delete', 'label');
assert.ok(!canEdit(undefined) && !canEdit({}) && canEdit({ deviceList: async () => [], deviceEdit: async () => ({}) }), 'canEdit needs both methods');

if (failures.length) { console.error(failures.join('\n')); process.exitCode = 1; } else console.log('deviceEdit selftest ok');
