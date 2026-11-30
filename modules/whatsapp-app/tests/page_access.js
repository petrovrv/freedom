// SPDX-License-Identifier: AGPL-3.0-or-later
// node page_access.js <path to ui/app.js> -> one JSON line: does the page send any device op when it is not in an owner context?
// A tiny fake DOM and a fake coExt record every coExt.call; the real page script is evaluated against them.
const fs = require('fs');
const src = fs.readFileSync(process.argv[2], 'utf8');
const mk = () => ({ hidden: false, disabled: false, textContent: '', className: '', onclick: null, children: [], append(...a) { this.children.push(...a); }, setAttribute() {}, style: {} });

async function scenario(ownerCtx, answer, then) {
  const els = {};
  const calls = [];
  global.document = { hidden: false, getElementById: (id) => els[id] || (els[id] = mk()), querySelector: (s) => els[s] || (els[s] = mk()),
    createElement: () => mk(), createTextNode: (t) => ({ t }) };
  global.window = {};
  global.setInterval = () => 1; global.clearInterval = () => {}; global.setTimeout = () => 1; global.clearTimeout = () => {};
  global.confirm = () => true;
  global.coExt = { ready: Promise.resolve(ownerCtx), call: async (op) => { calls.push(op); return answer(op); }, req: async () => ({}), title() {}, on() {} };
  const flush = () => new Promise((r) => setImmediate(r));
  (0, eval)(src);
  await flush(); await flush();
  const out = { initial: calls.slice() };
  await then({ els, calls, flush, out });
  return out;
}
const click = async (els, flush, ...ids) => { for (const id of ids) { const e = els[id]; if (e && !e.disabled && !e.hidden && typeof e.onclick === 'function') await e.onclick(); await flush(); } };
const ids = ['refresh', 'open', 'webopen', 'tab-j', 'tab-m', 'chat'];

(async () => {
  const res = {};
  const okAnswer = () => ({ ok: true, running: true, installed: true, tabs: [], messages: [], open: false, service: { alive: true, state: 'ready' } });
  // a member (owner:false) and an unknown context (no owner field): nothing is sent, however the buttons are pressed
  for (const [name, ctx] of [['member', { owner: false }], ['unknown', {}], ['string', { owner: 'true' }]]) {
    res[name] = await scenario(ctx, okAnswer, async ({ els, calls, flush, out }) => {
      await click(els, flush, ...ids, ...ids);
      out.calls = calls.slice();
      out.refreshDisabled = els.refresh ? els.refresh.disabled : null;
    });
  }
  // the owner: the first load goes out; a not_owner answer from the device closes the access and later clicks send nothing
  res.owner = await scenario({ owner: true }, okAnswer, async ({ els, calls, flush, out }) => {
    out.ownerFirst = calls.length;
    let n = calls.length;
    await click(els, flush, 'refresh');
    out.ownerRefreshSent = calls.length > n;
  });
  res.revoked = await scenario({ owner: true }, (op) => ({ ok: false, error: 'not_owner' }), async ({ els, calls, flush, out }) => {
    const before = calls.length;
    await click(els, flush, ...ids, ...ids);
    out.afterRevoke = calls.length - before;
    out.refreshDisabled = els.refresh.disabled;
  });
  console.log(JSON.stringify(res));
  process.exit(0);
})();
