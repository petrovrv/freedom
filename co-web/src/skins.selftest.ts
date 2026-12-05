// SPDX-License-Identifier: AGPL-3.0-or-later
// node src/skins.selftest.ts - skin format v2, BOM, the cached look and the three-way merge of skinSync.ts (0.169.0).
import { SKINS, cleanLook, mergeLook, parseSkin, parseSkinText, type Skin } from './skins.ts';

let fail = 0;
function ok(name: string, cond: boolean): void {
  if (!cond) fail++;
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}`);
}
const throws = (f: () => unknown) => { try { f(); return false; } catch { return true; } };
const base = SKINS[0];
const sk = (id: string, name = id): Skin => ({ ...base, id, name });

ok('v1 grunge file still parses', parseSkin(SKINS.find((s) => s.id === 'grunge')).style === 'grunge');
ok('BOM in front is dropped', parseSkinText('﻿' + JSON.stringify(sk('custom-x', 'Bom'))).name === 'Bom');
ok('bad JSON / over 16 KB refused', throws(() => parseSkinText('{bad')) && throws(() => parseSkinText(JSON.stringify({ ...sk('custom-y'), name: 'x'.repeat(17000) }))));
const v2 = parseSkin({ ...sk('custom-v'), font: 'handwritten', icons: 'drawn', accents: ['#123456'], wallpaper: 'paper', density: 'compact', shared: false });
ok('v2 fields kept', v2.font === 'handwritten' && v2.icons === 'drawn' && v2.accents?.[0] === '#123456' && v2.wallpaper === 'paper' && v2.density === 'compact' && v2.shared === false);
ok('unknown field or value refused', throws(() => parseSkin({ ...sk('custom-v'), css: 'a' })) && throws(() => parseSkin({ ...sk('custom-v'), icons: 'emoji' }))
  && throws(() => parseSkin({ ...sk('custom-v'), shared: 'yes' })));
ok('a name with < > (accepted before 0.169.0) still parses: React shows it as text', parseSkin({ ...sk('custom-v'), name: '<3 pink>' }).name === '<3 pink>');
ok('cleanLook drops bad and non-custom skins', JSON.stringify(cleanLook({ selected: 'x', custom: [sk('custom-a'), sk('amber'), { name: 1 }], rev: 3 })?.custom.map((s) => s.id)) === '["custom-a"]');
ok('cleanLook: not a look', cleanLook({ custom: [] }) === null && cleanLook(null) === null);

const A = sk('custom-a'), B = sk('custom-b'), C = sk('custom-c'), D = sk('custom-d');
const from = { selected: 'custom-a', custom: [A, B], rev: 1 };
// here: B deleted, D added, A renamed, Midnight selected; server meanwhile: C added by the agent, selected C
const mine = { selected: 'midnight', custom: [{ ...A, name: 'A2' }, D], rev: 1 };
const theirs = { selected: 'custom-c', custom: [A, B, C], rev: 2 };
const m = mergeLook(from, mine, theirs);
ok('merge: deletion, rename and addition here, the agent\'s skin kept', JSON.stringify(m.custom.map((s) => s.name)) === '["A2","custom-c","custom-d"]');
ok('merge: the selection made here wins, revision of the server', m.selected === 'midnight' && m.rev === 2);
const m2 = mergeLook(from, { ...from, custom: [A] }, { selected: 'custom-b', custom: [A, B], rev: 2 });
ok('merge: the selected skin deleted here falls back to the standard look', m2.selected === 'system' && m2.custom.length === 1);
const m3 = mergeLook(from, from, theirs);
ok('merge: nothing changed here = the server copy', m3.selected === 'custom-c' && m3.custom.length === 3);
const m5 = mergeLook(from, { ...from, custom: [{ ...A, name: 'A edited' }, B] }, { selected: 'system', custom: [B], rev: 2 });
ok('merge: edited here, deleted there: the edit is kept', m5.custom.some((s) => s.name === 'A edited'));
const cached = cleanLook({ selected: 'x', custom: [A], rev: 2, dirty: true, base: { selected: 'y', custom: [A, B], rev: 2 } });
ok('cache keeps the base of a dirty copy', cached?.base?.custom.length === 2 && cached.base.rev === 2 && !cached.base.dirty);
ok('name length counted in characters like the server: 31 emoji pass, 61 letters not', parseSkin({ ...sk('custom-e'), name: '\u{1F338}'.repeat(31) }).name.length === 62
  && throws(() => parseSkin({ ...sk('custom-e'), name: 'x'.repeat(61) })));
const many = Array.from({ length: 29 }, (_, i) => sk('custom-m' + i));
const m4 = mergeLook({ selected: 'system', custom: many, rev: 1 }, { selected: 'system', custom: [...many, sk('custom-mine')], rev: 1 }, { selected: 'system', custom: [...many, sk('custom-theirs')], rev: 2 });
ok('merge: over 30 own skins nothing is cut (the sender refuses)', m4.custom.length === 31 && m4.custom.some((s) => s.id === 'custom-mine'));
ok('cache keeps more than 30 while waiting', (cleanLook({ selected: 'system', custom: m4.custom })?.custom.length ?? 0) === 31);

if (fail) throw new Error(`${fail} FAILED`);
console.log('skins selftest OK');
