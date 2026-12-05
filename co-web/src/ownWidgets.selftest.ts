// SPDX-License-Identifier: AGPL-3.0-or-later
// node src/ownWidgets.selftest.ts - the person's own desk widgets (CO Web 0.171.0): parsing, specs, the sandboxed document.
import { HOLDER_CSP, holderSrcdoc, OWN_CSP, ownSrcdoc, ownWidgetSpecs, parseOwnWidgets, skinColors } from './ownWidgets.ts';

let fail = 0;
const ok = (name: string, cond: boolean) => { if (!cond) fail++; console.log((cond ? 'ok   ' : 'FAIL ') + name); };
const good = { id: 'w-0123456789ab', title: 'Countdown', icon: '⏳', description: '', html: '<b>hi</b>', size: { min: [2, 1], max: [4, 3], default: [2, 2] } };
const list = parseOwnWidgets({ items: [good, { ...good, id: 'bad' }, { ...good, id: 'w-0123456789ac', size: { min: [0, 1], max: [4, 3], default: [2, 2] } }, null] });
ok('parse keeps good, drops bad id and bad size', list.length === 1 && list[0].id === good.id);
ok('parse of a bad answer: none', parseOwnWidgets(null).length === 0 && parseOwnWidgets({ items: 'x' }).length === 0);
const spec = ownWidgetSpecs(list)[0];
ok('spec: own/<id>, limits, the widget', spec.type === 'own/w-0123456789ab' && spec.min[0] === 2 && spec.max[1] === 3 && spec.def[1] === 2 && spec.own?.html === '<b>hi</b>');
const doc = ownSrcdoc('<p>x</p>', { fg: '#111111', accent: '#ff0000' });
ok('CSP first, before any widget HTML', doc.indexOf(OWN_CSP) > 0 && doc.indexOf(OWN_CSP) < doc.indexOf('<p>x</p>') && doc.indexOf('Content-Security-Policy') < doc.indexOf('<script>'));
ok('CSP allows no network', /default-src 'none'/.test(OWN_CSP) && !/connect-src|https?:/.test(OWN_CSP));
ok('colours as CSS variables', doc.includes('--fg:#111111;--accent:#ff0000'));
const c = skinColors((n) => ({ '--fg': ' #222222 ', '--bg': 'red;}</style><script>', '--radius': '6px' } as Record<string, string>)[n] || '');
ok('skin colours: trimmed, a value that could close the style is dropped', c.fg === '#222222' && c.radius === '6px' && !('bg' in c));
const holder = holderSrcdoc('<p title="a&b">"x"</p>');
ok('holder allows the data: assets of the widget', ['img-src data:', 'font-src data:', 'media-src data:'].every((d) => HOLDER_CSP.includes(d) && OWN_CSP.includes(d)));
ok('holder: frame-src none, the widget escaped into srcdoc', /frame-src 'none'/.test(HOLDER_CSP) && holder.includes(HOLDER_CSP)
  && holder.includes('title=&quot;a&amp;b&quot;') && !holder.includes('title="a&b"'));
if (fail) throw new Error(`ownWidgets selftest: ${fail} failed`);
console.log('ownWidgets selftest OK');
