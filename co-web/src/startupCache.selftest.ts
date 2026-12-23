// SPDX-License-Identifier: AGPL-3.0-or-later
// vNEXT: self-check of the cached startup snapshot (run: npm test, or node src/startupCache.selftest.ts).
import { clearStartup, clearStartupExcept, readStartup, sameAccount, savedSession, startupKey, writeStartup, type StartupSnapshot } from './startupCache.ts';

declare const process: { exitCode?: number };
const failures: string[] = [];
const ok = (what: string, v: unknown) => { if (!v) failures.push(what); };

class Mem {
  m = new Map<string, string>();
  get length() { return this.m.size; }
  key(i: number) { return [...this.m.keys()][i] ?? null; }
  getItem(k: string) { return this.m.get(k) ?? null; }
  setItem(k: string, v: string) { this.m.set(k, v); }
  removeItem(k: string) { this.m.delete(k); }
  clear() { this.m.clear(); }
}

const acct = 'a@example.org';
const snap = {
  root: { id: 'r1', acct },
  hosts: null,
  projects: [{ projectId: 'P1', folderId: 'f1' }],
  chats: [{ projectId: 'P1', chatId: 'C1', folderId: 'f2' }],
  chatsPid: 'P1',
} as unknown as StartupSnapshot;

const s = new Mem();
writeStartup(s, acct, 'env1', snap);
const back = readStartup(s, acct, 'env1');
ok('round trip', back && back.projects?.[0].projectId === 'P1' && back.chats?.[0].chatId === 'C1');
ok('other env: none', readStartup(s, acct, 'env2') === null);
ok('other account: none', readStartup(s, 'b@example.org', 'env1') === null);
ok('older than 7 days: none', readStartup(s, acct, 'env1', Date.now() + 8 * 86400_000) === null);
ok('from the future: none', readStartup(s, acct, 'env1', Date.now() - 60_000) === null);

// a root of another account or chats of another project are not trusted
const bad = new Mem();
writeStartup(bad, acct, 'env1', { ...snap, root: { id: 'r1', acct: 'x@example.org' } } as unknown as StartupSnapshot);
ok('foreign root: none', readStartup(bad, acct, 'env1') === null);
writeStartup(bad, acct, 'env1', { ...snap, chatsPid: 'P2' });
ok('chats of another project: none', readStartup(bad, acct, 'env1') === null);
bad.setItem(startupKey(acct, 'env1'), '{broken');
ok('broken JSON: none', readStartup(bad, acct, 'env1') === null);

// nothing is written without lists
const empty = new Mem();
writeStartup(empty, acct, 'env1', { ...snap, chats: null });
const desk = readStartup(empty, acct, 'env1');
ok('desk without a project: the project list is kept, with no chats', desk && desk.projects?.length === 1 && desk.chats?.length === 0 && desk.chatsPid === null);
empty.clear();
writeStartup(empty, acct, 'env1', { ...snap, projects: null });
ok('no project list: not written', empty.length === 0);
writeStartup(empty, '', 'env1', snap);
ok('no account: not written', empty.length === 0);

// sign-out clears only the snapshots
s.setItem('other.key', '1');
writeStartup(s, acct, 'env2', snap);
clearStartup(s as unknown as Storage);
ok('cleared snapshots', readStartup(s, acct, 'env1') === null && readStartup(s, acct, 'env2') === null);
ok('kept other keys', s.getItem('other.key') === '1');

// another person signs in on this device: the previous account's snapshots go, the new one's stay
const two = new Mem();
writeStartup(two, acct, 'env1', snap);
writeStartup(two, 'b@example.org', 'env1', { ...snap, root: null });
writeStartup(two, 'a@example.org.evil', 'env1', { ...snap, root: null });
clearStartupExcept(two as unknown as Storage, 'b@example.org');
ok('other accounts cleared', readStartup(two, acct, 'env1') === null && readStartup(two, 'a@example.org.evil', 'env1') === null);
ok('own account kept', readStartup(two, 'b@example.org', 'env1') !== null);

// the kept access token is reused only while it lives more than 5 minutes, for an allowed account
const allow = { [acct]: { env: 'env1', owner: true } };
const now = 1_000_000_000;
const kept = (expiresAt: unknown, token: unknown = 'tok', email = acct, homeEnv = 'env1') =>
  JSON.stringify({ token, auth: { status: 'signed_in', email, homeEnv, owner: false, expiresAt } });
const live = savedSession(kept(now + 600_000), allow, now);
ok('live token reused', live && live !== 'foreign' && live.token === 'tok' && live.auth.owner === true);
const near = savedSession(kept(now + 299_000), allow, now);
ok('token near expiry: account kept, token dropped', near && near !== 'foreign' && near.token === null && near.auth.email === acct);
const nan = savedSession(kept('soon'), allow, now);
ok('bad expiry: token dropped', nan && nan !== 'foreign' && nan.token === null);
ok('empty token: dropped', (savedSession(kept(now + 600_000, ''), allow, now) as { token: unknown }).token === null);
ok('removed account: foreign', savedSession(kept(now + 600_000, 'tok', 'b@example.org'), allow, now) === 'foreign');
ok('moved to another env: foreign', savedSession(kept(now + 600_000, 'tok', acct, 'env2'), allow, now) === 'foreign');
ok('CO Desktop: nothing is reused (its account is asked from the desktop)', savedSession(kept(now + 600_000), allow, now, true) === null);
ok('browser: reused', savedSession(kept(now + 600_000), allow, now, false) !== null);
ok('same account (case ignored)', sameAccount(acct, 'A@Example.org') && !sameAccount(acct, 'b@example.org') && !sameAccount(acct, undefined));
ok('nothing kept: null', savedSession(null, allow, now) === null);
ok('broken JSON: foreign', savedSession('{x', allow, now) === 'foreign');

// the service worker: the cached shell only for SPA routes; a chunk is kept only when it is a real file
// node module through a variable specifier: the app's tsconfig has no node types
const fsName = 'node:fs';
const { readFileSync } = await import(fsName) as { readFileSync: (u: URL, enc: string) => string };
const sw = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
const spaLine = sw.split('\n').find((l) => l.includes('const spa =')) || '';
ok('sw: shell cache only for SPA routes', spaLine.includes("startsWith('/e/')") && spaLine.includes("startsWith('/x/')") && sw.includes("e.request.mode === 'navigate' && spa"));
ok('sw: /agent/ is not an SPA route', !spaLine.includes('agent') && !spaLine.includes('.php'));
ok('sw: assets cached only when ok and not html', sw.includes("if (r.ok && !(r.headers.get('content-type') || '').includes('text/html'))"));

if (failures.length) { console.error('startupCache selftest FAILED:\n  ' + failures.join('\n  ')); process.exitCode = 1; }
else console.log('startupCache selftest: all passed');

// vNEXT: writing back an unchanged restored snapshot keeps its age
const aged = new Mem();
writeStartup(aged, acct, 'env1', snap);
const t0 = JSON.parse(aged.getItem(startupKey(acct, 'env1'))!).at as number;
const restored = readStartup(aged, acct, 'env1', t0 + 3 * 86400_000)!;
for (const o of [...restored.projects!, ...restored.chats!]) (o as { cacheAt?: number }).cacheAt = t0;
writeStartup(aged, acct, 'env1', restored);
ok('restored snapshot keeps its age', JSON.parse(aged.getItem(startupKey(acct, 'env1'))!).at === t0);
