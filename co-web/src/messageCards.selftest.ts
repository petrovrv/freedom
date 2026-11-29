// SPDX-License-Identifier: AGPL-3.0-or-later
// CO Web 0.138.0: self-check of message-card markers (run: npm test, or node src/messageCards.selftest.ts).
import { MAX_CARDS, addrCardFields, cardPage, cardsCheckKey, cardsLive, extractCards, isAddrCard } from './messageCards.ts';
import type { ModuleInfo } from './extBridge.ts';
import type { ObjCardData } from './objChip.ts';

declare const process: { exitCode?: number };
const failures: string[] = [];
const assert = {
  ok: (v: unknown, what: string) => { if (!v) failures.push(what); },
  equal: (a: unknown, b: unknown, what = 'equal') => { if (a !== b) failures.push(what + ': ' + String(a)); },
};

const one = extractCards('Draft is ready.\n\n[[card concierge-mail/draft id=r-123_X]]\n\nChange the tone if needed.');
assert.equal(one.cards.length, 1, 'one card');
assert.equal(JSON.stringify(one.cards[0]), JSON.stringify({ module: 'concierge-mail', card: 'draft', id: 'r-123_X' }), 'card ref');
assert.equal(one.text, 'Draft is ready.\n\nChange the tone if needed.', 'marker cut');

const code = extractCards('```\n[[card concierge-mail/draft id=a]]\n```\nand `[[card concierge-mail/draft id=b]]`');
assert.equal(code.cards.length, 0, 'no card in code');
assert.ok(code.text.includes('id=a') && code.text.includes('id=b'), 'code kept');

const inline = extractCards('See [[card concierge-mail/draft id=a]] here');
const M = '[[card concierge-mail/draft id=a]]';
for (const [name, t] of [
  ['tilde fence', `~~~

${M}

~~~`], ['long backtick fence', `\`\`\`\`
\`\`\`

${M}

\`\`\`\`
`],
  ['unclosed fence', `\`\`\`js

${M}
`], ['indented code', `text

    ${M}
`], ['tab indent', `	${M}`],
  ['quote', `> ${M}`], ['list item', `- ${M}`], ['paragraph line', `before
${M}
after`],
  ['html comment', `<!--

${M}

-->`], ['loose list continuation', `- item

  ${M}

- next`],
  ['table cell', `| a |
|---|
| ${M} |`], ['emphasis around', `*${M}*`],
  ['multi-line code span', `a \`b
${M}
c\` d`], ['raw html pre', `<pre>

${M}

</pre>`], ['raw script', `<script>

${M}
`],
] as const) assert.equal(extractCards(t).cards.length, 0, 'no card in ' + name);
assert.equal(extractCards(`\`\`\`
code
\`\`\`

${M}`).cards.length, 1, 'card after a closed fence');
assert.equal(extractCards(`~~~
\`\`\`
~~~

${M}`).cards.length, 1, 'other fence char does not close');
assert.equal(extractCards(`<pre>x</pre>

${M}`).cards.length, 1, 'one-line raw html closes itself');
assert.equal(inline.cards.length, 0, 'only a line of its own is a card');

const bad = extractCards('[[card concierge-mail/draft id=a/../b]]\n[[card Concierge/draft id=a]]\n[[card concierge-mail/draft id=a b]]');
assert.equal(bad.cards.length, 0, 'bad ids refused');

const many = extractCards(Array.from({ length: MAX_CARDS + 2 }, (_, i) => `[[card m1/draft id=x${i}]]`).join('\n\n') + '\n\n[[card m1/draft id=x0]]');
assert.equal(many.cards.length, MAX_CARDS, 'at most MAX_CARDS');
assert.ok(many.text.includes(`id=x${MAX_CARDS}`), 'over the limit stays as text');
assert.ok(!/id=x0\b/.test(many.text), 'duplicate cut once shown');

const plain = 'No cards here.\n\n\n\nKept as is.';
assert.equal(extractCards(plain).text, plain, 'text without cards untouched');
const rawKept = extractCards('# T\n\n- a\n- b\n\n' + M + '\n\n```js\nx\n```');
assert.equal(rawKept.text, '# T\n\n- a\n- b\n\n```js\nx\n```', 'raw text of other blocks kept');

const mod = (id: string, enabled: boolean, ui: { slot: string; id: string }[]) =>
  ({ id, enabled, ui: ui.map((u) => ({ ...u, entry: 'ui/x.html', title: 'X' })) }) as unknown as ModuleInfo;
const mods = [mod('concierge-mail', true, [{ slot: 'ui.messageCard', id: 'draft' }, { slot: 'ui.page', id: 'mail' }]),
  mod('other', false, [{ slot: 'ui.messageCard', id: 'draft' }])];
assert.ok(cardPage(mods, { module: 'concierge-mail', card: 'draft', id: 'a' }), 'declared card found');
assert.equal(cardPage(mods, { module: 'concierge-mail', card: 'mail', id: 'a' }), null, 'a page that is no card');
assert.equal(cardPage(mods, { module: 'other', card: 'draft', id: 'a' }), null, 'disabled module');
assert.equal(cardPage(mods, { module: 'missing', card: 'draft', id: 'a' }), null, 'unknown module');

