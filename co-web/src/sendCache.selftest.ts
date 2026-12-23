// SPDX-License-Identifier: AGPL-3.0-or-later
import { sendCached, clearSendCache, shortEffort, mediumEffortOk, mediumOkFor } from './sendCache.ts';
import { travelEffort, travelModel, travelSelection, warmHost, suggestTravel, lightLevels } from './travelMode.ts';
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
assert.equal(travelEffort(['low', 'medium', 'high']), 'low');
assert.equal(travelEffort(['medium', 'high', 'xhigh']), 'medium');
assert.equal(travelEffort(['high', 'minimal']), 'minimal');
assert.equal(travelEffort([]), null);
const cat = { models: [{ id: 'claude-opus-5-5', efforts: ['low', 'high'] }, { id: 'claude-sonnet-5-5', efforts: ['medium', 'high'] }, { id: 'claude-sonnet-4-6' }], efforts: ['low', 'medium'] };
assert.equal(travelModel(cat.models), 'claude-sonnet-5-5');
assert.equal(travelModel([{ id: 'claude-opus-5-5' }]), null);
assert.deepEqual(travelSelection('claude', { model: null, effort: null }, cat), { model: 'claude-sonnet-5-5', effort: 'medium' });
assert.deepEqual(travelSelection('claude', { model: 'claude-opus-5-5', effort: null }, cat), { model: 'claude-opus-5-5', effort: 'low' });
assert.deepEqual(travelSelection('claude', { model: null, effort: 'high' }, cat), { model: 'claude-sonnet-5-5', effort: 'high' });
assert.deepEqual(travelSelection('codex', { model: null, effort: null }, { efforts: ['medium', 'low'] }), { model: null, effort: 'low' });
assert.deepEqual(travelSelection('claude', { model: null, effort: null }, undefined), { model: null, effort: null });
assert.equal(warmHost([{ hostId: 'a' }, {}, { hostId: 'b' }, {}], (h) => h === 'b'), 'b');
assert.equal(warmHost([{ hostId: 'a' }, { hostId: 'b' }], (h) => h === 'a'), null);
assert.equal(warmHost([{}], () => true), null);
assert.equal(suggestTravel({ saveData: true }), true);
assert.equal(suggestTravel({ effectiveType: '3g' }), true);
assert.equal(suggestTravel({ effectiveType: '4g', rtt: 400, mobile: false }), false);
assert.equal(suggestTravel({ effectiveType: '4g', rtt: 400, mobile: true }), true);
assert.equal(suggestTravel({ effectiveType: '4g', rtt: 100, mobile: true }), false);
const full = { mode: 'full', envProfile: 'PROFILE', projectMemory: 'MEM', dossier: 'DOSSIER', moduleContext: 'MODRULES' };
assert.deepEqual(lightLevels(full, false), full);
assert.deepEqual(lightLevels(full, true), { ...full, dossier: '', moduleContext: '' });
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

// vNEXT: partial clear and the catalog check
assert.equal(await sendCached('s:protocol:c1:5', async () => 1), 1);
assert.equal(await sendCached('s:memory:c1', async () => 2), 2);
clearSendCache(':protocol:c1:');
assert.equal(await sendCached('s:protocol:c1:5', async () => 10), 10);
assert.equal(await sendCached('s:memory:c1', async () => 20), 2);
const effCat = { efforts: ['low', 'medium', 'high'], defaultEffort: 'high', models: [{ id: 'm1', efforts: ['low', 'high'], defaultEffort: 'high' }, { id: 'm2' }] };
assert.equal(mediumOkFor(effCat, null), true);
assert.equal(mediumOkFor(effCat, 'm1'), false);
assert.equal(mediumOkFor(effCat, 'm2'), false);
assert.equal(mediumOkFor(undefined, null), false);
