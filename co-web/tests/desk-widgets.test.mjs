// SPDX-License-Identifier: AGPL-3.0-or-later
// Browser test of the desk as pages of a grid (CO Web 0.170.0): needs Vite on 127.0.0.1:5187
//   node node_modules/vite/bin/vite.js --port 5187 --strictPort --host 127.0.0.1
//   node tests/desk-widgets.test.mjs            (OUTPUT=<dir> also saves screenshots)
// The fixture (tests/desk-fixture.tsx) runs the real DeskPage / useDesk / DeskStore against a db.php answered here by a
// small server that checks like desk_put: no overlap, inside the grid, the revision.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// the frame of a module page has the origin 'null': the browser refuses it a script of the loopback server, so ext1.js goes inline
const EXT1 = (await readFile(new URL('../public/ext/ext1.js', import.meta.url), 'utf8')).replace(/<\/script/gi, '<\/script');

const BASE = `http://127.0.0.1:${process.env.VITE_PORT || 5187}/tests/desk.html`;
const GRID = { pc: [8, 6], phone: [4, 6] };

function fakeServer(initial = null) {
  const s = { desk: initial, puts: 0, refused: 0 };
  s.check = (d) => {
    for (const cls of ['pc', 'phone']) {
      const [cols, rows] = GRID[cls];
      const pages = d.pages?.[cls];
      if (!Array.isArray(pages) || pages.length > 12) return 'pages';
      for (const p of pages) {
        const cells = new Set();
        if (p.items.length > 40) return 'items';
        for (const it of p.items) {
          if (it.x < 0 || it.y < 0 || it.x + it.w > cols || it.y + it.h > rows) return `outside ${it.id}`;
          if (it.type === 'pin' && !d.pins.some((x) => x.addr === it.addr)) return `pin ${it.addr}`;
          for (let x = it.x; x < it.x + it.w; x++) for (let y = it.y; y < it.y + it.h; y++) {
            const k = x + ',' + y;
            if (cells.has(k)) return `overlap ${it.id}`;
            cells.add(k);
          }
        }
      }
    }
    return '';
  };
  return s;
}

