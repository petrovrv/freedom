// SPDX-License-Identifier: AGPL-3.0-or-later
// CO Web 0.161.0: self-check of fast chat loading helpers (run: npm test, or node src/chatDelta.selftest.ts).
import { deltaTrusted, evictions, mergeDelta, parseMeta, windowStart } from './chatDelta.ts';
import type { ChatEvent } from './types.ts';

declare const process: { exitCode?: number };
const failures: string[] = [];
const equal = (a: unknown, b: unknown, what: string) => { if (JSON.stringify(a) !== JSON.stringify(b)) failures.push(what + ': ' + JSON.stringify(a)); };

const ev = (sequence: number, text = 'm'): ChatEvent =>
  ({ schemaVersion: 1, eventId: `E${sequence}`, sequence, type: sequence % 2 ? 'user_message' : 'assistant_message', text,
    createdUtc: '2026-12-02T10:00:00.000Z', chatId: 'C', branchId: 'B' }) as unknown as ChatEvent;

const all = [1, 2, 3, 4].map((n) => ev(n));
const merged = mergeDelta(all, [ev(3, 'edited'), ev(5)]);
equal(merged.map((e) => e.sequence), [1, 2, 3, 4, 5], 'merge keeps order and adds new');
equal(merged[2].text, 'edited', 'a changed row replaces the old one');
equal(mergeDelta(all, []) === all, true, 'empty delta keeps the same list');
equal(mergeDelta(all, [ev(4)]) === all, true, 'an unchanged overlap row keeps the same list');
equal(mergeDelta(all, [ev(4, 'x')]).length, 4, 'a changed overlap row is not doubled');

equal(parseMeta({ count: 5, maxSeq: 5, syncedUtc: '2026-12-02 10:00:00.000000' }), { count: 5, maxSeq: 5, syncedUtc: '2026-12-02 10:00:00.000000' }, 'meta');
equal(parseMeta({ count: '5' }), null, 'bad meta');
equal(parseMeta(undefined), null, 'old server: no meta');
equal(deltaTrusted(merged, { count: 5, maxSeq: 5, syncedUtc: '' }), true, 'same count and newest');
equal(deltaTrusted(merged, { count: 4, maxSeq: 5, syncedUtc: '' }), false, 'a row deleted on the server');
equal(deltaTrusted(merged, { count: 6, maxSeq: 6, syncedUtc: '' }), false, 'a missed write');

const H = 3600_000;
const lim = { maxEntries: 2, maxChars: 100, maxAgeMs: 30 * 24 * H };
const now = 100 * 24 * H;
equal(evictions([{ key: 'a', at: now - H, chars: 10 }, { key: 'b', at: now - 2 * H, chars: 10 }, { key: 'c', at: now - 3 * H, chars: 10 }], lim, now), ['c'], 'beyond the count');
equal(evictions([{ key: 'a', at: now - H, chars: 10 }, { key: 'old', at: now - 31 * 24 * H, chars: 1 }], lim, now), ['old'], 'too old');
equal(evictions([{ key: 'a', at: now - H, chars: 90 }, { key: 'b', at: now - 2 * H, chars: 20 }], lim, now), ['b'], 'beyond the size');
equal(evictions([{ key: 'big', at: now - H, chars: 500 }], lim, now), [], 'the newest one stays even if large');

const list = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ev(n));
equal(windowStart(list, 3), 4, 'starts at the question of the turn (index 4 = #5)');
equal(windowStart(list, 4), 4, 'already at a question');
equal(windowStart(list, 20), 0, 'short chat: everything');

if (failures.length) {
  console.error('chatDelta selftest FAILED:\n' + failures.join('\n'));
  process.exitCode = 1;
} else console.log('chatDelta selftest: ok');
