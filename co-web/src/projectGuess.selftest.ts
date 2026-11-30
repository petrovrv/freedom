// SPDX-License-Identifier: AGPL-3.0-or-later
// node src/projectGuess.selftest.ts - F15.4: the project of a new chat from its first message (words against titles,
// descriptions and recent chat titles; a clear winner or none).
import { guessProject, hintFor, inboxChats, INBOX_ID, stems, type GuessProject } from './projectGuess.ts';
import type { Chat } from './types.ts';

let fail = 0;
const ok = (name: string, c: boolean) => { if (!c) fail++; console.log((c ? 'ok   ' : 'FAIL ') + name); };

const P: GuessProject[] = [
  { id: 'heating', title: 'Отопление дома', description: 'Котёл, радиаторы, тёплый пол', chatTitles: ['Давление в котле'], updated: '2026-11-20' },
  { id: 'phd', title: 'PhD applications', description: 'Cover letters and CV for doctoral positions', chatTitles: ['DTU supervisor email'], updated: '2026-11-25' },
  { id: 'tax', title: 'Налоги 2026', description: 'Декларация, Doccle, mutuelle', chatTitles: [], updated: '2026-11-10' },
  { id: 'misc', title: 'Misc', updated: '2026-11-29' },
];

ok('stems: lowercase, no stop words, short words dropped, ё = е, long words cut', stems('Как мне настроить Отопление, ёлка?').join(',') === 'настр,отопл,елка');
ok('empty text and no projects: no guess', guessProject('', P) === null && guessProject('привет', []) === null && guessProject('hello there', P) === null);
const g1 = guessProject('Почему падает давление в котле отопления?', P);
ok('Russian words reach the project by title, description and a chat title', g1?.projectId === 'heating' && g1.confident);
const g2 = guessProject('Please review my cover letter for the doctoral position', P);
ok('English words reach the project by description', g2?.projectId === 'phd' && g2.confident);
const g3 = guessProject('где взять декларацию', P);
ok('a word form of another ending still matches (stem)', g3?.projectId === 'tax' && g3.confident);
const g4 = guessProject('supervisor', P);
ok('one word of a chat title only: a guess, not confident', g4?.projectId === 'phd' && !g4.confident);
const tie: GuessProject[] = [{ id: 'a', title: 'Garden plan', updated: '2026-01-01' }, { id: 'b', title: 'Garden shed', updated: '2026-02-01' }];
const g5 = guessProject('garden', tie);
ok('two projects with the same word: not confident, the fresher first', g5?.projectId === 'b' && !g5.confident && g5.ranked.length === 2);
ok('a rare word weighs more than a common one', (guessProject('shed', tie)?.score ?? 0) > (guessProject('garden', tie)?.score ?? 0));
ok('ranked lists at most five, best first', (guessProject('котёл cover tax Misc', P)?.ranked.length ?? 9) <= 5);

const ch = (o: Partial<Chat>) => ({ chatId: 'c', projectId: 'inbox', title: '', rootBranchId: 'b', createdUtc: '', updatedUtc: '', folderId: 'f', ...o }) as Chat;
const list = inboxChats([ch({ chatId: 'old', updatedUtc: '2026-11-01' }), ch({ chatId: 'new', updatedUtc: '2026-11-29' }), ch({ chatId: 'd', draft: true }), ch({ chatId: 'a', archived: true }), ch({ chatId: 't', trashedUtc: '2026-11-20' })]);
ok('Inbox list: no archived or trashed chats, drafts stay; the freshest first', list.map((c) => c.chatId).join() === 'new,old,d');
ok('hint of an Inbox chat: from its title and summary, even a weak one', hintFor({ title: 'Question', summary: 'boiler pressure, radiator' }, [{ id: 'heating', title: 'Heating', description: 'boiler and radiator' }, { id: 'tax', title: 'Tax' }]) === 'heating' && hintFor({ title: 'zzz' }, P) === '');
ok('the Inbox is no project id', !P.some((p) => p.id === INBOX_ID) && INBOX_ID.startsWith('@'));

if (fail) throw new Error(`projectGuess selftest: ${fail} failed`);
console.log('ALL OK');
