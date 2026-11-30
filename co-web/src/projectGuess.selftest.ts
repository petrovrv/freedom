// SPDX-License-Identifier: AGPL-3.0-or-later
// node src/projectGuess.selftest.ts - F15.4: the project of a new chat from its first message (words against titles,
// descriptions and recent chat titles; a clear winner or none).
import { guessProject, stems, type GuessProject } from './projectGuess.ts';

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

if (fail) { console.log(fail + ' failed'); process.exit(1); }
console.log('all ok');
