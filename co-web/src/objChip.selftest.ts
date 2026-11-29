// SPDX-License-Identifier: AGPL-3.0-or-later
// F16b-3: self-check of visiting-card chips (run: npm test, or node src/objChip.selftest.ts).
import { CardCache, canOpen, chipView, splitAddrs, type ObjCardData } from './objChip.ts';

declare const process: { exitCode?: number };
const failures: string[] = [];
const assert = {
  ok: (v: unknown, what: string) => { if (!v) failures.push(what); },
  equal: (a: unknown, b: unknown, what = 'equal') => { if (a !== b) failures.push(`${what}: ${String(a)} != ${String(b)}`); },
};

const A = 'aiwb://owner/co/chat/CHAT-1';
const text = `See ${A}, and (${A}/msg/26). Also aiwb://broken and x`;
const parts = splitAddrs(text);
assert.equal(parts.filter((p) => p.addr).length, 2, 'the address in brackets is a chip, a broken one is not: ' + JSON.stringify(parts));
assert.equal(parts[1].addr, A, 'trailing comma is not part of the address');
assert.equal(parts.map((p) => p.text).join(''), text, 'text is kept whole');
assert.equal(splitAddrs('no address').length, 1, 'plain text');
assert.equal(splitAddrs(`${A}/msg/26.`)[0].addr, `${A}/msg/26`, 'final dot dropped');
assert.equal(splitAddrs(Array.from({ length: 60 }, () => A).join(' ')).filter((p) => p.addr).length, 50, 'at most 50 chips');

const live = (o: Partial<ObjCardData>): ObjCardData => ({ addr: A, kind: 'chat', fn: 'Title', status: 'live', level: 4, ...o });
assert.equal(chipView(A, undefined).cls, 'loading', 'loading');
const neutral = chipView(A, null);
assert.ok(neutral.cls === 'neutral' && neutral.label === 'object' && neutral.title === A, 'level 0 = neutral plate, written address in title');
assert.equal(chipView(A, live({ kind: 'project', fn: 'Proj' })).label, 'Proj', 'project chip');
assert.equal(chipView(A, live({ kind: 'project', fn: 'Proj' })).icon, '📁', 'project icon');
assert.equal(chipView(A, live({ place: { addr: 'x', kind: 'project', fn: 'Proj', status: 'live' } })).label, 'Title › Proj', 'chat with place');
const msg = chipView(A, live({ kind: 'message', fn: '#26 · hello', place: { addr: 'x', kind: 'chat', fn: 'Files for AI-OS', status: 'live' } }));
assert.equal(msg.label, 'Files for AI-OS › #26', 'message: chat › #n');
assert.equal(msg.icon, '💬', 'message icon');
assert.equal(chipView(A, live({ kind: 'message', fn: '#26 · hello' })).label, '#26 · hello', 'message without a visible place');
const closed = chipView(A, live({ status: 'closed', level: 1, fn: 'Plate' }));
assert.ok(closed.cls === 'closed' && closed.icon === '🔒' && closed.label === 'Plate', 'closed door');
const stone = chipView(A, live({ status: 'tombstone', level: 1, fn: 'Gone' }));
assert.ok(stone.cls === 'stone' && stone.icon === '🪦' && stone.label === 'Gone', 'stone');
assert.ok(canOpen(live({})) && !canOpen(live({ level: 3 })) && !canOpen(live({ status: 'closed' })) && !canOpen(null) && !canOpen(undefined), 'only full access opens');

// the cache: one request per address (also written two ways), at most `limit` in flight, expiry
let calls = 0, inflight = 0, peak = 0;
const gate: (() => void)[] = [];
const fetcher = async (addr: string): Promise<ObjCardData | null> => {
  calls++; inflight++; peak = Math.max(peak, inflight);
  await new Promise<void>((r) => gate.push(r));
  inflight--;
  return addr.endsWith('none') ? null : live({ addr });
};
let t = 0;
const cache = new CardCache(fetcher, 2, 1000, () => t);
let notified = 0;
cache.subscribe(() => { notified++; });
const ps = [cache.get(A), cache.get(A), cache.get('aiwb://owner/co/chat/CHAT-1'), cache.get('aiwb://owner/co/chat/CHAT-2'), cache.get('aiwb://owner/co/chat/CHAT-3'), cache.get('aiwb://owner/co/chat/none')];
await new Promise((r) => setTimeout(r, 5));
assert.equal(calls, 2, 'two in flight at the start');
while (gate.length || inflight) { gate.shift()?.(); await new Promise((r) => setTimeout(r, 5)); }
const res = await Promise.all(ps);
assert.equal(calls, 4, 'duplicates shared: 4 addresses, 4 requests');
assert.equal(peak, 2, 'concurrency limited');
assert.equal(res[0]?.addr, A, 'result');
assert.equal(res[5], null, 'level 0 / missing = null');
assert.ok(cache.peek(A) !== undefined && cache.peek('aiwb://owner/co/chat/none') === null, 'peek');
assert.ok(notified >= 4, 'subscribers told');
await cache.get(A);
assert.equal(calls, 4, 'cache hit');
t = 5000;
assert.equal(cache.peek(A), undefined, 'expired');
const failing = new CardCache(async () => { throw new Error('x'); });
assert.equal(await failing.get(A), null, 'a failed request is the neutral plate, no throw');

if (failures.length) { console.error('objChip selftest FAILED:\n' + failures.join('\n')); process.exitCode = 1; }
else console.log('objChip selftest ok');
