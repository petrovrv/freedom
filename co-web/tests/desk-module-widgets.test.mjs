// SPDX-License-Identifier: AGPL-3.0-or-later
// The desk widgets of the modules calendar and concierge-mail (CO Web 0.170.0, slot ui.widget) with a fake ext/1 and a fake
// home-relay: the calendar lists the next events (an all-day event has a date and no start), the mail lists the Inbox read
// only and opens a thread in Mail; both follow the size of the widget. node tests/desk-module-widgets.test.mjs
import { chromium } from 'playwright';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const mod = (p) => readFile(new URL('../../modules/' + p, import.meta.url), 'utf8');
const html = async (m) => (await mod(m + '/ui/widget.html')).replace(/<link[^>]+>/, '').replace(/<script[^>]*><\/script>/g, '');
const ymd = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');

const b = await chromium.launch({ channel: 'msedge', headless: true });
try {
  // ---- calendar ----
  {
    const p = await b.newPage({ viewport: { width: 420, height: 260 } });
    const errors = [];
    p.on('pageerror', (e) => errors.push(String(e)));
    await p.setContent(await html('calendar'));
    const now = new Date();
    const later = new Date(now.getTime() + 2 * 3600e3), later2 = new Date(now.getTime() + 3 * 3600e3);
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const after = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2);
    const items = [
      { key: 'a', ref: 'r1', summary: 'Meeting', allDay: false, start: later.toISOString(), end: later2.toISOString(), my: 'accepted' },
      { key: 'b', ref: 'r2', summary: 'Holiday', allDay: true, date: ymd(tomorrow), endDate: ymd(after), my: 'accepted' },
      { key: 'c', ref: 'r3', summary: 'Declined one', allDay: false, start: later.toISOString(), end: later2.toISOString(), my: 'declined' },
      { key: 'd', ref: 'r4', summary: 'Past', allDay: false, start: new Date(now - 7200e3).toISOString(), end: new Date(now - 3600e3).toISOString(), my: 'accepted' },
    ];
    await p.evaluate((items) => {
      window.nav = [];
      window.calls = [];
      let ctxFn = null;
      window.coExt = { ready: Promise.resolve({ widget: { w: 4, h: 3 }, theme: { skinStyle: '' } }), on: (n, f) => { if (n === 'context') ctxFn = f; },
        call: async (op) => { window.calls.push(op); return { paired: true, online: true, env: 'e', pub: 'k' }; }, navigate: (u) => window.nav.push(u) };
      window.setCtx = (c) => ctxFn(c);
      window.HomeRelay = () => ({ call: async (action, args) => { window.calls.push(action + ' ' + args.from + ' ' + args.to); return { items }; } });
    }, items);
    await p.addStyleTag({ content: await mod('calendar/ui/widget.css') });
    await p.addScriptTag({ content: await mod('calendar/ui/widget.js') });
    await p.locator('.ev').first().waitFor();
    const rows = await p.locator('.ev .s').allTextContents();
    assert.deepEqual(rows, ['Meeting', 'Holiday'], 'next events in order; declined and past ones left out; the all-day one by its date');
    assert.match(await p.locator('.ev').nth(1).locator('.t').textContent(), /весь день/);
    if (later.getDate() === now.getDate()) assert.deepEqual(await p.locator('h3').allTextContents(), ['Сегодня', 'Завтра']);
    const range = (await p.evaluate(() => window.calls)).find((c) => c.startsWith('range'));
    const [, from, to] = range.split(' ');
    assert.equal(Date.parse(to) - Date.parse(from), 7 * 86400e3, 'asks the range of 7 days');
    await p.locator('.ev').first().click();
    assert.deepEqual(await p.evaluate(() => window.nav), ['/x/calendar/app'], 'a click opens the Calendar app');
    await p.evaluate(() => window.setCtx({ widget: { w: 2, h: 1 }, theme: { skinStyle: 'grunge' } }));
    assert.equal(await p.locator('.ev').count(), 1, 'a widget one row high shows one event');
    assert.equal(await p.locator('header').isVisible(), false);
    assert.equal(await p.evaluate(() => document.documentElement.dataset.skin), 'grunge');
    assert.deepEqual(errors, []);
    await p.close();
  }
  // ---- mail ----
  {
    const p = await b.newPage({ viewport: { width: 420, height: 300 } });
    const errors = [];
    p.on('pageerror', (e) => errors.push(String(e)));
    await p.setContent(await html('concierge-mail'));
    const threads = [
      { thread: 't1', date: Date.now(), unread: 1, subject: 'Invoice <b>x</b>', from: ['Shop <shop@example.org>'], sensitive: false },
      { thread: 't2', date: Date.now() - 86400e3 * 3, unread: 0, subject: 'Old news', from: ['friend@example.org'], sensitive: false },
      { thread: 't3', date: Date.now() - 86400e3 * 4, unread: 1, subject: '123456 is your code', from: ['Bank <b@example.org>'], sensitive: true },
      { thread: 'bad id!', date: Date.now(), unread: 0, subject: 'skipped', from: [] },
    ];
    await p.evaluate((threads) => {
      window.nav = [];
      window.calls = [];
      window.store = {};
      window.coExt = { ready: Promise.resolve({ widget: { w: 4, h: 3 }, theme: {} }), on: () => {},
        storage: { get: async (k) => window.store[k] ?? null, set: async (k, v) => { window.store[k] = v; return null; } },
        call: async (op) => { window.calls.push(op); return { paired: true, online: true, env: 'e', pub: 'k', unread: 2 }; }, navigate: (u) => window.nav.push(u) };
      window.HomeRelay = () => ({ call: async (action, args) => { window.calls.push(action + ':' + JSON.stringify(args)); return { threads }; } });
    }, threads);
    await p.addStyleTag({ content: await mod('concierge-mail/ui/widget.css') });
    await p.addScriptTag({ content: await mod('concierge-mail/ui/widget.js') });
    await p.locator('.th').first().waitFor();
    assert.equal(await p.locator('.th').count(), 3, 'a thread with a bad id is left out');
    assert.equal(await p.locator('.th.unread').count(), 2);
    assert.equal(await p.locator('.th .s').first().textContent(), 'Invoice <b>x</b>', 'mail text is shown as text');
    assert.equal(await p.locator('.th .f').first().textContent(), 'Shop');
    assert.equal(await p.locator('.th .s').nth(2).textContent(), 'Письмо с кодом входа', 'a sign-in code is never shown');
    assert.equal(await p.locator('#count').textContent(), '2');
    const calls = await p.evaluate(() => window.calls);
    assert.deepEqual(calls.filter((c) => !c.startsWith('mail_status')), ['list:{"label":"INBOX","limit":20}'], 'only reads the Inbox list');
    await p.getByRole('button', { name: 'непрочитанные' }).click();
    assert.equal(await p.locator('.th').count(), 2, 'only unread');
    await p.locator('.th').first().click();
    await p.waitForFunction(() => window.nav.length === 1);
    assert.deepEqual(await p.evaluate(() => window.nav), ['/x/concierge-mail/mail'], 'a click opens Mail in the shell');
    assert.equal(JSON.parse(await p.evaluate(() => window.store.openThread)).thread, 't1', 'the thread is handed over through the module storage');
    assert.deepEqual(errors, []);
    await p.close();
  }
  console.log('PASS calendar widget (7 days, all-day by date, declined/past left out, size), mail widget (Inbox read only, unread, codes hidden, opens the thread)');
} finally { await b.close(); }
