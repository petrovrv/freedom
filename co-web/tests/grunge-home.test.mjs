import {chromium} from 'playwright';
import assert from 'node:assert/strict';
const browser=await chromium.launch({channel:'msedge',headless:true});
try {
 const page=await browser.newPage({viewport:{width:1200,height:850}}), errors=[];
 page.on('pageerror',e=>errors.push(String(e)));
 await page.route('**/agent/db.php',async route=>{
  const q=route.request().postDataJSON();
  assert.equal(q.env,'design-test');
  if(q.op==='chats'){await route.fulfill({json:{chats:q.projectId==='p0'?[{chatId:'old',title:'Older chat',updatedUtc:'2026-01-01T10:00:00Z'},{chatId:'c1',title:'Lecture notes',updatedUtc:'2026-02-04T10:00:00Z'},{chatId:'c2',title:'Exam planning',updatedUtc:'2026-02-03T10:00:00Z'}]:q.projectId==='p2'?[{chatId:'c3',title:'Desktop design',updatedUtc:'2026-02-02T10:00:00Z'}]:[]}});return;}
  await route.fulfill({json:q.query==='offline'?{}:{chats:q.query==='none'?[]:[{chatId:'chat-one',projectId:'p0',title:'Lecture on circuits',matches:['Circuit notes'],score:1}]}});
 });
 await page.goto('http://127.0.0.1:5187/tests/grunge-home.html');
 await page.getByRole('region',{name:'University projects',exact:true}).waitFor();
 await page.getByRole('region',{name:'This Mac projects',exact:true}).waitFor();
 await page.getByRole('button',{name:/Desktop design/}).waitFor();
 assert.equal(await page.locator('.patch-chat').count(),3);
 assert.deepEqual(await page.locator('.patch-chat > span:not(.skin-original)').evaluateAll(es=>es.map(e=>e.firstChild.textContent)),['Lecture notes','Exam planning','Desktop design']);
 await page.getByRole('button',{name:/Desktop design/}).click();
 assert.equal(await page.evaluate(()=>document.body.dataset.opened),'p2/c3');
 await page.getByRole('button',{name:/^Search/}).click();
 assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('type')),'search');
 const square=await page.locator('.overview-row').first().boundingBox();assert.ok(Math.abs(square.width-square.height)<2);
 await page.evaluate(()=>document.fonts.ready);
 assert.ok(await page.evaluate(()=>document.fonts.check('16px Grenze')));
 for(const selector of ['body','.overview-heading h1','.home-postit h2','.overview-open','.minimal-nav button','.brand-sm']) assert.match(await page.locator(selector).first().evaluate(e=>getComputedStyle(e).fontFamily),/Grenze/);
 await page.evaluate(() => {
  const cards=[...document.querySelectorAll('.home-postit,.overview-filters,.overview-group')].map(e=>e.getBoundingClientRect());
  for(const star of document.querySelectorAll('.home-stars .grunge-glyph')) {
   const r=star.getBoundingClientRect(); if(!r.width) continue;
   if(cards.some(c=>r.left<c.right&&r.right>c.left&&r.top<c.bottom&&r.bottom>c.top)) throw new Error('Background star overlaps a card/control');
  }
 });
 if(process.env.OUTPUT)await page.screenshot({path:process.env.OUTPUT+'/CO-grunge-desktop.png',fullPage:true});
 await page.getByRole('button',{name:'Organise categories'}).click();
 await page.getByLabel('Type for Personal',{exact:true}).fill('Life');
 await page.getByLabel('Type for Personal',{exact:true}).press('Enter');
 await page.reload();await page.getByRole('region',{name:'Life projects',exact:true}).waitFor();
 const search=page.getByRole('searchbox');
 await search.fill('circuits');await page.getByRole('button',{name:/Lecture on circuits/}).click();
 assert.equal(await page.evaluate(()=>document.body.dataset.opened),'p0/chat-one');
 await search.fill('none');await page.getByText('No matching chats.',{exact:true}).waitFor();
 await search.fill('offline');await page.getByText('Chat search unavailable. Try again.',{exact:true}).waitFor();
 await search.fill('');
 await page.setViewportSize({width:390,height:844});
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 await page.evaluate(()=>localStorage.removeItem('co.projectTypes.v1.design-test'));await page.reload();
 await page.evaluate(()=>document.fonts.ready);
 await page.evaluate(() => {
  const cards=[...document.querySelectorAll('.home-postit,.overview-filters,.overview-group')].map(e=>e.getBoundingClientRect());
  for(const star of document.querySelectorAll('.home-stars .grunge-glyph')) {
   const r=star.getBoundingClientRect(); if(!r.width) continue;
   if(cards.some(c=>r.left<c.right&&r.right>c.left&&r.top<c.bottom&&r.bottom>c.top)) throw new Error('Background star overlaps a card/control');
  }
 });
 if(process.env.OUTPUT)await page.screenshot({path:process.env.OUTPUT+'/CO-grunge-mobile.png',fullPage:true});
 await page.evaluate(()=>document.documentElement.dataset.skinStyle='');
 assert.equal(await page.locator('.home-pinboard').isVisible(),false);
 assert.deepEqual(errors,[]);
 console.log('PASS square tiles, three latest chats and navigation, search card focuses the search, categories, persistence, full-text request and chat navigation, empty/error states, mobile overflow');
} finally {await browser.close();}
