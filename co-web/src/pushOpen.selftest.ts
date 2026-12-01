// SPDX-License-Identifier: AGPL-3.0-or-later
// node src/pushOpen.selftest.ts - 10f: what a tap on a push does. The path checks of the service worker (public/push-open.js)
// and of the page (pushOpen.ts) agree, a pending record is fresh for a minute only, and every url a push of the core
// carries is a route of the shell (placeOf) - a chat, a card of Waiting, a page of a module, a service folder, Settings.
import { cancelUntil, clearPending, envOfPath, freshPath, fromMessage, decideIntent, intentVerdict, markHandled, markSeen, peekPending, readDiag, safePath, seenIds, toIntent, usableIntent, clearUrlIntent, loadUrlIntent, saveUrlIntent, storePending, stripPushParams, urlIntent, type Intent, type Store } from './pushOpen.ts';
import { placeOf } from './recent.ts';

// the worker's script (public/push-open.js) is a plain script: loaded here it puts coPushOpen on the global object
const script = '../public/push-open.js';
await import(script);
const sw = (globalThis as unknown as { coPushOpen: {
  safePath: (p: unknown) => string; pathOf: (u: unknown, o: string) => string; makeRecord: (p: string, t: number, env?: string, id?: string) => { id: string; path: string; t: number; env: string };
  freshPath: (r: unknown, t: number) => string; TTL_MS: number; DIAG_KEY: string; KEY_PREFIX: string; keyOf: (id: string) => string; entryPath: (id: string, rec?: { path: string; t: number; env: string } | null) => string;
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
ok('record: fresh for 90 s, in the worker and in the page', freshPath(rec, now + 1000) === rec.path && sw.freshPath(rec, now + 1000) === rec.path
  && freshPath(rec, now + sw.TTL_MS + 1) === '' && sw.freshPath(rec, now + sw.TTL_MS + 1) === '');
ok('K7b: the worker record lives 90 s and has a diagnostics key next to it', sw.TTL_MS === 90_000 && freshPath(rec, now + 89_000) === rec.path && sw.DIAG_KEY === '/__co_open_diag' && sw.DIAG_KEY.startsWith(sw.KEY_PREFIX) === false);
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

// K7b rounds 1-2: an intent has an id, the time of the tap and the environment of the push; it is read without being deleted
const memStore = (): Store => { const m = new Map<string, string>(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, v); } }; };
let st = memStore();
const mk = (path: string, t: number, env = 'env-a', id = 'id-1') => sw.makeRecord(path, t, env, id);
const fresh = mk('/e/env-a/p/P1/c/CHAT-1', now);
ok('envOfPath: the environment of a shell path, none for module pages', envOfPath('/e/env-a/p/P1/c/C1') === 'env-a' && envOfPath('/e/env-a?family=1') === 'env-a' && envOfPath('/x/mod/page') === '' && envOfPath('/') === '');
ok('record: id, path, time of the tap and environment; every record has its own id', fresh.id === 'id-1' && fresh.env === 'env-a' && sw.makeRecord('/a', now, 'env-a').id !== sw.makeRecord('/a', now, 'env-a').id);
ok('toIntent: a record without an id or time is nothing; no env is a legacy intent (env "")',
  toIntent(fresh)?.id === 'id-1' && toIntent({ path: '/a', t: now, env: 'env-a' }) === null && toIntent({ id: 'x', path: '/a', t: now })?.env === ''
  && toIntent({ id: 'x/../y', path: '/a', t: now, env: 'env-a' }) === null && toIntent({ id: 'x', path: '//evil', t: now, env: 'env-a' }) === null && toIntent(null) === null);
ok('usableIntent: fresh and sent for the signed-in environment', usableIntent(toIntent(fresh), now + 5000, 'env-a', st) === fresh.path);
ok('usableIntent: expired 90 s after the tap (a delayed sign-in or a late message does not follow an old push)', usableIntent(toIntent(fresh), now + 91_000, 'env-a', st) === '');
ok('usableIntent: the push of another account is dropped, also a module page /x/... (the environment is not in the url)',
  usableIntent(toIntent(fresh), now + 1000, 'env-b', st) === '' && usableIntent(toIntent(mk('/x/mod/page?a=1', now, 'env-a')), now + 1000, 'env-b', st) === ''
  && usableIntent(toIntent(mk('/x/mod/page?a=1', now, 'env-a')), now + 1000, 'env-a', st) === '/x/mod/page?a=1');
ok('usableIntent: a path that names another environment than the push is refused', usableIntent(toIntent(mk('/e/env-b/inbox', now, 'env-a')), now, 'env-a', st) === '');
ok('usableIntent: not while signed out', usableIntent(toIntent(fresh), now, '', st) === '');
markSeen('id-1', st);
ok('usableIntent: an applied id is not applied again (a late message after the record)', usableIntent(toIntent(fresh), now + 1000, 'env-a', st) === '' && seenIds(st).join() === 'id-1');
st = memStore();
for (let k = 0; k < 30; k++) markSeen('n' + k, st);
ok('seen list is small: the last 20 ids', seenIds(st).length === 20 && seenIds(st)[19] === 'n29' && seenIds(st)[0] === 'n10');
st = memStore();
cancelUntil(now + 2000, st);
ok('cancel: taps made before the cancelling navigation / sign-out are dead, a newer tap lives',
  usableIntent(toIntent(fresh), now + 3000, 'env-a', st) === '' && usableIntent(toIntent(mk('/e/env-a/inbox', now + 5000, 'env-a', 'id-2')), now + 6000, 'env-a', st) === '/e/env-a/inbox');

// K7b round 3: legacy pushes (made before the environment travelled with them): /e/<env>/ of the signed-in environment only, never /x/...
st = memStore();
const leg = (path: string, id = 'old-1') => toIntent({ id, path, t: now });
ok('legacy intent: a chat of the signed-in environment is accepted, of another one, a module page and "/" are not',
  intentVerdict(leg('/e/env-a/p/P1/c/C1') as never, now + 1000, 'env-a', st) === 'ok' && intentVerdict(leg('/e/env-b/p/P1/c/C1') as never, now + 1000, 'env-a', st) === 'env'
  && intentVerdict(leg('/x/mod/page?a=1') as never, now + 1000, 'env-a', st) === 'env' && intentVerdict(leg('/') as never, now + 1000, 'env-a', st) === 'env');
ok('legacy intent: expired after 90 s from its own time, not renewed', intentVerdict(leg('/e/env-a/inbox') as never, now + 91_000, 'env-a', st) === 'stale');
ok('verdicts: environment mismatch is "env" (not acknowledged), stale / cancelled / seen are decisions of the page itself',
  intentVerdict(toIntent(fresh) as never, now, 'env-b', st) === 'env' && intentVerdict(toIntent(fresh) as never, now + 91_000, 'env-a', st) === 'stale');
// a message of an old worker: no id, no time
const recent = new Map<string, Intent>();
const m1 = fromMessage({ type: 'co-open', path: '/e/env-a/p/P1/c/C1' }, 1000, recent);
const m2 = fromMessage({ type: 'co-open', path: '/e/env-a/p/P1/c/C1' }, 4000, recent);
const m3 = fromMessage({ type: 'co-open', path: '/e/env-a/p/P1/c/C1' }, 20_000, recent);
ok('old worker message: a legacy intent at the time of receipt; a repeat within 10 s is the same intent (same id and time), later it is a new tap',
  !!m1 && m1.env === '' && m1.t === 1000 && !!m2 && m2.id === m1.id && m2.t === 1000 && !!m3 && m3.id !== m1.id && m3.t === 20_000);
st = memStore();
markHandled(m1 as Intent, st);
ok('legacy repeat after the first was handled: not applied again (seen), and a later tap of the same chat still is',
  intentVerdict(m2 as Intent, 4000, 'env-a', st) !== 'ok' && intentVerdict(m3 as Intent, 20_500, 'env-a', st) === 'ok');
ok('old worker message: no path or a bad path is nothing; a message with an id but no time is malformed',
  fromMessage({ type: 'co-open' }, 1, new Map()) === null && fromMessage({ path: '//evil' }, 1, new Map()) === null && fromMessage({ id: 'x', path: '/a' }, 1, new Map()) === null);
ok('message of the new worker keeps the tap time and environment', fromMessage({ id: 'id-1', path: fresh.path, t: now, env: 'env-a' }, now + 50_000, new Map())?.t === now);
ok('the neutral entry carries only the intent id, never the destination', sw.entryPath('id-1') === '/?push=id-1' && !sw.entryPath('id-1').includes('/e/'));

// a Cache storage in memory with one key per intent (keys() lists them)
const store = new Map<string, string>();
const reqOf = (k: string) => ({ url: 'https://co.example.org' + k });
(globalThis as unknown as { caches: unknown }).caches = { open: async () => ({
  match: async (k: string | { url: string }) => { const key = typeof k === 'string' ? k : new URL(k.url).pathname; return store.has(key) ? { json: async () => JSON.parse(store.get(key) as string) } : undefined; },
  delete: async (k: string | { url: string }) => store.delete(typeof k === 'string' ? k : new URL(k.url).pathname),
  keys: async () => [...store.keys()].map(reqOf),
  put: async (k: string, r: Response) => { store.set(k, await r.text()); },
}) };
const put = (r: { id: string }) => store.set(sw.keyOf(r.id), JSON.stringify(r));
put(mk(fresh.path, Date.now()));
const p1 = await peekPending(); const p2 = await peekPending();
ok('peekPending: reads without deleting (twice the same, as after an OAuth return)', !!p1 && p1.path === fresh.path && p1.id === 'id-1' && !!p2 && store.has(sw.keyOf('id-1')));
put(mk('/e/env-a/inbox', Date.now() + 5, 'env-a', 'id-2'));
ok('peekPending: two taps, the newest unexpired one', (await peekPending())?.id === 'id-2');
await clearPending('id-1');
ok('clearPending(id): only its own key; the other tap stays (a handled tap never erases a newer one)', !store.has(sw.keyOf('id-1')) && store.has(sw.keyOf('id-2')));
put(mk('/e/env-a/x', Date.now() - 200_000, 'env-a', 'id-old'));
ok('peekPending: a stale record is deleted by its own key, a newer one is untouched', (await peekPending())?.id === 'id-2' && !store.has(sw.keyOf('id-old')) && store.has(sw.keyOf('id-2')));
store.set('/__co_open', JSON.stringify({ path: fresh.path, t: Date.now() }));
await peekPending();
ok('peekPending: the single key of the old versions is ignored and deleted', !store.has('/__co_open'));
put(mk('/e/env-a/y', Date.now(), 'env-a', 'id-3'));
await clearPending(null);
ok('clearPending(null): every record', ![...store.keys()].some((k) => k.startsWith(sw.KEY_PREFIX)));
// A then B: after B is handled A must never replay (watermark), and A's key is deleted by its own key
const wm = memStore();
put(mk('/e/env-a/p/P1/c/A', Date.now() - 2000, 'env-a', 'ia')); put(mk('/e/env-a/p/P1/c/B', Date.now() - 1000, 'env-a', 'ib'));
const nb = await peekPending(Date.now(), wm);
ok('A then B: the newest (B) is selected first', nb?.id === 'ib');
markHandled(nb as Intent, wm); await clearPending('ib');
ok('A then B: after B is handled and cleared, A does not come back; its key is deleted', (await peekPending(Date.now(), wm)) === null && !store.has(sw.keyOf('ia')));
ok('A then B: A is not applicable even if read directly', intentVerdict(toIntent(mk('/e/env-a/p/P1/c/A', Date.now() - 2000, 'env-a', 'ia')) as Intent, Date.now(), 'env-a', wm) === 'cancelled');
put(mk('/e/env-a/p/P1/c/C', Date.now() + 10, 'env-a', 'ic'));
ok('a newer tap after the watermark is selected', (await peekPending(Date.now(), wm))?.id === 'ic');
await clearPending(null);
store.set(sw.keyOf('bad'), '{not json');
ok('peekPending: an unreadable record is none and is deleted', (await peekPending()) === null && !store.has(sw.keyOf('bad')));
store.set('/__co_open_diag', JSON.stringify({ branch: 'focus:message-ok', t: Date.now(), path: '/e/env-a/x' }));
const dg = await readDiag() as { branch: string; path?: string };
ok('readDiag: branch and time only', dg.branch === 'focus:message-ok' && dg.path === undefined);
store.set('/__co_open_diag', JSON.stringify({ branch: 'x', t: Date.now() - 200_000 }));
ok('readDiag: expired diagnostics are none and deleted', (await readDiag()) === null && !store.has('/__co_open_diag'));
store.set('/__co_open_diag', JSON.stringify({ branch: 'x', t: Date.now() }));
await clearPending(null, true);
ok('clearPending(null, true) (sign-out): diagnostics gone too', !store.has('/__co_open_diag'));

// K7b gate 1: the worker could not store its record: the entry carries the intent in its url
const ent = sw.entryPath('id-9', { path: '/e/env-a/p/P1/c/C1?x=1', t: now, env: 'env-a' });
ok('entry with a record is only the id; without one it carries path, environment and time', sw.entryPath('id-9', null) === '/?push=id-9' && ent.startsWith('/?push=id-9&to=') && ent.includes('&env=env-a&t=' + now));
const ui = urlIntent(new URL(ent, O).search);
ok('urlIntent: the intent comes back from the url exactly (id, path with query, environment, time of the tap)', ui?.id === 'id-9' && ui.path === '/e/env-a/p/P1/c/C1?x=1' && ui.env === 'env-a' && ui.t === now);
ok('urlIntent: no push, no destination, no time, a bad path or a bad id is nothing',
  urlIntent('?x=1') === null && urlIntent('?push=a&env=e&t=1') === null && urlIntent('?push=a&to=%2Fx') === null && urlIntent('?push=a&to=%2F%2Fevil&t=1') === null
  && urlIntent('?push=a%2Fb&to=%2Fx&t=1') === null && urlIntent('?push=a&to=%2Fx&t=abc') === null);
ok('url intent is judged like a record: environment, lifetime, watermark', (() => {
  const u = urlIntent(new URL(ent, O).search) as Intent; const rj = new Set<string>(); const s2 = memStore();
  return decideIntent(u, now + 1000, 'env-b', rj, s2).outcome === 'rejected' && decideIntent(u, now + 91_000, 'env-a', new Set(), s2).outcome === 'dropped'
    && decideIntent(u, now + 1000, 'env-a', new Set(), s2).outcome === 'applied' && (markHandled(u, s2), decideIntent(u, now + 1000, 'env-a', new Set(), s2).outcome === 'dropped');
})());
ok('stripPushParams: the intent parameters go, the others stay', stripPushParams('?push=a&to=%2Fx&env=e&t=1') === '' && stripPushParams('?push=a&w=1&t=2') === '?w=1');
store.clear();
await storePending(ui as Intent);
ok('storePending: a url intent becomes a record (survives a sign-in reload)', (await peekPending(now + 1000, memStore()))?.id === 'id-9');
store.clear();

// K7b gate 1: an intent rejected for the environment is not consumed (the worker waits for the record to disappear), judged once per id
const rjSet = new Set<string>(); const ds = memStore();
const foreign = toIntent(mk('/e/env-a/p/P1/c/C1', now, 'env-a', 'id-f')) as Intent;
const d1 = decideIntent(foreign, now + 1000, 'env-b', rjSet, ds);
const d2 = decideIntent(foreign, now + 2000, 'env-b', rjSet, ds);
ok('environment rejection: rejected, not consumed, repeats the same answer for that id', d1.outcome === 'rejected' && !d1.consume && d2.outcome === 'rejected' && !d2.consume && rjSet.has('id-f'));
ok('environment rejection leaves no mark: not seen, no watermark', seenIds(ds).length === 0 && usableIntent(foreign, now + 3000, 'env-a', ds) === foreign.path);
const dok = decideIntent(toIntent(mk('/e/env-a/inbox', now, 'env-a', 'id-ok')) as Intent, now + 1000, 'env-a', new Set(), memStore());
const dst = decideIntent(toIntent(mk('/e/env-a/inbox', now, 'env-a', 'id-st')) as Intent, now + 91_000, 'env-a', new Set(), memStore());
ok('applied and stale are consumed', dok.outcome === 'applied' && dok.consume && dst.outcome === 'dropped' && dst.consume);

// K7b gate 2: Cache storage unavailable and a sign-in (OAuth return to "/") in between: the url intent must not be lost
const urlI = urlIntent(new URL(sw.entryPath('id-u', { path: '/e/env-a/p/P1/c/C1', t: Date.now(), env: 'env-a' }), O).search) as Intent;
(globalThis as unknown as { caches: unknown }).caches = { open: async () => { throw new Error('Cache storage is not available'); } };
const ss = memStore();
ok('storePending: false when the Cache storage fails (the page then keeps the parameters in the address)', (await storePending(urlI)) === false);
ok('saveUrlIntent: the fallback in sessionStorage works', saveUrlIntent(urlI, ss) === true);
const back = loadUrlIntent(Date.now(), ss);
ok('after the OAuth return (a new page, no parameters in the address) the intent is taken from sessionStorage: same id, path, environment and time',
  back?.id === 'id-u' && back.path === urlI.path && back.env === 'env-a' && back.t === urlI.t && usableIntent(back, Date.now(), 'env-a', memStore()) === urlI.path);
clearUrlIntent('other', ss);
ok('clearUrlIntent: another id leaves it', loadUrlIntent(Date.now(), ss)?.id === 'id-u');
clearUrlIntent('id-u', ss);
ok('clearUrlIntent: applied / refused / expired - gone', loadUrlIntent(Date.now(), ss) === null);
saveUrlIntent(urlI, ss);
ok('loadUrlIntent: an expired one is none and is emptied', loadUrlIntent(urlI.t + 91_000, ss) === null && loadUrlIntent(urlI.t, ss) === null);
ok('saveUrlIntent: false when there is no sessionStorage or it throws', saveUrlIntent(urlI, null) === false && saveUrlIntent(urlI, { getItem: () => null, setItem: () => { throw new Error('quota'); } }) === false);

// 0.157.1: the tap that did nothing on a phone. /push-open.js was cached by the browser for 7 days, so a phone that had fetched an older
// copy ran the new sw.js on it: coPushOpen.entryPath was missing, notificationclick threw inside waitUntil and nothing opened.
// (1) the import is versioned by the build; (2) the handler survives a stale or broken library and still opens the target; (3) the worker
// reports its branch to the site (open_diag).
{
  // node modules through a variable specifier: the app's tsconfig has no node types
  const fsName = 'node:fs'; const vmName = 'node:vm';
  const { readFileSync } = await import(fsName) as { readFileSync: (u: URL, enc: string) => string };
  const vm = await import(vmName) as { createContext: (o: object) => object; runInContext: (src: string, ctx: object) => unknown };
  const swSrc = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
  const cfg = readFileSync(new URL('./config.ts', import.meta.url), 'utf8');
  const appV = /APP_VERSION = '([0-9.]+)'/.exec(cfg)?.[1];
  ok('sw.js: push-open.js is imported with ?v=<APP_VERSION> (a new build never runs on a cached older copy)', !!appV && swSrc.includes(`importScripts('/push-open.js?v=' + SW_VERSION)`) && swSrc.includes(`const SW_VERSION = '${appV}'`));
  const pushOpenSrc = readFileSync(new URL('../public/push-open.js', import.meta.url), 'utf8');
  const staleSrc = pushOpenSrc.replace(/entryPath: entryPath, /, '').replace(/keyOf: keyOf, /, '');   // the 0.154 copy had neither
  const run = async (libSrc: string, clients: unknown[], openFails = false) => {
    const opened: string[] = []; const fetched: string[] = []; const listeners: Record<string, (e: unknown) => void> = {};
    const store = new Map<string, unknown>();
    const sb: Record<string, unknown> = {
      location: { origin: O }, addEventListener: (n: string, f: (e: unknown) => void) => { listeners[n] = f; }, skipWaiting: () => undefined,
      clients: { matchAll: async () => clients, openWindow: async (u: string) => { opened.push(u); if (openFails) throw new Error('no activation'); return {}; }, claim: async () => undefined },
    };
    sb.self = sb;   // the worker's global scope is `self`: coPushOpen set on it is a global of the worker script
    const ctx = vm.createContext(Object.assign(sb, {
      URL, Response, console, setTimeout, clearTimeout, MessageChannel, Promise, JSON, Date, Math, encodeURIComponent, String, Object, Array, Error,
      caches: { open: async () => ({ put: async (k: string, v: unknown) => { store.set(String(k), v); }, match: async (k: string) => store.get(String(k)), keys: async () => [], delete: async () => true }), keys: async () => [] },
      fetch: async (u: string, o: { body: string }) => { fetched.push(u + ' ' + o.body); return { ok: true }; },
      importScripts: () => { vm.runInContext(libSrc, ctx); },
    }));
    vm.runInContext(swSrc.replace(/^importScripts\(.*$/m, 'importScripts();'), ctx);
    let done: Promise<unknown> = Promise.resolve();
    listeners.notificationclick({ notification: { close: () => undefined, data: { url: `${O}/e/env-a/p/P1/c/CHAT-9`, env: 'env-a' } }, waitUntil: (p: Promise<unknown>) => { done = p; } });
    await done;
    return { opened, fetched, store };
  };
  const good = await run(pushOpenSrc, []);
  ok('notificationclick, no window: openWindow with the neutral entry (?push=<id>), branch reported to the site', good.opened.length === 1 && /^https:\/\/co\.example\.org\/\?push=/.test(good.opened[0]) && !good.opened[0].includes('CHAT-9') && good.fetched.some((f) => f.startsWith('/agent/push.php') && f.includes('"op":"open_diag"') && f.includes('no-window:openWindow') && f.includes('"lib":"ok"') && !f.includes('CHAT-9')));
  const stale = await run(staleSrc, []);
  const rec = [...stale.store.entries()].find(([k]) => k.startsWith('/__co_open/') && !k.endsWith('diag'));
  ok('stale push-open.js, no window: not silent - only the NEUTRAL entry is opened (never the destination), the intent is kept as a record', stale.opened.length === 1 && /^https:\/\/co\.example\.org\/\?push=f[a-z0-9]+$/.test(stale.opened[0]) && !stale.opened[0].includes('CHAT-9') && !!rec && stale.opened[0].endsWith(rec[0].slice('/__co_open/'.length)));
  ok('...and the stale case reaches the site as branch error:TypeError, then fallback:open-entry', stale.fetched.some((f) => f.includes('error:TypeError') && f.includes('"lib":"stale"')) && stale.fetched.some((f) => f.includes('fallback:open-entry')));
  const calls: string[] = [];
  const win = { url: `${O}/e/env-a`, focused: true, visibilityState: 'visible', focus: async () => { calls.push('focus'); return win; }, navigate: async (u: string) => { calls.push('navigate ' + u); return win; }, postMessage: (m: { path?: string }) => { calls.push('post'); void m; } };
  const staleWin = await run(staleSrc, [win]);
  ok('stale push-open.js, a window: it is focused and gets the message, NOT navigated, no second window', calls.join() === 'focus,post' && staleWin.opened.length === 0 && staleWin.fetched.some((f) => f.includes('fallback:focus-record')));
  const bad = await run(pushOpenSrc, [], true);
  ok('openWindow that fails once is not repeated by the fallback (the activation may be spent)', bad.opened.length === 1 && bad.fetched.some((f) => f.includes('skipped-activated')));
  const noFocus = { ...win, focus: async () => { throw new Error('not allowed'); } };
  const nf = await run(pushOpenSrc, [noFocus]);
  const nfRec = [...nf.store.keys()].some((k) => k.startsWith('/__co_open/') && !k.endsWith('diag'));
  ok('focus that fails: no openWindow after it (no second window, activation may be spent), the record stays for the page', nf.opened.length === 0 && nfRec && nf.fetched.some((f) => f.includes('focus-failed:record-kept')));
}
const dv = decideIntent({ id: 'v1', path: '/e/env-a/p/P/c/C', t: Date.now(), env: 'env-a' }, Date.now(), 'env-b', new Set(), memStore());
ok('decideIntent: carries the verdict for the diagnostics (env mismatch = env, rejected)', dv.verdict === 'env' && dv.outcome === 'rejected');

if (fail) throw new Error(`pushOpen selftest: ${fail} failed`);
console.log('ALL OK');
