// SPDX-License-Identifier: AGPL-3.0-or-later
// node src/projectSync.selftest.ts - 0.154.0: a late Drive listing does not undo what the person did meanwhile.
import { applyIfCurrent, keepNewer, replyCurrent } from './projectSync.ts';
import { SessionTracker } from './driveSession.ts';
import type { Project } from './types.ts';

let fail = 0;
const ok = (name: string, c: boolean) => { if (!c) fail++; console.log((c ? 'ok   ' : 'FAIL ') + name); };
const P = (id: string, title: string, updatedUtc: string, folderId = 'f-' + id) => ({ projectId: id, title, updatedUtc, folderId } as unknown as Project);

ok('the newest request without edits in between is used', replyCurrent({ seq: 3, gen: 5 }, { seq: 3, gen: 5 }));
ok('an older request does not beat a newer one', !replyCurrent({ seq: 2, gen: 5 }, { seq: 3, gen: 5 }));
ok('a reply that began before a rename / archive / create is not applied', !replyCurrent({ seq: 3, gen: 5 }, { seq: 3, gen: 6 }));

const reply = [P('a', 'old name', '2026-11-30T10:00:00Z'), P('b', 'B', '2026-11-30T09:00:00Z')];
const shown = [P('a', 'new name', '2026-11-30T10:05:00Z'), P('b', 'B', '2026-11-30T09:00:00Z')];
ok('a newer revision on screen stays over the reply', keepNewer(reply, shown)[0].title === 'new name');
ok('an equal or older one is replaced by the reply', keepNewer(shown, reply)[0].title === 'new name' && keepNewer([P('a', 'x', '2026-11-30T10:05:00Z')], [P('a', 'y', '2026-11-30T10:05:00Z')])[0].title === 'x');
ok('no list on screen: the reply as it is', keepNewer(reply, null) === reply);
ok('a project of another folder with the same id is not taken for the same', keepNewer([P('a', 'r', '2026-01-01', 'f1')], [P('a', 's', '2026-12-01', 'f2')])[0].title === 'r');


// the fast list read for one account (0.154.0): applied only while that account is the signed-in one
{
  let who = 'a@x.org';
  const tr = new SessionTracker(() => who);
  let shown: Project[] | null = null;
  const chk = tr.guard();
  const fastA = [P('a', 'A project', '2026-11-30T10:00:00Z')];
  who = 'b@x.org'; // B signs in while A's read is on its way
  ok('a fast list of account A is not applied after B signed in', !applyIfCurrent(chk, fastA, (f) => { shown = f; }) && shown === null);
  const chkB = tr.guard();
  ok('the one asked for under B is applied', applyIfCurrent(chkB, [P('b', 'B project', '2026-11-30T10:00:00Z')], (f) => { shown = f; }) && shown![0].projectId === 'b');
  ok('nothing to apply (null) changes nothing', !applyIfCurrent(chkB, null, () => { shown = []; }) && shown![0].projectId === 'b');
}

if (fail) throw new Error(`selftest: ${fail} failed`);
console.log('ALL OK');
