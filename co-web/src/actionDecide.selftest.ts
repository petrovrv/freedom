// SPDX-License-Identifier: AGPL-3.0-or-later
// node src/actionDecide.selftest.ts - Yes / No of a confirmation card: a refused record never opens the reply
import { decideError, decideThenReply } from './actionDecide.ts';

let fail = 0;
const ok = (name: string, c: boolean) => { if (!c) fail++; console.log((c ? 'ok   ' : 'FAIL ') + name); };
let replies = 0;
const reply = () => { replies++; };
ok('recorded decision gives no error', (await decideThenReply(async () => undefined, reply)) === '');
ok('recorded decision opens the chat with the code reply', replies === 1);
ok('refusal (old card version, expired, already answered) is returned', (await decideThenReply(async () => { throw new Error('changed'); }, reply)) !== '' && !(await decideThenReply(async () => { throw new Error('Database: changed'); }, reply)).startsWith('Database'));
ok('server codes get a plain explanation', decideError(new Error('Database: already_answered')).includes('answered in the chat') && decideError(new Error('Database: expired')).includes('expired'));
ok('refusal sends no reply', replies === 1);
ok('a bookkeeping error is shown, not swallowed', (await decideThenReply(() => Promise.reject('offline'), reply)) === 'offline');
ok('still no reply', replies === 1);
if (fail) throw new Error(fail + " failed");
