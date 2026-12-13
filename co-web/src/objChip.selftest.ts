// SPDX-License-Identifier: AGPL-3.0-or-later
// F16b-3: self-check of visiting-card chips (run: npm test, or node src/objChip.selftest.ts).
import { CardCache, canOpen, chipView, retryAfter, splitAddrs, type ObjCardData } from './objChip.ts';
import type { ObjTypes } from './objTypes.ts';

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

// trailing punctuation is cut; an address with a character the grammar does not have is no chip (never a shorter address)
const one = (t: string): string | undefined => splitAddrs(t).find((p) => p.addr)?.addr;
assert.equal(one(`${A}.`), A, 'final dot');
assert.equal(one(`${A}...`), A, 'dots');
assert.equal(one(`(${A})`), A, 'in brackets');
assert.equal(one(`"${A}",`), A, 'in quotes');
assert.equal(one(`${A}/msg/26?`), `${A}/msg/26`, 'question mark');
assert.equal(one(`${A}#p3,`), `${A}#p3`, 'fragment, comma');
assert.equal(one('aiwb://owner/co/chat/a(b)'), undefined, 'a bracket inside: no chip, no cut at the bracket');
assert.equal(one('aiwb://owner/co/chat/a[1]'), undefined, 'square bracket inside');
assert.equal(one("aiwb://owner/co/chat/a'b"), undefined, 'quote inside');
assert.equal(one('aiwb://owner/co/chat/a+b'), undefined, 'a literal + (written encoded in an address)');
assert.equal(one('aiwb://owner/co/chat/a%'), undefined, 'broken escape');
assert.equal(one('aiwb://owner/co/chat/a%2Fb'), 'aiwb://owner/co/chat/a%2Fb', 'escapes kept');
// code spans of a text: no chips
assert.equal(one(`see \`${A}\``), undefined, 'inline code');
assert.equal(one(`\`\`\`\n${A}\n\`\`\``), undefined, 'fenced code');
assert.equal(one(`\`\`\`\n${A}\n`), undefined, 'unclosed fence');
assert.equal(one(`\`x\` and ${A}`), A, 'after a closed code span');
assert.equal(one(`a \`b\n ${A}`), A, 'a lone backtick closes nothing across lines');

const mtypes: ObjTypes = { linkTypes: {}, kinds: { 'demo-objects.note': { module: 'demo-objects', kind: 'demo-objects.note', title: { en: 'Note' }, icon: '📝', plate: 'generic' } } };
const NOTE = 'aiwb://owner/demo-objects/note/7';
assert.equal(chipView(NOTE, { addr: NOTE, kind: 'note', fn: 'Note', status: 'live', level: 1 }, mtypes).icon, '📝', 'a module kind icon on the chip');
assert.equal(chipView(NOTE, { addr: NOTE, kind: 'note', fn: 'Note', status: 'live', level: 1 }, null).icon, '📇', 'types not loaded: the usual icon');
assert.equal(chipView(A, { addr: A, kind: 'chat', fn: 'T', status: 'live', level: 4 }, mtypes).icon, '💬', 'the core kinds keep theirs');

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
// the answer can differ by the message the card stands in: its own cache entry, passed to the fetcher
const seen: string[] = [];
const viaCache = new CardCache(async (addr, via) => { seen.push(via ? `${via.chatId}/${via.seq}` : '-'); return via ? live({ addr, status: 'closed', level: 1 }) : null; });
assert.equal(await viaCache.get(A), null, 'without via: nothing');
assert.equal((await viaCache.get(A, { chatId: 'CHAT-X', seq: 2 }))?.level, 1, 'via: the plate');
await viaCache.get(A, { chatId: 'CHAT-X', seq: 2 });
await viaCache.get(A, { chatId: 'CHAT-X', seq: 3 });
assert.equal(seen.join(' '), '- CHAT-X/2 CHAT-X/3', 'one request per address and message');
assert.equal(viaCache.peek(A)?.level, undefined, 'the entry without via stays null');
assert.equal(viaCache.peek(A, { chatId: 'CHAT-X', seq: 2 })?.level, 1, 'peek by via');
const failing =new CardCache(async () => { throw new Error('x'); });
assert.equal(await failing.get(A), null, 'a failed request is the neutral plate, no throw');
let ft = 0;
let broken = true;
const flaky = new CardCache(async (addr) => { if (broken) throw new Error('net'); return live({ addr }); }, 2, 60_000, () => ft);
assert.equal(await flaky.get(A), null, 'flaky: the failure is the plate');
assert.ok(flaky.failed(A) && flaky.peek(A) === null, 'flaky: held as failed');
ft = 6000; broken = false;
assert.ok(flaky.peek(A) === undefined && flaky.failed(A), 'flaky: a failure expires after a few seconds, not a minute');
assert.equal((await flaky.get(A))?.status, 'live', 'flaky: asked again, the card is there');
assert.ok(!flaky.failed(A) && flaky.peek(A)?.status === 'live', 'flaky: now cached for the normal time');

// 0.157.0: another account signs in - the cards of the previous one are forgotten, a late answer of it is not kept
{
  let release: (c: ObjCardData | null) => void = () => undefined;
  let mode: 'slow' | 'fast' = 'slow';
  const c = new CardCache((addr) => (mode === 'slow' ? new Promise<ObjCardData | null>((res) => { release = res; }) : Promise.resolve(live({ addr, fn: 'Bob view' }))));
  const late = c.get(A);
  c.clear();
  mode = 'fast';
  release(live({ addr: A, fn: 'Alice private' }));
  const got = await late;
  assert.equal(got?.fn, 'Bob view', 'clear: the late answer of the previous account is not returned to the asker, the new account is asked');
  assert.equal(c.peek(A)?.fn, 'Bob view', 'clear: only the new account card is kept');
  assert.equal(c.era, 1, 'clear: the era goes up');
  // a request that fails after the switch is not the old account's plate either
  let boom = true;
  const c2 = new CardCache(async (addr) => { if (boom) { await Promise.resolve(); throw new Error('x'); } return live({ addr, fn: 'Bob view' }); });
  const l2 = c2.get(A);
  c2.clear();
  boom = false;
  assert.equal((await l2)?.fn, 'Bob view', 'clear: a failure of the old request is asked again too');
}
assert.equal(chipView(A, {addr:A, status:'remote', level:0, kind:'', fn:''}).label, 'объект другой установки');
if (failures.length) { console.error('objChip selftest FAILED:\n' + failures.join('\n')); process.exitCode = 1; }
else console.log('objChip selftest ok');
assert.equal([1, 2, 3, 4, 5, 9].map(retryAfter).join(), '5000,10000,20000,40000,60000,60000', 'a card that keeps failing backs off to a minute');
