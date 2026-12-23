// SPDX-License-Identifier: AGPL-3.0-or-later
import { sendCached, clearSendCache, shortEffort } from './sendCache.ts';
const same = (a: unknown, b: unknown) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
const assert = {
  equal: same,
  deepEqual: same,
  rejects: async (p: Promise<unknown>) => { try { await p; } catch { return; } throw new Error('expected rejection'); },
};
assert.equal(shortEffort('claude', null, 'a'.repeat(280), 0, true), 'medium');
assert.equal(shortEffort('claude', null, 'a'.repeat(281), 0, true), null);
assert.equal(shortEffort('claude', 'high', 'hello', 0, true), 'high');
assert.equal(shortEffort('claude', null, '🎙 hello', 0, true), null);
assert.equal(shortEffort('claude', null, 'hello', 1, true), null);
assert.equal(shortEffort('codex', null, 'hello', 0, true), null);
assert.equal(shortEffort('claude', null, 'hello', 0, false), null);
let reads = 0;
const load = async () => ++reads;
assert.deepEqual(await Promise.all([sendCached('a', load), sendCached('a', load)]), [1, 1]);
assert.equal(await sendCached('a', load), 1);
assert.equal(await sendCached('other-reader:a', load), 2);
let resolve!: (n: number) => void;
const refresh = () => new Promise<number>((r) => { resolve = r; });
assert.equal(await sendCached('a', refresh, Date.now() + 300_001), 1);
resolve(3);
await new Promise((r) => setTimeout(r, 0));
assert.equal(await sendCached('a', load), 3);
await assert.rejects(sendCached('failure', async () => { throw Error('offline'); }));
assert.equal(await sendCached('failure', async () => 4), 4);
await assert.rejects(sendCached('a', async () => { throw Error('expired'); }, Date.now() + 600_001));
assert.equal(await sendCached('protocol:2', async () => 2), 2);
assert.equal(await sendCached('protocol:3', async () => 3), 3);
clearSendCache();
assert.equal(await sendCached('a', async () => 5), 5);
console.log('send cache and effort: passed');
