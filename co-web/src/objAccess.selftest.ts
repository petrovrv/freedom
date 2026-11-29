// SPDX-License-Identifier: AGPL-3.0-or-later
// F16b-4: self-check of the access request states (run: npm test, or node src/objAccess.selftest.ts).
import { accessText, canAsk, canRequestAccess, cleanNote, readStatus, NOTE_MAX } from './objAccess.ts';
import { CardCache, type ObjCardData } from './objChip.ts';

declare const process: { exitCode?: number };
const failures: string[] = [];
const assert = {
  ok: (v: unknown, what: string) => { if (!v) failures.push(what); },
  equal: (a: unknown, b: unknown, what = 'equal') => { if (a !== b) failures.push(`${what}: ${String(a)} != ${String(b)}`); },
};

const A = 'aiwb://owner/co/chat/C';
const door = (level: number, kind = 'chat', status: ObjCardData['status'] = 'closed'): ObjCardData => ({ addr: A, kind, fn: 'N', status, level });
assert.ok(!canRequestAccess(null) && !canRequestAccess(undefined), 'no card, no button');
assert.ok(!canRequestAccess(door(1)), 'level 1: no button');
assert.ok(canRequestAccess(door(2)) && canRequestAccess(door(3)), 'level 2 and 3: the button');
assert.ok(canRequestAccess(door(2, 'project')), 'a project too');
assert.ok(!canRequestAccess(door(2, 'message')), 'not a message');
assert.ok(!canRequestAccess(door(3, 'chat', 'tombstone')), 'not a stone');
assert.ok(!canRequestAccess(door(4, 'chat', 'live')), 'not an open object');

assert.equal(cleanNote('  a \n\n b\t c '), 'a b c', 'one line');
assert.equal([...cleanNote('x'.repeat(500))].length, NOTE_MAX, 'at most 300');
assert.equal([...cleanNote('😀'.repeat(400))].length, NOTE_MAX, 'counted in characters, not code units');

const pending = readStatus({ status: 'pending', expiresUtc: '2026-12-06T10:00:00Z' });
const declined = readStatus({ status: 'declined', retryAfterUtc: '2026-12-06T10:00:00Z' });
assert.equal(readStatus({ status: 'bogus' }), null, 'unknown status');
assert.equal(readStatus(null), null, 'no answer');
assert.ok(!canAsk(pending) && !canAsk(declined) && !canAsk(readStatus({ status: 'granted' })), 'no new request while pending, declined or granted');
assert.ok(canAsk(readStatus({ status: 'none' })) && canAsk(null), 'none: may ask');
assert.equal(accessText(pending), 'Pending: waiting for an answer until 2026-12-06.', 'pending');
assert.equal(accessText(pending, true), 'Sent. You will see the answer here.', 'sent');
assert.equal(accessText(declined), 'Declined. Try again after 2026-12-06.', 'declined with the date');
const refused = readStatus({ ok: false, error: 'declined', retryAfterUtc: '2026-12-06T10:00:00Z' });
assert.equal(accessText(refused), 'Declined. Try again after 2026-12-06.', 'declined answer of a request');
assert.ok(!canAsk(refused), 'declined answer: no new request');
assert.equal(accessText(readStatus({ status: 'granted' })), 'Granted: you can open it now.', 'granted');
assert.equal(accessText(readStatus({ status: 'none' })), '', 'none says nothing');
assert.ok(accessText(readStatus({ ok: false, error: 'no_copy_holder' })).includes('copy'), 'no holder of a copy');
assert.ok(canAsk(readStatus({ ok: false, error: 'something else' })), 'an unknown failure may be tried again');

// the card cache forgets an address after a grant so the card is read again
let calls = 0;
const cache = new CardCache(async () => { calls++; return door(calls > 1 ? 4 : 2, 'chat', calls > 1 ? 'live' : 'closed'); });
await cache.get(A);
assert.equal(cache.peek(A)?.level, 2, 'cached door');
let notified = 0;
cache.subscribe(() => { notified++; });
cache.invalidate(A);
assert.equal(cache.peek(A), undefined, 'invalidated');
assert.ok(notified >= 1, 'subscribers told');
assert.equal((await cache.get(A))?.level, 4, 'read again after the grant');

if (failures.length) { console.error('objAccess selftest FAILED:\n' + failures.join('\n')); process.exitCode = 1; }
else console.log('objAccess selftest ok');
