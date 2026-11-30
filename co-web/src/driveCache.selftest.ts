// SPDX-License-Identifier: AGPL-3.0-or-later
// node src/driveCache.selftest.ts - 0.154.0: the remembered Drive ids belong to one Google account, one environment and one root.
import { clearAccount, clearAll, foldersKey, projKey, purgeLegacy, readFolders, readProjectFolders, readRoot, rootKey, writeFolders, writeProjectFolders, writeRoot, type Store } from './driveCache.ts';

let fail = 0;
const ok = (name: string, c: boolean) => { if (!c) fail++; console.log((c ? 'ok   ' : 'FAIL ') + name); };
function mem(): Store & { keys(): string[] } {
  const m = new Map<string, string>();
  return {
    get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => { m.set(k, v); }, removeItem: (k) => { m.delete(k); }, keys: () => [...m.keys()],
  };
}

const st = mem();
writeRoot(st, 'a@x.org', { id: 'R1', owner: 'a@x.org' });
writeFolders(st, 'a@x.org', { 'R1/transport': 'T1' });
writeProjectFolders(st, 'a@x.org', 'env-a', 'R1', { p1: 'F1' });
ok('the account reads its own root, folders and project ids', readRoot(st, 'a@x.org')?.id === 'R1' && readFolders(st, 'a@x.org')['R1/transport'] === 'T1' && readProjectFolders(st, 'a@x.org', 'env-a', 'R1').p1 === 'F1');
ok('another account sees nothing of them', readRoot(st, 'b@x.org') === null && Object.keys(readFolders(st, 'b@x.org')).length === 0 && Object.keys(readProjectFolders(st, 'b@x.org', 'env-a', 'R1')).length === 0);
ok('another environment of the same account sees no project ids', Object.keys(readProjectFolders(st, 'a@x.org', 'env-b', 'R1')).length === 0);
ok('project ids made under another root are not used', Object.keys(readProjectFolders(st, 'a@x.org', 'env-a', 'R2')).length === 0);
ok('nobody signed in: nothing is read or written', readRoot(st, '') === null && (writeRoot(st, '', { id: 'X', owner: '' }), !st.keys().some((k) => k.endsWith('.'))));
ok('a damaged value is no cache', (st.setItem(rootKey('a@x.org'), '{oops'), readRoot(st, 'a@x.org') === null));

const s2 = mem();
for (const a of ['a@x.org', 'b@x.org']) { writeRoot(s2, a, { id: 'R-' + a, owner: a }); writeFolders(s2, a, { k: 'v' }); writeProjectFolders(s2, a, 'env-a', 'R-' + a, { p: 'f' }); writeProjectFolders(s2, a, 'env-b', 'R-' + a, { p: 'f' }); }
s2.setItem('unrelated', '1');
clearAccount(s2, 'a@x.org');
ok('a stale id drops the whole cache of that account (root, skeleton, every environment)', !s2.keys().some((k) => k.includes('a@x.org')));
ok('and nothing of another account or of other keys', s2.getItem(foldersKey('b@x.org')) !== null && s2.getItem(projKey('b@x.org', 'env-b')) !== null && s2.getItem('unrelated') === '1');
clearAll(s2);
ok('sign-out drops every account\'s ids and leaves other keys', s2.keys().join() === 'unrelated');

const s3 = mem();
s3.setItem('co.drive.folders.v1', '{}'); s3.setItem('co.drive.root.v1', 'R'); s3.setItem('co.projfolders.env-a', '{}'); writeRoot(s3, 'a@x.org', { id: 'R', owner: '' });
purgeLegacy(s3);
ok('keys of the first build (no account in the key) are dropped, new ones stay', s3.keys().join() === rootKey('a@x.org'));

if (fail) throw new Error(`selftest: ${fail} failed`);
console.log('ALL OK');
