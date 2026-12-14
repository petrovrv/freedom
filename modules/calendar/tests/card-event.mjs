// SPDX-License-Identifier: AGPL-3.0-or-later
// Message card (ui.messageCard "event") of ui/card.js against a synthetic HomeRelay: no backend, no Google.
// Install Playwright locally or set PLAYWRIGHT_MODULE to its file: URL (PLAYWRIGHT_CHANNEL=msedge for the system Edge).
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
const root = new URL('../ui/', import.meta.url);
const html = await fs.readFile(new URL('card.html', root), 'utf8');
const browser = await chromium.launch({headless: true, ...(process.env.PLAYWRIGHT_CHANNEL ? {channel: process.env.PLAYWRIGHT_CHANNEL} : {})});
const errors = [];
const REF = 'aYZrp8QU2ytLnAoiM_9cLb_20261207T090000Z';
async function cardFor(ctx, plan) {
  const page = await browser.newPage({viewport: {width: 640, height: 600}, timezoneId: 'America/New_York', locale: 'en-GB'});
  page.setDefaultTimeout(Number(process.env.CALENDAR_TEST_TIMEOUT_MS || 8000));
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(([ctx, plan]) => {
    window.calls = []; window.sizes = []; window.plan = plan;
    window.coExt = {ready: Promise.resolve(ctx), size(w, h) { window.sizes.push(h); }, on() {},
      async call() { return window.plan.status || {paired: true, online: true, env: 'test', pub: 'mock'}; }};
    window.HomeRelay = () => ({async call(op, args) {
      window.calls.push({op, args: JSON.parse(JSON.stringify(args))});
      if (window.plan.error) throw new Error(window.plan.error);
      return window.plan.event;
    }});
  }, [ctx, plan]);
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    const f = url.searchParams.get('f');
    if (f === 'ui/card.css' || f === 'ui/card.js') return route.fulfill({body: await fs.readFile(new URL(f.slice(3), root)), contentType: f.endsWith('css') ? 'text/css' : 'text/javascript'});
    if (url.pathname.endsWith('.js') || f?.endsWith('.js')) return route.fulfill({body: '', contentType: 'text/javascript'});
    return route.fulfill({body: html, contentType: 'text/html'});
  });
  await page.goto('https://cal.test/');
  return page;
}
const event = {summary: 'Review <b>x</b>', start: '2026-12-07T08:00:00Z', end: '2026-12-07T09:00:00Z', tz: 'Europe/Brussels', location: 'Room 4',
  my: 'needsAction', organizer: 'boss@example.org', organizerSelf: false, attendees: [{name: 'Ann', email: 'a@example.org', response: 'accepted'}],
  conflict: true, conflicts: [{key: 'k', summary: 'Dentist', start: '2026-12-07T08:30:00Z', end: '2026-12-07T09:30:00Z'}], series: false, status: 'confirmed',
  htmlLink: 'https://www.google.com/calendar/event?eid=1', video: 'javascript:alert(1)', description: 'Bring slides', color: 'red;x'};
try {
  let page = await cardFor({card: {id: REF}}, {event});
  await page.waitForSelector('h2');
  assert.equal(await page.textContent('h2'), 'Review <b>x</b>');  // text, never markup
  assert.deepEqual((await page.evaluate(() => calls)).map(c => c.args), [{ref: REF}]);
  const text = await page.textContent('#card');
  assert.match(text, /03:00.*04:00/, 'time in the viewer time zone (New York, UTC-5)');
  assert.match(text, /Europe\/Brussels.*09:00/, 'time at the event time zone');
  assert.match(text, /Room 4/); assert.match(text, /Вы ещё не ответили/); assert.match(text, /Dentist/);
  assert.equal(await page.locator('a[href^="https://www.google.com/calendar/"]').count(), 1);
  assert.equal(await page.locator('a[href^="javascript"]').count(), 0, 'unsafe link is not a link');
  assert.equal(await page.locator('#card button').count(), 0, 'read only: no action buttons');
  assert.ok((await page.evaluate(() => sizes)).length > 0, 'asks for its height');
  await page.close();

  page = await cardFor({card: {id: 'bad id'}}, {event});
  await page.waitForSelector('#card button');
  assert.match(await page.textContent('#card'), /повреждена/);
  assert.equal((await page.evaluate(() => calls)).length, 0);
  await page.close();

  page = await cardFor({card: {id: REF}}, {error: 'not_found'});
  await page.waitForSelector('#card button');
  assert.match(await page.textContent('#card'), /не найдено/);
  await page.close();

  page = await cardFor({card: {id: REF}}, {status: {paired: true, online: false}});
  await page.waitForSelector('#card button');
  assert.match(await page.textContent('#card'), /не отвечает/);
  assert.equal((await page.evaluate(() => calls)).length, 0);
  assert.deepEqual(errors, []);
  console.log('card-event ok');
} finally { await browser.close(); }
