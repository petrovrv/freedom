// SPDX-License-Identifier: AGPL-3.0-or-later
// CO Web 0.162.0: self-check of names for pasted pictures (run: npm test, or node src/pasteName.selftest.ts).
import { isGenericUploadName, namePasted } from './pasteName.ts';

declare const process: { exitCode?: number };
const failures: string[] = [];
const ok = (what: string, v: unknown) => { if (!v) failures.push(what); };

for (const n of ['image.png', 'image (3).png', 'Image.PNG', 'blob', 'Screenshot 2026-12-02 101112.png', 'Screen Shot 2026-01-01 at 10.11.12.png',
  'Снимок экрана 2026-12-02.png', 'pasted image.png', 'paste-20261202-101112.png', 'paste-20261202-101112-2.jpg']) ok(`generic: ${n}`, isGenericUploadName(n));
for (const n of ['report.docx', 'images.png', 'image-plan.png', 'heating screenshot notes.txt', 'image.docx', 'Screenshot analysis.docx', 'photo.jpg', 'paste.png']) ok(`real name: ${n}`, !isGenericUploadName(n));

const now = new Date(2026, 11, 2, 9, 5, 7);
const one = namePasted([new File([new Uint8Array([1])], 'image.png', { type: 'image/png' })], now);
ok('single paste: no suffix', one[0].name === 'paste-20261202-090507.png');
ok('single paste: type kept', one[0].type === 'image/png' && one[0].size === 1);
const three = namePasted([
  new File([new Uint8Array([1])], 'image.png', { type: 'image/png' }),
  new File([new Uint8Array([2])], 'image.png', { type: 'image/jpeg' }),
  new File([new Uint8Array([3])], 'report.docx', { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }),
  new File([new Uint8Array([4])], 'blob', { type: '' }),
], now);
ok('several: -1 -2 -3, extension by MIME', three.map((f) => f.name).join('|') === 'paste-20261202-090507-1.png|paste-20261202-090507-2.jpg|report.docx|paste-20261202-090507-3.bin');

if (failures.length) {
  console.error('pasteName selftest FAILED:\n' + failures.join('\n'));
  process.exitCode = 1;
} else console.log('pasteName selftest ok');
