// SPDX-License-Identifier: AGPL-3.0-or-later
// node src/hostFile.selftest.ts - 0.154.0: owner.json / limits.json are not read for ever from a trashed or replaced file.
import { readHostFile, type HostFileOps, type HostFileState } from './hostFile.ts';

let fail = 0;
const ok = (name: string, c: boolean) => { if (!c) fail++; console.log((c ? 'ok   ' : 'FAIL ') + name); };

// a fake Drive folder: name -> {id, trashed, body}
function drive() {
  const f: Record<string, { id: string; trashed: boolean; body: string }> = {};
  let now = 1_000_000;
  const calls: string[] = [];
  const byId = (id: string) => Object.values(f).find((x) => x.id === id);
  const ops: HostFileOps<string> = {
    now: () => now,
    trashed: async (id) => { calls.push('meta ' + id); const x = byId(id); if (!x) throw Object.assign(new Error('nf'), { status: 404 }); return x.trashed; },
    json: async (id) => { calls.push('get ' + id); const x = byId(id); if (!x) throw Object.assign(new Error('nf'), { status: 404 }); return x.body; }, // Drive serves trashed files too
    find: async (n) => { calls.push('find ' + n); const x = f[n]; return x && !x.trashed ? { id: x.id } : null; },
    gone: (e) => (e as { status?: number })?.status === 404,
  };
  return { f, ops, calls, tick: (ms: number) => { now += ms; } };
}

{
  const d = drive();
  d.f['owner.json'] = { id: 'o1', trashed: false, body: 'v1' };
  const st: HostFileState = { files: { 'owner.json': 'o1' }, resolvedAt: { 'owner.json': 1_000_000 } };
  ok('a listed file is read by its id, no name lookup', (await readHostFile(st, 'owner.json', d.ops)) === 'v1' && !d.calls.some((c) => c.startsWith('find')));
  // Bridge trashes it and writes a new one
  d.f['owner.json'].trashed = true;
  d.f['owner.json2'] = { id: 'o2', trashed: false, body: 'v2' };
  d.f['owner.json'] = d.f['owner.json2']; // the name now points at the new file; the old id is trashed
  const old = { id: 'o1', trashed: true, body: 'v1' };
  const ops2: HostFileOps<string> = { ...d.ops, trashed: async (id) => (id === 'o1' ? old.trashed : d.f['owner.json'].trashed), json: async (id) => (id === 'o1' ? old.body : d.f['owner.json'].body) };
  ok('a trashed file is not believed: the name is looked up and the new file read', (await readHostFile(st, 'owner.json', ops2)) === 'v2' && st.files!['owner.json'] === 'o2');
  ok('and the new id is used from then on', (await readHostFile(st, 'owner.json', ops2)) === 'v2');
}
{
  const d = drive();
  d.f['limits.json'] = { id: 'l1', trashed: false, body: 'a' };
  const st: HostFileState = { files: { 'limits.json': 'l1' }, resolvedAt: { 'limits.json': 1_000_000 } };
  await readHostFile(st, 'limits.json', d.ops);
  d.tick(11 * 60_000);
  d.calls.length = 0;
  // the file was replaced by one that is not trashed under the same name but another id (a copy kept the old id alive)
  d.f['limits.json'] = { id: 'l2', trashed: false, body: 'b' };
  ok('after ten minutes the name is looked up again even if the old id still answers', (await readHostFile(st, 'limits.json', d.ops)) === 'b' && d.calls[0] === 'find limits.json' && st.files!['limits.json'] === 'l2');
  d.calls.length = 0;
  await readHostFile(st, 'limits.json', d.ops);
  ok('within the period: one metadata call next to the read, no lookup', d.calls.some((c) => c.startsWith('meta')) && !d.calls.some((c) => c.startsWith('find')));
}
{
  const d = drive();
  const st: HostFileState = { files: { 'owner.json': 'gone' }, resolvedAt: { 'owner.json': 1_000_000 } };
  ok('a file that is gone (404) and has no replacement reads as none, the id is forgotten', (await readHostFile(st, 'owner.json', d.ops)) === null && st.files!['owner.json'] === undefined);
  const bad: HostFileOps<string> = { ...d.ops, trashed: async () => { throw Object.assign(new Error('net'), { status: 503 }); } };
  st.files = { 'owner.json': 'x' }; st.resolvedAt = { 'owner.json': 1_000_000 };
  let thrown = false;
  try { await readHostFile(st, 'owner.json', bad); } catch { thrown = true; }
  ok('a network failure or 5xx is raised and the id is kept', thrown && st.files['owner.json'] === 'x');
}

if (fail) throw new Error(`hostFile selftest: ${fail} failed`);
console.log('ALL OK');