const base = { readOnly: false, shared: false, family: false, draft: false, child: false, checked: 'p/c', key: 'p/c' };
assert.ok(cardsLive(base), 'own chat, sharing checked');
assert.ok(!cardsLive({ ...base, checked: null }), 'sharing not checked yet / failed');
assert.ok(!cardsLive({ ...base, checked: 'p/other' }), 'stale check of another chat');
for (const k of ['readOnly', 'shared', 'family', 'draft', 'child'] as const) assert.ok(!cardsLive({ ...base, [k]: true }), k);
assert.ok(!cardsLive({ ...base, shareRole: 'editor' }), 'a project shared to me');
const none = { shares: [], projectShares: [] };
assert.equal(cardsCheckKey({ ...none, restricted: false }, undefined, 'e/p/c'), 'e/p/c', 'explicitly not restricted');
assert.equal(cardsCheckKey({ ...none, restricted: true }, undefined, 'e/p/c'), null, 'restricted (shared ancestor or job)');
assert.equal(cardsCheckKey(none, undefined, 'e/p/c'), null, 'older server without restricted: fail closed');
assert.equal(cardsCheckKey({ shares: [{}], projectShares: [], restricted: false }, undefined, 'e/p/c'), null, 'direct share');
assert.equal(cardsCheckKey({ shares: [], projectShares: [{}], restricted: false }, undefined, 'e/p/c'), null, 'project share');
assert.equal(cardsCheckKey({ ...none, restricted: false }, 'viewer', 'e/p/c'), null, 'project shared to me');

// F16b-3: [[card aiwb://…]] - the common card of an address
const AC = '[[card aiwb://owner/co/chat/CHAT-1]]';
const ac = extractCards(`Look:\n\n${AC}\n\nand the old form\n\n${M}`);
assert.equal(ac.cards.length, 2, 'address card and module card together');
assert.equal(JSON.stringify(ac.cards[0]), JSON.stringify({ addr: 'aiwb://owner/co/chat/CHAT-1' }), 'address card ref (normalized)');
assert.equal(JSON.stringify(ac.cards[1]), JSON.stringify({ module: 'concierge-mail', card: 'draft', id: 'a' }), 'old form unchanged');
assert.ok(!ac.text.includes('[[card'), 'both markers cut');
assert.equal(extractCards(`${AC}\n\n[[card aiwb://owner/co/chat/%43HAT-1]]`).cards.length, 1, 'same address written two ways: one card');
for (const [name, t] of [['broken address', '[[card aiwb://owner]]'], ['space in address', '[[card aiwb://owner/co/chat/a b]]'], ['inline', `see ${AC} here`],
  ['code', `\`\`\`\n${AC}\n\`\`\``], ['list', `- ${AC}`], ['quote', `> ${AC}`], ['not aiwb', '[[card https://example.org/x]]'],
] as const) assert.equal(extractCards(t).cards.length, 0, 'no address card in ' + name);
assert.equal(extractCards('[[card aiwb://owner]]').text, '[[card aiwb://owner]]', 'broken address stays text');
assert.equal(extractCards(Array.from({ length: MAX_CARDS + 1 }, (_, i) => `[[card aiwb://owner/co/chat/C${i}]]`).join('\n\n')).cards.length, MAX_CARDS, 'limit applies to address cards too');
assert.ok(isAddrCard({ addr: 'x' }) && !isAddrCard({ module: 'a', card: 'b', id: 'c' }), 'isAddrCard');

const full: ObjCardData = { addr: 'aiwb://owner/co/chat/CHAT-1', kind: 'chat', fn: 'Title', status: 'live', level: 4, note: 'CO chat',
  abstract: [{ text: 'Summary', state: 'proposed', stale: true, tainted: true }] };
const f4 = addrCardFields(full)!;
assert.ok(f4.icon === '💬' && f4.kind === 'chat' && f4.fn === 'Title', 'kind, fn, icon');
assert.equal(f4.note, 'CO chat', 'note at 4');
assert.equal(f4.abstract?.text, 'Summary', 'abstract at 4');
assert.equal(f4.abstract?.marks.join(','), 'proposed,stale,tainted', 'abstract marks');
const f3 = addrCardFields({ ...full, level: 3 })!;
assert.ok(f3.note === 'CO chat' && !f3.abstract, 'level 3: note, no abstract');
const f1 = addrCardFields({ ...full, level: 1, status: 'closed' })!;
assert.ok(f1.fn === 'Title' && f1.icon === '🔒' && !f1.note && !f1.abstract && !!f1.state, 'level 1: plate only, closed door');
const f2 = addrCardFields({ ...full, level: 2, note: 'x' })!;
assert.ok(!f2.note && !f2.abstract, 'level 2: no note');
const fs = addrCardFields({ ...full, level: 1, status: 'tombstone', died: '2026-11-01T10:00:00Z', reason: 'deleted' })!;
assert.ok(fs.icon === '🪦' && fs.state === 'Deleted 2026-11-01 (deleted)', 'stone line');
assert.equal(addrCardFields(null), null, 'level 0 / missing: nothing');
assert.equal(addrCardFields({ ...full, level: 0 }), null, 'level 0 card is nothing');

if (failures.length) { console.error('messageCards selftest FAILED:\n' + failures.join('\n')); process.exitCode = 1; }
else console.log('messageCards selftest ok');
