// SPDX-License-Identifier: AGPL-3.0-or-later
import { sendCached, clearSendCache, shortEffort, mediumEffortOk } from './sendCache.ts';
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
assert.equal(mediumEffortOk(['low', 'medium', 'high'], 'high'), true);
assert.equal(mediumEffortOk(['low', 'medium', 'high'], 'medium'), false);
assert.equal(mediumEffortOk(['low', 'medium', 'high'], 'low'), false);
assert.equal(mediumEffortOk(['low', 'high'], 'high'), false);
assert.equal(mediumEffortOk(['low', 'medium', 'high'], null), false);
assert.equal(mediumEffortOk([], 'high'), false);
let reads = 0;
const load = async () => ++reads;
assert.deepEqual(await Promise.all([sendCached('a', load), sendCached('a', load)]), [1, 1]);
assert.equal(await sendCached('a', load), 1);
assert.equal(await sendCached('other-reader:a', load), 2);
// older than the TTL: the fresh read is awaited when it is quick
assert.equal(await sendCached('a', async () => 3, Date.now() + 61_000), 3);
assert.equal(await sendCached('a', load), 3);
// a slow refresh is not waited for beyond maxWait: the old value comes back, the refresh still lands later
let resolve!: (n: number) => void;
const slow = () => new Promise<number>((r) => { resolve = r; });
const t0 = Date.now();
assert.equal(await sendCached('a', slow, Date.now() + 61_000, 30), 3);
assert.equal(Date.now() - t0 < 1000, true);
resolve(4);
await new Promise((r) => setTimeout(r, 0));
assert.equal(await sendCached('a', load), 4);
// a failed refresh falls back to the old value; with no old value it rejects and nothing is cached
assert.equal(await sendCached('a', async () => { throw Error('offline'); }, Date.now() + 61_000), 4);
await assert.rejects(sendCached('failure', async () => { throw Error('offline'); }));
assert.equal(await sendCached('failure', async () => 5), 5);
assert.equal(await sendCached('protocol:2', async () => 2), 2);
assert.equal(await sendCached('protocol:3', async () => 3), 3);
clearSendCache();
assert.equal(await sendCached('a', async () => 6), 6);
console.log('send cache and effort: passed');
