// SPDX-License-Identifier: AGPL-3.0-or-later
// node src/driveSession.selftest.ts - 0.154.0: Drive work of one Google account never touches the next one's caches; only a
// confirmed stale id (not a network failure) drops the remembered ids.
import { SessionChanged, SessionTracker, isStaleError } from './driveSession.ts';

let fail = 0;
const ok = (name: string, c: boolean) => { if (!c) fail++; console.log((c ? 'ok   ' : 'FAIL ') + name); };
const throws = (f: () => void) => { try { f(); return false; } catch (e) { return e instanceof SessionChanged; } };

let who = 'a@x.org';
const t = new SessionTracker(() => who);
const chk = t.guard();
ok('the same account: the guard holds, also after a token renewal', !throws(chk));
who = 'b@x.org';
ok('another account signed in: an operation begun before is cancelled', throws(chk));
ok('and stays cancelled when the first account comes back (A -> B -> A)', (who = 'a@x.org', throws(chk)));
const chk2 = t.guard();
ok('a guard taken now holds', !throws(chk2));
who = '';
ok('sign-out cancels it', throws(chk2));

// a late answer of the old account may not write: the writer calls the guard first
const written: string[] = [];
const write = (g: () => void, v: string) => { g(); written.push(v); };
who = 'a@x.org';
const gA = t.guard();
who = 'b@x.org';
try { write(gA, 'root of A under B'); } catch { /* cancelled */ }
write(t.guard(), 'root of B');
ok('a late write for the previous account is dropped, the current one goes through', written.join() === 'root of B');

ok('Drive "not found" is a stale id', isStaleError({ status: 404, message: 'Drive: File not found' }));
ok('a refusal without a limit in its words is stale', isStaleError({ status: 403, message: 'Drive: The user does not have sufficient permissions' }));
ok('a rate or quota limit is not', !isStaleError({ status: 403, message: 'Drive: User Rate Limit Exceeded' }) && !isStaleError({ status: 403, message: 'Drive: Quota exceeded' }));
ok('a network failure (0), a 5xx and a 429 are not', !isStaleError({ status: 0, message: 'Network error' }) && !isStaleError({ status: 503 }) && !isStaleError({ status: 429 }));
ok('an expired token or a plain error is not', !isStaleError({ status: 401 }) && !isStaleError(new Error('x')) && !isStaleError(null));

if (fail) throw new Error(`driveSession selftest: ${fail} failed`);
console.log('ALL OK');
