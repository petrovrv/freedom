// SPDX-License-Identifier: AGPL-3.0-or-later
// F16b-3: self-check of the https mirror of object addresses (run: npm test, or node src/objMirror.selftest.ts).
import { addrFromHash, linkText, mirrorHash, mirrorUrl, rememberMirrorHash, takeMirrorHash } from './objMirror.ts';
import { normalizeAddr } from './objAddr.ts';

declare const process: { exitCode?: number };
const failures: string[] = [];
const assert = {
  ok: (v: unknown, what: string) => { if (!v) failures.push(what); },
  equal: (a: unknown, b: unknown, what = 'equal') => { if (a !== b) failures.push(`${what}: ${String(a)} != ${String(b)}`); },
};

const chat = 'aiwb://owner/co/chat/CHAT-20261129170551-YQB7';
assert.equal(mirrorHash(chat), 'owner/co/chat/CHAT-20261129170551-YQB7', 'plain ids are not touched');
assert.equal(mirrorUrl('https://co.example.org', chat), 'https://co.example.org/o/#owner/co/chat/CHAT-20261129170551-YQB7', 'mirror url');
assert.equal(mirrorUrl('https://co.example.org/', chat), 'https://co.example.org/o/#owner/co/chat/CHAT-20261129170551-YQB7', 'origin slash');
assert.equal(linkText('https://co.example.org', chat), 'https://co.example.org/o/#owner/co/chat/CHAT-20261129170551-YQB7\n' + chat, 'two lines: mirror first, address second');

const cases = [
  chat,
  'aiwb://owner/co/chat/CHAT-1/msg/26',
  'aiwb://kid/co/project/P%2F1',
  'aiwb://owner/mail/thread/abc123%40example.org',
  'aiwb://owner/mail/thread/a%23b', // a '#' inside an id
  'aiwb://owner/mail/thread/a%2523b', // the text "%23" inside an id
  'aiwb://owner/mail/thread/50%25',
  'aiwb://owner/co/chat/CHAT-1#p3',
  'aiwb://owner/co/chat/CHAT-1@v2#p3',
  'aiwb://owner/co/chat/CHAT-1#q%3D%23tag',
  'aiwb://owner/mail/thread/a%23b#frag%2523x',
  'aiwb://owner/cal/event/%D0%BF%D1%80%D0%B8%D0%B2%D0%B5%D1%82',
  'aiwb://owner/mail/thread/x%3Ay%20z',
];
for (const a of cases) {
  const h = mirrorHash(a);
  assert.equal(addrFromHash(h), normalizeAddr(a), 'round trip ' + a);
  assert.equal(addrFromHash('#' + h), normalizeAddr(a), 'round trip with # ' + a);
}
assert.equal(mirrorHash('aiwb://owner/co/chat/CHAT-1#p3'), 'owner/co/chat/CHAT-1%23p3', 'fragment separator is %23');
assert.equal(mirrorHash('aiwb://owner/mail/thread/a%23b'), 'owner/mail/thread/a%2523b', '# of a segment is told from the separator');
assert.equal(mirrorHash('aiwb://owner/mail/thread/a%23b#p3'), 'owner/mail/thread/a%2523b%23p3', 'both');
assert.equal(mirrorHash('aiwb://owner/mail/thread/abc%40x'), 'owner/mail/thread/abc%40x', 'other escapes stay');
assert.equal(addrFromHash('owner/co/chat/CHAT-1%23p3'), 'aiwb://owner/co/chat/CHAT-1#p3', 'hash to address');
assert.equal(addrFromHash('owner/co/chat/chat%2f1'), 'aiwb://owner/co/chat/chat%2F1', 'hex case normalized');

for (const bad of ['', '#', 'owner', 'owner/co', 'owner/co/chat', 'owner/co/chat/', 'owner/co/chat/x/msg', 'owner/co/chat/x%', 'owner/co/chat/x%zz', 'owner/co/chat/x%23a%23b', '/co/chat/x', 'owner/co/chat/%FF', 'x'.repeat(7000)]) {
  assert.equal(addrFromHash(bad), null, 'refused: ' + bad.slice(0, 30));
}

// pending hash over the sign-in redirect
const mem = new Map<string, string>();
const store = { setItem: (k: string, v: string) => { mem.set(k, v); }, getItem: (k: string) => mem.get(k) ?? null, removeItem: (k: string) => { mem.delete(k); } };
rememberMirrorHash('/e/owner', '#owner/co/chat/x', store);
assert.equal(takeMirrorHash(store), null, 'only /o/ is remembered');
rememberMirrorHash('/o/', '', store);
assert.equal(takeMirrorHash(store), null, 'empty hash not remembered');
rememberMirrorHash('/o/', '#owner/co/chat/x', store);
assert.equal(takeMirrorHash(store), '#owner/co/chat/x', 'remembered');
assert.equal(takeMirrorHash(store), null, 'taken once');
rememberMirrorHash('/o', '#owner/co/chat/y', store);
assert.equal(takeMirrorHash(store), '#owner/co/chat/y', '/o without slash');



// Runtime installation identity comes from the authenticated members response.
import { setSelfInstallation } from './objAddr.ts';
setSelfInstallation('home.example');
assert.equal(addrFromHash('owner@HOME.example/co/chat/C'), 'aiwb://owner/co/chat/C');
assert.equal(addrFromHash('owner@OTHER.example/co/chat/C'), 'aiwb://owner@other.example/co/chat/C');
setSelfInstallation(undefined);
assert.equal(addrFromHash('owner@home.example/co/chat/C'), 'aiwb://owner@home.example/co/chat/C');

if (failures.length) { console.error('objMirror selftest FAILED:\n' + failures.join('\n')); process.exitCode = 1; }
else console.log('objMirror selftest ok');
