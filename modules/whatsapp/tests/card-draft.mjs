// SPDX-License-Identifier: AGPL-3.0-or-later
// Message card (ui.messageCard "draft") of ui/card.js against a synthetic server (a small state machine of the draft ops).
// Install Playwright locally or set PLAYWRIGHT_MODULE to its file: URL (PLAYWRIGHT_CHANNEL=msedge for the system Edge).
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
const root = new URL('../ui/', import.meta.url);
const html = await fs.readFile(new URL('card.html', root), 'utf8');
const browser = await chromium.launch({headless: true, ...(process.env.PLAYWRIGHT_CHANNEL ? {channel: process.env.PLAYWRIGHT_CHANNEL} : {})});
const errors = [];
const ID = 'DABCDEFGHIJKLMNO';
async function cardFor(ctx, draft, extra = {}) {
  const page = await browser.newPage({viewport: {width: 640, height: 700}});
  page.setDefaultTimeout(8000);
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(([ctx, draft, extra]) => {
    Object.assign(window, extra);
    window.calls = []; window.sizes = []; window.draft = draft;
    const view = () => ({...window.draft, undo: window.draft.state === 'queued' ? Math.max(0, Math.ceil((window.draft.sendAfter - Date.now()) / 1000)) : 0});
    // the site only sees the status and sealed envelopes: coExt.call answers the status op; every draft call goes through
    // HomeRelay (relay.js in the real page) and is recorded in `calls`; anything else the card asks the site is a failure
    window.siteCalls = [];
    window.coExt = {ready: Promise.resolve(ctx), size(w, h) { window.sizes.push(h); }, on() {},
      async call(op, args) {
        window.siteCalls.push({op, args: JSON.parse(JSON.stringify(args))});
        if (op === 'wa_draft_status') return window.siteStatus || {env: 'enva', paired: true, online: true, pub: 'UFVC', open: 1, queued: 0};
        return {error: 'bad_op'};
      }};
    window.HomeRelay = (callOp, opts) => {
      if (opts.module !== 'whatsapp' || opts.op !== 'wa_draft_call' || opts.env !== 'enva') throw new Error('bad_relay_options');
      return {async call(op, args, pub) {
        if (pub !== 'UFVC') throw new Error('bad_request');
        window.calls.push({op, args: JSON.parse(JSON.stringify(args))});
        const d = window.draft;
        const fail = e => { throw new Error(e); };
        if (window.relayError) fail(window.relayError);
        if (op === 'wa_draft_get') return view();
        if (op === 'wa_draft_save') {
          if (window.saveDelay) await new Promise(r => setTimeout(r, window.saveDelay));  // a slow network
          if (args.rev !== d.rev) fail('conflict');
          if (args.to !== d.to || args.text !== d.text || args.purpose !== d.purpose) d.rev++;
          Object.assign(d, {to: args.to, text: args.text, purpose: args.purpose}); return view();
        }
        if (op === 'wa_draft_send') { if (args.rev !== d.rev) fail('conflict'); d.state = 'queued'; d.sendAfter = Date.now() + 10000; return view(); }
        if (op === 'wa_draft_cancel') { d.state = 'draft'; return view(); }
        if (op === 'wa_draft_discard') { d.state = 'discarded'; d.text = ''; return view(); }
        return fail('unknown action');
      }};
    };
  }, [ctx, draft, extra]);
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    const f = url.searchParams.get('f');
    if (f === 'ui/card.css' || f === 'ui/card.js') return route.fulfill({body: await fs.readFile(new URL(f.slice(3), root)), contentType: f.endsWith('css') ? 'text/css' : 'text/javascript'});
    if (url.pathname.endsWith('.js') || f?.endsWith('.js')) return route.fulfill({body: '', contentType: 'text/javascript'});
    return route.fulfill({body: html, contentType: 'text/html'});
  });
  await page.goto('https://wa.test/');
  return page;
}
const base = () => ({id: ID, to: 'Anna', text: 'Hello Anna', purpose: 'key', state: 'draft', rev: 1, sendAfter: 0, sentAt: 0, reason: ''});
const ops = page => page.evaluate(() => calls.map(c => c.op));
try {
  // edit, then Send: the blur of the field saves first and the click still goes through; the text is the edited one
  let page = await cardFor({card: {id: ID}}, base());
  await page.waitForSelector('#form:not([hidden])');
  assert.equal(await page.inputValue('#to'), 'Anna');
  assert.match(await page.textContent('#card'), /не ваш личный номер/);
  await page.fill('#text', 'Hello Anna, the key please');
  await page.click('#send');
  await page.waitForFunction(() => document.getElementById('state').textContent.includes('Отправится через'));
  assert.deepEqual(await ops(page), ['wa_draft_get', 'wa_draft_save', 'wa_draft_send']);
  const sent = await page.evaluate(() => calls.find(c => c.op === 'wa_draft_send').args);
  assert.equal(sent.rev, 2, 'Send names the revision of the edited text');
  assert.equal(await page.isVisible('#cancel'), true, 'Cancel while the delay runs');
  assert.equal(await page.isDisabled('#text'), true, 'no edit while queued');
  // Cancel puts it back to a draft
  await page.click('#cancel');
  await page.waitForFunction(() => document.getElementById('state').textContent.includes('Черновик'));
  assert.equal(await page.isVisible('#send'), true);
  // after the delay: no Cancel, "in the queue", then the PC reports sent
  await page.click('#send');
  await page.evaluate(() => { draft.sendAfter = Date.now() - 1; });
  await page.waitForFunction(() => document.getElementById('state').textContent.includes('В очереди'));
  assert.equal(await page.isVisible('#cancel'), false, 'no Cancel after the delay');
  await page.evaluate(() => { draft.state = 'sent'; draft.sentTo = 'Anna Peeters'; draft.sentAt = Math.floor(Date.now() / 1000); });
  await page.waitForFunction(() => document.getElementById('state').textContent.startsWith('Отправлено'), null, {timeout: 9000});
  assert.equal(await page.isVisible('#send'), false);
  assert.match(await page.textContent('#state'), /Anna Peeters/, 'shows whom it really went to');
  assert.equal(await page.isVisible('#form'), false, 'no text is shown after the final state');
  await page.close();

  // slow save: edit a field and click Send at once - the blur save is still in flight, the click must not be lost and Send
  // carries the saved revision
  page = await cardFor({card: {id: ID}}, base());
  await page.waitForSelector('#form:not([hidden])');
  await page.evaluate(() => { window.saveDelay = 700; });
  await page.fill('#text', 'Slow edit then Send');
  await page.click('#send');
  await page.waitForFunction(() => document.getElementById('state').textContent.includes('Отправится через'), null, {timeout: 6000});
  assert.deepEqual(await ops(page), ['wa_draft_get', 'wa_draft_save', 'wa_draft_send']);
  assert.equal(await page.evaluate(() => draft.text), 'Slow edit then Send');
  assert.equal(await page.evaluate(() => calls.find(c => c.op === 'wa_draft_send').args.rev), 2);
  await page.close();

  // typing while a save is in flight is not overwritten by its answer, and the later text is what Send saves and sends
  page = await cardFor({card: {id: ID}}, base());
  await page.waitForSelector('#form:not([hidden])');
  await page.evaluate(() => { window.saveDelay = 700; });
  await page.fill('#text', 'first');
  await page.evaluate(() => document.getElementById('text').blur());   // change -> save starts, answers in 700 ms
  await page.fill('#text', 'first and more');                          // typed during the request
  await page.waitForTimeout(1100);                                     // the answer has come
  assert.equal(await page.inputValue('#text'), 'first and more', 'the newer edit survives the save answer');
  await page.click('#send');
  await page.waitForFunction(() => document.getElementById('state').textContent.includes('Отправится через'), null, {timeout: 6000});
  assert.equal(await page.evaluate(() => draft.text), 'first and more');
  const saves = await page.evaluate(() => calls.filter(c => c.op === 'wa_draft_save').map(c => c.args.text));
  assert.equal(saves.at(-1), 'first and more');
  await page.close();

  // unknown result: honest text, no retry button
  page = await cardFor({card: {id: ID}}, {...base(), state: 'unknown', reason: 'timeout'});
  await page.waitForFunction(() => document.getElementById('state').textContent.includes('Неясно'));
  assert.equal(await page.isVisible('#send'), false);
  await page.close();

  // the PC could not start sending: the draft is back with its text and the reason, Send is available again
  page = await cardFor({card: {id: ID}}, {...base(), reason: 'temp_file: disk full'});
  await page.waitForFunction(() => document.getElementById('state').textContent.includes('Не отправлено'));
  assert.equal(await page.inputValue('#text'), 'Hello Anna');
  assert.equal(await page.isVisible('#send'), true);
  await page.close();

  // discard; and a damaged id does not call the server
  page = await cardFor({card: {id: ID}}, base());
  await page.waitForSelector('#form:not([hidden])');
  await page.click('#discard');
  await page.waitForFunction(() => document.getElementById('state').textContent.includes('удалён'));
  await page.close();
  page = await cardFor({card: {id: 'bad'}}, base());
  await page.waitForFunction(() => document.getElementById('state').textContent.includes('повреждена'));
  assert.equal((await ops(page)).length, 0);
  // the draft text never goes through the site's own ops (only the status and sealed envelopes do)
  page = await cardFor({card: {id: ID}}, base());
  await page.waitForSelector('#form:not([hidden])');
  await page.fill('#text', 'private words for Anna');
  await page.click('#send');
  await page.waitForFunction(() => document.getElementById('state').textContent.includes('Отправится через'));
  assert.deepEqual(await page.evaluate(() => [...new Set(siteCalls.map(c => c.op))]), ['wa_draft_status'], 'the site is asked for the status only');
  assert.equal(await page.evaluate(() => JSON.stringify(siteCalls).includes('Anna')), false, 'no recipient or text towards the site');
  await page.close();

  // the home server is down: the card says so and shows no form
  page = await cardFor({card: {id: ID}}, base(), {siteStatus: {env: 'enva', paired: true, online: false, pub: 'UFVC'}});
  await page.waitForFunction(() => document.getElementById('state').textContent.includes('Домашний сервер не отвечает'));
  assert.equal(await page.isVisible('#form'), false);
  assert.equal((await ops(page)).length, 0, 'no draft call while the keeper is offline');
  await page.close();
  // not connected, and a keeper bound to another environment
  page = await cardFor({card: {id: ID}}, base(), {siteStatus: {env: 'enva', paired: false, online: false}});
  await page.waitForFunction(() => document.getElementById('state').textContent.includes('ещё не подключён'));
  await page.close();
  page = await cardFor({card: {id: ID}}, base(), {relayError: 'not_bound'});
  await page.waitForFunction(() => document.getElementById('state').textContent.includes('другому окружению'));
  await page.close();
  assert.deepEqual(errors, []);
  console.log('card-draft ok');
} finally { await browser.close(); }
