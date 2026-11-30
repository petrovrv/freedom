// SPDX-License-Identifier: AGPL-3.0-or-later
// node src/folderOps.selftest.ts - 0.154.0: a late answer of account A, after B signed in, writes nothing into B's cache and makes
// nothing - not in the helper it called, nor in a helper that one calls in turn.
import { makeFolderOps, type FolderBackend, type FolderRef } from './folderOps.ts';
import { SessionChanged, SessionTracker } from './driveSession.ts';

let fail = 0;
const ok = (name: string, c: boolean) => { if (!c) fail++; console.log((c ? 'ok   ' : 'FAIL ') + name); };

function setup() {
  let who = 'a@x.org';
  const tr = new SessionTracker(() => who);
  const cache = new Map<string, string>();
  const calls: string[] = [];
  const gates: (() => void)[] = [];
  const gate = () => new Promise<void>((res) => { gates.push(res); });
  const tree: Record<string, FolderRef[]> = { 'rootA/transport': [{ id: 'T-A' }], 'T-A/hosts': [{ id: 'H-A' }] };
  const b: FolderBackend = {
    getCached: (k) => cache.get(k),
    remember: (k, id, chk) => { chk(); cache.set(k, id); calls.push('remember ' + k); },
    findFolder: async (p, n) => { await gate(); return tree[`${p}/${n}`]?.[0] ?? null; },
    listFolders: async (p, n) => { await gate(); return tree[`${p}/${n}`] ?? []; },
    createFolder: async (p, n) => { calls.push(`create ${p}/${n}`); return 'new-' + n; },
    newGuard: () => tr.guard(),
    gen: () => tr.gen,
  };
  return { ops: makeFolderOps(b), tr, cache, calls, gates, signIn: (a: string) => { who = a; }, release: async () => { while (gates.length) { gates.shift()!(); await Promise.resolve(); await Promise.resolve(); } } };
}
const rejected = async (p: Promise<unknown>) => { try { await p; return false; } catch (e) { return e instanceof SessionChanged; } };

{ // the helper that was called with A's guard
  const s = setup();
  const chk = s.tr.guard();
  const run = s.ops.resolveFolder('rootA', 'transport', chk);
  s.signIn('b@x.org');
  await s.release();
  ok('a late lookup of A writes nothing into the cache of B', await rejected(run) && s.cache.size === 0 && s.calls.length === 0);
}
{ // a nested helper: the outer one hands its guard down, and A's root is not looked at again under B
  const s = setup();
  const chk = s.tr.guard();
  const outer = (async () => {
    await s.ops.resolveFolder('rootA', 'transport', chk);
    // the step that follows (as discoverRootSlow does) would start another lookup for A's tree
    return s.ops.resolveFolder('T-A', 'hosts', chk);
  })();
  await Promise.resolve();
  s.signIn('b@x.org');
  await s.release();
  ok('a nested step does not take B\'s guard: it is stopped, nothing cached', await rejected(outer) && s.cache.size === 0);
}
{ // a path: no further folder is asked for or made once the account changed
  const s = setup();
  const chk = s.tr.guard();
  const run = s.ops.ensurePath('rootA', ['transport', 'hosts', 'home'], chk);
  await Promise.resolve();
  s.signIn('b@x.org');
  await s.release();
  ok('ensurePath stops at the next step: no further lookup, no folder made', await rejected(run) && !s.calls.some((c) => c.startsWith('create')) && s.cache.size === 0);
}
{ // helpers called with a guard from an operation that started under B are not blocked by A's history
  const s = setup();
  s.signIn('b@x.org');
  const chk = s.tr.guard();
  const run = s.ops.ensurePath('rootA', ['transport'], chk);
  await s.release();
  ok('the current account works as usual', (await run) === 'T-A' && s.cache.get('rootA/transport') === 'T-A');
}
{ // walk across same-named siblings keeps the guard through the recursion
  const s = setup();
  const chk = s.tr.guard();
  const run = s.ops.walk('rootA', ['transport', 'hosts'], async (id) => id, chk);
  await Promise.resolve();
  s.signIn('b@x.org');
  await s.release();
  ok('walk through several levels is dropped as a whole', await rejected(run) && s.cache.size === 0);
}

if (fail) throw new Error(`folderOps selftest: ${fail} failed`);
console.log('ALL OK');