async function open(browser, server, { width = 1280, height = 860, query = '' } = {}) {
  const page = await browser.newPage({ viewport: { width, height } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.route('**/agent/module.php**', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body style="margin:0;font:14px sans-serif"><div id="w">Upcoming</div><script>' + EXT1 + '</script><script>coExt.ready.then(c=>{const f=x=>document.getElementById("w").textContent="Upcoming "+x.widget.w+"x"+x.widget.h;f(c);coExt.on("context",f);});</script></body>' }));
  await page.route('**/agent/db.php', async (route) => {
    const q = route.request().postDataJSON();
    if (q.op === 'desk_get') return route.fulfill({ json: { ok: true, desk: server.desk, rev: server.desk?.rev ?? 0 } });
    if (q.op === 'desk_put') {
      const rev = server.desk?.rev ?? 0;
      if (q.expectRev !== rev) return route.fulfill({ status: 409, json: { error: 'conflict', desk: server.desk } });
      const why = server.check(q.desk);
      if (why) { server.refused++; return route.fulfill({ status: 400, json: { error: 'bad_request', message: why } }); }
      server.desk = { ...q.desk, rev: rev + 1 };
      server.puts++;
      return route.fulfill({ json: { ok: true, desk: server.desk, rev: rev + 1 } });
    }
    if (q.op === 'recent_chats') return route.fulfill({ json: { ok: true, chats: [
      { chatId: 'c1', projectId: 'p0', projectTitle: 'University notes', title: 'Lecture notes', updatedUtc: '2026-12-05T10:00:00Z' },
      { chatId: 'c2', projectId: 'p1', projectTitle: 'Exam preparation', title: 'Exam planning', updatedUtc: '2026-12-04T10:00:00Z' },
      { chatId: 'c3', projectId: 'p2', projectTitle: 'Software for Mac', title: 'Desktop design', updatedUtc: '2026-12-03T10:00:00Z' }].slice(0, q.limit) } });
    if (q.op === 'search_chats') return route.fulfill({ json: { chats: [{ chatId: 'chat-one', projectId: 'p0', title: 'Lecture on circuits', matches: ['Circuit notes'], score: 1 }] } });
    if (q.op === 'obj_get') return route.fulfill({ json: { addr: q.addr, kind: 'app', fn: q.addr.split('/').pop(), status: 'live', level: 4, rev: 0 } });
    return route.fulfill({ json: {} });
  });
  await page.goto(BASE + query);
  await page.locator('.desk-grid8').waitFor();
  return { page, errors };
}

const items = (server, cls) => server.desk.pages[cls];
const box = async (loc) => { const b = await loc.boundingBox(); assert.ok(b, 'visible'); return b; };

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const out = process.env.OUTPUT;
try {
  // ---- a desk of 0.168 (no pages) is upgraded once: the old pins on the first page after the widgets, sent back with pages ----
  const old = { pins: ['waiting', 'explorer', 'settings'].map((x) => ({ addr: `aiwb://design-test/co/${x === 'waiting' ? 'folder' : 'app'}/${x}` })),
    taskbar: [], layout: { pc: [], phone: [] }, rev: 3 };
  const server = fakeServer(old);
  let { page, errors } = await open(browser, server);
  await page.waitForFunction(() => document.querySelectorAll('.desk-item').length >= 5);
  await page.waitForTimeout(400);
  assert.ok(server.desk.pages && server.desk.rev === 4, 'upgraded desk sent once with pages');
  const pc0 = items(server, 'pc')[0].items;
  assert.deepEqual(pc0.filter((i) => i.type !== 'pin').map((i) => i.type), ['recent', 'search', 'calendar-x/next'], 'default widgets: Recent, Search, the module default');
  assert.equal(pc0.filter((i) => i.type === 'pin').length, 3, 'old pins on the first page');
  await page.getByRole('button', { name: /Lecture notes/ }).waitFor();
  await page.frameLocator('.module-widget iframe').getByText('Upcoming 4x2').waitFor();
  if (out) await page.screenshot({ path: out + '/desk-pc.png' });

  // ---- pages: + Page twice, the cylinder (after the last the first), keys, wheel, dots ----
  await page.getByRole('button', { name: 'Edit the desk' }).click();
  await page.getByRole('button', { name: '+ Page' }).click();
  await page.getByRole('button', { name: '+ Page' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.desk-dot').length === 3);
  const cur = () => page.evaluate(() => [...document.querySelectorAll('.desk-dot')].findIndex((d) => d.classList.contains('on')));
  assert.equal(await cur(), 2, 'a new page is shown');
  await page.getByRole('button', { name: 'Done' }).click();
  await page.locator('.desk-pager').focus().catch(() => {});
  await page.getByRole('button', { name: 'Next page' }).click();
  assert.equal(await cur(), 0, 'after the last page comes the first');
  await page.getByRole('button', { name: 'Previous page' }).click();
  assert.equal(await cur(), 2, 'before the first comes the last');
  await page.getByRole('button', { name: 'Page 1 of 3' }).click();
  await page.keyboard.press('ArrowLeft');
  assert.equal(await cur(), 2, 'ArrowLeft on the first page goes round to the last');
  await page.keyboard.press('PageDown');
  assert.equal(await cur(), 0, 'PageDown goes round to the first');
  const g = await box(page.locator('.desk-grid8'));
  await page.mouse.move(g.x + g.width / 2, g.y + g.height - 5);
  await page.mouse.wheel(120, 0);
  await page.waitForTimeout(80);
  assert.equal(await cur(), 0, 'horizontal trackpad scrolling must not turn the page');
  await page.waitForTimeout(500);
  await page.mouse.wheel(-120, 0);
  await page.waitForTimeout(80);
  assert.equal(await cur(), 0, 'reverse trackpad scrolling must not turn the page');
  for (const dy of [120, -120, 600, 20, 20, 20]) {
    await page.mouse.wheel(0, dy);
    await page.waitForTimeout(80);
    assert.equal(await cur(), 0, 'vertical scrolling and momentum must not turn the page');
  }

  // ---- drag a widget with the mouse onto free cells; onto an occupied place nothing changes ----
  await page.getByRole('button', { name: 'Edit the desk' }).click();
  const clockAdd = async () => {
    await page.getByRole('button', { name: '+ Widget' }).click();
    await page.getByRole('dialog', { name: 'Add a widget' }).getByRole('button', { name: /^Clock/ }).click();
  };
  await page.getByRole('button', { name: 'Next page' }).click();
  await clockAdd();
  await page.waitForTimeout(300);
  let p1 = items(server, 'pc')[1].items;
  assert.equal(p1.length, 1, 'the clock is on page 2');
  assert.deepEqual([p1[0].x, p1[0].y, p1[0].w, p1[0].h], [0, 0, 2, 1]);
  const cw = g.width / 8, ch = g.height / 6;
  const clock = page.locator('.desk-item.t-clock');
  let b = await box(clock);
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2 + cw * 3, b.y + b.height / 2 + ch * 2, { steps: 8 });
  await page.locator('.desk-ghost.ok').waitFor();
  await page.mouse.up();
  await page.waitForTimeout(300);
  p1 = items(server, 'pc')[1].items;
  assert.deepEqual([p1[0].x, p1[0].y], [3, 2], 'moved by three columns and two rows, snapped to the grid');

  // ---- resize by the corner handle, within the limits of the clock (max 4×3) ----
  b = await box(page.locator('.desk-item.t-clock .desk-h-se'));
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + cw * 4, b.y + ch * 4, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  p1 = items(server, 'pc')[1].items;
  assert.deepEqual([p1[0].w, p1[0].h], [4, 3], 'resized up to the limit of its type (4×3)');

  // ---- no overlap: a note next to the clock cannot be dragged onto it ----
  await page.getByRole('button', { name: '+ Widget' }).click();
  await page.getByRole('dialog').getByRole('button', { name: /^Note/ }).click();
  await page.waitForTimeout(300);
  const note = items(server, 'pc')[1].items.find((i) => i.type === 'note');
  assert.ok(note, 'note added');
  b = await box(page.locator('.desk-item.t-note'));
  const clockBox = await box(page.locator('.desk-item.t-clock'));
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(clockBox.x + b.width / 2 + 10, clockBox.y + b.height / 2 + 10, { steps: 8 });
  await page.locator('.desk-ghost.bad').waitFor();
  await page.mouse.up();
  await page.waitForTimeout(300);
  const note2 = items(server, 'pc')[1].items.find((i) => i.type === 'note');
  assert.deepEqual([note2.x, note2.y], [note.x, note.y], 'dropped onto the clock: stays where it was');
  assert.equal(server.refused, 0, 'the server never had to refuse an overlap');

  // ---- keyboard: arrows move, Shift+arrows resize, PageUp moves to the page before, Delete removes ----
  await page.locator('.desk-item.t-note').focus();
  const n0 = items(server, 'pc')[1].items.find((i) => i.type === 'note');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Shift+ArrowRight');
  await page.waitForTimeout(300);
  const n1 = items(server, 'pc')[1].items.find((i) => i.type === 'note');
  assert.deepEqual([n1.y, n1.w], [n0.y + 1, n0.w + 1], 'arrow moves, Shift+arrow resizes');
  assert.match(await page.locator('[role=status][aria-live]').textContent(), /Note/);
  await page.keyboard.press('PageDown');
  await page.waitForTimeout(300);
  assert.ok(items(server, 'pc')[2].items.some((i) => i.type === 'note'), 'PageDown moves the item to the next page');
  assert.equal(await cur(), 2, 'and the view follows it');
  await page.locator('.desk-item.t-note').focus();
  await page.keyboard.press('Delete');
  await page.waitForTimeout(300);
  assert.ok(!items(server, 'pc')[2].items.length, 'Delete removes it');

  // ---- a note typed and the page turned through the navigation control: the text is still saved ----
  await page.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'Page 2 of 3' }).click();
  await page.getByRole('button', { name: 'Edit the desk' }).click();
  await page.getByRole('button', { name: '+ Widget' }).click();
  await page.getByRole('dialog').getByRole('button', { name: /^Note/ }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('textbox', { name: 'Note' }).fill('buy milk');
  const gb = await box(page.locator('.desk-grid8'));
  await page.mouse.move(gb.x + gb.width - 10, gb.y + 10);
  await page.getByRole('button', { name: 'Next page' }).click();
  await page.waitForTimeout(500);
  assert.ok(items(server, 'pc').flatMap((p) => p.items).some((i) => i.type === 'note' && i.cfg?.text === 'buy milk'), 'the note text is saved when its page turns away');
  await page.getByRole('button', { name: 'Page 2 of 3' }).click();
  await page.getByRole('button', { name: 'Edit the desk' }).click();
  await page.locator('.desk-item.t-note').focus();
  await page.keyboard.press('Delete');
  await page.getByRole('button', { name: 'Page 3 of 3' }).click();
  await page.waitForTimeout(300);

  // ---- a note is kept in the desk (cfg), Delete page, Done ----
  await page.getByRole('button', { name: 'Delete page' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.desk-dot').length === 2);
  await page.getByRole('button', { name: 'Done' }).click();
  assert.equal(items(server, 'pc').length, 2);
  if (out) await page.screenshot({ path: out + '/desk-pc-page2.png' });

  // ---- search widget: results across projects and chats, opening a chat ----
  await page.getByRole('button', { name: 'Page 1 of 2' }).click();
  await page.getByRole('searchbox', { name: 'Search projects and chats' }).fill('circuits');
  await page.getByRole('button', { name: /Lecture on circuits/ }).click();
  assert.equal(await page.evaluate(() => window.openedChat), 'p0/chat-one');
  await page.getByRole('button', { name: /Exam planning/ }).click();
  assert.equal(await page.evaluate(() => window.openedChat), 'p1/c2', 'Recent chats opens a chat');

  // ---- sync: another device sees the same pages after a reload; the server copy is the truth ----
  const before = JSON.stringify(server.desk.pages);
  await page.reload();
  await page.locator('.desk-grid8').waitFor();
  await page.waitForTimeout(400);
  assert.equal(JSON.stringify(server.desk.pages), before, 'a reload sends nothing new');
  const other = await open(browser, server);
  await other.page.getByRole('button', { name: 'Page 2 of 2' }).click();
  await other.page.locator('.desk-item.t-clock').waitFor();
  await other.page.close();
  assert.deepEqual(errors, []);
  await page.close();

  // ---- phone: 4 columns, swipe turns the pages round, no horizontal overflow ----
  ({ page, errors } = await open(browser, server, { width: 390, height: 844 }));
  await page.waitForTimeout(300);
  const ph = items(server, 'phone');
  assert.ok(ph.length >= 1 && ph.every((p) => p.items.every((i) => i.x + i.w <= 4)), 'phone pages stay in 4 columns');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no horizontal overflow on a phone');
  await page.getByRole('button', { name: 'Edit the desk' }).click();
  await page.getByRole('button', { name: '+ Page' }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  await page.waitForTimeout(300);
  assert.equal(items(server, 'phone').length, ph.length + 1, 'a page of the phone only');
  assert.equal(items(server, 'pc').length, 2, 'the computer keeps its pages');
  const pg = await box(page.locator('.desk-grid8'));
  const nPh = await page.locator('.desk-dot').count();
  assert.ok(nPh > 1);
  {
    const before2 = await cur();
    const cdp = await page.context().newCDPSession(page);
    const y = pg.y + pg.height / 2;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: pg.x + pg.width - 30, y }] });
    for (let i = 1; i <= 6; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: pg.x + pg.width - 30 - i * 40, y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(200);
    assert.equal(await cur(), (before2 + 1) % nPh, 'a swipe to the left turns to the next page');
  }
  if (out) await page.screenshot({ path: out + '/desk-phone.png' });
  assert.deepEqual(errors, []);
  await page.close();

  // ---- Grunge Home: a new desk repeats the approved board (Recent, Search, categories on the first page) ----
  const fresh = fakeServer(null);
  ({ page, errors } = await open(browser, fresh, { query: '?skin=grunge' }));
  await page.waitForTimeout(500);
  const gp = fresh.desk.pages.pc[0].items.filter((i) => i.type !== 'pin').map((i) => i.type);
  assert.deepEqual(gp, ['recent', 'search', 'calendar-x/next', 'projects'], 'Grunge Home: its board on the first page');
  await page.getByRole('region', { name: 'University projects' }).waitFor();
  assert.match(await page.locator('.dw h2').first().evaluate((e) => getComputedStyle(e).fontFamily), /Grenze/);
  if (out) await page.screenshot({ path: out + '/desk-grunge.png' });
  assert.deepEqual(errors, []);
  await page.close();
  console.log('PASS upgrade of an old desk, default widgets, cylinder paging (buttons, keys, swipe), wheel isolation, drag with snapping, resize within limits, no overlaps, keyboard move/resize/page/delete, pages add/delete, search and recent chats, sync through desk_put, phone grid, Grunge board');
} finally {
  await browser.close();
}
