// SPDX-License-Identifier: AGPL-3.0-or-later
// node src/pushOpen.selftest.ts - 10f: what a tap on a push does. The path checks of the service worker (public/push-open.js)
// and of the page (pushOpen.ts) agree, a pending record is fresh for two minutes only, and every url a push of the core
// carries is a route of the shell (placeOf) - a chat, a card of Waiting, a page of a module, a service folder, Settings.
import { freshPath, safePath } from './pushOpen.ts';
import { placeOf } from './recent.ts';

// the worker's script (public/push-open.js) is a plain script: loaded here it puts coPushOpen on the global object
const script = '../public/push-open.js';
await import(script);
const sw = (globalThis as unknown as { coPushOpen: {
  safePath: (p: unknown) => string; pathOf: (u: unknown, o: string) => string; makeRecord: (p: string, t: number) => { path: string; t: number };
  freshPath: (r: unknown, t: number) => string; TTL_MS: number;
} }).coPushOpen;

let fail = 0;
const ok = (name: string, c: boolean) => { if (!c) fail++; console.log((c ? 'ok   ' : 'FAIL ') + name); };
const O = 'https://co.example.org';
const E = 'env-a';

const paths: [unknown, string][] = [
  ['/e/env-a/p/P1/c/CHAT-1', '/e/env-a/p/P1/c/CHAT-1'], ['/e/env-a/inbox#act-5', '/e/env-a/inbox#act-5'], ['/', '/'],
  ['//evil.example', ''], ['/' + String.fromCharCode(92) + 'evil', ''], ['https://evil.example/x', ''], ['', ''], [null, ''], [42, ''], ['/a\nb', ''], ['/' + 'x'.repeat(1000), ''],
];
ok('safePath: same-origin paths only, in the worker and in the page', paths.every(([p, w]) => safePath(p) === w && sw.safePath(p) === w));
ok('pathOf: an absolute url of this origin becomes its path, another origin or garbage "/"',
  sw.pathOf(`${O}/e/env-a/p/P1/c/CHAT-1?x=1#h`, O) === '/e/env-a/p/P1/c/CHAT-1?x=1#h' && sw.pathOf('https://evil.example/e/x', O) === '/' && sw.pathOf('//evil.example/x', O) === '/'
  && sw.pathOf(undefined, O) === '/' && sw.pathOf('/e/env-a/folder/schedule', O) === '/e/env-a/folder/schedule');

const now = 1_800_000_000_000;
const rec = sw.makeRecord('/e/env-a/p/P1/c/CHAT-1', now);
ok('record: fresh for two minutes, in the worker and in the page', freshPath(rec, now + 1000) === rec.path && sw.freshPath(rec, now + 1000) === rec.path
  && freshPath(rec, now + sw.TTL_MS + 1) === '' && sw.freshPath(rec, now + sw.TTL_MS + 1) === '');
ok('record: from the future, malformed or with a bad path is nothing', freshPath({ path: '/a', t: now + 3_600_000 }, now) === '' && freshPath({ path: '//x', t: now }, now) === ''
  && freshPath(null, now) === '' && freshPath({ path: '/a' }, now) === '' && sw.makeRecord('//x', now).path === '/');

// every url of a push of the core is a page of the shell
const routes: [string, string][] = [
  ['/e/env-a/p/P1/c/CHAT-1', 'chat'], ['/e/env-a/inbox#act-5', 'inbox'], ['/e/env-a/inbox#app-q1', 'inbox'], ['/e/env-a/inbox#oba-7', 'inbox'],
  ['/e/env-a/m/concierge-mail/mail', 'app'], ['/e/env-a/folder/schedule', 'folder'], ['/e/env-a/folder/watchers', 'folder'], ['/e/env-a/folder/system', 'folder'],
  ['/e/env-a/settings?open=system', 'settings'], ['/e/env-a/settings', 'settings'], ['/e/env-a', 'desk'],
];
ok('push urls are routes of the shell', routes.every(([u, v]) => { const i = u.indexOf('#'); const h = i < 0 ? u : u.slice(0, i); const q = h.indexOf('?'); return placeOf(q < 0 ? h : h.slice(0, q), q < 0 ? '' : h.slice(q), E).view === v; }));
ok('family url: the desk with ?family=1', placeOf('/e/env-a', '?family=1', E).view === 'desk');

if (fail) throw new Error(`pushOpen selftest: ${fail} failed`);
console.log('ALL OK');
